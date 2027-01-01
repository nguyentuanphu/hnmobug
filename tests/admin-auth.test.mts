// AdminPanel Google Sign-In Model A (Hub Relay): /api/admin-auth/start, /relay, /callback, /exchange
// Verified against HNMO AdminGoogleAuthService.cs contract, Ed25519 signing, SSRF, PKCE, replay & isolation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearJwksCacheForTests } from '../netlify/lib/accounts.mts';
import { ADMIN_AUTH_SIGN_DOMAIN, cleanupAdminAuthEphemera, validateAdminCallbackUrl } from '../netlify/lib/admin-auth.mts';
import { licenceKeys, useStoreForTests } from '../netlify/lib/hub.mts';
import { buildKey } from '../netlify/lib/license.mts';
import { keyIdOf, RELEASE_KEY } from '../netlify/lib/release-sign.mts';
import portalFn from '../netlify/functions/account-portal.mts';
import adminAuthFn from '../netlify/functions/admin-auth.mts';
import { memoryStore } from './memory-store.mts';

const makeEdPemPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
};

const TEST_ADMIN_KEY = makeEdPemPair();
const TEST_PACKAGE_KEY = makeEdPemPair();

const BASE_ENV: Record<string, string> = {
  LICENCE_KEY_SECRET: 'k'.repeat(40),
  GOOGLE_CLIENT_ID: 'hub-google-client-id.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'hub-google-client-secret',
  HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM: TEST_ADMIN_KEY.privatePem,
  HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM: TEST_PACKAGE_KEY.privatePem,
};

const CTX = { ip: '203.0.113.88' };
const MACHINE = '8e5abdd396d53501';
const LEGACY_MACHINE = '1122334455667788';
const FOLDER = '0123456789abcdef';
const LEGACY_FOLDER = 'fedcba9876543210';

const sha256B64Url = (raw: string): string =>
  createHash('sha256').update(raw, 'ascii').digest('base64url');

