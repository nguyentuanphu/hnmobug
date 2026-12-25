// HVR (dktx) Google Sign-In Hub Relay (#506 contract 7896757984 + review hardening):
//   GET  /api/hvr-auth/public-key
//   GET  /api/hvr-auth/start?callback=...&state=...&nonce=...&code_challenge=...&code_challenge_method=S256
//   GET  /api/hvr-auth/callback
//   GET  /api/hvr-auth/confirm
//   POST /api/hvr-auth/confirm
//   POST /api/hvr-auth/exchange  { code, callback, nonce, verifier }
// Tests strict isolation from admin-auth, Ed25519 domain separation, mandatory PKCE S256, host confirmation page
// (EN/VI, CSRF, strict CSP, VPS IP note, XSS escaping), generic signin_refused errors, Tailscale/loopback callback rules,
// rate limits, key rotation grace, Hub account reuse (zero hostLink / zero browser sessions), and cross-purpose negative controls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  accountHash,
  clearJwksCacheForTests,
  upsertVerifiedAccount,
  type AccountRecord,
} from '../netlify/lib/accounts.mts';
import {
  ADMIN_ASSERTION_TTL_SEC,
  ADMIN_AUTH_ASSERTION_TYP,
  ADMIN_AUTH_PURPOSE,
  ADMIN_AUTH_SIGN_DOMAIN,
  signAdminCookieValue,
} from '../netlify/lib/admin-auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import {
  HVR_AUTH_HISTORY_KEY,
  rotateManagedEd25519Key,
  unwrapPurposeSecret,
} from '../netlify/lib/hub-keys.mts';
import {
  HVR_AUTH_PURPOSE,
  HVR_AUTH_RETIRED_GRACE_MS,
  HVR_AUTH_SIGN_DOMAIN,
  HVR_CONSENT_COOKIE,
  HVR_GENERIC_REFUSAL_ERROR,
  cleanupHvrAuthEphemera,
  hvrDigest,
  renderHvrConsentPage,
  validateHvrCallbackUrl,
  verifyHvrAuthAssertion,
  type HvrConsentRecord,
  type HvrOAuthStateRecord,
} from '../netlify/lib/hvr-auth.mts';
import { buildKeysAndSecretsInventory } from '../netlify/lib/keys-secrets.mts';
import { buildKey } from '../netlify/lib/license.mts';
import { keyIdOf, RELEASE_KEY } from '../netlify/lib/release-sign.mts';
import adminAuthFn from '../netlify/functions/admin-auth.mts';
import hvrAuthFn from '../netlify/functions/hvr-auth.mts';
import { memoryStore } from './memory-store.mts';

const makeEdPemPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { publicPem, privatePem, privateKey, keyId: keyIdOf(publicPem) };
};

const TEST_HVR_AUTH_KEY = makeEdPemPair();
const TEST_ADMIN_KEY = makeEdPemPair();
const TEST_HVR_RELEASE_KEY = makeEdPemPair();
const TEST_HUB_LINK_KEY = makeEdPemPair();
const TEST_PACKAGE_KEY = makeEdPemPair();

const BASE_ENV: Record<string, string> = {
  LICENCE_KEY_SECRET: 'h'.repeat(40),
  GOOGLE_CLIENT_ID: 'hub-hvr-client-id.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'hub-hvr-client-secret',
  HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM: TEST_HVR_AUTH_KEY.privatePem,
  HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM: TEST_ADMIN_KEY.privatePem,
  HUB_HVR_SIGNING_PRIVATE_KEY_PEM: TEST_HVR_RELEASE_KEY.privatePem,
  HUB_LINK_SIGNING_PRIVATE_KEY_PEM: TEST_HUB_LINK_KEY.privatePem,
  HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM: TEST_PACKAGE_KEY.privatePem,
};

const CTX = { ip: '203.0.113.77' };
const MACHINE = '8e5abdd396d53501';

const sha256B64Url = (raw: string): string =>
  createHash('sha256').update(raw, 'ascii').digest('base64url');

