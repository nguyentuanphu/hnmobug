// Unified Hub Host-Link receipt proof + #666 review protocol tests:
// Shared Console/env `hub-link` key (`resolveHubLinkKey`, `/api/hub-link/key`), "one key, one purpose" refusal,
// fail-closed 503/404 when both env override and LICENCE_KEY_SECRET are missing, auto-gen fallback when LICENCE_KEY_SECRET
// is set, PKCE `nonce` validation & claim binding, GET /api/auth/client/poll `state` in pending+ready,
// `expiresAtUtc` (issuedAtUtc + 30d), monotonic rev across exchange -> link-server -> refresh -> unlink -> relink,
// #65 `disabled` / `machine-owned` / `DELETE /api/account/me` interplay, and `ADMIN_AUTH_SIGN_DOMAIN` cross-check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign, verify as edVerify } from 'node:crypto';
import { clearJwksCacheForTests } from '../netlify/lib/accounts.mts';
import {
  HOST_LINK_DOMAIN,
  HOST_LINK_KEY_PURPOSE,
  HOST_LINK_TTL_DAYS,
  disableHostAccount,
  readHostLink,
  readHostLinkStatus,
  signAdminHostLinkReceipt,
  verifyHostLinkReceiptProof,
} from '../netlify/lib/host-links.mts';
import { ensureLicenceKey, useStoreForTests } from '../netlify/lib/hub.mts';
import { resolveHubLinkKey } from '../netlify/lib/hub-keys.mts';
import { keyIdOf, makeLicenceKey, privatePem } from '../netlify/lib/keys.mts';
import { useTurnstileVerifierForTests } from '../netlify/lib/turnstile.mts';
import authFn from '../netlify/functions/account-auth.mts';
import portalFn from '../netlify/functions/account-portal.mts';
import adminAuthFn from '../netlify/functions/admin-auth.mts';
import hubLinkKeyFn from '../netlify/functions/hub-link-key.mts';
import latestFn from '../netlify/functions/latest.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';
// Owner, 20 Dec 2026: self-delete is off in production; these tests exercise the wipe path behind the switch.
process.env.HNMO_ACCOUNT_SELF_DELETE = '1';

const DOMAIN = HOST_LINK_DOMAIN;
const CTX = { ip: '203.0.113.66' };
const MACHINE_A = '1122334455667788';
const LEGACY_A = 'aabbccdd';
const FOLDER_A = '0123456789abcdef';

const makeEdPemPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { publicPem, privatePem: privateKeyPem, keyId: keyIdOf(publicPem) };
};

const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://hnmo.au${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', ...headers },
    body: JSON.stringify(body),
  });

const makeJwt = (
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  kid: string,
) => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = cryptoSign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'utf8'), privateKey);
  return `${h}.${p}.${sig.toString('base64url')}`;
};

function setupEnv(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  clearJwksCacheForTests();

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaJwk = { ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'rsa-hostlink-1', alg: 'RS256', use: 'sig' };
  const linkPair = makeEdPemPair();
  const adminPair = makeEdPemPair();
  const hvrPair = makeEdPemPair();
  const hvrRetiredPair = makeEdPemPair();
  const pkgPair = makeEdPemPair();

  const savedEnv = { ...process.env };
  const realFetch = globalThis.fetch;
  Object.assign(process.env, {
    SESSION_SECRET: 's'.repeat(40),
    LICENCE_KEY_SECRET: 'k'.repeat(40),
    CONSOLE_SLUG: 'a1b2c3d4e5f6a7b8',
    ACCOUNT_SESSION_SECRET: 'a'.repeat(40),
    ACCOUNT_PII_SECRET: 'p'.repeat(40),
    ACCOUNT_HASH_SALT: 'h'.repeat(32),
    GOOGLE_CLIENT_ID: 'client-id-hostlink.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'client-secret-hostlink',
    TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    TURNSTILE_SECRET_KEY: 'turnstile-secret-hostlink',
    EMAIL_SIGN_IN: 'on',
    EMAIL_API_KEY: 'email-key-hostlink',
    EMAIL_API_URL: 'https://email.example.test/send',
    HUB_LINK_SIGNING_PRIVATE_KEY_PEM: linkPair.privatePem,
    HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM: adminPair.privatePem,
    HUB_HVR_SIGNING_PRIVATE_KEY_PEM: hvrPair.privatePem,
    HUB_HVR_SIGNING_KEY_MAP: JSON.stringify({ [hvrRetiredPair.keyId]: hvrRetiredPair.publicPem }),
    HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM: pkgPair.privatePem,
  });

  let googleEmail = 'Host.Link+mu@gmail.com';
  let googleSub = 'google-sub-hostlink-1';
  let nextNonce = '';

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    if (u === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [rsaJwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    if (u === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String(init?.body ?? ''));
      const nowSec = Math.floor(Date.now() / 1000);
      const id_token = makeJwt({
        iss: 'https://accounts.google.com',
        aud: process.env.GOOGLE_CLIENT_ID,
        sub: googleSub,
        email: googleEmail,
        email_verified: true,
        name: 'Host Link',
        exp: nowSec + 600,
        nonce: nextNonce,
        codeVerifierSeen: form.get('code_verifier'),
      }, rsa.privateKey, 'rsa-hostlink-1');
      return Response.json({ id_token });
    }
    if (u === process.env.EMAIL_API_URL) {
      return Response.json({ id: 'mail-1' });
    }
    return new Response(`unexpected fetch: ${u}`, { status: 599 });
  }) as typeof fetch;

  useTurnstileVerifierForTests(async ({ token }) => ({
    success: token.startsWith('ok:'),
    action: token.split(':')[1] || 'auth_google',
    hostname: 'hnmo.au',
    challenge_ts: new Date().toISOString(),
  }));

  t.after(() => {
    useStoreForTests(null);
    useTurnstileVerifierForTests(null);
    globalThis.fetch = realFetch;
    clearJwksCacheForTests();
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
    Object.assign(process.env, savedEnv);
  });

  async function completeGooglePkce(
    opts: { verifier?: string; state?: string; nonce?: string; email?: string; sub?: string; port?: number; tag?: string } = {},
  ) {
    const verifier = opts.verifier ?? 'v'.repeat(48);
    const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
    const clientState = opts.state ?? `state_${Math.random().toString(36).slice(2, 12)}_123456`;
    googleEmail = opts.email ?? googleEmail;
    googleSub = opts.sub ?? googleSub;

    const started = await authFn(postJson('/api/auth/client/start', {
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      clientState,
      ...(opts.nonce !== undefined ? { nonce: opts.nonce } : {}),
      redirectKind: 'loopback',
      loopbackPort: opts.port ?? 54321,
      platform: 'desktop',
    }), CTX);
    assert.equal(started.status, 200);
    const { pollId, pollSecret, startUrl } = (await started.json()) as { pollId: string; pollSecret: string; startUrl: string };
    const startPageRes = await authFn(new Request(startUrl), CTX);
    assert.equal(startPageRes.status, 200);
    const startPageHtml = await startPageRes.text();

    // Pending poll exposes `state` cleanly so HNMO Bridge can verify state while waiting!
    const pendingPoll = await authFn(new Request(`https://hnmo.au/api/auth/client/poll?pollId=${pollId}`, {
      headers: { 'X-HNMO-Poll-Secret': pollSecret },
    }), CTX);
    assert.equal(pendingPoll.status, 200);
    assert.deepEqual(await pendingPoll.json(), { status: 'pending', state: clientState });

    const gStart = await authFn(postJson('/api/auth/google/start', {
      pollId,
      state: clientState,
      turnstileToken: `ok:auth_google:${opts.tag ?? Math.random()}`,
    }), CTX);
    assert.equal(gStart.status, 200);
    const gUrl = new URL(((await gStart.json()) as { url: string }).url);
    nextNonce = gUrl.searchParams.get('nonce')!;

    const cb = await authFn(new Request(`https://hnmo.au/api/auth/google/callback?code=g_ok&state=${gUrl.searchParams.get('state')}`), CTX);
    assert.equal(cb.status, 302);
    const loc = new URL(cb.headers.get('location')!);
    const authCode = loc.searchParams.get('authCode')!;

    // Reset cadence tracker for immediate ready poll check in test
    await store.delete(`limits/client-poll-5m/p-${pollId}`);
    const pollRes = await authFn(new Request(`https://hnmo.au/api/auth/client/poll?pollId=${pollId}`, {
      headers: { 'X-HNMO-Poll-Secret': pollSecret },
    }), CTX);
    assert.equal(pollRes.status, 200);
    const pollJson = (await pollRes.json()) as { status: string; authCode?: string; state?: string };
    assert.equal(pollJson.status, 'ready');
    assert.equal(pollJson.authCode, authCode);
    assert.equal(pollJson.state, clientState);
    return { pollId, pollSecret, clientState, authCode, verifier, startUrl, startPageHtml };
  }

  return {
    store,
    linkPair,
    adminPair,
    hvrPair,
    hvrRetiredPair,
    pkgPair,
    completeGooglePkce,
    setGoogleNonce: (nonce: string) => { nextNonce = nonce; },
    setGoogleIdentity: (email: string, sub: string) => { googleEmail = email; googleSub = sub; },
  };
}

