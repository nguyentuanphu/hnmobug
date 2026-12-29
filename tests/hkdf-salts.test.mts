// HKDF-SHA256 derivation of the three ACCOUNT_* secrets/salts from LICENCE_KEY_SECRET with explicit env overrides,
// deterministic cold-start behavior, unchanged HUB_SALT ipHash base fallback, and fail-closed missing-secret guards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import {
  accountHash,
  accountIpHash,
  clearJwksCacheForTests,
  hashSalt,
  openAccountText,
  otpCodeHash,
  piiKey,
  sealAccountText,
  sessionSecret,
  signAccountValue,
  unsignAccountValue,
} from '../netlify/lib/accounts.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { hubSecretStatuses, ipHash, resolveIpHashSalt, useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem } from '../netlify/lib/keys.mts';
import { useTurnstileVerifierForTests } from '../netlify/lib/turnstile.mts';
import authFn from '../netlify/functions/account-auth.mts';
import portalFn from '../netlify/functions/account-portal.mts';
import directoryFn from '../netlify/functions/directory.mts';
import shopFn from '../netlify/functions/licence-packages.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';

const MASTER = 'master-licence-key-secret-0123456789abcdef';
const CTX = { ip: '203.0.113.42' };

function withEnv(t: { after(fn: () => void): void }, overrides: Record<string, string | undefined>) {
  const saved = { ...process.env };
  for (const key of ['ACCOUNT_SESSION_SECRET', 'ACCOUNT_PII_SECRET', 'ACCOUNT_HASH_SALT', 'HUB_SALT', 'LICENCE_KEY_SECRET']) {
    delete process.env[key];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });
}

test('all 3 HKDF-derived ACCOUNT_* secrets/salts strictly differ and match documented domain-separated infos', () => {
  const env: NodeJS.ProcessEnv = { LICENCE_KEY_SECRET: MASTER };
  assert.deepEqual(hubSecretStatuses(env), {
    accountSession: 'derived',
    accountPii: 'derived',
    accountHash: 'derived',
  });

  const derivedSession = sessionSecret(env);
  const derivedPii = piiKey(env);
  const derivedAccountSalt = hashSalt(env);

  assert.equal(derivedSession.length, 32);
  assert.equal(derivedPii.length, 32);
  assert.match(derivedAccountSalt, /^[0-9a-f]{64}$/);

  const wrapDigest = createHash('sha256').update(MASTER, 'utf8').digest('hex');
  const adminHmacDigest = createHash('sha256').update(`hnmo-admin-auth|hmac|${MASTER}`, 'utf8').digest('hex');
  const unique = new Set([
    derivedSession.toString('hex'),
    derivedPii.toString('hex'),
    derivedAccountSalt,
    wrapDigest,
    adminHmacDigest,
  ]);
  assert.equal(unique.size, 5, 'all 3 HKDF values plus wrapKey and adminHmacKey must strictly differ');

  // Verify exact HKDF-SHA256 output for every info label.
  const expected = (info: string) =>
    Buffer.from(hkdfSync('sha256', Buffer.from(MASTER, 'utf8'), Buffer.alloc(0), Buffer.from(info, 'utf8'), 32));
  assert.deepEqual(derivedSession, expected('hnmo-hub-session-v1/account'));
  assert.deepEqual(derivedPii, expected('hnmo-hub-pii-v1/account'));
  assert.equal(derivedAccountSalt, expected('hnmo-hub-hash-v1/account').toString('hex'));

  // Untrimmed master key uses raw input bytes consistently with keys.mts wrapKey (no trim).
  const trailingNewlineEnv: NodeJS.ProcessEnv = { LICENCE_KEY_SECRET: `${MASTER}\n` };
  assert.notEqual(sessionSecret(trailingNewlineEnv).toString('hex'), derivedSession.toString('hex'));
  assert.notEqual(piiKey(trailingNewlineEnv).toString('hex'), derivedPii.toString('hex'));
  assert.notEqual(hashSalt(trailingNewlineEnv), derivedAccountSalt);
  assert.deepEqual(
    sessionSecret(trailingNewlineEnv),
    Buffer.from(hkdfSync('sha256', Buffer.from(`${MASTER}\n`, 'utf8'), Buffer.alloc(0), Buffer.from('hnmo-hub-session-v1/account', 'utf8'), 32)),
  );

  // Changing master key rotates all 3 values.
  const rotatedEnv: NodeJS.ProcessEnv = { LICENCE_KEY_SECRET: 'rotated-master-licence-key-secret-0123456789' };
  assert.notEqual(sessionSecret(rotatedEnv).toString('hex'), derivedSession.toString('hex'));
  assert.notEqual(piiKey(rotatedEnv).toString('hex'), derivedPii.toString('hex'));
  assert.notEqual(hashSalt(rotatedEnv), derivedAccountSalt);
});