const postJson = (path: string, body: unknown, hubOrigin = 'https://hnmo.au', headers: Record<string, string> = {}) =>
  new Request(`${hubOrigin}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const startUrl = (
  hubOrigin: string,
  params: { callback: string; state: string; nonce: string; code_challenge?: string; code_challenge_method?: string },
) => `${hubOrigin}/api/hvr-auth/start?${new URLSearchParams(params as Record<string, string>).toString()}`;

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

const expectFail = (res: { ok: true } | { ok: false; reason: string }, reason: string, message?: string) => {
  assert.equal(res.ok, false, message);
  assert.equal((res as { ok: false; reason: string }).reason, reason, message);
};

// Replicates AdminPanel's exact assertion verification contract (since admin-auth.mts exports no verifier helper).
function verifyAdminAuthAssertionContract(
  envelope: { payload?: string; signature?: string; payloadB64?: string; signatureB64?: string; keyId?: string; purpose?: string },
  expected: { callbackUrl: string; nonceHash: string; issuer?: string },
  trustedPublicPem: string,
  trustedKeyId: string,
  now = new Date(),
): { ok: true; claims: Record<string, unknown> } | { ok: false; reason: string } {
  const rawPayload = envelope.payload ?? envelope.payloadB64;
  const rawSig = envelope.signature ?? envelope.signatureB64;
  if (!rawPayload || !rawSig) return { ok: false, reason: 'missing-envelope-fields' };
  const payloadBytes = envelope.payload ? Buffer.from(rawPayload, 'base64') : Buffer.from(rawPayload, 'base64url');
  const sigBytes = envelope.signature ? Buffer.from(rawSig, 'base64') : Buffer.from(rawSig, 'base64url');
  const msg = Buffer.concat([Buffer.from(ADMIN_AUTH_SIGN_DOMAIN, 'utf8'), payloadBytes]);
  try {
    if (!cryptoVerify(null, msg, createPublicKey(trustedPublicPem), sigBytes)) {
      return { ok: false, reason: 'invalid-signature' };
    }
  } catch {
    return { ok: false, reason: 'invalid-signature' };
  }
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(payloadBytes.toString('utf8')) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'malformed-payload' };
  }
  if (claims.typ !== ADMIN_AUTH_ASSERTION_TYP) return { ok: false, reason: 'wrong-typ' };
  if (claims.purpose !== ADMIN_AUTH_PURPOSE) return { ok: false, reason: 'wrong-purpose' };
  if (envelope.purpose !== undefined && envelope.purpose !== ADMIN_AUTH_PURPOSE) return { ok: false, reason: 'wrong-purpose' };
  if (claims.keyId !== trustedKeyId) return { ok: false, reason: 'wrong-key-id' };
  if (claims.iss !== (expected.issuer ?? 'https://hnmo.au')) return { ok: false, reason: 'wrong-issuer' };
  if (claims.aud !== expected.callbackUrl) return { ok: false, reason: 'wrong-audience' };
  if (claims.nonceHash !== expected.nonceHash || claims.nonce !== expected.nonceHash) return { ok: false, reason: 'nonce-mismatch' };
  if (claims.emailVerified !== true || claims.provider !== 'google') return { ok: false, reason: 'bad-identity' };
  if (typeof claims.machine !== 'string' || !claims.machine.trim()) return { ok: false, reason: 'missing-machine' };
  const nowSec = Math.floor(now.getTime() / 1000);
  if (typeof claims.iat !== 'number' || typeof claims.exp !== 'number') return { ok: false, reason: 'invalid-timestamps' };
  if (claims.exp !== claims.iat + ADMIN_ASSERTION_TTL_SEC || nowSec >= claims.exp) return { ok: false, reason: 'expired' };
  return { ok: true, claims };
}

function setupEnv(t: { after(fn: () => void): void }, extraEnv: Record<string, string | undefined> = {}) {
  const store = memoryStore();
  useStoreForTests(store);
  clearJwksCacheForTests();
  const realFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  delete process.env.ACCOUNT_SESSION_SECRET;
  delete process.env.ACCOUNT_PII_SECRET;
  delete process.env.ACCOUNT_HASH_SALT;
  delete process.env.SESSION_SECRET;
  delete process.env.HUB_HVR_AUTH_SIGNING_PUBLIC_KEY_PEM;
  Object.assign(process.env, BASE_ENV);
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const rsaJwk = { ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'rsa-hvr-1', alg: 'RS256', use: 'sig' };
  const ecJwk = { ...(ec.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'ec-hvr-1', alg: 'ES256', use: 'sig' };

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
      const kid = alg === 'ES256' ? 'ec-hvr-1' : 'rsa-hvr-1';
      const key = alg === 'ES256' ? ec.privateKey : rsa.privateKey;
      const nowSec = Math.floor(Date.now() / 1000);
      const id_token = makeJwt({
        iss: 'https://accounts.google.com',
        aud: process.env.GOOGLE_CLIENT_ID,
        sub: 'google-hvr-sub-001',
        email: 'Hvr.Operator+ops@gmail.com',
        name: 'HVR Operator',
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

const extractCsrf = (html: string): string => {
  const m = html.match(/name="csrf"\s+value="([^"]+)"/);
  assert.ok(m, 'confirmation page must include hidden csrf input');
  return m[1];
};

const cookieNamed = (res: Response, name: string): string => {
  const found = res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  assert.ok(found, `expected Set-Cookie header for ${name}`);
  return found;
};

const postConfirm = (
  hubOrigin: string,
  cookie: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
) =>
  new Request(`${hubOrigin}/api/hvr-auth/confirm`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: cookie,
      Origin: hubOrigin,
      ...headers,
    },
    body: new URLSearchParams(fields).toString(),
  });

async function runStartToCallback(
  setClaims: (c: Record<string, unknown>) => void,
  opts: {
    hubOrigin?: string;
    callback?: string;
    state?: string;
    nonce?: string;
    verifier?: string;
    alg?: 'RS256' | 'ES256';
    email?: string;
    sub?: string;
    name?: string;
    ip?: string;
  } = {},
) {
  const hubOrigin = opts.hubOrigin ?? 'https://hnmo.au';
  const callback = opts.callback ?? 'https://box.tail1234.ts.net/api/auth/google/callback';
  const state = opts.state ?? 'hvr_st_' + 'a'.repeat(32);
  const nonce = opts.nonce ?? 'hvr_nc_' + 'n'.repeat(32);
  const verifier = opts.verifier ?? 'v'.repeat(48);
  const ctx = { ip: opts.ip ?? CTX.ip };

  const startRes = await hvrAuthFn(
    new Request(startUrl(hubOrigin, {
      callback,
      state,
      nonce,
      code_challenge: sha256B64Url(verifier),
      code_challenge_method: 'S256',
    })),
    ctx,
  );
  assert.equal(startRes.status, 302);
  const cookieHeader = startRes.headers.get('set-cookie')!;
  const cookie = cookieHeader.split(';')[0];
  const gUrl = new URL(startRes.headers.get('location')!);
  const gState = gUrl.searchParams.get('state')!;
  const gNonce = gUrl.searchParams.get('nonce')!;

  setClaims({
    alg: opts.alg ?? 'RS256',
    nonce: gNonce,
    email_verified: true,
    ...(opts.email ? { email: opts.email } : {}),
    ...(opts.sub ? { sub: opts.sub } : {}),
    ...(opts.name !== undefined ? { name: opts.name } : {}),
  });
  const cbReq = new Request(`${hubOrigin}/api/hvr-auth/callback?code=ghvr&state=${encodeURIComponent(gState)}`, {
    headers: { Cookie: cookie },
  });
  const cbRes = await hvrAuthFn(cbReq, ctx);
  return { hubOrigin, callback, state, nonce, verifier, ctx, cookieHeader, cookie, gUrl, gState, gNonce, cbReq, cbRes };
}

async function runStartAndCallback(
  setClaims: (c: Record<string, unknown>) => void,
  opts: {
    hubOrigin?: string;
    callback?: string;
    state?: string;
    nonce?: string;
    verifier?: string;
    alg?: 'RS256' | 'ES256';
    email?: string;
    sub?: string;
    name?: string;
    ip?: string;
    decision?: 'approve' | 'cancel';
  } = {},
) {
  const step = await runStartToCallback(setClaims, opts);
  assert.equal(step.cbRes.status, 303);
  assert.equal(step.cbRes.headers.get('location'), '/api/hvr-auth/confirm');

  const relayClearCookie = cookieNamed(step.cbRes, 'hnmo_hvr_relay');
  const consentCookieHeader = cookieNamed(step.cbRes, HVR_CONSENT_COOKIE);
  const consentCookie = consentCookieHeader.split(';')[0];

  const confirmGetRes = await hvrAuthFn(
    new Request(`${step.hubOrigin}/api/hvr-auth/confirm`, { headers: { Cookie: consentCookie } }),
    step.ctx,
  );
  assert.equal(confirmGetRes.status, 200);
  const confirmHtml = await confirmGetRes.text();
  const csrf = extractCsrf(confirmHtml);

  const confirmPostReq = postConfirm(step.hubOrigin, consentCookie, {
    csrf,
    decision: opts.decision ?? 'approve',
  });
  const confirmPostRes = await hvrAuthFn(confirmPostReq, step.ctx);
  assert.equal(confirmPostRes.status, 303);
  const location = new URL(confirmPostRes.headers.get('location')!);
  return {
    ...step,
    relayClearCookie,
    consentCookieHeader,
    consentCookie,
    confirmGetRes,
    confirmHtml,
    csrf,
    confirmPostReq,
    confirmPostRes,
    location,
  };
}

test('1. validateHvrCallbackUrl enforces exact /api/auth/google/callback path, loopback-only HTTP, Tailscale/custom HTTPS, and blocks metadata/open-redirect tricks', () => {
  for (const good of [
    'https://hvr.example.test/api/auth/google/callback',
    'https://box.tail1234.ts.net/api/auth/google/callback',
    'https://box.tail1234.ts.net:8443/api/auth/google/callback',
    'https://100.64.10.20:8443/api/auth/google/callback',
    'https://192.168.1.50:8443/api/auth/google/callback',
    'https://[fd7a:115c:a1e0::1]:8443/api/auth/google/callback',
    'https://localhost:8443/api/auth/google/callback',
    'http://localhost/api/auth/google/callback',
    'http://localhost:4321/api/auth/google/callback',
    'http://127.0.0.1:8095/api/auth/google/callback',
    'http://[::1]:9443/api/auth/google/callback',
  ]) {
    assert.equal(validateHvrCallbackUrl(good), good, `accepts ${good}`);
  }
  assert.equal(validateHvrCallbackUrl('http://localhost:80/api/auth/google/callback'), 'http://localhost/api/auth/google/callback');

  for (const bad of [
    'http://hvr.example.test/api/auth/google/callback',
    'http://box.tail1234.ts.net/api/auth/google/callback',
    'http://192.168.1.5:8095/api/auth/google/callback',
    'http://100.64.1.2:8095/api/auth/google/callback',
    'http://127.0.0.2:8095/api/auth/google/callback',
    'http://127.0.0.1.evil.test/api/auth/google/callback',
    'http://localhost:0/api/auth/google/callback',
    'https://169.254.169.254/api/auth/google/callback',
    'https://0.0.0.0/api/auth/google/callback',
    'https://[fe80::1]/api/auth/google/callback',
    'https://metadata.internal/api/auth/google/callback',
    'https://metadata/api/auth/google/callback',
    'https://hvr/api/auth/google/callback',
    'https://user:pass@hvr.example.test/api/auth/google/callback',
    'https://@hvr.example.test/api/auth/google/callback',
    'https://hvr.example.test/api/auth/google/callback?next=1',
    'https://hvr.example.test/api/auth/google/callback?',
    'https://hvr.example.test/api/auth/google/callback#frag',
    'https://hvr.example.test/api/auth/google/callback#',
    'https://hvr.example.test/api/auth/google/callback/',
    'https://hvr.example.test/auth/google/callback',
    'https://hvr.example.test/s9/api/auth/google/callback',
    'https://hvr.example.test/api/../api/auth/google/callback',
    'https://hvr.example.test/api/%2e%2e/auth/google/callback',
    'https://hvr.example.test/api/auth/google\\callback',
    'https://hvr.example.test/api/auth/google/callback\n',
    'javascript:alert(1)',
  ]) {
    assert.equal(validateHvrCallbackUrl(bad), null, `rejects ${bad}`);
  }
});

test('2. Full HVR Hub Relay happy path (dktx #506 contract): public-key, GET start -> callback -> confirmation page -> POST exchange, mandatory PKCE S256, shared Hub account & zero hostLink/sessions', async (t) => {
  const { store, tokenCalls, setClaims } = setupEnv(t);

  // Public key GET + HEAD with caching, exact contract fields, and zero private key leakage
  const headRes = await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key', { method: 'HEAD' }), CTX);
  assert.equal(headRes.status, 200);
  assert.match(headRes.headers.get('cache-control') ?? '', /public, max-age=60/);
  assert.equal((await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key', { method: 'POST' }), CTX)).status, 405);

  const pubRes = await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key'), CTX);
  assert.equal(pubRes.status, 200);
  assert.match(pubRes.headers.get('cache-control') ?? '', /public, max-age=60/);
  const pubJson = (await pubRes.json()) as {
    ok: boolean;
    keyId: string;
    algorithm: string;
    purpose: string;
    domainPrefix: string;
    publicKeyPem: string;
    keys: Array<{ keyId: string; publicKeyPem: string; purpose: string; algorithm: string; active: boolean }>;
    previous: unknown;
  };
  assert.equal(pubJson.ok, true);
  assert.equal(pubJson.keyId, TEST_HVR_AUTH_KEY.keyId);
  assert.equal(pubJson.algorithm, 'Ed25519');
  assert.equal(pubJson.purpose, 'hvr-google-signin-v1');
  assert.equal(pubJson.domainPrefix, 'HNMO-HVR-IDENTITY-V1\n');
  assert.equal(pubJson.publicKeyPem, TEST_HVR_AUTH_KEY.publicPem);
  assert.equal(pubJson.keys.length, 1);
  assert.equal(pubJson.keys[0].active, true);
  assert.equal(pubJson.previous, null);
  assert.equal(JSON.stringify(pubJson).includes('PRIVATE KEY'), false);

  // Full flow WITH mandatory PKCE S256 + explicit Hub confirmation page before issuing relay code
  const flow = await runStartToCallback(setClaims, { alg: 'ES256' });
  assert.match(flow.cookieHeader, /^hnmo_hvr_relay=[^;]+; Path=\/api\/hvr-auth;.*HttpOnly; Secure; SameSite=Lax/);
  assert.equal(flow.gUrl.origin, 'https://accounts.google.com');
  assert.equal(flow.gUrl.searchParams.get('redirect_uri'), 'https://hnmo.au/api/hvr-auth/callback');
  assert.equal(flow.gUrl.searchParams.get('scope'), 'openid email profile');
  assert.equal(flow.gUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(flow.cbRes.status, 303);
  assert.equal(flow.cbRes.headers.get('location'), '/api/hvr-auth/confirm');
  assert.equal(flow.cbRes.headers.get('cache-control'), 'no-store');
  assert.equal(flow.cbRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(flow.cbRes.headers.get('x-robots-tag'), 'noindex');
  assert.match(cookieNamed(flow.cbRes, 'hnmo_hvr_relay'), /^hnmo_hvr_relay=; Path=\/api\/hvr-auth; Max-Age=0/);
  const consentCookieHeader = cookieNamed(flow.cbRes, HVR_CONSENT_COOKIE);
  assert.match(consentCookieHeader, /^hnmo_hvr_consent=[^;]+; Path=\/api\/hvr-auth\/confirm;.*HttpOnly; Secure; SameSite=Lax/);
  assert.equal(tokenCalls[0]?.redirect_uri, 'https://hnmo.au/api/hvr-auth/callback');

  // NO relay code may be minted before explicit user confirmation!
  assert.equal((await store.list({ prefix: 'hvr-auth-code/' })).blobs.length, 0);
  assert.equal((await store.list({ prefix: 'hvr-auth-consent/' })).blobs.length, 1);

  // Replay Google callback fails 403
  assert.equal((await hvrAuthFn(flow.cbReq, CTX)).status, 403);

  // GET confirmation page displays signed-in email, exact receiving origin, EN+VI warning, VPS IP note, and strict security headers
  const consentCookie = consentCookieHeader.split(';')[0];
  const confirmGetRes = await hvrAuthFn(
    new Request('https://hnmo.au/api/hvr-auth/confirm', { headers: { Cookie: consentCookie } }),
    CTX,
  );
  assert.equal(confirmGetRes.status, 200);
  assert.match(confirmGetRes.headers.get('content-type') ?? '', /^text\/html; charset=utf-8/i);
  assert.equal(confirmGetRes.headers.get('cache-control'), 'no-store');
  assert.equal(confirmGetRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(confirmGetRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(confirmGetRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(confirmGetRes.headers.get('x-robots-tag'), 'noindex');
  const csp = confirmGetRes.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /form-action 'self' https:\/\/box\.tail1234\.ts\.net/);
  assert.match(csp, /style-src 'nonce-[A-Za-z0-9+/=]+'/);

  const confirmHtml = await confirmGetRes.text();
  assert.ok(confirmHtml.includes('hvr.operator+ops@gmail.com'), 'shows verified Google email');
  assert.ok(confirmHtml.includes('https://box.tail1234.ts.net'), 'shows receiving host origin');
  assert.ok(confirmHtml.includes('VPS') && confirmHtml.includes('IP'), 'notes VPS IP in sign-in history (EN)');
  assert.ok(confirmHtml.includes('Lịch sử đăng nhập') && confirmHtml.includes('địa chỉ IP của VPS'), 'notes VPS IP in sign-in history (VI)');
  assert.ok(confirmHtml.includes('Xác nhận đăng nhập vào máy chủ HVR'), 'includes Vietnamese title');
  assert.equal(confirmHtml.includes(CTX.ip), false, 'confirmation page must never leak raw client IP');
  assert.equal(confirmHtml.includes('<script'), false, 'confirmation page contains zero script tags');

  const csrf = extractCsrf(confirmHtml);
  const approveReq = postConfirm('https://hnmo.au', consentCookie, { csrf, decision: 'approve' });
  const approveRes = await hvrAuthFn(approveReq, CTX);
  assert.equal(approveRes.status, 303);
  assert.match(cookieNamed(approveRes, HVR_CONSENT_COOKIE), /^hnmo_hvr_consent=; Path=\/api\/hvr-auth\/confirm; Max-Age=0/);
  assert.equal((await store.list({ prefix: 'hvr-auth-consent/' })).blobs.length, 0);

  // Replaying approved consent fails 403
  assert.equal((await hvrAuthFn(postConfirm('https://hnmo.au', consentCookie, { csrf, decision: 'approve' }), CTX)).status, 403);

  // Redirect URL carries ONLY opaque code + state (zero email / PII / assertion)
  const location = new URL(approveRes.headers.get('location')!);
  assert.equal(`${location.origin}${location.pathname}`, flow.callback);
  assert.deepEqual([...location.searchParams.keys()].sort(), ['code', 'state']);
  assert.equal(location.searchParams.get('state'), flow.state);
  const relayCode = location.searchParams.get('code')!;
  assert.ok(relayCode.length >= 16);
  assert.match(confirmHtml, /the HNMO servers linked to your account/);
  assert.match(confirmHtml, /các máy chủ HNMO đã liên kết với tài khoản/);

  // Four computers: a linked one, one whose link was ended, one of somebody else, and one which only names the account.
  const owner = await upsertVerifiedAccount(store, { email: 'hvr.operator+ops@gmail.com', displayName: null, method: 'google', googleSub: 'google-hvr-sub-001', ip: '192.0.2.9' }, new Date());
  const link = (machine: string, accountId: string, active: boolean) => store.setJSON(`host-links/${machine}`, { machine, accountId, active, rev: 1, purpose: 'account' });
  await link('own-server', owner.id, true);
  await link('ended-server', owner.id, false);
  await link('foreign-server', 'somebody-else', true);
  await store.setJSON(`account-host-links/${owner.id}`, { machines: ['own-server', 'ended-server', 'foreign-server', 'gone-server'] });
  for (const machine of ['own-server', 'ended-server', 'foreign-server', 'gone-server']) {
    await store.setJSON(`setups/${machine}`, { machine, at: '2026-12-20T00:00:00Z', version: '1.0.7', ip: '203.0.113.77', country: 'AU', city: 'Parramatta', game: { name: `First ${machine}`, seasons: ['S6', 'Arena'], publicAddress: 'play.example.org' }, host: { name: 'Owner', contact: '0400 000 000' } });
    await store.setJSON(`hosts/${machine}`, { machine, lastSeen: '2026-12-24T00:00:00Z', lastIp: '203.0.113.77', licenceId: 'L-1', latest: { version: '1.0.8', game: { name: `Game ${machine}` } } });
  }

  // Exchange -> { ok: true, keyId, payloadB64, signatureB64 } (base64url, zero hostLink)
  const exRes = await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: relayCode,
    callback: flow.callback,
    nonce: flow.nonce,
    verifier: flow.verifier,
  }, 'https://hnmo.au', { Origin: 'https://box.tail1234.ts.net' }), CTX);
  assert.equal(exRes.status, 200);
  assert.equal(exRes.headers.get('cache-control'), 'no-store');
  const exJson = (await exRes.json()) as { ok: boolean; keyId: string; payloadB64: string; signatureB64: string; hostLink?: unknown };
  assert.equal(exJson.ok, true);
  assert.equal(exJson.keyId, pubJson.keyId);
  assert.deepEqual((exJson as { servers?: unknown }).servers, [
    { machine: 'own-server', name: 'Game own-server', version: '1.0.8', seasons: ['S6', 'Arena'], lastReport: '2026-12-24T00:00:00Z' },
  ], 'only servers linked now, without address, place, contact or licence');
  for (const machine of ['own-server', 'ended-server', 'foreign-server']) await store.delete(`host-links/${machine}`);
  assert.equal(exJson.hostLink, undefined, 'HVR relay must NEVER emit hostLink receipts');
  assert.equal(JSON.stringify(exJson).includes(CTX.ip), false, 'exchange JSON must not echo raw IP');
  assert.match(exJson.payloadB64, /^[A-Za-z0-9_-]+$/);
  assert.match(exJson.signatureB64, /^[A-Za-z0-9_-]+$/);
  assert.equal(Buffer.from(exJson.signatureB64, 'base64url').length, 64);

  const verified = verifyHvrAuthAssertion(
    exJson,
    { callback: flow.callback, nonce: flow.nonce, issuer: 'https://hnmo.au' },
    pubJson.keys,
  );
  assert.equal(verified.ok, true, verified.ok ? '' : verified.reason);
  assert.deepEqual(
    Object.keys(verified.claims).sort(),
    ['aud', 'email', 'emailVerified', 'exp', 'iat', 'iss', 'jti', 'keyId', 'name', 'nbf', 'nonce', 'purpose', 'schemaVersion', 'sub'],
  );
  assert.equal(verified.claims.schemaVersion, 1);
  assert.equal(verified.claims.purpose, 'hvr-google-signin-v1');
  assert.equal(verified.claims.iss, 'https://hnmo.au');
  assert.equal(verified.claims.aud, flow.callback);
  assert.equal(verified.claims.nonce, flow.nonce);
  assert.equal(verified.claims.nbf, verified.claims.iat);
  assert.equal(verified.claims.exp, verified.claims.iat + 120);
  assert.equal(verified.claims.sub, 'google-hvr-sub-001');
  assert.equal(verified.claims.email, 'hvr.operator+ops@gmail.com');
  assert.equal(verified.claims.emailVerified, true);
  assert.equal(verified.claims.name, 'HVR Operator');

  // Unprefixed assertion bytes must fail signature verification
  assert.equal(
    cryptoVerify(null, Buffer.from(exJson.payloadB64, 'base64url'), createPublicKey(pubJson.publicKeyPem), Buffer.from(exJson.signatureB64, 'base64url')),
    false,
  );

  // Relay code replay fails 401
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: relayCode,
    callback: flow.callback,
    nonce: flow.nonce,
    verifier: flow.verifier,
  }), CTX)).status, 401);

  // Strict isolation: zero host-links and zero browser sessions created, exactly 1 Hub account
  assert.equal((await store.list({ prefix: 'host-links/' })).blobs.length, 0);
  assert.equal((await store.list({ prefix: 'account-sessions/' })).blobs.length, 0);
  const firstAccounts = (await store.list({ prefix: 'accounts/' })).blobs;
  assert.equal(firstAccounts.length, 1);
  const firstAccountId = firstAccounts[0].key.replace('accounts/', '');

  // Same Hub account reused across admin-auth!
  const admVerifier = 'a'.repeat(48);
  const admStart = await adminAuthFn(postJson('/api/admin-auth/start', {
    challenge: sha256B64Url(admVerifier),
    nonceHash: sha256B64Url('b'.repeat(48)),
    callbackUrl: 'https://panel.example.test/auth/google/callback',
    state: 'adm_state_' + 'c'.repeat(32),
    machine: MACHINE,
  }), CTX);
  const { relayStartUrl: admRelayUrl } = (await admStart.json()) as { relayStartUrl: string };
  const admRelayRes = await adminAuthFn(new Request(admRelayUrl), CTX);
  const admCookie = admRelayRes.headers.get('set-cookie')!.split(';')[0];
  const admGUrl = new URL(admRelayRes.headers.get('location')!);
  setClaims({ alg: 'RS256', nonce: admGUrl.searchParams.get('nonce')!, email_verified: true });
  const admCbRes = await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?code=gadm&state=${encodeURIComponent(admGUrl.searchParams.get('state')!)}`, {
    headers: { Cookie: admCookie },
  }), CTX);
  const admCode = new URL(admCbRes.headers.get('location')!).searchParams.get('code')!;
  const admExJson = (await (await adminAuthFn(postJson('/api/admin-auth/exchange', {
    code: admCode,
    code_verifier: admVerifier,
    callbackUrl: 'https://panel.example.test/auth/google/callback',
  }), CTX)).json()) as { hostLink: { payload: string } };
  const admLinkClaims = JSON.parse(Buffer.from(admExJson.hostLink.payload, 'base64').toString('utf8')) as { accountId: string };
  assert.equal(admLinkClaims.accountId, firstAccountId, 'hvr-auth and admin-auth must share the same Hub accountId');
  assert.equal((await store.list({ prefix: 'accounts/' })).blobs.length, 1);

  // Full flow on loopback + pre-existing website email-OTP account reuse
  const webAcct = await upsertVerifiedAccount(store, {
    email: 'existing.web@example.com',
    displayName: 'Existing Owner',
    method: 'email',
    ip: '198.51.100.12',
  });
  const pkceLoop = await runStartAndCallback(setClaims, {
    callback: 'http://127.0.0.1:4321/api/auth/google/callback',
    email: 'existing.web@example.com',
    sub: 'google-web-sub-999',
    ip: '198.51.100.13',
  });
  const pkceExRes = await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: pkceLoop.location.searchParams.get('code')!,
    callback: pkceLoop.callback,
    nonce: pkceLoop.nonce,
    verifier: pkceLoop.verifier,
  }), { ip: '198.51.100.13' });
  assert.equal(pkceExRes.status, 200);
  const storedWebAcct = (await store.get(`accounts/${webAcct.id}`, { type: 'json' })) as AccountRecord;
  assert.deepEqual(storedWebAcct.verifiedMethods.sort(), ['email', 'google']);
  const gPtr = (await store.get(`accounts-by-google/${accountHash('google', 'google-web-sub-999')}`, { type: 'json' })) as { accountId: string };
  assert.equal(gPtr.accountId, webAcct.id);

  // Branch preview origin keeps redirect_uri on preview host while assertion iss stays canonical https://hnmo.au
  const branchOrigin = 'https://feat-hvr-auth--hnmobug.netlify.app';
  const branchFlow = await runStartAndCallback(setClaims, { hubOrigin: branchOrigin, ip: '198.51.100.14' });
  assert.equal(branchFlow.gUrl.searchParams.get('redirect_uri'), `${branchOrigin}/api/hvr-auth/callback`);
  const branchEx = (await (await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: branchFlow.location.searchParams.get('code')!,
    callback: branchFlow.callback,
    nonce: branchFlow.nonce,
    verifier: branchFlow.verifier,
  }, branchOrigin), { ip: '198.51.100.14' })).json()) as { payloadB64: string; signatureB64: string; keyId: string };
  const branchVer = verifyHvrAuthAssertion(
    branchEx,
    { callback: branchFlow.callback, nonce: branchFlow.nonce, issuer: 'https://hnmo.au' },
    pubJson.keys,
  );
  assert.equal(branchVer.ok, true);
  assert.equal(branchVer.claims.iss, 'https://hnmo.au');
});