test('GET /api/hub-link/key and PKCE /exchange sign hostLink with shared hub-link key, bind nonce & 30d expiresAtUtc, and omit when machine unset', async (t) => {
  const { store, linkPair, adminPair, hvrPair, completeGooglePkce } = setupEnv(t);
  const licKey = await ensureLicenceKey(store);

  // Public key endpoint returns no-store SPKI metadata (and supports \n-escaped env formatting).
  process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM = linkPair.privatePem.replace(/\n/g, '\\n');
  const keyRes = await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'));
  assert.equal(keyRes.status, 200);
  assert.equal(keyRes.headers.get('cache-control'), 'no-store');
  const pubMeta = (await keyRes.json()) as { publicPem: string; keyId: string; purpose: string; algorithm: string };
  assert.equal(pubMeta.publicPem, linkPair.publicPem);
  assert.equal(pubMeta.keyId, linkPair.keyId);
  assert.equal(pubMeta.purpose, HOST_LINK_KEY_PURPOSE);
  assert.equal(pubMeta.algorithm, 'Ed25519');
  assert.doesNotMatch(JSON.stringify(pubMeta), /PRIVATE KEY/);
  assert.equal((await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key', { method: 'POST' }))).status, 405);

  // Invalid nonce format on /start is refused 400
  const badStartNonce = await authFn(postJson('/api/auth/client/start', {
    codeChallenge: 'x'.repeat(48),
    codeChallengeMethod: 'S256',
    clientState: 'valid_state_123456',
    nonce: 'bad',
    redirectKind: 'loopback',
    loopbackPort: 54321,
  }), CTX);
  assert.equal(badStartNonce.status, 400);

  const expectedNonce = 'bridge-nonce-1234567890';
  const { pollId, authCode, verifier, startPageHtml } = await completeGooglePkce({
    port: 55001,
    nonce: expectedNonce,
    tag: 't1',
  });

  // /auth/client SSR explains free unlimited seasons account linking cleanly with zero "licence" wording.
  const visibleHtml = startPageHtml.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  assert.match(visibleHtml, /free unlimited seasons/i);
  assert.doesNotMatch(visibleHtml, /\b(Licences?|License|Giấy phép)\b/i);

  // Malformed machine or invalid nonce format fails 400 WITHOUT burning single-use authCode.
  const badMachineRes = await authFn(postJson('/api/auth/client/exchange', {
    pollId,
    authCode,
    code_verifier: verifier,
    machine: 'not-valid-hex!',
  }), CTX);
  assert.equal(badMachineRes.status, 400);
  const badNonceFmtRes = await authFn(postJson('/api/auth/client/exchange', {
    pollId,
    authCode,
    code_verifier: verifier,
    machine: MACHINE_A,
    nonce: 'bad!',
  }), CTX);
  assert.equal(badNonceFmtRes.status, 400);

  // Mismatched nonce against bound /start nonce fails 403 WITHOUT consuming authCode!
  const wrongNonceRes = await authFn(postJson('/api/auth/client/exchange', {
    pollId,
    authCode,
    code_verifier: verifier,
    machine: MACHINE_A,
    nonce: 'wrong-nonce-12345678',
  }), CTX);
  assert.equal(wrongNonceRes.status, 403);
  assert.equal(((await wrongNonceRes.json()) as { error: string }).error, 'invalid-nonce');

  // Valid exchange with machine, legacyMachine, folder, and matching nonce mints signed hostLink receipt!
  const exRes = await authFn(postJson('/api/auth/client/exchange', {
    pollId,
    authCode,
    code_verifier: verifier,
    machine: MACHINE_A.toUpperCase(),
    legacyMachine: LEGACY_A,
    folder: FOLDER_A,
    nonce: expectedNonce,
  }), CTX);
  assert.equal(exRes.status, 200);
  const body = (await exRes.json()) as {
    accountToken: string;
    account: { id: string; maskedEmail: string; authMethods: string[] };
    hostLink: { payload: string; signature: string; keyId: string };
  };
  assert.ok(body.accountToken);
  assert.ok(body.hostLink);

  assert.equal(body.hostLink.keyId, pubMeta.keyId);
  assert.notEqual(body.hostLink.keyId, keyIdOf(licKey.publicPem), 'never uses keys/licence');
  assert.notEqual(body.hostLink.keyId, adminPair.keyId, 'never uses admin-auth key');
  assert.notEqual(body.hostLink.keyId, hvrPair.keyId, 'never uses HVR key');

  const payloadBytes = Buffer.from(body.hostLink.payload, 'base64');
  const sigBytes = Buffer.from(body.hostLink.signature, 'base64');
  assert.equal(
    edVerify(null, Buffer.concat([Buffer.from(DOMAIN, 'utf8'), payloadBytes]), pubMeta.publicPem, sigBytes),
    true,
  );
  for (const wrongPem of [licKey.publicPem, adminPair.publicPem, hvrPair.publicPem]) {
    assert.equal(edVerify(null, Buffer.concat([Buffer.from(DOMAIN, 'utf8'), payloadBytes]), wrongPem, sigBytes), false);
  }
  assert.equal(edVerify(null, payloadBytes, pubMeta.publicPem, sigBytes), false);
  assert.equal(
    edVerify(null, Buffer.concat([Buffer.from('HNMO-MANIFEST-V1\n', 'utf8'), payloadBytes]), pubMeta.publicPem, sigBytes),
    false,
  );
  const tampered = Buffer.from(body.hostLink.payload.replace(/A/g, 'B'), 'base64');
  if (!tampered.equals(payloadBytes)) {
    assert.equal(
      edVerify(null, Buffer.concat([Buffer.from(DOMAIN, 'utf8'), tampered]), pubMeta.publicPem, sigBytes),
      false,
    );
  }

  const claims = JSON.parse(payloadBytes.toString('utf8')) as Record<string, unknown>;
  assert.equal(claims.v, 1);
  assert.equal(claims.iss, 'hnmo-hub');
  assert.equal(claims.authMethod, 'account');
  assert.equal(claims.purpose, 'account');
  assert.equal(claims.accountId, body.account.id);
  assert.equal(claims.maskedEmail, body.account.maskedEmail);
  assert.deepEqual(claims.authMethods, ['google']);
  assert.equal(claims.machine, MACHINE_A);
  assert.equal(claims.legacyMachine, LEGACY_A);
  assert.equal(claims.folder, FOLDER_A);
  assert.equal(claims.rev, 1);
  assert.equal(claims.nonce, expectedNonce);
  assert.equal(claims.unlimitedSeasons, true);
  const issuedMs = Date.parse(String(claims.issuedAtUtc));
  const expiresMs = Date.parse(String(claims.expiresAtUtc));
  assert.ok(!Number.isNaN(issuedMs));
  assert.equal(expiresMs - issuedMs, HOST_LINK_TTL_DAYS * 86_400_000);

  // Backward compatibility: /exchange WITHOUT machine or nonce omits hostLink and nonce cleanly, and replaying authCode is rejected!
  const f2 = await completeGooglePkce({ port: 55002, tag: 't2' });
  const compatRes = await authFn(postJson('/api/auth/client/exchange', {
    pollId: f2.pollId,
    authCode: f2.authCode,
    code_verifier: f2.verifier,
  }), CTX);
  assert.equal(compatRes.status, 200);
  const compatBody = (await compatRes.json()) as Record<string, unknown>;
  assert.equal('hostLink' in compatBody, false);
  const replayRes = await authFn(postJson('/api/auth/client/exchange', {
    pollId: f2.pollId,
    authCode: f2.authCode,
    code_verifier: f2.verifier,
  }), CTX);
  assert.equal(replayRes.status, 403);
  assert.deepEqual(await replayRes.json(), { error: 'invalid-auth-code' });
});

test('"one key, one purpose": shared resolveHubLinkKey supports Blob auto-gen, rejects key collisions, and fails closed when unconfigured', async (t) => {
  const { store, linkPair, adminPair, hvrPair, hvrRetiredPair, pkgPair, completeGooglePkce } = setupEnv(t);
  const licKey = await ensureLicenceKey(store);
  const relKey = makeLicenceKey();
  await store.setJSON('keys/release', relKey);

  // Stage PKCE auth codes first while LICENCE_KEY_SECRET is set.
  const flow = await completeGooglePkce({ port: 55020, tag: 'missing1' });
  const flowCompat = await completeGooglePkce({ port: 55021, tag: 'missing2' });

  // When HUB_LINK_SIGNING_PRIVATE_KEY_PEM is unset and LICENCE_KEY_SECRET IS set -> auto-generates keys/hub-link in Blobs.
  delete process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM;
  const blobKey = await resolveHubLinkKey(store);
  assert.ok(blobKey && blobKey.source === 'blob');
  assert.notEqual(blobKey.keyId, linkPair.keyId);

  // Now simulate completely unconfigured state (remove Blob key AND LICENCE_KEY_SECRET) -> fail closed 404/503!
  await store.delete('keys/hub-link');
  const savedMaster = process.env.LICENCE_KEY_SECRET;
  delete process.env.LICENCE_KEY_SECRET;
  assert.equal(await resolveHubLinkKey(store), null);

  const missingKeyRes = await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'));
  assert.equal(missingKeyRes.status, 404);
  assert.equal(missingKeyRes.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await missingKeyRes.json(), { error: 'none' });

  // Restore LICENCE_KEY_SECRET ONLY long enough for unrelated account endpoints & /api/latest, keeping missing via invalid env or without keys/hub-link test below
  process.env.LICENCE_KEY_SECRET = savedMaster;
  assert.equal((await latestFn(new Request('https://hnmo.au/api/latest'))).status, 404);
  const compatOk = await authFn(postJson('/api/auth/client/exchange', {
    pollId: flowCompat.pollId,
    authCode: flowCompat.authCode,
    code_verifier: flowCompat.verifier,
  }), CTX);
  assert.equal(compatOk.status, 200);
  const compatAccountToken = ((await compatOk.json()) as { accountToken: string }).accountToken;

  // With BOTH env and LICENCE_KEY_SECRET missing (fails closed): exchange WITH machine fails 503 WITHOUT burning authCode or mutating Blobs!
  delete process.env.LICENCE_KEY_SECRET;
  await store.delete('keys/hub-link');
  const missingEx = await authFn(postJson('/api/auth/client/exchange', {
    pollId: flow.pollId,
    authCode: flow.authCode,
    code_verifier: flow.verifier,
    machine: MACHINE_A,
  }), CTX);
  assert.equal(missingEx.status, 503);
  assert.deepEqual(await missingEx.json(), { error: 'host-link-unavailable' });
  assert.equal(await readHostLink(store, MACHINE_A), null);

  const refreshMissing = await portalFn(new Request('https://hnmo.au/api/account/host-link/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${compatAccountToken}`, 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A }),
  }), CTX);
  assert.equal(refreshMissing.status, 503);

  const linkPortalRes = await portalFn(new Request('https://hnmo.au/api/account/link-server', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${compatAccountToken}`, 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A, folder: FOLDER_A }),
  }), CTX);
  assert.equal(linkPortalRes.status, 200);
  const linkPortalJson = (await linkPortalRes.json()) as Record<string, unknown>;
  assert.ok(linkPortalJson.accountClaim);
  assert.equal('hostLink' in linkPortalJson, false);

  const linkReqMissing = await portalFn(new Request('https://hnmo.au/api/account/link-server', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${compatAccountToken}`, 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A, folder: FOLDER_A, requireHostLink: true }),
  }), CTX);
  assert.equal(linkReqMissing.status, 503);

  process.env.LICENCE_KEY_SECRET = savedMaster;
  // Reuse against EVERY existing Hub key MUST fail closed (even when LICENCE_KEY_SECRET is set, explicit colliding env override never falls back)!
  const collisions: Array<[string, string]> = [
    ['keys/licence', privatePem(licKey)],
    ['keys/release', privatePem(relKey)],
    ['HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM', adminPair.privatePem],
    ['HUB_HVR_SIGNING_PRIVATE_KEY_PEM', hvrPair.privatePem],
    ['HUB_HVR_SIGNING_KEY_MAP', hvrRetiredPair.privatePem],
    ['HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM', pkgPair.privatePem],
  ];
  for (const [label, reusedPem] of collisions) {
    process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM = reusedPem;
    assert.equal(await resolveHubLinkKey(store), null, `must reject reuse with ${label}`);
    assert.equal((await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'))).status, 404, `key endpoint 404 on ${label}`);
    const reusedEx = await authFn(postJson('/api/auth/client/exchange', {
      pollId: flow.pollId,
      authCode: flow.authCode,
      code_verifier: flow.verifier,
      machine: MACHINE_A,
    }), CTX);
    assert.equal(reusedEx.status, 503, `exchange 503 on ${label}`);
  }

  // Mismatched HUB_LINK_SIGNING_PUBLIC_KEY_PEM also fails closed.
  process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM = linkPair.privatePem;
  process.env.HUB_LINK_SIGNING_PUBLIC_KEY_PEM = adminPair.publicPem;
  assert.equal(await resolveHubLinkKey(store), null);
  delete process.env.HUB_LINK_SIGNING_PUBLIC_KEY_PEM;

  // Restoring the dedicated key allows the still-unconsumed authCode from earlier to exchange cleanly!
  const recovered = await authFn(postJson('/api/auth/client/exchange', {
    pollId: flow.pollId,
    authCode: flow.authCode,
    code_verifier: flow.verifier,
    machine: MACHINE_A,
    folder: FOLDER_A,
  }), CTX);
  assert.equal(recovered.status, 200);
  const recJson = (await recovered.json()) as { hostLink: { keyId: string } };
  assert.equal(recJson.hostLink.keyId, linkPair.keyId);
});