const postJson = (path: string, body: unknown, hubOrigin = 'https://hnmo.au') =>
  new Request(`${hubOrigin}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

const makeJwt = (
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  alg: 'RS256' | 'ES256',
  kid: string,
) => {
  const h = Buffer.from(JSON.stringify({ alg, typ: 'JWT', kid })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const input = Buffer.from(`${h}.${p}`, 'utf8');
  const sig = alg === 'ES256'
    ? cryptoSign('sha256', input, { key: privateKey, dsaEncoding: 'ieee-p1363' })
    : cryptoSign('RSA-SHA256', input, privateKey);
  return `${h}.${p}.${sig.toString('base64url')}`;
};

function setupEnv(t: { after(fn: () => void): void }, extraEnv: Record<string, string | undefined> = {}) {
  const store = memoryStore();
  useStoreForTests(store);
  clearJwksCacheForTests();
  const realFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  // Explicitly clear ACCOUNT_* secrets to prove Model A relay never depends on account-auth env secrets
  delete process.env.ACCOUNT_SESSION_SECRET;
  delete process.env.ACCOUNT_PII_SECRET;
  delete process.env.ACCOUNT_HASH_SALT;
  delete process.env.SESSION_SECRET;
  Object.assign(process.env, BASE_ENV);
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const rsaJwk = { ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'rsa-admin-1', alg: 'RS256', use: 'sig' };
  const ecJwk = { ...(ec.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'ec-admin-1', alg: 'ES256', use: 'sig' };

  let nextClaims: Record<string, unknown> = {};
  const tokenCalls: Array<Record<string, string>> = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    if (u === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [rsaJwk, ecJwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    if (u === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String(init?.body ?? ''));
      tokenCalls.push(Object.fromEntries(form.entries()));
      const alg = (nextClaims.alg as 'RS256' | 'ES256') ?? 'RS256';
      const kid = alg === 'ES256' ? 'ec-admin-1' : 'rsa-admin-1';
      const key = alg === 'ES256' ? ec.privateKey : rsa.privateKey;
      const nowSec = Math.floor(Date.now() / 1000);
      const id_token = makeJwt({
        iss: 'https://accounts.google.com',
        aud: process.env.GOOGLE_CLIENT_ID,
        sub: 'google-admin-sub-001',
        email: 'Admin.Host+ops@gmail.com',
        email_verified: true,
        exp: nowSec + 600,
        ...nextClaims,
      }, key, alg, kid);
      return Response.json({ id_token });
    }
    return new Response('blocked external fetch in test: ' + u, { status: 599 });
  }) as typeof fetch;

  t.after(() => {
    useStoreForTests(null);
    globalThis.fetch = realFetch;
    clearJwksCacheForTests();
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
    Object.assign(process.env, savedEnv);
  });

  return {
    store,
    tokenCalls,
    setClaims: (c: Record<string, unknown>) => { nextClaims = c; },
  };
}

function validStartBody(overrides: Record<string, unknown> = {}) {
  const verifier = 'v'.repeat(48);
  const nonce = 'n'.repeat(48);
  return {
    verifier,
    nonce,
    payload: {
      challenge: sha256B64Url(verifier),
      nonceHash: sha256B64Url(nonce),
      callbackUrl: 'https://play.example.test/admin-secret01/s9/auth/google/callback',
      state: 'st_' + 'a'.repeat(40),
      machine: MACHINE,
      legacyMachine: LEGACY_MACHINE,
      folder: FOLDER,
      legacyFolder: LEGACY_FOLDER,
      ...overrides,
    },
  };
}

test('1. validateAdminCallbackUrl enforces HTTPS, loopback-only HTTP, callback paths, and SSRF guards', () => {
  for (const good of [
    'https://play.example.test/auth/google/callback',
    'https://play.example.test/s9/auth/google/callback',
    'https://play.example.test/arena/auth/google/callback',
    'https://play.example.test/classic/auth/google/callback',
    'https://play.example.test/admin-secret01/auth/google/callback',
    'https://play.example.test/admin-secret01/s9/auth/google/callback',
    'https://play.example.test/admin-secret01/arena/auth/google/callback',
    'https://play.example.test/admin-secret01/classic/auth/google/callback',
    'http://localhost:8095/auth/google/callback',
    'http://127.0.0.1:8095/classic/auth/google/callback',
    'http://[::1]:8095/arena/auth/google/callback',
    'https://localhost:8443/auth/google/callback',
  ]) {
    assert.equal(validateAdminCallbackUrl(good), good, `accepts ${good}`);
  }

  for (const bad of [
    'http://play.example.test/auth/google/callback',
    'http://192.168.1.5:8095/auth/google/callback',
    'http://10.0.0.1/auth/google/callback',
    'http://127.0.0.2:8095/auth/google/callback',
    'http://127.0.0.1.evil.test/auth/google/callback',
    'https://10.0.0.1/auth/google/callback',
    'https://172.16.0.5/auth/google/callback',
    'https://192.168.1.1/auth/google/callback',
    'https://169.254.169.254/auth/google/callback',
    'https://[fe80::1]/auth/google/callback',
    'https://host.local/auth/google/callback',
    'https://metadata.internal/auth/google/callback',
    'https://panel/auth/google/callback',
    'https://user:pass@play.example.test/auth/google/callback',
    'https://play.example.test/auth/google/callback?next=1',
    'https://play.example.test/auth/google/callback#frag',
    'https://play.example.test/auth/google/callback/',
    'https://play.example.test/other',
    'https://play.example.test/a/b/c/auth/google/callback',
    'https://play.example.test/admin/../auth/google/callback',
    'https://play.example.test/auth/google/callback\n',
    'javascript:alert(1)',
  ]) {
    assert.equal(validateAdminCallbackUrl(bad), null, `rejects ${bad}`);
  }
});

test('2. Full Model A Hub Relay happy path: start -> relay -> callback -> exchange -> raw Ed25519 verify, HKDF host account join & zero browser sessions', async (t) => {
  const { store, tokenCalls, setClaims } = setupEnv(t);
  await store.setJSON('keys/licence', {
    publicPem: makeEdPemPair().publicPem,
    iv: 'aXY=',
    tag: 'dGFn',
    data: 'ZGF0YQ==',
    made: new Date().toISOString(),
  });
  const { verifier, payload: startBody } = validStartBody();

  // Public key endpoint exposes dedicated admin-auth public PEM + keyId + purpose (never private key)
  const pubRes = await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/public-key'), CTX);
  assert.equal(pubRes.status, 200);
  assert.equal(pubRes.headers.get('cache-control'), 'no-store');
  const pubJson = (await pubRes.json()) as { publicPem: string; keyId: string; purpose: string; algorithm: string };
  assert.equal(pubJson.publicPem, TEST_ADMIN_KEY.publicPem);
  assert.equal(pubJson.keyId, keyIdOf(TEST_ADMIN_KEY.publicPem));
  assert.equal(pubJson.purpose, 'admin');
  assert.equal(pubJson.algorithm, 'Ed25519');
  assert.equal(pubJson.publicPem.includes('PRIVATE KEY'), false);

  // Start
  const startRes = await adminAuthFn(postJson('/api/admin-auth/start', startBody), CTX);
  assert.equal(startRes.status, 200);
  assert.equal(startRes.headers.get('cache-control'), 'no-store');
  const startJson = (await startRes.json()) as { relayStartUrl: string; txId: string };
  assert.ok(startJson.txId);
  const relayUri = new URL(startJson.relayStartUrl);
  assert.equal(relayUri.origin, 'https://hnmo.au');
  assert.equal(relayUri.pathname, '/api/admin-auth/relay');
  assert.equal(relayUri.searchParams.get('tx'), startJson.txId);

  // Relay (GET) -> binds cookie + 302 to Google OAuth
  const relayRes = await adminAuthFn(new Request(startJson.relayStartUrl), CTX);
  assert.equal(relayRes.status, 302);
  assert.equal(relayRes.headers.get('cache-control'), 'no-store');
  const cookieHeader = relayRes.headers.get('set-cookie') ?? '';
  assert.match(cookieHeader, /^hnmo_admin_relay=[^;]+;.*HttpOnly;.*Secure;.*SameSite=Lax/);
  const relayCookie = cookieHeader.split(';')[0];

  const googleUrl = new URL(relayRes.headers.get('location')!);
  assert.equal(googleUrl.origin, 'https://accounts.google.com');
  assert.equal(googleUrl.pathname, '/o/oauth2/v2/auth');
  assert.equal(googleUrl.searchParams.get('client_id'), process.env.GOOGLE_CLIENT_ID);
  assert.equal(googleUrl.searchParams.get('redirect_uri'), 'https://hnmo.au/api/admin-auth/callback');
  assert.equal(googleUrl.searchParams.get('scope'), 'openid email');
  assert.equal(googleUrl.searchParams.get('prompt'), 'select_account');
  assert.equal(googleUrl.searchParams.get('code_challenge_method'), 'S256');
  const googleState = googleUrl.searchParams.get('state')!;
  const googleNonce = googleUrl.searchParams.get('nonce')!;
  assert.ok(googleState && googleNonce);

  // Single-use tx guard: replaying /relay with same tx fails 403
  assert.equal((await adminAuthFn(new Request(startJson.relayStartUrl), CTX)).status, 403);

  // Callback -> verifies cookie + Google ID token -> issues single-use relayCode -> 302 back to AdminPanel callbackUrl
  setClaims({ alg: 'ES256', nonce: googleNonce });
  const cbReq = new Request(`https://hnmo.au/api/admin-auth/callback?code=gauth-code-1&state=${encodeURIComponent(googleState)}`, {
    headers: { Cookie: relayCookie },
  });
  const cbRes = await adminAuthFn(cbReq, CTX);
  assert.equal(cbRes.status, 302);
  assert.equal(cbRes.headers.get('cache-control'), 'no-store');
  assert.equal(cbRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(cbRes.headers.get('x-robots-tag'), 'noindex');
  assert.match(cbRes.headers.get('set-cookie') ?? '', /^hnmo_admin_relay=;.*Max-Age=0/);
  assert.equal(tokenCalls[0]?.redirect_uri, 'https://hnmo.au/api/admin-auth/callback');

  const panelRedirect = new URL(cbRes.headers.get('location')!);
  assert.equal(`${panelRedirect.origin}${panelRedirect.pathname}`, startBody.callbackUrl);
  assert.equal(panelRedirect.searchParams.get('state'), startBody.state);
  const relayCode = panelRedirect.searchParams.get('code')!;
  assert.ok(relayCode.length >= 16);

  // Replaying Google callback with same state fails 403
  assert.equal((await adminAuthFn(cbReq, CTX)).status, 403);

  // Exchange -> returns UTF-8 JSON payload + domain-separated Ed25519 signature (`HNMO-ADMIN-AUTH-V1\n` + payloadBytes)
  const exRes = await adminAuthFn(postJson('/api/admin-auth/exchange', {
    code: relayCode,
    code_verifier: verifier,
    callbackUrl: startBody.callbackUrl,
  }), CTX);
  assert.equal(exRes.status, 200);
  assert.equal(exRes.headers.get('cache-control'), 'no-store');
  const exJson = (await exRes.json()) as { payload: string; signature: string; keyId: string; purpose: string; accountToken: string; hostLink: { payload: string } };
  // The server's tests keep a stand-in for this answer (AdminGoogleAuthTests.cs, BrowserHostAccountSetupTests.cs): same fields.
  assert.deepEqual(Object.keys(exJson).sort(), ['accountToken', 'hostLink', 'keyId', 'payload', 'purpose', 'signature']);
  assert.deepEqual(Object.keys(exJson.hostLink).sort(), ['keyId', 'payload', 'signature']);
  const payloadBytes = Buffer.from(exJson.payload, 'base64');
  const signedMsg = Buffer.concat([Buffer.from(ADMIN_AUTH_SIGN_DOMAIN, 'utf8'), payloadBytes]);
  const sigBytes = Buffer.from(exJson.signature, 'base64');

  // One key, one purpose: verifies ONLY with dedicated admin-auth key + domain prefix, MUST fail raw or against package/licence keys
  assert.equal(exJson.keyId, keyIdOf(TEST_ADMIN_KEY.publicPem));
  assert.equal(exJson.purpose, 'admin');
  assert.equal(cryptoVerify(null, signedMsg, createPublicKey(TEST_ADMIN_KEY.publicPem), sigBytes), true);
  assert.equal(cryptoVerify(null, payloadBytes, createPublicKey(TEST_ADMIN_KEY.publicPem), sigBytes), false, 'unprefixed assertion bytes must fail');
  assert.equal(cryptoVerify(null, signedMsg, createPublicKey(TEST_PACKAGE_KEY.publicPem), sigBytes), false);
  const pems = await licenceKeys(store);
  for (const licPem of pems) {
    assert.equal(cryptoVerify(null, signedMsg, createPublicKey(licPem), sigBytes), false);
  }

  const claims = JSON.parse(payloadBytes.toString('utf8')) as Record<string, unknown>;
  assert.equal(claims.typ, 'hnmo-admin-oidc-v1');
  assert.equal(claims.purpose, 'admin');
  assert.equal(claims.iss, 'https://hnmo.au');
  assert.equal(claims.aud, startBody.callbackUrl);
  assert.equal(claims.keyId, keyIdOf(TEST_ADMIN_KEY.publicPem));
  assert.equal(typeof claims.jti, 'string');
  assert.equal(typeof claims.iat, 'number');
  assert.equal(claims.exp, (claims.iat as number) + 120);
  assert.equal(claims.nonce, startBody.nonceHash);
  assert.equal(claims.nonceHash, startBody.nonceHash);
  assert.equal(claims.machine, MACHINE);
  assert.equal(claims.legacyMachine, LEGACY_MACHINE);
  assert.equal(claims.folder, FOLDER);
  assert.equal(claims.provider, 'google');
  assert.equal(claims.sub, 'google-admin-sub-001');
  assert.equal(claims.email, 'admin.host+ops@gmail.com');
  assert.equal(claims.emailVerified, true);

  // Replay of relayCode fails 403
  assert.equal((await adminAuthFn(postJson('/api/admin-auth/exchange', {
    code: relayCode,
    code_verifier: verifier,
    callbackUrl: startBody.callbackUrl,
  }), CTX)).status, 403);

  // Session isolation: ZERO browser portal sessions created, only the server's own one for this computer, while Console Hosts account + host-link join works via HKDF without ACCOUNT_* env vars!
  const sessions = (await store.list({ prefix: 'account-sessions/' })).blobs;
  assert.equal(sessions.length, 1);
  const session = (await store.get(sessions[0].key, { type: 'json' })) as { clientType: string; machine: string };
  assert.deepEqual([session.clientType, session.machine], ['server', MACHINE]);
  const hostLicence = await portalFn(new Request('https://hnmo.au/api/account/host-licence', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-HNMO-Account': '1', Authorization: `Bearer ${exJson.accountToken}` },
    body: JSON.stringify({ machine: MACHINE }),
  }), CTX);
  assert.equal(hostLicence.status, 200, 'the server asks for its licence with it');
  assert.equal((await store.list({ prefix: 'accounts/' })).blobs.length, 1);
  assert.equal((await store.list({ prefix: 'host-links/' })).blobs.length, 1);
});