test('3. Security negative controls: generic signin_refused error, consent CSRF/cancel/XSS/expiry, mandatory PKCE S256, bad origin/callback, nonce/replay, cookie isolation, unverified email, 503 & 429 rate limits', async (t) => {
  const { store, setClaims } = setupEnv(t);
  const validChallenge = sha256B64Url('p'.repeat(48));

  // 3a: Disabled account gets 302 <callback>?error=signin_refused&state=<state> (never account_disabled; no code, no consent, no signInHistory mutation)
  const disabledAcct = await upsertVerifiedAccount(store, {
    email: 'disabled.hvr@example.com',
    method: 'google',
    googleSub: 'google-disabled-sub',
    ip: '198.51.100.50',
  });
  await store.setJSON(`accounts/${disabledAcct.id}`, { ...disabledAcct, disabledAt: new Date().toISOString() });
  const beforeHistoryLen = disabledAcct.signInHistory?.length ?? 0;

  const disStep = await runStartToCallback(setClaims, {
    email: 'disabled.hvr@example.com',
    sub: 'google-disabled-sub',
    ip: '198.51.100.51',
  });
  assert.equal(disStep.cbRes.status, 302);
  const disLocRaw = disStep.cbRes.headers.get('location')!;
  const disLoc = new URL(disLocRaw);
  assert.equal(`${disLoc.origin}${disLoc.pathname}`, disStep.callback);
  assert.equal(disLoc.searchParams.get('error'), HVR_GENERIC_REFUSAL_ERROR);
  assert.equal(disLocRaw.includes('account_disabled'), false, 'must never disclose account_disabled on redirect URL');
  assert.equal(disLoc.searchParams.get('state'), disStep.state);
  assert.equal(disLoc.searchParams.get('code'), null);
  assert.equal((await store.list({ prefix: 'hvr-auth-consent/' })).blobs.length, 0);
  const afterDisAcct = (await store.get(`accounts/${disabledAcct.id}`, { type: 'json' })) as AccountRecord;
  assert.equal(afterDisAcct.signInHistory?.length ?? 0, beforeHistoryLen);

  // Disabled account race AFTER callback, BEFORE confirm approve -> 303 signin_refused (no account_disabled, no code)
  const raceConfirm = await runStartToCallback(setClaims, {
    email: 'race.confirm@example.com',
    sub: 'google-race-confirm-sub',
    ip: '198.51.100.51',
  });
  const raceConfirmCookie = cookieNamed(raceConfirm.cbRes, HVR_CONSENT_COOKIE).split(';')[0];
  const raceConfirmHtml = await (await hvrAuthFn(
    new Request('https://hnmo.au/api/hvr-auth/confirm', { headers: { Cookie: raceConfirmCookie } }),
    raceConfirm.ctx,
  )).text();
  const raceConfirmAcct = await upsertVerifiedAccount(store, {
    email: 'race.confirm@example.com',
    method: 'google',
    googleSub: 'google-race-confirm-sub',
    ip: '198.51.100.51',
  });
  await store.setJSON(`accounts/${raceConfirmAcct.id}`, { ...raceConfirmAcct, disabledAt: new Date().toISOString() });
  const raceConfirmRes = await hvrAuthFn(postConfirm('https://hnmo.au', raceConfirmCookie, {
    csrf: extractCsrf(raceConfirmHtml),
    decision: 'approve',
  }), raceConfirm.ctx);
  assert.equal(raceConfirmRes.status, 303);
  const raceConfirmLocRaw = raceConfirmRes.headers.get('location')!;
  assert.equal(new URL(raceConfirmLocRaw).searchParams.get('error'), HVR_GENERIC_REFUSAL_ERROR);
  assert.equal(raceConfirmLocRaw.includes('account_disabled'), false);
  assert.equal(new URL(raceConfirmLocRaw).searchParams.get('code'), null);

  // Disabled account race AFTER confirm approve, BEFORE exchange -> 403 signin_refused
  const raceFlow = await runStartAndCallback(setClaims, {
    email: 'race.disable@example.com',
    sub: 'google-race-sub',
    ip: '198.51.100.52',
  });
  const raceAcct = await upsertVerifiedAccount(store, {
    email: 'race.disable@example.com',
    method: 'google',
    googleSub: 'google-race-sub',
    ip: '198.51.100.52',
  });
  await store.setJSON(`accounts/${raceAcct.id}`, { ...raceAcct, disabledAt: new Date().toISOString() });
  const raceEx = await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: raceFlow.location.searchParams.get('code')!,
    callback: raceFlow.callback,
    nonce: raceFlow.nonce,
    verifier: raceFlow.verifier,
  }), { ip: '198.51.100.52' });
  assert.equal(raceEx.status, 403);
  assert.equal(((await raceEx.json()) as { error: string }).error, HVR_GENERIC_REFUSAL_ERROR);

  // 3b: Confirmation page cancel, cross-origin/fetch-site/content-type/CSRF/expiry guards, and HTML escaping
  const cancelFlow = await runStartAndCallback(setClaims, { decision: 'cancel', ip: '198.51.100.52' });
  assert.equal(`${cancelFlow.location.origin}${cancelFlow.location.pathname}`, cancelFlow.callback);
  assert.equal(cancelFlow.location.searchParams.get('error'), HVR_GENERIC_REFUSAL_ERROR);
  assert.equal(cancelFlow.location.searchParams.get('state'), cancelFlow.state);
  assert.equal(cancelFlow.location.searchParams.get('code'), null);
  assert.equal((await hvrAuthFn(postConfirm(cancelFlow.hubOrigin, cancelFlow.consentCookie, { csrf: cancelFlow.csrf, decision: 'cancel' }), cancelFlow.ctx)).status, 403);

  const guardStep = await runStartToCallback(setClaims, { ip: '198.51.100.53' });
  const guardCookie = cookieNamed(guardStep.cbRes, HVR_CONSENT_COOKIE).split(';')[0];
  const guardHtml = await (await hvrAuthFn(
    new Request('https://hnmo.au/api/hvr-auth/confirm', { headers: { Cookie: guardCookie } }),
    guardStep.ctx,
  )).text();
  const guardCsrf = extractCsrf(guardHtml);
  // Missing / forged cookie rejected 403
  assert.equal((await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/confirm'), guardStep.ctx)).status, 403);
  assert.equal((await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/confirm', {
    headers: { Cookie: `${HVR_CONSENT_COOKIE}=tampered.token` },
  }), guardStep.ctx)).status, 403);
  // Wrong HTTP method rejected 405
  assert.equal((await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/confirm', { method: 'PUT' }), guardStep.ctx)).status, 405);
  // Cross-origin POST & Sec-Fetch-Site: cross-site refused 403 without burning valid consent
  assert.equal((await hvrAuthFn(postConfirm('https://hnmo.au', guardCookie, { csrf: guardCsrf, decision: 'approve' }, { Origin: 'https://evil.example.test' }), guardStep.ctx)).status, 403);
  assert.equal((await hvrAuthFn(postConfirm('https://hnmo.au', guardCookie, { csrf: guardCsrf, decision: 'approve' }, { 'Sec-Fetch-Site': 'cross-site' }), guardStep.ctx)).status, 403);
  // Non-form content-type refused 400 without burning valid consent
  assert.equal((await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: guardCookie, Origin: 'https://hnmo.au' },
    body: JSON.stringify({ csrf: guardCsrf, decision: 'approve' }),
  }), guardStep.ctx)).status, 400);
  // Bad CSRF token refused 403 AND burns consent so subsequent valid CSRF cannot replay
  assert.equal((await hvrAuthFn(postConfirm('https://hnmo.au', guardCookie, { csrf: 'z'.repeat(32), decision: 'approve' }), guardStep.ctx)).status, 403);
  assert.equal((await hvrAuthFn(postConfirm('https://hnmo.au', guardCookie, { csrf: guardCsrf, decision: 'approve' }), guardStep.ctx)).status, 403);
  assert.equal((await store.list({ prefix: 'hvr-auth-code/' })).blobs.length, 0);

  // Expired consent refused 403
  const expConsentStep = await runStartToCallback(setClaims, { ip: '198.51.100.53' });
  const expConsentCookie = cookieNamed(expConsentStep.cbRes, HVR_CONSENT_COOKIE).split(';')[0];
  const consentBlobs = (await store.list({ prefix: 'hvr-auth-consent/' })).blobs;
  assert.equal(consentBlobs.length, 1);
  const storedConsent = (await store.get(consentBlobs[0].key, { type: 'json' })) as HvrConsentRecord;
  await store.setJSON(consentBlobs[0].key, { ...storedConsent, expiresAt: new Date(Date.now() - 1000).toISOString() });
  assert.equal((await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/confirm', {
    headers: { Cookie: expConsentCookie },
  }), expConsentStep.ctx)).status, 403);

  // HTML escaping check on confirmation page renderer
  const xssHtml = renderHvrConsentPage({
    email: 'a"<script>alert(1)</script>\'@example.com',
    callback: 'https://box.tail1234.ts.net/api/auth/google/callback',
    csrf: 'c"onfocus=alert(2)\'<>',
    styleNonce: 'n"<>',
  });
  assert.equal(xssHtml.includes('<script>'), false);
  assert.ok(xssHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;&#39;@example.com'));
  assert.ok(xssHtml.includes('value="c&quot;onfocus=alert(2)&#39;&lt;&gt;"'));
  assert.ok(xssHtml.includes('nonce="n&quot;&lt;&gt;"'));

  // 3c: Bad Origin on exchange refused 403 without burning valid code
  const origFlow = await runStartAndCallback(setClaims, { ip: '198.51.100.53' });
  const originCode = origFlow.location.searchParams.get('code')!;
  const badExOrigin = await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: originCode,
    callback: origFlow.callback,
    nonce: origFlow.nonce,
    verifier: origFlow.verifier,
  }, 'https://hnmo.au', { Origin: 'https://evil.example.test' }), { ip: '198.51.100.53' });
  assert.equal(badExOrigin.status, 403);
  assert.equal(((await badExOrigin.json()) as { error: string }).error, 'invalid-origin');
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: originCode,
    callback: origFlow.callback,
    nonce: origFlow.nonce,
    verifier: origFlow.verifier,
  }), { ip: '198.51.100.53' })).status, 200);

  // 3d: Mandatory PKCE on /exchange — missing verifier (400), malformed verifier (400), and wrong verifier (401) all consume code!
  const missPkceFlow = await runStartAndCallback(setClaims, { ip: '198.51.100.54' });
  const missPkceCode = missPkceFlow.location.searchParams.get('code')!;
  const missRes = await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: missPkceCode,
    callback: missPkceFlow.callback,
    nonce: missPkceFlow.nonce,
  }), { ip: '198.51.100.54' });
  assert.equal(missRes.status, 400);
  assert.equal(((await missRes.json()) as { error: string }).error, 'invalid-pkce-verifier');
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: missPkceCode,
    callback: missPkceFlow.callback,
    nonce: missPkceFlow.nonce,
    verifier: missPkceFlow.verifier,
  }), { ip: '198.51.100.54' })).status, 401);

  const badFmtFlow = await runStartAndCallback(setClaims, { ip: '198.51.100.54' });
  const badFmtCode = badFmtFlow.location.searchParams.get('code')!;
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: badFmtCode,
    callback: badFmtFlow.callback,
    nonce: badFmtFlow.nonce,
    verifier: 'short',
  }), { ip: '198.51.100.54' })).status, 400);
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: badFmtCode,
    callback: badFmtFlow.callback,
    nonce: badFmtFlow.nonce,
    verifier: badFmtFlow.verifier,
  }), { ip: '198.51.100.54' })).status, 401);

  const pkceFlow = await runStartAndCallback(setClaims, { ip: '198.51.100.54' });
  const pkceCode = pkceFlow.location.searchParams.get('code')!;
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: pkceCode,
    callback: pkceFlow.callback,
    nonce: pkceFlow.nonce,
    verifier: 'w'.repeat(48),
  }), { ip: '198.51.100.54' })).status, 401);
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: pkceCode,
    callback: pkceFlow.callback,
    nonce: pkceFlow.nonce,
    verifier: pkceFlow.verifier,
  }), { ip: '198.51.100.54' })).status, 401);

  // 3e: Mismatched callback or nonce at exchange returns 401 AND consumes code
  const misCb = await runStartAndCallback(setClaims, { ip: '198.51.100.55' });
  const misCbCode = misCb.location.searchParams.get('code')!;
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: misCbCode,
    callback: 'https://other.example.test/api/auth/google/callback',
    nonce: misCb.nonce,
    verifier: misCb.verifier,
  }), { ip: '198.51.100.55' })).status, 401);
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: misCbCode,
    callback: misCb.callback,
    nonce: misCb.nonce,
    verifier: misCb.verifier,
  }), { ip: '198.51.100.55' })).status, 401);

  const misNonce = await runStartAndCallback(setClaims, { ip: '198.51.100.56' });
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: misNonce.location.searchParams.get('code')!,
    callback: misNonce.callback,
    nonce: 'wrong_nonce_' + 'x'.repeat(24),
    verifier: misNonce.verifier,
  }), { ip: '198.51.100.56' })).status, 401);

  // 3f: Expired state and expired relay code refused
  const sExp = await hvrAuthFn(new Request(startUrl('https://hnmo.au', {
    callback: 'https://box.tail1234.ts.net/api/auth/google/callback',
    state: 'st_' + 's'.repeat(24),
    nonce: 'nc_' + 'n'.repeat(24),
    code_challenge: validChallenge,
    code_challenge_method: 'S256',
  })), { ip: '198.51.100.57' });
  const gExpState = new URL(sExp.headers.get('location')!).searchParams.get('state')!;
  const rawState = (await store.get(`hvr-auth-state/${gExpState}`, { type: 'json' })) as HvrOAuthStateRecord;
  await store.setJSON(`hvr-auth-state/${gExpState}`, { ...rawState, expiresAt: new Date(Date.now() - 1000).toISOString() });
  assert.equal((await hvrAuthFn(new Request(`https://hnmo.au/api/hvr-auth/callback?code=g&state=${encodeURIComponent(gExpState)}`, {
    headers: { Cookie: sExp.headers.get('set-cookie')!.split(';')[0] },
  }), { ip: '198.51.100.57' })).status, 403);

  const expCodeFlow = await runStartAndCallback(setClaims, { ip: '198.51.100.58' });
  const expCode = expCodeFlow.location.searchParams.get('code')!;
  const expCodeHash = hvrDigest('relay-code', expCode);
  const rawCode = (await store.get(`hvr-auth-code/${expCodeHash}`, { type: 'json' })) as Record<string, unknown>;
  await store.setJSON(`hvr-auth-code/${expCodeHash}`, { ...rawCode, expiresAt: new Date(Date.now() - 1000).toISOString() });
  assert.equal((await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: expCode,
    callback: expCodeFlow.callback,
    nonce: expCodeFlow.nonce,
    verifier: expCodeFlow.verifier,
  }), { ip: '198.51.100.58' })).status, 401);

  // 3g: Missing cookie / admin-auth cookie rejected 403, unverified email rejected 403, Google cancel redirects safely, HKDF purpose check
  const s3g = await hvrAuthFn(new Request(startUrl('https://hnmo.au', {
    callback: 'https://box.tail1234.ts.net/api/auth/google/callback',
    state: 'st_' + 'f'.repeat(24),
    nonce: 'nc_' + 'f'.repeat(24),
    code_challenge: validChallenge,
    code_challenge_method: 'S256',
  })), { ip: '198.51.100.59' });
  const c3g = s3g.headers.get('set-cookie')!.split(';')[0];
  const gState3g = new URL(s3g.headers.get('location')!).searchParams.get('state')!;
  const gNonce3g = new URL(s3g.headers.get('location')!).searchParams.get('nonce')!;
  const stateRec = (await store.get(`hvr-auth-state/${gState3g}`, { type: 'json' })) as HvrOAuthStateRecord;
  assert.equal(stateRec.googleVerifierSealed.purpose, 'hvr-auth');
  assert.ok(unwrapPurposeSecret('hvr-auth', stateRec.googleVerifierSealed).length >= 32);
  assert.throws(() => unwrapPurposeSecret('admin-auth', stateRec.googleVerifierSealed));

  const forgedAdminCookie = `hnmo_hvr_relay=${encodeURIComponent(signAdminCookieValue({ s: gState3g, b: 'secret', exp: Date.now() + 60_000 }))}`;
  assert.equal((await hvrAuthFn(new Request(`https://hnmo.au/api/hvr-auth/callback?code=g&state=${encodeURIComponent(gState3g)}`), { ip: '198.51.100.59' })).status, 403);
  assert.equal((await hvrAuthFn(new Request(`https://hnmo.au/api/hvr-auth/callback?code=g&state=${encodeURIComponent(gState3g)}`, {
    headers: { Cookie: forgedAdminCookie },
  }), { ip: '198.51.100.59' })).status, 403);
  setClaims({ nonce: gNonce3g, email_verified: false });
  assert.equal((await hvrAuthFn(new Request(`https://hnmo.au/api/hvr-auth/callback?code=g&state=${encodeURIComponent(gState3g)}`, {
    headers: { Cookie: c3g },
  }), { ip: '198.51.100.59' })).status, 403);

  const sCancel = await hvrAuthFn(new Request(startUrl('https://hnmo.au', {
    callback: 'https://box.tail1234.ts.net/api/auth/google/callback',
    state: 'st_' + 'c'.repeat(24),
    nonce: 'nc_' + 'c'.repeat(24),
    code_challenge: validChallenge,
    code_challenge_method: 'S256',
  })), { ip: '198.51.100.60' });
  const cancelRes = await hvrAuthFn(new Request(`https://hnmo.au/api/hvr-auth/callback?error=access_denied&state=${encodeURIComponent(new URL(sCancel.headers.get('location')!).searchParams.get('state')!)}`, {
    headers: { Cookie: sCancel.headers.get('set-cookie')!.split(';')[0] },
  }), { ip: '198.51.100.60' });
  assert.equal(cancelRes.status, 302);
  assert.equal(new URL(cancelRes.headers.get('location')!).searchParams.get('error'), 'access_denied');

  // 3h: Bad /start parameters (no open redirect!) & missing/invalid/non-S256 PKCE refused 400
  for (const badParams of [
    { callback: 'http://evil.example.test/api/auth/google/callback', state: 's'.repeat(24), nonce: 'n'.repeat(24), code_challenge: validChallenge, code_challenge_method: 'S256' },
    { callback: 'https://box.tail1234.ts.net/wrong', state: 's'.repeat(24), nonce: 'n'.repeat(24), code_challenge: validChallenge, code_challenge_method: 'S256' },
    { callback: 'https://box.tail1234.ts.net/api/auth/google/callback', state: 'short', nonce: 'n'.repeat(24), code_challenge: validChallenge, code_challenge_method: 'S256' },
    { callback: 'https://box.tail1234.ts.net/api/auth/google/callback', state: 's'.repeat(24), nonce: 'short', code_challenge: validChallenge, code_challenge_method: 'S256' },
    { callback: 'https://box.tail1234.ts.net/api/auth/google/callback', state: 's'.repeat(24), nonce: 'n'.repeat(24) },
    { callback: 'https://box.tail1234.ts.net/api/auth/google/callback', state: 's'.repeat(24), nonce: 'n'.repeat(24), code_challenge: validChallenge },
    { callback: 'https://box.tail1234.ts.net/api/auth/google/callback', state: 's'.repeat(24), nonce: 'n'.repeat(24), code_challenge_method: 'S256' },
    { callback: 'https://box.tail1234.ts.net/api/auth/google/callback', state: 's'.repeat(24), nonce: 'n'.repeat(24), code_challenge: validChallenge, code_challenge_method: 'plain' },
    { callback: 'https://box.tail1234.ts.net/api/auth/google/callback', state: 's'.repeat(24), nonce: 'n'.repeat(24), code_challenge: validChallenge, code_challenge_method: 's256' },
    { callback: 'https://box.tail1234.ts.net/api/auth/google/callback', state: 's'.repeat(24), nonce: 'n'.repeat(24), code_challenge: 'a'.repeat(42), code_challenge_method: 'S256' },
  ]) {
    assert.equal((await hvrAuthFn(new Request(startUrl('https://hnmo.au', badParams)), { ip: '198.51.100.61' })).status, 400);
  }

  // 3i: Missing required env fails closed 503
  for (const missingKey of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'LICENCE_KEY_SECRET'] as const) {
    const prev = process.env[missingKey];
    delete process.env[missingKey];
    assert.equal((await hvrAuthFn(new Request(startUrl('https://hnmo.au', {
      callback: 'https://box.tail1234.ts.net/api/auth/google/callback',
      state: 's'.repeat(24),
      nonce: 'n'.repeat(24),
      code_challenge: validChallenge,
      code_challenge_method: 'S256',
    })), { ip: '198.51.100.62' })).status, 503, `missing ${missingKey}`);
    process.env[missingKey] = prev;
  }

  // 3j: Rate limits (429 + Retry-After) enforced on start, callback, confirm, and exchange
  const hitLimit = async (label: string, fn: () => Promise<Response>) => {
    let limited: Response | null = null;
    for (let i = 0; i < 35; i++) {
      const r = await fn();
      if (r.status === 429) {
        limited = r;
        break;
      }
    }
    assert.ok(limited, `expected 429 for ${label}`);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  };
  await hitLimit('start', () => hvrAuthFn(new Request(startUrl('https://hnmo.au', {
    callback: 'https://box.tail1234.ts.net/api/auth/google/callback',
    state: 's'.repeat(24),
    nonce: 'n'.repeat(24),
    code_challenge: validChallenge,
    code_challenge_method: 'S256',
  })), { ip: '198.51.100.70' }));
  await hitLimit('callback', () => hvrAuthFn(new Request(`https://hnmo.au/api/hvr-auth/callback?code=c&state=${'s'.repeat(24)}`), { ip: '198.51.100.71' }));
  await hitLimit('confirm', () => hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/confirm'), { ip: '198.51.100.73' }));
  await hitLimit('exchange', () => hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: 'x'.repeat(24),
    callback: 'https://box.tail1234.ts.net/api/auth/google/callback',
    nonce: 'n'.repeat(24),
    verifier: 'v'.repeat(48),
  }), { ip: '198.51.100.72' }));

  // 3k: Cleanup removes expired ephemera (state, consent, code) and keeps fresh ones
  await store.setJSON('hvr-auth-state/old', { expiresAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
  await store.setJSON('hvr-auth-consent/old', { expiresAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
  await store.setJSON('hvr-auth-code/old', { expiresAt: new Date(Date.now() - 25 * 3600_000).toISOString() });
  await store.setJSON('hvr-auth-state/fresh', { expiresAt: new Date(Date.now() + 60_000).toISOString() });
  await store.setJSON('hvr-auth-consent/fresh', { expiresAt: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(await cleanupHvrAuthEphemera(store, new Date()), 3);
  assert.notEqual(await store.get('hvr-auth-state/fresh'), null);
  assert.notEqual(await store.get('hvr-auth-consent/fresh'), null);

  // 3l: netlify.toml configures no-store on /api/hvr-auth/* and public caching on /api/hvr-auth/public-key
  const toml = readFileSync(join(import.meta.dirname, '..', 'netlify.toml'), 'utf8');
  assert.match(toml, /for\s*=\s*"\/api\/hvr-auth\/\*"[\s\S]*Cache-Control\s*=\s*"no-store"/);
  assert.match(toml, /for\s*=\s*"\/api\/hvr-auth\/public-key"[\s\S]*Cache-Control\s*=\s*"public, max-age=60/);
  assert.doesNotMatch(toml, /\/auth\/hvr-relay/);
});

test('4. Dedicated key isolation, auto-create/rotation grace, inventory registration & cross-purpose negative controls', async (t) => {
  const { store, setClaims } = setupEnv(t, { HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM: undefined, LICENCE_KEY_SECRET: '' });
  const storedLic = makeEdPemPair();
  const storedRel = makeEdPemPair();
  await store.setJSON('keys/licence', { publicPem: storedLic.publicPem, iv: 'aQ==', tag: 'dA==', data: 'ZA==', made: new Date().toISOString() });
  await store.setJSON(RELEASE_KEY, { publicPem: storedRel.publicPem, iv: 'aQ==', tag: 'dA==', data: 'ZA==', made: new Date().toISOString() });

  // 4a: Fail closed when no env key and no LICENCE_KEY_SECRET
  assert.equal((await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key'), CTX)).status, 404);
  assert.equal((await hvrAuthFn(new Request(startUrl('https://hnmo.au', {
    callback: 'https://box.tail1234.ts.net/api/auth/google/callback',
    state: 's'.repeat(24),
    nonce: 'n'.repeat(24),
    code_challenge: sha256B64Url('k'.repeat(48)),
    code_challenge_method: 'S256',
  })), CTX)).status, 503);

  // Restore LICENCE_KEY_SECRET -> rejects malformed, RSA, public-only, mismatched public PEM, and ANY reused key
  process.env.LICENCE_KEY_SECRET = BASE_ENV.LICENCE_KEY_SECRET;
  const rsaPrivPem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  for (const badKey of [
    'not-a-pem',
    rsaPrivPem,
    TEST_HVR_AUTH_KEY.publicPem,
    TEST_PACKAGE_KEY.privatePem,
    TEST_ADMIN_KEY.privatePem,
    TEST_HVR_RELEASE_KEY.privatePem,
    TEST_HUB_LINK_KEY.privatePem,
    storedLic.privatePem,
    storedRel.privatePem,
  ]) {
    process.env.HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM = badKey;
    assert.equal((await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key'), CTX)).status, 404);
    assert.equal((await hvrAuthFn(new Request(startUrl('https://hnmo.au', {
      callback: 'https://box.tail1234.ts.net/api/auth/google/callback',
      state: 's'.repeat(24),
      nonce: 'n'.repeat(24),
      code_challenge: sha256B64Url('k'.repeat(48)),
      code_challenge_method: 'S256',
    })), CTX)).status, 503);
  }
  assert.ok(buildKey().includes('BEGIN PUBLIC KEY'));

  process.env.HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM = TEST_HVR_AUTH_KEY.privatePem;
  process.env.HUB_HVR_AUTH_SIGNING_PUBLIC_KEY_PEM = TEST_ADMIN_KEY.publicPem;
  assert.equal((await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key'), CTX)).status, 404);
  delete process.env.HUB_HVR_AUTH_SIGNING_PUBLIC_KEY_PEM;

  // 4b: Auto-create & rotate Blob key exposes new active key + retired previous key inside grace window, then drops expired retired key
  delete process.env.HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM;
  const autoPub1 = (await (await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key'), CTX)).json()) as {
    keyId: string;
    publicKeyPem: string;
  };
  assert.notEqual(autoPub1.keyId, TEST_ADMIN_KEY.keyId);
  assert.notEqual(autoPub1.keyId, TEST_HVR_RELEASE_KEY.keyId);
  assert.notEqual(autoPub1.keyId, TEST_HUB_LINK_KEY.keyId);

  const rotated = await rotateManagedEd25519Key(store, 'hvr-auth', 'dev-rot-1');
  assert.notEqual(rotated.key.keyId, autoPub1.keyId);
  const afterRotPub = (await (await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key'), CTX)).json()) as {
    keyId: string;
    keys: Array<{ keyId: string; active: boolean }>;
    previous: { keyId: string; publicKeyPem: string; retiredAt: string } | null;
  };
  assert.equal(afterRotPub.keyId, rotated.key.keyId);
  assert.equal(afterRotPub.keys.length, 2);
  assert.equal(afterRotPub.keys[0].active, true);
  assert.equal(afterRotPub.keys[1].keyId, autoPub1.keyId);
  assert.equal(afterRotPub.keys[1].active, false);
  assert.equal(afterRotPub.previous?.keyId, autoPub1.keyId);

  const histRaw = (await store.get(HVR_AUTH_HISTORY_KEY, { type: 'json' })) as Array<Record<string, unknown>>;
  await store.setJSON(HVR_AUTH_HISTORY_KEY, histRaw.map((e) => ({
    ...e,
    retiredAt: new Date(Date.now() - HVR_AUTH_RETIRED_GRACE_MS - 60_000).toISOString(),
  })));
  const afterGracePub = (await (await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key'), CTX)).json()) as {
    keys: Array<{ keyId: string }>;
    previous: unknown;
  };
  assert.equal(afterGracePub.keys.length, 1);
  assert.equal(afterGracePub.previous, null);

  // 4c: Restore dedicated env key with escaped newlines and verify keys-secrets inventory registers key-hvr-auth without leaking secrets
  process.env.HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM = TEST_HVR_AUTH_KEY.privatePem.replace(/\n/g, '\\n');
  const inv = await buildKeysAndSecretsInventory(store);
  const hvrAuthRow = inv.inventory.find((r) => r.id === 'key-hvr-auth');
  assert.ok(hvrAuthRow, 'keys-secrets inventory must include key-hvr-auth');
  assert.equal(hvrAuthRow.rotatePurpose, 'hvr-auth');
  assert.equal(hvrAuthRow.keyId, TEST_HVR_AUTH_KEY.keyId);
  assert.ok(hvrAuthRow.purpose.en && hvrAuthRow.purpose.vi);
  assert.equal(JSON.stringify(inv).includes('PRIVATE KEY'), false);

  // 4d: MANDATORY CROSS-PURPOSE NEGATIVE CONTROLS
  const hvrFlow = await runStartAndCallback(setClaims, { ip: '198.51.100.90' });
  const hvrEx = (await (await hvrAuthFn(postJson('/api/hvr-auth/exchange', {
    code: hvrFlow.location.searchParams.get('code')!,
    callback: hvrFlow.callback,
    nonce: hvrFlow.nonce,
    verifier: hvrFlow.verifier,
  }), { ip: '198.51.100.90' })).json()) as { ok: boolean; keyId: string; payloadB64: string; signatureB64: string };

  const admVerifier = 'z'.repeat(48);
  const admNonceHash = sha256B64Url('y'.repeat(48));
  const admCallbackUrl = 'https://panel.example.test/auth/google/callback';
  const admStart = await adminAuthFn(postJson('/api/admin-auth/start', {
    challenge: sha256B64Url(admVerifier),
    nonceHash: admNonceHash,
    callbackUrl: admCallbackUrl,
    state: 'adm_cross_' + 'x'.repeat(32),
    machine: MACHINE,
  }), { ip: '198.51.100.91' });
  const { relayStartUrl: admRelayUrl } = (await admStart.json()) as { relayStartUrl: string };
  const admRelayRes = await adminAuthFn(new Request(admRelayUrl), { ip: '198.51.100.91' });
  const admCookie = admRelayRes.headers.get('set-cookie')!.split(';')[0];
  const admGUrl = new URL(admRelayRes.headers.get('location')!);
  setClaims({ nonce: admGUrl.searchParams.get('nonce')!, email_verified: true });
  const admCbRes = await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?code=gx&state=${encodeURIComponent(admGUrl.searchParams.get('state')!)}`, {
    headers: { Cookie: admCookie },
  }), { ip: '198.51.100.91' });
  const admCode = new URL(admCbRes.headers.get('location')!).searchParams.get('code')!;
  const admEx = (await (await adminAuthFn(postJson('/api/admin-auth/exchange', {
    code: admCode,
    code_verifier: admVerifier,
    callbackUrl: admCallbackUrl,
  }), { ip: '198.51.100.91' })).json()) as { payload: string; signature: string; keyId: string; purpose: string };

  // Sanity: each passes its own verifier
  assert.equal(
    verifyHvrAuthAssertion(
      hvrEx,
      { callback: hvrFlow.callback, nonce: hvrFlow.nonce },
      [{ keyId: TEST_HVR_AUTH_KEY.keyId, publicKeyPem: TEST_HVR_AUTH_KEY.publicPem, purpose: HVR_AUTH_PURPOSE }],
    ).ok,
    true,
  );
  assert.equal(
    verifyAdminAuthAssertionContract(
      admEx,
      { callbackUrl: admCallbackUrl, nonceHash: admNonceHash },
      TEST_ADMIN_KEY.publicPem,
      TEST_ADMIN_KEY.keyId,
    ).ok,
    true,
  );

  // Negative Control A: admin-auth assertion (HNMO-ADMIN-AUTH-V1\n, purpose: "admin") REFUSED by HVR verifier
  const admAsB64Url = {
    keyId: admEx.keyId,
    payloadB64: Buffer.from(admEx.payload, 'base64').toString('base64url'),
    signatureB64: Buffer.from(admEx.signature, 'base64').toString('base64url'),
  };
  assert.equal(
    verifyHvrAuthAssertion(
      admAsB64Url,
      { callback: admCallbackUrl, nonce: admNonceHash },
      [{ keyId: TEST_HVR_AUTH_KEY.keyId, publicKeyPem: TEST_HVR_AUTH_KEY.publicPem, purpose: HVR_AUTH_PURPOSE }],
    ).ok,
    false,
  );
  expectFail(
    verifyHvrAuthAssertion(
      admAsB64Url,
      { callback: admCallbackUrl, nonce: admNonceHash },
      [{ keyId: TEST_ADMIN_KEY.keyId, publicKeyPem: TEST_ADMIN_KEY.publicPem }],
    ),
    'invalid-signature',
    'admin-auth domain prefix HNMO-ADMIN-AUTH-V1 must fail HVR domain prefix HNMO-HVR-IDENTITY-V1',
  );
  const admClaimsWithHvrKid = Buffer.from(JSON.stringify({
    ...(JSON.parse(Buffer.from(admEx.payload, 'base64').toString('utf8')) as Record<string, unknown>),
    keyId: TEST_HVR_AUTH_KEY.keyId,
  }), 'utf8');
  const admResignedWithHvr = cryptoSign(
    null,
    Buffer.concat([Buffer.from(HVR_AUTH_SIGN_DOMAIN, 'utf8'), admClaimsWithHvrKid]),
    TEST_HVR_AUTH_KEY.privateKey,
  ).toString('base64url');
  expectFail(
    verifyHvrAuthAssertion(
      { keyId: TEST_HVR_AUTH_KEY.keyId, payloadB64: admClaimsWithHvrKid.toString('base64url'), signatureB64: admResignedWithHvr },
      { callback: admCallbackUrl, nonce: admNonceHash },
      [{ keyId: TEST_HVR_AUTH_KEY.keyId, publicKeyPem: TEST_HVR_AUTH_KEY.publicPem, purpose: HVR_AUTH_PURPOSE }],
    ),
    'wrong-schema-version',
    'admin-auth assertion claims must be refused even if re-signed with HVR key and domain',
  );

  // Negative Control B: hvr-auth assertion (HNMO-HVR-IDENTITY-V1\n, purpose: "hvr-google-signin-v1") REFUSED by admin-auth verifier
  assert.equal(
    verifyAdminAuthAssertionContract(
      hvrEx,
      { callbackUrl: hvrFlow.callback, nonceHash: hvrFlow.nonce },
      TEST_ADMIN_KEY.publicPem,
      TEST_ADMIN_KEY.keyId,
    ).ok,
    false,
  );
  expectFail(
    verifyAdminAuthAssertionContract(
      hvrEx,
      { callbackUrl: hvrFlow.callback, nonceHash: hvrFlow.nonce },
      TEST_HVR_AUTH_KEY.publicPem,
      TEST_HVR_AUTH_KEY.keyId,
    ),
    'invalid-signature',
    'HVR domain prefix HNMO-HVR-IDENTITY-V1 must fail admin-auth domain prefix HNMO-ADMIN-AUTH-V1',
  );
  const hvrClaimsWithAdmKid = Buffer.from(JSON.stringify({
    ...(JSON.parse(Buffer.from(hvrEx.payloadB64, 'base64url').toString('utf8')) as Record<string, unknown>),
    keyId: TEST_ADMIN_KEY.keyId,
  }), 'utf8');
  const hvrResignedWithAdm = cryptoSign(
    null,
    Buffer.concat([Buffer.from(ADMIN_AUTH_SIGN_DOMAIN, 'utf8'), hvrClaimsWithAdmKid]),
    TEST_ADMIN_KEY.privateKey,
  ).toString('base64');
  expectFail(
    verifyAdminAuthAssertionContract(
      { payload: hvrClaimsWithAdmKid.toString('base64'), signature: hvrResignedWithAdm, keyId: TEST_ADMIN_KEY.keyId },
      { callbackUrl: hvrFlow.callback, nonceHash: hvrFlow.nonce },
      TEST_ADMIN_KEY.publicPem,
      TEST_ADMIN_KEY.keyId,
    ),
    'wrong-typ',
    'hvr-auth assertion claims must be refused even if re-signed with admin-auth key and domain',
  );

  // Additional verifier rejections: expired, wrong audience, wrong nonce
  expectFail(
    verifyHvrAuthAssertion(
      hvrEx,
      { callback: hvrFlow.callback, nonce: hvrFlow.nonce },
      [{ keyId: TEST_HVR_AUTH_KEY.keyId, publicKeyPem: TEST_HVR_AUTH_KEY.publicPem, purpose: HVR_AUTH_PURPOSE }],
      new Date(Date.now() + 180_000),
    ),
    'expired',
  );
  expectFail(
    verifyHvrAuthAssertion(
      hvrEx,
      { callback: 'https://other.example.test/api/auth/google/callback', nonce: hvrFlow.nonce },
      [{ keyId: TEST_HVR_AUTH_KEY.keyId, publicKeyPem: TEST_HVR_AUTH_KEY.publicPem, purpose: HVR_AUTH_PURPOSE }],
    ),
    'wrong-audience',
  );
  expectFail(
    verifyHvrAuthAssertion(
      hvrEx,
      { callback: hvrFlow.callback, nonce: 'wrong-nonce-00000000' },
      [{ keyId: TEST_HVR_AUTH_KEY.keyId, publicKeyPem: TEST_HVR_AUTH_KEY.publicPem, purpose: HVR_AUTH_PURPOSE }],
    ),
    'nonce-mismatch',
  );
});