test('monotonic rev increments on link-server, refresh & unlink; honors disabled/machine-owned guards and DELETE /api/account/me wipes links + IPs', async (t) => {
  const { store, completeGooglePkce } = setupEnv(t);
  const lic = await completeGooglePkce({ port: 55010, tag: 'm1' });
  const ex1 = (await (await authFn(postJson('/api/auth/client/exchange', {
    pollId: lic.pollId,
    authCode: lic.authCode,
    code_verifier: lic.verifier,
    machine: MACHINE_A,
    folder: FOLDER_A,
  }), CTX)).json()) as { accountToken: string; account: { id: string }; hostLink: { payload: string; signature: string; keyId: string } };
  const c1 = JSON.parse(Buffer.from(ex1.hostLink.payload, 'base64').toString('utf8')) as { rev: number };
  assert.equal(c1.rev, 1);

  // /api/account/link-server returns BOTH accountClaim and signed hostLink with monotonic rev=2.
  const reqId = ((await (await requestFn(postJson('/api/request', {
    machine: MACHINE_A, name: 'HostLinkSrv', players: 30, token: 'z'.repeat(32),
  }), CTX)).json()) as { request: string }).request;

  const linkRes = await portalFn(new Request('https://hnmo.au/api/account/link-server', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ex1.accountToken}`, 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A, legacyMachine: LEGACY_A, folder: FOLDER_A, request: reqId }),
  }), CTX);
  assert.equal(linkRes.status, 200);
  const linkJson = (await linkRes.json()) as {
    ok: boolean;
    accountClaim: string;
    hostLink: { payload: string; signature: string; keyId: string };
  };
  assert.equal(linkJson.ok, true);
  assert.ok(linkJson.accountClaim);
  const c2 = JSON.parse(Buffer.from(linkJson.hostLink.payload, 'base64').toString('utf8')) as {
    rev: number; legacyMachine: string | null; issuedAtUtc: string; expiresAtUtc: string;
  };
  assert.equal(c2.rev, 2);
  assert.equal(c2.legacyMachine, LEGACY_A);
  assert.equal(Date.parse(c2.expiresAtUtc) - Date.parse(c2.issuedAtUtc), HOST_LINK_TTL_DAYS * 86_400_000);

  // Refresh while actively linked bumps rev=3 cleanly and carries expiresAtUtc + optional nonce.
  const refreshOk = await portalFn(new Request('https://hnmo.au/api/account/host-link/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ex1.accountToken}`, 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A, nonce: 'refresh-nonce-1234' }),
  }), CTX);
  assert.equal(refreshOk.status, 200);
  const refreshJson = (await refreshOk.json()) as { hostLink: { payload: string } };
  const c3 = JSON.parse(Buffer.from(refreshJson.hostLink.payload, 'base64').toString('utf8')) as {
    rev: number; nonce?: string; issuedAtUtc: string; expiresAtUtc: string;
  };
  assert.equal(c3.rev, 3);
  assert.equal(c3.nonce, 'refresh-nonce-1234');
  assert.equal(Date.parse(c3.expiresAtUtc) - Date.parse(c3.issuedAtUtc), HOST_LINK_TTL_DAYS * 86_400_000);

  // Another account cannot unlink Machine A -> 403 forbidden, AND cannot link it via /exchange or requireHostLink=true -> 403 machine-owned!
  const otherFlow = await completeGooglePkce({
    email: 'other.host@example.com',
    sub: 'google-sub-other',
    port: 55011,
    tag: 'm2',
  });
  const exOther = (await (await authFn(postJson('/api/auth/client/exchange', {
    pollId: otherFlow.pollId,
    authCode: otherFlow.authCode,
    code_verifier: otherFlow.verifier,
  }), CTX)).json()) as { accountToken: string };
  const forbiddenUnlink = await portalFn(new Request('https://hnmo.au/api/account/unlink-server', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${exOther.accountToken}`, 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A }),
  }), CTX);
  assert.equal(forbiddenUnlink.status, 403);
  assert.equal((await readHostLink(store, MACHINE_A))?.accountId, ex1.account.id);

  const hijackLinkServer = await portalFn(new Request('https://hnmo.au/api/account/link-server', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${exOther.accountToken}`, 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A, folder: FOLDER_A, requireHostLink: true }),
  }), CTX);
  assert.equal(hijackLinkServer.status, 403);
  assert.equal(((await hijackLinkServer.json()) as { error: string }).error, 'machine-owned');

  // Unauthenticated unlink -> 401; cookie without Origin -> 403 CSRF.
  assert.equal((await portalFn(postJson('/api/account/unlink-server', { machine: MACHINE_A }), CTX)).status, 401);
  assert.equal((await portalFn(new Request('https://hnmo.au/api/account/unlink-server', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer bad.token', 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A }),
  }), CTX)).status, 401);
  assert.equal((await portalFn(new Request('https://hnmo.au/api/account/unlink-server', {
    method: 'POST',
    headers: { Cookie: 'hnmo_account=abc' },
    body: JSON.stringify({ machine: MACHINE_A }),
  }), CTX)).status, 403);

  // Owner unlinks via Bearer accountToken + X-HNMO-Account: 1 -> unlinked=true, rev bumped to 4, active binding removed!
  const unlinkRes = await portalFn(new Request('https://hnmo.au/api/account/unlink-server', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ex1.accountToken}`, 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A }),
  }), CTX);
  assert.equal(unlinkRes.status, 200);
  assert.deepEqual(await unlinkRes.json(), { ok: true, unlinked: true, rev: 4 });
  const recAfterUnlink = await readHostLink(store, MACHINE_A);
  assert.equal(recAfterUnlink?.accountId, null);
  assert.equal(recAfterUnlink?.active, false);
  assert.equal((await readHostLinkStatus(store, MACHINE_A)).reason, 'unlinked');

  // admin-auth/link-check with stale receipt sees revoked=true, active=false, reason='unlinked'
  const linkCheckAfterUnlink = await adminAuthFn(postJson('/api/admin-auth/link-check', {
    machine: MACHINE_A,
    receipt: ex1.hostLink,
  }), CTX);
  assert.equal(linkCheckAfterUnlink.status, 200);
  assert.deepEqual(await linkCheckAfterUnlink.json(), {
    active: false,
    revoked: true,
    rev: 4,
    purpose: 'admin',
    reason: 'unlinked',
  });

  // Next online status check & refresh after unlink reflect invalidated link (linked: false / 409 not-linked, rev: 4).
  const statusAfter = await portalFn(new Request(`https://hnmo.au/api/account/host-link?machine=${MACHINE_A}`, {
    headers: { Authorization: `Bearer ${ex1.accountToken}` },
  }), CTX);
  assert.equal(statusAfter.status, 200);
  assert.deepEqual(await statusAfter.json(), { linked: false, machine: MACHINE_A, rev: 4 });

  const refreshAfter = await portalFn(new Request('https://hnmo.au/api/account/host-link/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ex1.accountToken}`, 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A }),
  }), CTX);
  assert.equal(refreshAfter.status, 409);
  assert.deepEqual(await refreshAfter.json(), { error: 'not-linked', linked: false, rev: 4 });

  // Re-linking afterward increments rev monotonically (4 -> 5, never resets!).
  const fRelink = await completeGooglePkce({ email: 'Host.Link+mu@gmail.com', sub: 'google-sub-hostlink-1', port: 55012, tag: 'm3' });
  const exRelink = (await (await authFn(postJson('/api/auth/client/exchange', {
    pollId: fRelink.pollId,
    authCode: fRelink.authCode,
    code_verifier: fRelink.verifier,
    machine: MACHINE_A,
    folder: FOLDER_A,
  }), CTX)).json()) as { accountToken: string; hostLink: { payload: string } };
  const c5 = JSON.parse(Buffer.from(exRelink.hostLink.payload, 'base64').toString('utf8')) as { rev: number };
  assert.equal(c5.rev, 5);

  // Disabled account (#65 Console action) invalidates bearer auth and blocks host-link status / exchange!
  await disableHostAccount(store, ex1.account.id, 'dev-console-1');
  assert.equal((await readHostLinkStatus(store, MACHINE_A)).reason, 'account-disabled');
  const disRefresh = await portalFn(new Request('https://hnmo.au/api/account/host-link/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${exRelink.accountToken}`, 'X-HNMO-Account': '1' },
    body: JSON.stringify({ machine: MACHINE_A }),
  }), CTX);
  assert.equal(disRefresh.status, 401);

  // Self-service DELETE /api/account/me (using cookie + Origin CSRF) wipes host-links/, account-host-links/, and host IPs via wipeAccountHostIps!
  const delFlow = await completeGooglePkce({ email: 'del.host@example.com', sub: 'google-sub-del', port: 55013, tag: 'm4' });
  const MACHINE_B = '9988776655443322';
  const exDel = (await (await authFn(postJson('/api/auth/client/exchange', {
    pollId: delFlow.pollId,
    authCode: delFlow.authCode,
    code_verifier: delFlow.verifier,
    machine: MACHINE_B,
    folder: FOLDER_A,
  }), CTX)).json()) as { accountToken: string; account: { id: string } };
  await store.setJSON(`setups/${MACHINE_B}`, {
    machine: MACHINE_B,
    legacyMachine: null,
    accountId: exDel.account.id,
    at: new Date().toISOString(),
    firstAt: new Date().toISOString(),
    times: 1,
    version: '1.0.8',
    licensee: null,
    ip: '198.51.100.80',
    country: 'AU',
    system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, freeDiskGb: 40, dotnet: '10.0' },
    game: { name: 'DelSrv', servers: [0], seasons: ['s6'], publicAddress: '', language: 'en' },
    host: { name: 'H', contact: 'C' },
  });
  // Sign in via /api/auth/email or directly mint session cookie via accountId? Wait: DELETE /api/account/me works with Bearer OR recent Cookie+Origin!
  // Let's also seed a recent web session cookie cleanly to test Cookie+CSRF DELETE /api/account/me!
  const { ACCOUNT_COOKIE, createSession } = await import('../netlify/lib/accounts.mts');
  const webSess = await createSession(store, exDel.account.id, 'web', '198.51.100.80');
  const delAcctRes = await portalFn(postJson('/api/account/me', { confirm: 'DELETE' }, {
    Cookie: `${ACCOUNT_COOKIE}=${webSess.cookieValue}`,
  }), CTX);
  // Wait: postJson sends method POST; /api/account/me expects DELETE!
  assert.equal(delAcctRes.status, 404);
  const delAcctReal = await portalFn(new Request('https://hnmo.au/api/account/me', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', Cookie: `${ACCOUNT_COOKIE}=${webSess.cookieValue}` },
    body: JSON.stringify({ confirm: 'DELETE' }),
  }), CTX);
  assert.equal(delAcctReal.status, 200);
  assert.equal(await readHostLink(store, MACHINE_B), null);
  assert.equal((await readHostLinkStatus(store, MACHINE_B)).exists, false);
  assert.equal(((await store.get(`setups/${MACHINE_B}`, { type: 'json' })) as { ip: string }).ip, '');
});