test('with NO ACCOUNT_* env vars (only LICENCE_KEY_SECRET), /api/directory, /j/:code, /auth/client, and licence trial all work', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  clearJwksCacheForTests();
  const realFetch = globalThis.fetch;
  const sentCodes: string[] = [];

  withEnv(t, {
    LICENCE_KEY_SECRET: MASTER,
    SESSION_SECRET: 's'.repeat(40),
    REQUIRE_TRIAL_ACCOUNT: '1',
    TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    TURNSTILE_SECRET_KEY: 'turnstile-secret-fixture',
    EMAIL_SIGN_IN: 'on',
    EMAIL_API_KEY: 'email-key-fixture',
    EMAIL_API_URL: 'https://email.example.test/send',
  });
  useTurnstileVerifierForTests(async ({ token }) => ({
    success: true,
    action: token,
    hostname: 'hnmo.au',
    challenge_ts: new Date().toISOString(),
  }));
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) === process.env.EMAIL_API_URL) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { text: string };
      const m = /\b(\d{6})\b/.exec(body.text);
      if (m) sentCodes.push(m[1]);
      return Response.json({ id: 'mail-hkdf' });
    }
    return new Response('blocked', { status: 599 });
  }) as typeof fetch;

  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    useTurnstileVerifierForTests(null);
    clearJwksCacheForTests();
    globalThis.fetch = realFetch;
  });

  // 1. Register directory entry + GET /api/directory + GET /j/<code> (both must succeed cleanly, never 502)
  const machine = '1111222233334444';
  const folder = 'abcdef0123456789';
  const reqToken = 'r'.repeat(32);
  const reqRes = await requestFn(new Request('https://hnmo.au/api/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine, name: 'HKDF Realm', players: 30, token: reqToken }),
  }), CTX);
  assert.equal(reqRes.status, 200);
  const { request: reqId } = (await reqRes.json()) as { request: string };

  const regRes = await directoryFn(new Request('https://hnmo.au/api/directory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      machine,
      request: reqId,
      token: reqToken,
      code: 'hkdf-realm',
      name: 'HKDF Realm',
      connectUrl: 'https://hkdf.example.com',
      region: 'SEA',
      seasons: ['s6'],
      onlinePlayers: 5,
      maxPlayers: 100,
      listed: true,
    }),
  }), CTX);
  assert.equal(regRes.status, 200);

  const listRes = await directoryFn(new Request('https://hnmo.au/api/directory'), CTX);
  assert.equal(listRes.status, 200);
  assert.equal(((await listRes.json()) as { servers: { code: string }[] }).servers[0]?.code, 'hkdf-realm');

  const joinRes = await directoryFn(new Request('https://hnmo.au/j/hkdf-realm'), CTX);
  assert.equal(joinRes.status, 302);
  assert.equal(joinRes.headers.get('location'), 'https://hkdf.example.com/');

  const previewRes = await directoryFn(new Request('https://hnmo.au/j/hkdf-realm?preview=1'), CTX);
  assert.equal(previewRes.status, 200);

  // 2. Native /api/auth/client/start + GET /auth/client succeeds cleanly
  const verifier = 'v'.repeat(48);
  const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
  const startClient = await authFn(new Request('https://hnmo.au/api/auth/client/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      clientState: 'client_state_hkdf_1234',
      redirectKind: 'loopback',
      loopbackPort: 54321,
      platform: 'desktop',
    }),
  }), CTX);
  assert.equal(startClient.status, 200);
  const { startUrl } = (await startClient.json()) as { startUrl: string };
  const clientHtml = await authFn(new Request(startUrl), CTX);
  assert.equal(clientHtml.status, 200);
  assert.match(await clientHtml.text(), /HKDF|HNMO/i);

  // 3. Account OTP auth (sealed PII, hashed lookup, signed session cookie) + link-server + POST /api/licence-trial
  const otpReq = await authFn(new Request('https://hnmo.au/api/auth/email/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au' },
    body: JSON.stringify({ email: 'hkdf.host@example.com', turnstileToken: 'auth_email' }),
  }), CTX);
  assert.equal(otpReq.status, 200);
  const { challengeId } = (await otpReq.json()) as { challengeId: string };

  const otpVerify = await authFn(new Request('https://hnmo.au/api/auth/email/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au' },
    body: JSON.stringify({ challengeId, email: 'hkdf.host@example.com', code: sentCodes[0] }),
  }), CTX);
  assert.equal(otpVerify.status, 200);
  const cookieHeader = otpVerify.headers.get('set-cookie')!.split(';')[0];

  const linkRes = await portalFn(new Request('https://hnmo.au/api/account/link-server', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', Cookie: cookieHeader },
    body: JSON.stringify({ machine, folder, request: reqId }),
  }), CTX);
  assert.equal(linkRes.status, 200);
  const { accountClaim } = (await linkRes.json()) as { accountClaim: string };

  const trialRes = await shopFn(new Request('https://hnmo.au/api/licence-trial', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au' },
    body: JSON.stringify({ machine, request: reqId, token: reqToken, folder, accountClaim }),
  }), CTX);
  assert.equal(trialRes.status, 200);
  const trialBody = (await trialRes.json()) as { status: string; licence: string };
  assert.equal(trialBody.status, 'issued');
  assert.ok(trialBody.licence.length > 20);
});