test('3. Security negative controls: bad PKCE, mismatched callbackUrl, cookie CSRF, email_verified=false, cancel, 503 config & /auth/admin-relay alias', async (t) => {
  const { store, setClaims } = setupEnv(t);

  // Helper to run start + relay via /auth/admin-relay alias
  const startAndRelay = async (callbackUrl = 'http://127.0.0.1:8095/auth/google/callback') => {
    const { verifier, payload } = validStartBody({ callbackUrl, folder: '', legacyFolder: '', legacyMachine: '' });
    const startRes = await adminAuthFn(postJson('/api/admin-auth/start', payload), CTX);
    assert.equal(startRes.status, 200);
    const { txId } = (await startRes.json()) as { txId: string };
    const relayRes = await adminAuthFn(new Request(`https://hnmo.au/auth/admin-relay?tx=${txId}`), CTX);
    assert.equal(relayRes.status, 302);
    const cookie = relayRes.headers.get('set-cookie')!.split(';')[0];
    const gUrl = new URL(relayRes.headers.get('location')!);
    return { verifier, payload, cookie, gState: gUrl.searchParams.get('state')!, gNonce: gUrl.searchParams.get('nonce')! };
  };

  // 3a: Bad PKCE verifier returns 403 AND consumes relayCode so retry with real verifier also fails 403
  const flow1 = await startAndRelay();
  setClaims({ nonce: flow1.gNonce, email_verified: true });
  const cb1 = await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?code=g1&state=${encodeURIComponent(flow1.gState)}`, {
    headers: { Cookie: flow1.cookie },
  }), CTX);
  const code1 = new URL(cb1.headers.get('location')!).searchParams.get('code')!;
  assert.equal((await adminAuthFn(postJson('/api/admin-auth/exchange', {
    code: code1,
    code_verifier: 'w'.repeat(48),
    callbackUrl: flow1.payload.callbackUrl,
  }), CTX)).status, 403);
  assert.equal((await adminAuthFn(postJson('/api/admin-auth/exchange', {
    code: code1,
    code_verifier: flow1.verifier,
    callbackUrl: flow1.payload.callbackUrl,
  }), CTX)).status, 403);

  // 3b: Mismatched callbackUrl at exchange returns 403
  const flow2 = await startAndRelay();
  setClaims({ nonce: flow2.gNonce, email_verified: true });
  const cb2 = await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?code=g2&state=${encodeURIComponent(flow2.gState)}`, {
    headers: { Cookie: flow2.cookie },
  }), CTX);
  const code2 = new URL(cb2.headers.get('location')!).searchParams.get('code')!;
  assert.equal((await adminAuthFn(postJson('/api/admin-auth/exchange', {
    code: code2,
    code_verifier: flow2.verifier,
    callbackUrl: 'https://other.example.test/auth/google/callback',
  }), CTX)).status, 403);

  // 3c: Missing / wrong relay cookie at callback returns 403
  const flow3 = await startAndRelay();
  assert.equal((await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?code=g3&state=${encodeURIComponent(flow3.gState)}`), CTX)).status, 403);

  // 3d: email_verified: false rejected 403
  const flow4 = await startAndRelay();
  setClaims({ nonce: flow4.gNonce, email_verified: false });
  assert.equal((await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?code=g4&state=${encodeURIComponent(flow4.gState)}`, {
    headers: { Cookie: flow4.cookie },
  }), CTX)).status, 403);

  // 3e: User cancel (?error=access_denied) redirects safely back to validated callbackUrl only with matching cookie; forged returns 403
  const flow5 = await startAndRelay();
  assert.equal((await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?error=access_denied&state=${encodeURIComponent(flow5.gState)}`), CTX)).status, 403);
  const flow5b = await startAndRelay();
  const cancelRes = await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?error=access_denied&state=${encodeURIComponent(flow5b.gState)}`, {
    headers: { Cookie: flow5b.cookie },
  }), CTX);
  assert.equal(cancelRes.status, 302);
  const cancelLoc = new URL(cancelRes.headers.get('location')!);
  assert.equal(`${cancelLoc.origin}${cancelLoc.pathname}`, flow5b.payload.callbackUrl);
  assert.equal(cancelLoc.searchParams.get('error'), 'access_denied');
  assert.equal(cancelLoc.searchParams.get('state'), flow5b.payload.state);

  // 3f: Invalid /start payloads return 400
  for (const badField of [
    { callbackUrl: 'http://play.example.test/auth/google/callback' },
    { challenge: 'too-short' },
    { nonceHash: 'bad!' },
    { state: 'short' },
    { machine: 'bad' },
    { folder: 'not-hex' },
  ]) {
    const { payload } = validStartBody(badField);
    assert.equal((await adminAuthFn(postJson('/api/admin-auth/start', payload), CTX)).status, 400);
  }

  // 3g: Fail-closed 503 when GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / LICENCE_KEY_SECRET missing
  for (const missingKey of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'LICENCE_KEY_SECRET'] as const) {
    const prev = process.env[missingKey];
    delete process.env[missingKey];
    const { payload } = validStartBody();
    assert.equal((await adminAuthFn(postJson('/api/admin-auth/start', payload), CTX)).status, 503, `missing ${missingKey}`);
    assert.equal((await adminAuthFn(postJson('/api/admin-auth/exchange', { code: 'x'.repeat(24), code_verifier: 'v'.repeat(48), callbackUrl: payload.callbackUrl }), CTX)).status, 503);
    process.env[missingKey] = prev;
  }

  // 3h: Cleanup removes expired admin-auth ephemera
  await store.setJSON('admin-auth-tx/expired-1', { expiresAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
  await store.setJSON('admin-auth-state/expired-2', { expiresAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
  await store.setJSON('admin-auth-code/expired-3', { expiresAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
  const cleaned = await cleanupAdminAuthEphemera(store, new Date());
  assert.ok(cleaned >= 3);

  // 3i: Rate limit returns 429 with Retry-After on excessive /start bursts, while RS256 ID tokens also succeed
  const rsFlow = await startAndRelay('https://play.example.test/classic/auth/google/callback');
  setClaims({ alg: 'RS256', nonce: rsFlow.gNonce, email_verified: true });
  const rsCb = await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?code=grs&state=${encodeURIComponent(rsFlow.gState)}`, {
    headers: { Cookie: rsFlow.cookie },
  }), CTX);
  assert.equal(rsCb.status, 302);
  const rsCode = new URL(rsCb.headers.get('location')!).searchParams.get('code')!;
  const rsEx = await adminAuthFn(postJson('/api/admin-auth/exchange', {
    code: rsCode,
    code_verifier: rsFlow.verifier,
    callbackUrl: rsFlow.payload.callbackUrl,
  }), CTX);
  assert.equal(rsEx.status, 200);

  const burstCtx = { ip: '198.51.100.25' };
  let limitedRes: Response | null = null;
  for (let i = 0; i < 35; i++) {
    const r = await adminAuthFn(postJson('/api/admin-auth/start', validStartBody().payload), burstCtx);
    if (r.status === 429) {
      limitedRes = r;
      break;
    }
    assert.equal(r.status, 200);
  }
  assert.ok(limitedRes, 'excessive /start requests must hit 429 rate limit');
  assert.ok(Number(limitedRes.headers.get('retry-after')) >= 1);

  // 3j: netlify.toml configures /auth/admin-relay rewrite and no-store cache headers
  const toml = readFileSync(join(import.meta.dirname, '..', 'netlify.toml'), 'utf8');
  assert.match(toml, /from\s*=\s*"\/auth\/admin-relay"[\s\S]*to\s*=\s*"\/api\/admin-auth\/relay"/);
  assert.match(toml, /for\s*=\s*"\/api\/admin-auth\/\*"[\s\S]*Cache-Control\s*=\s*"no-store"/);
});

test('4. "One key, one purpose": refuses package/licence keys when admin-auth key missing or reused, and verifies dedicated signing isolation', async (t) => {
  // 4a: With HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM + keys/licence + keys/release set, and NO env key and NO LICENCE_KEY_SECRET (cannot auto-create), fail closed.
  const { store, setClaims } = setupEnv(t, { HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM: undefined, LICENCE_KEY_SECRET: '' });
  const storedLic = makeEdPemPair();
  const storedRel = makeEdPemPair();
  await store.setJSON('keys/licence', { publicPem: storedLic.publicPem, iv: 'aQ==', tag: 'dA==', data: 'ZA==', made: new Date().toISOString() });
  await store.setJSON(RELEASE_KEY, { publicPem: storedRel.publicPem, iv: 'aQ==', tag: 'dA==', data: 'ZA==', made: new Date().toISOString() });

  const { payload: startBody } = validStartBody();
  assert.equal((await adminAuthFn(postJson('/api/admin-auth/start', startBody), CTX)).status, 503);
  assert.equal((await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/relay?tx=${'0'.repeat(32)}`), CTX)).status, 503);
  assert.equal((await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/callback?code=c&state=' + 's'.repeat(24)), CTX)).status, 503);
  assert.equal((await adminAuthFn(postJson('/api/admin-auth/exchange', { code: 'x'.repeat(24), code_verifier: 'v'.repeat(48), callbackUrl: startBody.callbackUrl }), CTX)).status, 503);
  assert.equal((await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/public-key'), CTX)).status, 404);

  // Restore LICENCE_KEY_SECRET before testing env overrides & auto-gen fallback.
  process.env.LICENCE_KEY_SECRET = BASE_ENV.LICENCE_KEY_SECRET;

  // 4a-ii: Reject malformed PEM, non-Ed25519 (RSA) key, public-only PEM, and key reuse of package/licence/release keys
  const rsaPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaPrivPem = rsaPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const reusedLicPair = makeEdPemPair();
  await store.setJSON('keys/licence', { publicPem: reusedLicPair.publicPem, iv: 'aQ==', tag: 'dA==', data: 'ZA==', made: new Date().toISOString() });
  const reusedRelPair = makeEdPemPair();
  await store.setJSON(RELEASE_KEY, { publicPem: reusedRelPair.publicPem, iv: 'aQ==', tag: 'dA==', data: 'ZA==', made: new Date().toISOString() });
  const hvrPair = makeEdPemPair();
  process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM = hvrPair.privatePem;

  for (const badAdminKey of [
    'not-a-pem',
    rsaPrivPem,
    TEST_ADMIN_KEY.publicPem,
    TEST_PACKAGE_KEY.privatePem,
    reusedLicPair.privatePem,
    reusedRelPair.privatePem,
    hvrPair.privatePem,
  ]) {
    process.env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM = badAdminKey;
    assert.equal((await adminAuthFn(postJson('/api/admin-auth/start', startBody), CTX)).status, 503);
    assert.equal((await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/public-key'), CTX)).status, 404);
  }

  // 4b: Dedicated key configured with escaped newlines signs ONLY with admin-auth key; package/licence/build public keys fail
  const dedicatedKey = makeEdPemPair();
  process.env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM = dedicatedKey.privatePem.replace(/\n/g, '\\n');
  const flow = validStartBody({ callbackUrl: 'https://panel.example.test/classic/auth/google/callback' });
  const sRes = await adminAuthFn(postJson('/api/admin-auth/start', flow.payload), CTX);
  assert.equal(sRes.status, 200);
  const { relayStartUrl } = (await sRes.json()) as { relayStartUrl: string };
  const rRes = await adminAuthFn(new Request(relayStartUrl), CTX);
  const cookie = rRes.headers.get('set-cookie')!.split(';')[0];
  const gUrl = new URL(rRes.headers.get('location')!);
  setClaims({ alg: 'RS256', nonce: gUrl.searchParams.get('nonce')!, email_verified: true });
  const cbRes = await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?code=gded&state=${encodeURIComponent(gUrl.searchParams.get('state')!)}`, {
    headers: { Cookie: cookie },
  }), CTX);
  assert.equal(cbRes.status, 302);
  const relayCode = new URL(cbRes.headers.get('location')!).searchParams.get('code')!;

  const exRes = await adminAuthFn(postJson('/api/admin-auth/exchange', {
    code: relayCode,
    code_verifier: flow.verifier,
    callbackUrl: flow.payload.callbackUrl,
  }), CTX);
  assert.equal(exRes.status, 200);
  const exJson = (await exRes.json()) as { payload: string; signature: string; keyId: string; purpose: string };
  const payloadBytes = Buffer.from(exJson.payload, 'base64');
  const sigBytes = Buffer.from(exJson.signature, 'base64');
  const claims = JSON.parse(payloadBytes.toString('utf8')) as Record<string, unknown>;

  const expectedKeyId = keyIdOf(dedicatedKey.publicPem);
  assert.notEqual(expectedKeyId, keyIdOf(TEST_PACKAGE_KEY.publicPem));
  assert.equal(exJson.keyId, expectedKeyId);
  assert.equal(exJson.purpose, 'admin');
  assert.equal(claims.keyId, expectedKeyId);
  assert.equal(claims.purpose, 'admin');
  assert.equal(claims.aud, flow.payload.callbackUrl);
  assert.equal(claims.iss, 'https://hnmo.au');

  const signedMsg = Buffer.concat([Buffer.from(ADMIN_AUTH_SIGN_DOMAIN, 'utf8'), payloadBytes]);
  assert.equal(cryptoVerify(null, signedMsg, createPublicKey(dedicatedKey.publicPem), sigBytes), true);
  assert.equal(cryptoVerify(null, payloadBytes, createPublicKey(dedicatedKey.publicPem), sigBytes), false);
  assert.equal(cryptoVerify(null, signedMsg, createPublicKey(TEST_PACKAGE_KEY.publicPem), sigBytes), false);
  assert.equal(cryptoVerify(null, signedMsg, createPublicKey(reusedLicPair.publicPem), sigBytes), false);
  assert.equal(cryptoVerify(null, signedMsg, createPublicKey(reusedRelPair.publicPem), sigBytes), false);
  assert.equal(cryptoVerify(null, signedMsg, createPublicKey(buildKey()), sigBytes), false);

  const pubRes = await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/public-key'), CTX);
  assert.equal(pubRes.status, 200);
  const pubJson = (await pubRes.json()) as { publicPem: string; keyId: string; purpose: string };
  assert.equal(pubJson.keyId, expectedKeyId);
  assert.equal(cryptoVerify(null, signedMsg, createPublicKey(pubJson.publicPem), sigBytes), true);
});

test('5. /api/admin-auth/start with chooseAccount=true forwards prompt=select_account on relay', async (t) => {
  setupEnv(t);
  const { payload } = validStartBody();
  const sRes = await adminAuthFn(postJson('/api/admin-auth/start', {
    ...payload,
    chooseAccount: true,
    prompt: 'select_account',
  }), CTX);
  assert.equal(sRes.status, 200);
  const { relayStartUrl } = (await sRes.json()) as { relayStartUrl: string };
  const rRes = await adminAuthFn(new Request(relayStartUrl), CTX);
  assert.equal(rRes.status, 302);
  const gUrl = new URL(rRes.headers.get('location')!);
  assert.equal(gUrl.searchParams.get('prompt'), 'select_account');
});