test('security guards: CSRF rejects empty Bearer + cookie, receipt proof rejects expired/wrong-machine, and failed exchange never burns authCode', async (t) => {
  const { store, completeGooglePkce } = setupEnv(t);
  const signingKey = await resolveHubLinkKey(store);
  assert.ok(signingKey);

  // 1. Seed account owner linking MACHINE_A via PKCE exchange
  const ownerFlow = await completeGooglePkce({ email: 'sec.owner@example.com', sub: 'google-sub-sec-1', port: 55101, tag: 'sec1' });
  const exOwnerRes = await authFn(postJson('/api/auth/client/exchange', {
    pollId: ownerFlow.pollId,
    authCode: ownerFlow.authCode,
    code_verifier: ownerFlow.verifier,
    machine: MACHINE_A,
    folder: FOLDER_A,
  }), CTX);
  assert.equal(exOwnerRes.status, 200);
  const exOwner = (await exOwnerRes.json()) as {
    accountToken: string;
    account: { id: string };
    hostLink: { payload: string; signature: string; keyId: string };
  };

  // Seed web session cookie for owner to prove CSRF & empty-Bearer regressions cannot fall back to cookie!
  const { ACCOUNT_COOKIE, createSession } = await import('../netlify/lib/accounts.mts');
  const webSess = await createSession(store, exOwner.account.id, 'web', '198.51.100.81');
  const cookieHeader = `${ACCOUNT_COOKIE}=${webSess.cookieValue}`;

  for (const endpoint of ['/api/account/link-server', '/api/account/host-link/refresh', '/api/account/unlink-server']) {
    const body = JSON.stringify({ machine: MACHINE_A, folder: FOLDER_A });

    // Bearer without X-HNMO-Account: 1 (and no Origin) -> 403 csrf
    const missingHeaderRes = await portalFn(new Request(`https://hnmo.au${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${exOwner.accountToken}` },
      body,
    }), CTX);
    assert.equal(missingHeaderRes.status, 403, `${endpoint} requires X-HNMO-Account: 1 or same-origin`);

    // Empty "Bearer " + session cookie without X-HNMO-Account: 1 -> 403 csrf (never bypasses CSRF!)
    const emptyBearerNoHeader = await portalFn(new Request(`https://hnmo.au${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ', Cookie: cookieHeader },
      body,
    }), CTX);
    assert.equal(emptyBearerNoHeader.status, 403, `${endpoint} rejects empty Bearer + cookie without X-HNMO-Account`);

    // Empty "Bearer " + session cookie + X-HNMO-Account: 1 (without Origin) -> 403 csrf (empty bearer never skips CSRF!)
    const emptyBearerWithHeader = await portalFn(new Request(`https://hnmo.au${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ',
        Cookie: cookieHeader,
        'X-HNMO-Account': '1',
      },
      body,
    }), CTX);
    assert.equal(emptyBearerWithHeader.status, 403, `${endpoint} rejects empty Bearer even with X-HNMO-Account`);

    // Empty "Bearer " + session cookie + same-origin Origin -> 401 sign-in-required (readAuthenticatedAccount never falls back to cookie!)
    const emptyBearerSameOrigin = await portalFn(new Request(`https://hnmo.au${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://hnmo.au',
        Authorization: 'Bearer ',
        Cookie: cookieHeader,
      },
      body,
    }), CTX);
    assert.equal(emptyBearerSameOrigin.status, 401, `${endpoint} never falls back to cookie when Bearer header is present`);
  }

  // 2. Expired / invalid / wrong-machine receipt proofs must fail verification and return 401 from /api/admin-auth/link-check!
  const wrongMachine = '2233445566778899';
  assert.equal((await verifyHostLinkReceiptProof(store, wrongMachine, exOwner.hostLink)).valid, false);
  const wrongMachRes = await adminAuthFn(postJson('/api/admin-auth/link-check', {
    machine: wrongMachine,
    receipt: exOwner.hostLink,
  }), CTX);
  assert.equal(wrongMachRes.status, 401);
  assert.deepEqual(await wrongMachRes.json(), { error: 'proof-required' });

  const pastReceipt = signAdminHostLinkReceipt(signingKey, {
    v: 1,
    iss: 'hnmo-hub',
    authMethod: 'account',
    purpose: 'account',
    accountId: exOwner.account.id,
    maskedEmail: 's***@example.com',
    authMethods: ['google'],
    machine: MACHINE_A,
    legacyMachine: null,
    folder: FOLDER_A,
    rev: 1,
    issuedAtUtc: new Date(Date.now() - 40 * 86_400_000).toISOString(),
    expiresAtUtc: new Date(Date.now() - 1_000).toISOString(),
    unlimitedSeasons: true,
  });
  assert.equal((await verifyHostLinkReceiptProof(store, MACHINE_A, pastReceipt)).valid, false);
  const expiredRes = await adminAuthFn(postJson('/api/admin-auth/link-check', {
    machine: MACHINE_A,
    receipt: pastReceipt,
  }), CTX);
  assert.equal(expiredRes.status, 401);

  // Also test malformed / missing expiresAtUtc receipts fail strictly.
  const badExpiryBytes = Buffer.from(JSON.stringify({
    v: 1,
    iss: 'hnmo-hub',
    authMethod: 'account',
    purpose: 'account',
    accountId: exOwner.account.id,
    maskedEmail: 's***@example.com',
    authMethods: ['google'],
    machine: MACHINE_A,
    legacyMachine: null,
    folder: FOLDER_A,
    rev: 1,
    issuedAtUtc: new Date().toISOString(),
    expiresAtUtc: 'not-a-timestamp',
    unlimitedSeasons: true,
  }), 'utf8');
  const badExpiryReceipt = {
    payload: badExpiryBytes.toString('base64'),
    signature: cryptoSign(null, Buffer.concat([Buffer.from(DOMAIN, 'utf8'), badExpiryBytes]), signingKey.privateKey).toString('base64'),
    keyId: signingKey.keyId,
  };
  assert.equal((await verifyHostLinkReceiptProof(store, MACHINE_A, badExpiryReceipt)).valid, false);
  assert.equal((await adminAuthFn(postJson('/api/admin-auth/link-check', { machine: MACHINE_A, receipt: badExpiryReceipt }), CTX)).status, 401);

  const missingExpiryBytes = Buffer.from(JSON.stringify({
    v: 1,
    iss: 'hnmo-hub',
    machine: MACHINE_A,
    rev: 1,
    accountId: exOwner.account.id,
  }), 'utf8');
  const missingExpiryReceipt = {
    payload: missingExpiryBytes.toString('base64'),
    signature: cryptoSign(null, Buffer.concat([Buffer.from(DOMAIN, 'utf8'), missingExpiryBytes]), signingKey.privateKey).toString('base64'),
    keyId: signingKey.keyId,
  };
  assert.equal((await verifyHostLinkReceiptProof(store, MACHINE_A, missingExpiryReceipt)).valid, false);

  // 3. machine-owned and account-disabled rejections must NOT burn the authCode on /api/auth/client/exchange!
  const otherFlow = await completeGooglePkce({ email: 'sec.other@example.com', sub: 'google-sub-sec-2', port: 55102, tag: 'sec2' });
  const ownedReject = await authFn(postJson('/api/auth/client/exchange', {
    pollId: otherFlow.pollId,
    authCode: otherFlow.authCode,
    code_verifier: otherFlow.verifier,
    machine: MACHINE_A,
    folder: FOLDER_A,
  }), CTX);
  assert.equal(ownedReject.status, 403);
  const ownedRejectJson = (await ownedReject.json()) as { error: string; maskedEmail?: string; signInMethods?: string[] };
  assert.equal(ownedRejectJson.error, 'machine-owned');
  assert.match(ownedRejectJson.maskedEmail ?? '', /^[^@]+\*\*\*@example\.com$/);
  assert.deepEqual(ownedRejectJson.signInMethods, ['google']);
  const clientRecAfterOwned = (await store.get(`client-auth/${otherFlow.pollId}`, { type: 'json' })) as { status: string; authCodeHash?: string };
  assert.equal(clientRecAfterOwned.status, 'ready', 'machine-owned must NOT consume authCode');
  assert.ok(clientRecAfterOwned.authCodeHash);

  // Because authCode was NOT burned, the user can immediately exchange the same authCode (e.g. without machine or for their own machine) and it succeeds once, then replays 403!
  const retrySameCode = await authFn(postJson('/api/auth/client/exchange', {
    pollId: otherFlow.pollId,
    authCode: otherFlow.authCode,
    code_verifier: otherFlow.verifier,
    machine: wrongMachine,
    folder: FOLDER_A,
  }), CTX);
  assert.equal(retrySameCode.status, 200);
  const replayAfterSuccess = await authFn(postJson('/api/auth/client/exchange', {
    pollId: otherFlow.pollId,
    authCode: otherFlow.authCode,
    code_verifier: otherFlow.verifier,
    machine: wrongMachine,
  }), CTX);
  assert.equal(replayAfterSuccess.status, 403);
  assert.deepEqual(await replayAfterSuccess.json(), { error: 'invalid-auth-code' });

  // Disabled account rejection also must NOT consume authCode.
  const disFlow = await completeGooglePkce({ email: 'sec.disabled@example.com', sub: 'google-sub-sec-3', port: 55103, tag: 'sec3' });
  const disPollRec = (await store.get(`client-auth/${disFlow.pollId}`, { type: 'json' })) as { accountId: string };
  await disableHostAccount(store, disPollRec.accountId, 'dev-sec-1');
  const disReject = await authFn(postJson('/api/auth/client/exchange', {
    pollId: disFlow.pollId,
    authCode: disFlow.authCode,
    code_verifier: disFlow.verifier,
    machine: '3344556677889900',
  }), CTX);
  assert.equal(disReject.status, 403);
  assert.deepEqual(await disReject.json(), { error: 'account-disabled' });
  const clientRecAfterDis = (await store.get(`client-auth/${disFlow.pollId}`, { type: 'json' })) as { status: string; authCodeHash?: string };
  assert.equal(clientRecAfterDis.status, 'ready', 'account-disabled must NOT consume authCode');
});

test('concurrent Promise.all double-exchange race: single-use CAS allows exactly one exchange across client & admin-auth', async (t) => {
  const { store, completeGooglePkce, setGoogleNonce, setGoogleIdentity } = setupEnv(t);

  // 1. Concurrent /api/auth/client/exchange with pollId + machine + nonce: exactly one 200 and one 403 invalid-auth-code.
  const flow1 = await completeGooglePkce({
    email: 'race1@example.com',
    sub: 'google-sub-race-1',
    port: 55201,
    nonce: 'race-nonce-123456',
    tag: 'race1',
  });
  const reqBody1 = {
    pollId: flow1.pollId,
    authCode: flow1.authCode,
    code_verifier: flow1.verifier,
    machine: MACHINE_A,
    folder: FOLDER_A,
    nonce: 'race-nonce-123456',
  };
  const [res1A, res1B] = await Promise.all([
    authFn(postJson('/api/auth/client/exchange', reqBody1), CTX),
    authFn(postJson('/api/auth/client/exchange', reqBody1), CTX),
  ]);
  const pair1 = [res1A, res1B].sort((a, b) => a.status - b.status);
  assert.deepEqual(pair1.map((r) => r.status), [200, 403], 'only one concurrent PKCE exchange may succeed');

  const win1 = (await pair1[0].json()) as {
    accountToken: string;
    account: { id: string };
    hostLink: { payload: string; signature: string; keyId: string };
  };
  assert.ok(win1.accountToken);
  assert.ok(win1.hostLink);
  const win1Claims = JSON.parse(Buffer.from(win1.hostLink.payload, 'base64').toString('utf8')) as { rev: number; nonce?: string };
  assert.equal(win1Claims.rev, 1);
  assert.equal(win1Claims.nonce, 'race-nonce-123456');
  assert.deepEqual(await pair1[1].json(), { error: 'invalid-auth-code' });

  const link1 = await readHostLink(store, MACHINE_A);
  assert.equal(link1?.active, true);
  assert.equal(link1?.rev, 1, 'host-links rev must increment exactly once under concurrent exchange');
  const consumedRec1 = (await store.get(`client-auth/${flow1.pollId}`, { type: 'json' })) as {
    status: string; authCodeHash?: string; authCodePending?: string;
  };
  assert.equal(consumedRec1.status, 'consumed');
  assert.equal(consumedRec1.authCodeHash, undefined);
  assert.equal(consumedRec1.authCodePending, undefined);
  assert.equal((await store.list({ prefix: 'account-sessions/' })).blobs.length, 1);

  const replay1 = await authFn(postJson('/api/auth/client/exchange', reqBody1), CTX);
  assert.equal(replay1.status, 403);
  assert.deepEqual(await replay1.json(), { error: 'invalid-auth-code' });

  // 2. Concurrent /api/auth/client/exchange WITHOUT pollId (authCodeHash scan path): still strictly single-use.
  const MACHINE_RACE_B = '445566778899aabb';
  const flow2 = await completeGooglePkce({
    email: 'race2@example.com',
    sub: 'google-sub-race-2',
    port: 55202,
    tag: 'race2',
  });
  const reqBody2 = {
    authCode: flow2.authCode,
    code_verifier: flow2.verifier,
    machine: MACHINE_RACE_B,
    folder: FOLDER_A,
  };
  const [res2A, res2B] = await Promise.all([
    authFn(postJson('/api/auth/client/exchange', reqBody2), CTX),
    authFn(postJson('/api/auth/client/exchange', reqBody2), CTX),
  ]);
  const pair2 = [res2A, res2B].sort((a, b) => a.status - b.status);
  assert.deepEqual(pair2.map((r) => r.status), [200, 403], 'pollId-omitted concurrent exchange allows only one winner');
  assert.deepEqual(await pair2[1].json(), { error: 'invalid-auth-code' });
  const win2 = (await pair2[0].json()) as { hostLink: { payload: string } };
  const win2Claims = JSON.parse(Buffer.from(win2.hostLink.payload, 'base64').toString('utf8')) as { rev: number };
  assert.equal(win2Claims.rev, 1);
  assert.equal((await readHostLink(store, MACHINE_RACE_B))?.rev, 1);
  assert.equal((await store.list({ prefix: 'account-sessions/' })).blobs.length, 2);

  // 3. Concurrent Model A /api/admin-auth/exchange: exactly one 200 and one 403 invalid-exchange, rev=1, no portal session.
  const MACHINE_RACE_ADMIN = '5566778899aabbcc';
  const adminVerifier = 'w'.repeat(48);
  const adminChallenge = createHash('sha256').update(adminVerifier, 'ascii').digest('base64url');
  const adminNonceHash = createHash('sha256').update('n'.repeat(48), 'ascii').digest('base64url');
  const callbackUrl = 'http://127.0.0.1:8095/auth/google/callback';
  const startRes = await adminAuthFn(postJson('/api/admin-auth/start', {
    challenge: adminChallenge,
    nonceHash: adminNonceHash,
    callbackUrl,
    state: 'st_' + 'r'.repeat(40),
    machine: MACHINE_RACE_ADMIN,
    folder: FOLDER_A,
  }), CTX);
  assert.equal(startRes.status, 200);
  const { relayStartUrl } = (await startRes.json()) as { relayStartUrl: string };
  const relayRes = await adminAuthFn(new Request(relayStartUrl), CTX);
  assert.equal(relayRes.status, 302);
  const relayCookie = relayRes.headers.get('set-cookie')!.split(';')[0];
  const gUrl = new URL(relayRes.headers.get('location')!);
  setGoogleIdentity('admin.race@example.com', 'google-sub-admin-race');
  setGoogleNonce(gUrl.searchParams.get('nonce')!);
  const cbRes = await adminAuthFn(new Request(
    `https://hnmo.au/api/admin-auth/callback?code=g_race&state=${encodeURIComponent(gUrl.searchParams.get('state')!)}`,
    { headers: { Cookie: relayCookie } },
  ), CTX);
  assert.equal(cbRes.status, 302);
  const relayCode = new URL(cbRes.headers.get('location')!).searchParams.get('code')!;

  const adminExBody = { code: relayCode, code_verifier: adminVerifier, callbackUrl };
  const [admA, admB] = await Promise.all([
    adminAuthFn(postJson('/api/admin-auth/exchange', adminExBody), CTX),
    adminAuthFn(postJson('/api/admin-auth/exchange', adminExBody), CTX),
  ]);
  const admPair = [admA, admB].sort((a, b) => a.status - b.status);
  assert.deepEqual(admPair.map((r) => r.status), [200, 403], 'only one concurrent admin-auth exchange may succeed');
  assert.deepEqual(await admPair[1].json(), { error: 'invalid-exchange' });
  const admWin = (await admPair[0].json()) as { hostLink: { payload: string } };
  const admHlClaims = JSON.parse(Buffer.from(admWin.hostLink.payload, 'base64').toString('utf8')) as { rev: number };
  assert.equal(admHlClaims.rev, 1);
  assert.equal((await readHostLink(store, MACHINE_RACE_ADMIN))?.rev, 1);
  const kinds = await Promise.all((await store.list({ prefix: 'account-sessions/' })).blobs.map(async (b) => ((await store.get(b.key, { type: 'json' })) as { clientType: string }).clientType));
  assert.deepEqual(kinds.sort(), ['desktop', 'desktop', 'server'], "admin-auth never adds portal sessions, only the server's own one, once");
});