test('explicit ACCOUNT_* env overrides strictly win over HKDF and ipHash keeps base HUB_SALT || hnmo behavior', (t) => {
  const baseEnv: NodeJS.ProcessEnv = { LICENCE_KEY_SECRET: MASTER };
  const overrideEnv: NodeJS.ProcessEnv = {
    LICENCE_KEY_SECRET: MASTER,
    ACCOUNT_SESSION_SECRET: 's'.repeat(40),
    ACCOUNT_PII_SECRET: 'p'.repeat(40),
    ACCOUNT_HASH_SALT: 'h'.repeat(32),
  };

  assert.deepEqual(hubSecretStatuses(overrideEnv), {
    accountSession: 'env',
    accountPii: 'env',
    accountHash: 'env',
  });

  // 1. ACCOUNT_SESSION_SECRET wins and isolates cookie HMAC
  assert.deepEqual(sessionSecret(overrideEnv), Buffer.from('s'.repeat(40), 'utf8'));
  assert.notEqual(sessionSecret(overrideEnv).toString('hex'), sessionSecret(baseEnv).toString('hex'));
  const tokenWithOverride = signAccountValue({ sid: '1', aid: '2', exp: 9e15 }, overrideEnv);
  assert.ok(unsignAccountValue(tokenWithOverride, overrideEnv));
  assert.equal(unsignAccountValue(tokenWithOverride, baseEnv), null);

  // 2. ACCOUNT_PII_SECRET wins and keeps exact compatibility with legacy sha256(ACCOUNT_PII_SECRET) ciphertexts
  const legacyKey = createHash('sha256').update('p'.repeat(40), 'utf8').digest();
  assert.deepEqual(piiKey(overrideEnv), legacyKey);
  assert.notEqual(piiKey(overrideEnv).toString('hex'), piiKey(baseEnv).toString('hex'));
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', legacyKey, iv);
  const legacyData = Buffer.concat([cipher.update('sealed@example.com', 'utf8'), cipher.final()]);
  const legacySealed = { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: legacyData.toString('base64') };
  assert.equal(openAccountText(legacySealed, overrideEnv), 'sealed@example.com');
  assert.throws(() => openAccountText(legacySealed, baseEnv));

  // 3. ACCOUNT_HASH_SALT wins over HKDF
  assert.equal(hashSalt(overrideEnv), 'h'.repeat(32));
  assert.notEqual(hashSalt(overrideEnv), hashSalt(baseEnv));
  assert.notEqual(accountHash('email', 'a@b.com', overrideEnv), accountHash('email', 'a@b.com', baseEnv));
  assert.notEqual(accountIpHash('203.0.113.42', overrideEnv), accountIpHash('203.0.113.42', baseEnv));
  assert.notEqual(otpCodeHash('cid', '123456', overrideEnv), otpCodeHash('cid', '123456', baseEnv));

  // 4. Partial override + whitespace empty string falls back cleanly to derived
  const partialEnv: NodeJS.ProcessEnv = {
    LICENCE_KEY_SECRET: MASTER,
    ACCOUNT_HASH_SALT: 'h'.repeat(32),
    ACCOUNT_PII_SECRET: '   ',
  };
  assert.deepEqual(hubSecretStatuses(partialEnv), {
    accountSession: 'derived',
    accountPii: 'derived',
    accountHash: 'env',
  });
  assert.deepEqual(piiKey(partialEnv), piiKey(baseEnv));

  // 5. ipHash removes the weak hardcoded 'hnmo' fallback: derives via HKDF from LICENCE_KEY_SECRET when HUB_SALT is unset,
  // fails closed in production when both are missing, uses a process-random ephemeral salt in dev/test when both are missing,
  // and keeps exact HUB_SALT behavior when configured.
  const weakLegacy = createHash('sha256').update('hnmo203.0.113.42').digest('hex').slice(0, 16);
  withEnv(t, { LICENCE_KEY_SECRET: MASTER });
  const derivedSalt = Buffer.from(
    hkdfSync('sha256', Buffer.from(MASTER, 'utf8'), Buffer.alloc(0), Buffer.from('hnmo-hub-ip-hash-v1', 'utf8'), 32),
  ).toString('hex');
  assert.equal(resolveIpHashSalt(), derivedSalt);
  assert.equal(
    ipHash('203.0.113.42'),
    createHash('sha256').update(derivedSalt + '203.0.113.42').digest('hex').slice(0, 16),
  );
  assert.notEqual(ipHash('203.0.113.42'), weakLegacy);

  withEnv(t, { NODE_ENV: 'production', NETLIFY: undefined, CONTEXT: undefined });
  assert.throws(() => ipHash('203.0.113.42'));
  withEnv(t, { NODE_ENV: undefined, NETLIFY: 'true', CONTEXT: undefined });
  assert.throws(() => ipHash('203.0.113.42'));

  withEnv(t, { NODE_ENV: undefined, NETLIFY: undefined, CONTEXT: undefined });
  const ephA = ipHash('203.0.113.42');
  const ephB = ipHash('203.0.113.42');
  assert.match(ephA, /^[0-9a-f]{16}$/);
  assert.equal(ephA, ephB, 'ephemeral salt stays consistent within one process');
  assert.notEqual(ephA, weakLegacy, 'never falls back to hardcoded hnmo salt');
  process.env.HUB_SALT = 'custom-salt';
  assert.equal(
    ipHash('203.0.113.42'),
    createHash('sha256').update('custom-salt203.0.113.42').digest('hex').slice(0, 16),
  );
});

test('HKDF values are deterministic across repeated calls and separate cold-start Node processes', () => {
  const repoRoot = resolve(import.meta.dirname, '..');
  const script = [
    "import { hashSalt, piiKey, sessionSecret, accountIpHash } from './netlify/lib/accounts.mts';",
    'console.log(JSON.stringify({',
    "  session: sessionSecret().toString('hex'),",
    "  pii: piiKey().toString('hex'),",
    '  accountHash: hashSalt(),',
    "  accountIpHash: accountIpHash('198.51.100.7'),",
    '}));',
  ].join('\n');

  const childEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT,
    LICENCE_KEY_SECRET: MASTER,
  };
  const coldA = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: repoRoot, env: childEnv, encoding: 'utf8' }).trim();
  const coldB = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: repoRoot, env: childEnv, encoding: 'utf8' }).trim();
  assert.equal(coldA, coldB);

  const parsed = JSON.parse(coldA) as Record<string, string>;
  assert.equal(parsed.session, sessionSecret(childEnv).toString('hex'));
  assert.equal(parsed.pii, piiKey(childEnv).toString('hex'));
  assert.equal(parsed.accountHash, hashSalt(childEnv));
  assert.equal(parsed.accountIpHash, accountIpHash('198.51.100.7', childEnv));
});

test('fails closed when both env override and LICENCE_KEY_SECRET are missing or invalid, and preserves untrimmed trailing newlines with keys.mts', (t) => {
  for (const env of [{}, { LICENCE_KEY_SECRET: 'too-short-secret' }, { LICENCE_KEY_SECRET: 'x'.repeat(31) }] as NodeJS.ProcessEnv[]) {
    assert.deepEqual(hubSecretStatuses(env), {
      accountSession: 'missing',
      accountPii: 'missing',
      accountHash: 'missing',
    });
    assert.throws(() => sessionSecret(env));
    assert.throws(() => piiKey(env));
    assert.throws(() => hashSalt(env));
    assert.throws(() => accountIpHash('203.0.113.1', env));
    assert.throws(() => sealAccountText('user@example.com', env));
    assert.throws(() => signAccountValue({ a: 1 }, env));
  }

  // Malformed short non-empty override must fail closed even when LICENCE_KEY_SECRET is valid.
  assert.throws(() => sessionSecret({ LICENCE_KEY_SECRET: MASTER, ACCOUNT_SESSION_SECRET: 'short' }));
  assert.throws(() => piiKey({ LICENCE_KEY_SECRET: MASTER, ACCOUNT_PII_SECRET: 'short' }));
  assert.throws(() => hashSalt({ LICENCE_KEY_SECRET: MASTER, ACCOUNT_HASH_SALT: 'short' }));

  // Trailing newline in LICENCE_KEY_SECRET decrypts keys wrapped under that untrimmed secret and derives consistently.
  withEnv(t, { LICENCE_KEY_SECRET: `${MASTER}\n` });
  const sealedKey = makeLicenceKey();
  assert.ok(privatePem(sealedKey).includes('PRIVATE KEY'));
  assert.deepEqual(
    piiKey(),
    Buffer.from(hkdfSync('sha256', Buffer.from(`${MASTER}\n`, 'utf8'), Buffer.alloc(0), Buffer.from('hnmo-hub-pii-v1/account', 'utf8'), 32)),
  );
  process.env.LICENCE_KEY_SECRET = MASTER;
  assert.throws(() => privatePem(sealedKey));
});