test('exact now == expiresAtUtc boundary: valid at expiresMs - 1, expired at exact boundary now == expiresAtUtc and expiresMs + 1', async (t) => {
  const { store, completeGooglePkce } = setupEnv(t);
  const signingKey = await resolveHubLinkKey(store);
  assert.ok(signingKey);

  const flow = await completeGooglePkce({
    email: 'boundary@example.com',
    sub: 'google-sub-boundary',
    port: 55210,
    tag: 'bnd1',
  });
  const exRes = await authFn(postJson('/api/auth/client/exchange', {
    pollId: flow.pollId,
    authCode: flow.authCode,
    code_verifier: flow.verifier,
    machine: MACHINE_A,
    folder: FOLDER_A,
  }), CTX);
  assert.equal(exRes.status, 200);
  const exBody = (await exRes.json()) as {
    account: { id: string };
    hostLink: { payload: string; signature: string; keyId: string };
  };
  const claims = JSON.parse(Buffer.from(exBody.hostLink.payload, 'base64').toString('utf8')) as {
    expiresAtUtc: string; rev: number; accountId: string;
  };
  const expiresMs = Date.parse(claims.expiresAtUtc);
  assert.ok(Number.isFinite(expiresMs));

  // Direct verifyHostLinkReceiptProof boundary check (`now < expiresAtUtc` valid, `now >= expiresAtUtc` expired):
  const before = await verifyHostLinkReceiptProof(store, MACHINE_A, exBody.hostLink, new Date(expiresMs - 1));
  assert.deepEqual(before, { valid: true, claims: { rev: 1, accountId: exBody.account.id } });
  const atBoundary = await verifyHostLinkReceiptProof(store, MACHINE_A, exBody.hostLink, new Date(expiresMs));
  assert.deepEqual(atBoundary, { valid: false }, 'exact now == expiresAtUtc must be rejected as expired');
  const after = await verifyHostLinkReceiptProof(store, MACHINE_A, exBody.hostLink, new Date(expiresMs + 1));
  assert.deepEqual(after, { valid: false });

  // Offset ISO-8601 timestamp (+11:00) representing the same exact UTC millisecond boundary:
  const offsetExpires = '2027-02-01T11:00:00.000+11:00';
  const offsetExpiresMs = Date.parse('2027-02-01T00:00:00.000Z');
  assert.equal(Date.parse(offsetExpires), offsetExpiresMs);
  const offsetReceipt = signAdminHostLinkReceipt(signingKey, {
    v: 1,
    iss: 'hnmo-hub',
    authMethod: 'account',
    purpose: 'account',
    accountId: exBody.account.id,
    maskedEmail: 'b***@example.com',
    authMethods: ['google'],
    machine: MACHINE_A,
    legacyMachine: null,
    folder: FOLDER_A,
    rev: 1,
    issuedAtUtc: '2027-01-02T00:00:00.000Z',
    expiresAtUtc: offsetExpires,
    unlimitedSeasons: true,
  });
  assert.equal((await verifyHostLinkReceiptProof(store, MACHINE_A, offsetReceipt, new Date(offsetExpiresMs - 1))).valid, true);
  assert.equal((await verifyHostLinkReceiptProof(store, MACHINE_A, offsetReceipt, new Date(offsetExpiresMs))).valid, false);
  assert.equal((await verifyHostLinkReceiptProof(store, MACHINE_A, offsetReceipt, new Date(offsetExpiresMs + 1))).valid, false);

  // End-to-end /api/admin-auth/link-check boundary check with mocked Date clock at expiresMs - 1 -> expiresMs:
  t.mock.timers.enable({ apis: ['Date'], now: expiresMs - 1 });
  try {
    const resValid = await adminAuthFn(postJson('/api/admin-auth/link-check', {
      machine: MACHINE_A,
      receipt: exBody.hostLink,
    }), CTX);
    assert.equal(resValid.status, 200, 'link-check must accept receipt 1ms before expiresAtUtc');
    assert.deepEqual(await resValid.json(), {
      active: true,
      revoked: false,
      rev: 1,
      purpose: 'admin',
    });

    t.mock.timers.tick(1);
    assert.equal(Date.now(), expiresMs);
    const resAtExactBoundary = await adminAuthFn(postJson('/api/admin-auth/link-check', {
      machine: MACHINE_A,
      receipt: exBody.hostLink,
    }), CTX);
    assert.equal(resAtExactBoundary.status, 401, 'link-check must reject receipt at exact now == expiresAtUtc');
    assert.deepEqual(await resAtExactBoundary.json(), { error: 'proof-required' });
  } finally {
    t.mock.timers.reset();
  }
});
