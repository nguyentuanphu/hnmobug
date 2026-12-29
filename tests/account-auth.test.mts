// Tracker i122: Google OAuth (JWKS RS256/ES256), 6-digit email OTP, Cloudflare Turnstile, CAS rate limits,
// external Desktop/Mobile PKCE auth handoff, trial deduplication (1 per computer/folder/account), and negative controls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import {
  clearJwksCacheForTests,
  cleanupAccountEphemera,
  openAccountText,
  type AccountRecord,
} from '../netlify/lib/accounts.mts';
import { accountPortalPage, claimServerPage, clientAuthPage, mobileReturnPage } from '../netlify/lib/account-pages.mts';
import { sign as signConsoleCookie } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { useTurnstileVerifierForTests } from '../netlify/lib/turnstile.mts';
import authFn, { googleTokenErrorCode } from '../netlify/functions/account-auth.mts';
import portalFn from '../netlify/functions/account-portal.mts';
import consoleFn from '../netlify/functions/console.mts';
import shopFn from '../netlify/functions/licence-packages.mts';
import latestFn from '../netlify/functions/latest.mts';
import requestFn from '../netlify/functions/report.mts';
import { assertGuardStillBites, outsideAgreement } from './host-agreement-text.mts';
import { memoryStore } from './memory-store.mts';
// Owner, 20 Dec 2026: self-delete is off in production; these tests exercise the wipe path behind the switch.
process.env.HNMO_ACCOUNT_SELF_DELETE = '1';

const ENV_DEFAULTS = {
  SESSION_SECRET: 's'.repeat(40),
  LICENCE_KEY_SECRET: 'k'.repeat(40),
  CONSOLE_SLUG: 'a1b2c3d4e5f6a7b8',
  ACCOUNT_SESSION_SECRET: 'a'.repeat(40),
  ACCOUNT_PII_SECRET: 'p'.repeat(40),
  ACCOUNT_HASH_SALT: 'h'.repeat(32),
  GOOGLE_CLIENT_ID: 'client-id-fixture.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'client-secret-fixture',
  TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
  TURNSTILE_SECRET_KEY: 'turnstile-secret-fixture',
  EMAIL_SIGN_IN: 'on',
  EMAIL_API_KEY: 'email-key-fixture',
  EMAIL_API_URL: 'https://email.example.test/send',
  REQUIRE_TRIAL_ACCOUNT: '1',
};
Object.assign(process.env, ENV_DEFAULTS);

const CTX = { ip: '203.0.113.50' };
const MACHINE_A = '1111222233334444';
const MACHINE_B = 'aaaa222233334444';
const FOLDER_A = '0123456789abcdef';
const FOLDER_B = 'fedcba9876543210';

const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://hnmo.au${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', ...headers },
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

function setupEnv(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  clearJwksCacheForTests();
  const realFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  Object.assign(process.env, ENV_DEFAULTS);

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const rsaJwk = { ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'rsa-1', alg: 'RS256', use: 'sig' };
  const ecJwk = { ...(ec.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'ec-1', alg: 'ES256', use: 'sig' };

  const emailsSent: { to: string; subject: string; text: string; code: string }[] = [];
  let nextGoogleClaims: Record<string, unknown> = {};

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    if (u === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [rsaJwk, ecJwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    if (u === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String(init?.body ?? ''));
      const alg = (nextGoogleClaims.alg as 'RS256' | 'ES256') ?? 'RS256';
      const kid = alg === 'ES256' ? 'ec-1' : 'rsa-1';
      const key = alg === 'ES256' ? ec.privateKey : rsa.privateKey;
      const nowSec = Math.floor(Date.now() / 1000);
      const id_token = makeJwt({
        iss: 'https://accounts.google.com',
        aud: process.env.GOOGLE_CLIENT_ID,
        sub: 'google-sub-123',
        email: 'Host.One+mu@gmail.com',
        email_verified: true,
        name: 'Host One',
        exp: nowSec + 600,
        codeVerifierSeen: form.get('code_verifier'),
        ...nextGoogleClaims,
      }, key, alg, kid);
      return Response.json({ id_token });
    }
    if (u === process.env.EMAIL_API_URL) {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { to: string[]; subject: string; text: string };
      const m = /\b(\d{6})\b/.exec(payload.text);
      emailsSent.push({ to: payload.to[0], subject: payload.subject, text: payload.text, code: m?.[1] ?? '' });
      return Response.json({ id: 'mail-1' });
    }
    return new Response('blocked external fetch in test: ' + u, { status: 599 });
  }) as typeof fetch;

  useTurnstileVerifierForTests(async ({ token }) => {
    const [ok, action] = token.split(':');
    return {
      success: ok === 'ok',
      action: action || 'auth_email',
      hostname: 'hnmo.au',
      challenge_ts: new Date().toISOString(),
    };
  });

  t.after(() => {
    useStoreForTests(null);
    useTurnstileVerifierForTests(null);
    globalThis.fetch = realFetch;
    clearJwksCacheForTests();
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
    Object.assign(process.env, savedEnv);
  });

  return {
    store,
    emailsSent,
    setGoogleClaims: (c: Record<string, unknown>) => { nextGoogleClaims = c; },
  };
}

test('1. Open free downloads work unauthenticated; unauthenticated /api/licence-trial fails 401', async (t) => {
  const { store } = setupEnv(t);
  delete process.env.REQUIRE_TRIAL_ACCOUNT;
  assert.equal((await latestFn(new Request('https://hnmo.au/api/latest'))).status, 404); // empty store -> 404 without auth wall
  assert.equal((await shopFn(new Request('https://hnmo.au/api/licence-packages'))).status, 200);
  const reqRes = await requestFn(postJson('/api/request', { machine: MACHINE_A, name: 'H', players: 30, token: 't'.repeat(32) }), CTX);
  const { request } = (await reqRes.json()) as { request: string };
  // Default (REQUIRE_TRIAL_ACCOUNT unset): signed-in account is required, with clear EN and VI guidance for offline / 1.0.8 hosts.
  const trialRes = await shopFn(postJson('/api/licence-trial', { machine: MACHINE_A, request, token: 't'.repeat(32), folder: FOLDER_A }), CTX);
  assert.equal(trialRes.status, 401);
  const trialBody = (await trialRes.json()) as { error: string; message?: string; messageVi?: string };
  assert.equal(trialBody.error, 'account-required');
  assert.match(trialBody.message ?? '', /Google.*trial/i);
  assert.match(trialBody.messageVi ?? '', /Google.*dùng thử/i);
  assert.equal((await portalFn(new Request('https://hnmo.au/api/account/link-server', { method: 'POST', headers: { Origin: 'https://hnmo.au' }, body: '{}' }), CTX)).status, 401);

  // Explicit opt-out (REQUIRE_TRIAL_ACCOUNT='0'): legacy clients without accountClaim still enforce machine/folder locks.
  process.env.REQUIRE_TRIAL_ACCOUNT = '0';
  const legacyReq = await (await requestFn(postJson('/api/request', { machine: MACHINE_B, name: 'Legacy107', players: 30, token: 'u'.repeat(32) }), CTX)).json() as { request: string };
  const legacyTrial = await shopFn(postJson('/api/licence-trial', { machine: MACHINE_B, request: legacyReq.request, token: 'u'.repeat(32), folder: FOLDER_B }), CTX);
  assert.equal(legacyTrial.status, 200);
  assert.equal((await shopFn(postJson('/api/licence-trial', { machine: MACHINE_B, request: legacyReq.request, token: 'u'.repeat(32), folder: FOLDER_B }), CTX)).status, 409);
  void store;
});

test('2. Google OAuth + PKCE + nonce + negative controls (NC-2a state tampering, NC-2b unverified email/aud, NC-2c cookie isolation)', async (t) => {
  const { store, setGoogleClaims } = setupEnv(t);

  const startRes = await authFn(postJson('/api/auth/google/start', { turnstileToken: 'ok:auth_google:t1' }), CTX);
  assert.equal(startRes.status, 200);
  const { url } = (await startRes.json()) as { url: string };
  const authUrl = new URL(url);
  assert.equal(authUrl.origin, 'https://accounts.google.com');
  const state = authUrl.searchParams.get('state')!;
  const nonce = authUrl.searchParams.get('nonce')!;

  // NC-2a: Missing or tampered state rejected 403
  assert.equal((await authFn(new Request('https://hnmo.au/api/auth/google/callback?code=c1&state=tampered_state_00000000'), CTX)).status, 403);

  // NC-2b: Unverified email rejected 403 without consuming session
  const start2 = await authFn(postJson('/api/auth/google/start', { turnstileToken: 'ok:auth_google:t2' }), CTX);
  const state2 = new URL(((await start2.json()) as { url: string }).url).searchParams.get('state')!;
  const nonce2 = new URL(url).searchParams.get('nonce')!;
  void nonce2;
  const start2Url = new URL(((await (await authFn(postJson('/api/auth/google/start', { turnstileToken: 'ok:auth_google:t2b' }), CTX)).json()) as { url: string }).url);
  setGoogleClaims({ email_verified: false, nonce: start2Url.searchParams.get('nonce') });
  assert.equal((await authFn(new Request(`https://hnmo.au/api/auth/google/callback?code=c2&state=${start2Url.searchParams.get('state')}`), CTX)).status, 403);

  // NC-2b: Wrong audience rejected 403
  setGoogleClaims({ email_verified: true, aud: 'evil-client-id', nonce: (await store.get(`oauth-states/${state2}`, { type: 'json' })) ? 'x' : 'y' });
  const start3Url = new URL(((await (await authFn(postJson('/api/auth/google/start', { turnstileToken: 'ok:auth_google:t3' }), CTX)).json()) as { url: string }).url);
  setGoogleClaims({ email_verified: true, aud: 'wrong-client', nonce: start3Url.searchParams.get('nonce') });
  assert.equal((await authFn(new Request(`https://hnmo.au/api/auth/google/callback?code=c3&state=${start3Url.searchParams.get('state')}`), CTX)).status, 403);

  // Valid Google flow (ES256 JWKS key too!)
  setGoogleClaims({ alg: 'ES256', email_verified: true, aud: process.env.GOOGLE_CLIENT_ID, nonce });
  const cbRes = await authFn(new Request(`https://hnmo.au/api/auth/google/callback?code=good&state=${state}`), CTX);
  assert.equal(cbRes.status, 302);
  const cookie = cbRes.headers.get('set-cookie')!;
  assert.match(cookie, /hnmo_account=.*; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax/);

  // Replaying identical state fails 403 (NC-2a)
  assert.equal((await authFn(new Request(`https://hnmo.au/api/auth/google/callback?code=good&state=${state}`), CTX)).status, 403);

  // Signed in /api/account/me works and returns masked email
  const accountCookieHeader = cookie.split(';')[0];
  const me = await (await portalFn(new Request('https://hnmo.au/api/account/me', { headers: { Cookie: accountCookieHeader } }), CTX)).json() as {
    signedIn: boolean; account: { id: string; maskedEmail: string; authMethods: string[]; trialEligible: boolean };
  };
  assert.equal(me.signedIn, true);
  assert.equal(me.account.maskedEmail, 'h***@gmail.com');
  assert.deepEqual(me.account.authMethods, ['google']);
  assert.equal(me.account.trialEligible, true);

  // NC-2c: hnmo_account cookie cannot authorize owner console /c/<slug>/api/state
  const consoleRes = await consoleFn(new Request(`https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/state`, { headers: { Cookie: accountCookieHeader, 'X-Console': '1' } }), CTX);
  assert.equal(consoleRes.status, 401);
  // Conversely, console cookie is not valid for /api/account/me
  const fakeAdminCookie = 'hnmo_session=' + signConsoleCookie({ d: 'dev', exp: Date.now() + 60_000 });
  const meWithConsoleCookie = await (await portalFn(new Request('https://hnmo.au/api/account/me', { headers: { Cookie: fakeAdminCookie } }), CTX)).json() as { signedIn: boolean };
  assert.equal(meWithConsoleCookie.signedIn, false);
});

test('3. Turnstile fails closed when secret missing, bad token, or replayed (NC-3a, NC-3b)', async (t) => {
  const { emailsSent } = setupEnv(t);
  assert.equal((await authFn(postJson('/api/auth/email/request', { email: 'u@example.com', turnstileToken: 'bad:auth_email:1' }), CTX)).status, 403);
  assert.equal(emailsSent.length, 0);

  // Replaying identical valid token rejected
  assert.equal((await authFn(postJson('/api/auth/email/request', { email: 'u1@example.com', turnstileToken: 'ok:auth_email:replay-1' }), CTX)).status, 200);
  assert.equal((await authFn(postJson('/api/auth/email/request', { email: 'u2@example.com', turnstileToken: 'ok:auth_email:replay-1' }), CTX)).status, 403);
  assert.equal(emailsSent.length, 1);

  // Missing TURNSTILE_SECRET_KEY fails closed even with good token
  const prev = process.env.TURNSTILE_SECRET_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
  assert.equal((await authFn(postJson('/api/auth/email/request', { email: 'u3@example.com', turnstileToken: 'ok:auth_email:3' }), CTX)).status, 403);
  process.env.TURNSTILE_SECRET_KEY = prev;
});

test('3b. The sign-in widget action (hub_auth) is accepted for Google and email sign-in; other actions are not', async (t) => {
  const { emailsSent } = setupEnv(t);
  // The page renders ONE widget for both buttons, so its token carries data-action="hub_auth".
  const html = accountPortalPage({ turnstileSiteKey: 'site-key-for-tests', googleEnabled: true });
  assert.match(html, /class="cf-turnstile"[^>]*data-action="hub_auth"/);
  assert.match(html, /turnstile\.reset\('#turnstile-widget'\)/);

  const g = await authFn(postJson('/api/auth/google/start', { turnstileToken: 'ok:hub_auth:w1' }), CTX);
  assert.equal(g.status, 200);
  const e = await authFn(postJson('/api/auth/email/request', { email: 'w@example.com', turnstileToken: 'ok:hub_auth:w2' }), CTX);
  assert.equal(e.status, 200);
  assert.equal(emailsSent.length, 1);

  // A token minted for another action (or none) still fails closed.
  assert.equal((await authFn(postJson('/api/auth/google/start', { turnstileToken: 'ok:none:w3' }), CTX)).status, 403);
  assert.equal((await authFn(postJson('/api/auth/email/request', { email: 'x@example.com', turnstileToken: 'ok:trial_claim:w4' }), CTX)).status, 403);
});

test('4. Email 6-digit OTP lifecycle, 5 wrong guesses invalidation, resend cooldown & expiry (NC-4a, NC-4b, NC-4c)', async (t) => {
  const { store, emailsSent } = setupEnv(t);
  const email = 'player.host@example.com';

  const req1 = await authFn(postJson('/api/auth/email/request', { email, lang: 'en', turnstileToken: 'ok:auth_email:otp1' }), CTX);
  assert.equal(req1.status, 200);
  const { challengeId } = (await req1.json()) as { challengeId: string };
  assert.equal(emailsSent.length, 1);
  assert.doesNotMatch(emailsSent[0].text, /Licence|License|Giấy phép/);
  assert.match(emailsSent[0].text, /Server plans/);

  // Stored challenge never holds plaintext OTP code
  const rawStored = store.data.get(`email-codes/${challengeId}`)!;
  assert.ok(!rawStored.includes(emailsSent[0].code));

  // NC-4c: Immediate resend blocked by 60s cooldown (429 + Retry-After)
  const resend = await authFn(postJson('/api/auth/email/request', { email, turnstileToken: 'ok:auth_email:otp-resend' }), CTX);
  assert.equal(resend.status, 429);
  assert.ok(Number(resend.headers.get('retry-after')) >= 1);

  // NC-4a: 5 wrong guesses invalidate challenge permanently; even the true 6-digit code fails on 6th attempt
  const wrong = emailsSent[0].code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 4; i++) {
    assert.equal((await authFn(postJson('/api/auth/email/verify', { challengeId, email, code: wrong }), CTX)).status, 401);
  }
  assert.equal((await authFn(postJson('/api/auth/email/verify', { challengeId, email, code: wrong }), CTX)).status, 410);
  assert.equal((await authFn(postJson('/api/auth/email/verify', { challengeId, email, code: emailsSent[0].code }), CTX)).status, 404);

  // NC-4b: Expired OTP fails cleanly
  const req2 = await authFn(postJson('/api/auth/email/request', { email: 'exp@example.com', turnstileToken: 'ok:auth_email:otp2' }), CTX);
  const { challengeId: cid2 } = (await req2.json()) as { challengeId: string };
  const stored2 = await store.get(`email-codes/${cid2}`, { type: 'json' }) as { expiresAt: string };
  await store.setJSON(`email-codes/${cid2}`, { ...stored2, expiresAt: new Date(Date.now() - 1000).toISOString() });
  assert.equal((await authFn(postJson('/api/auth/email/verify', { challengeId: cid2, email: 'exp@example.com', code: emailsSent[1].code }), CTX)).status, 410);

  // Valid OTP verify succeeds once, sets hnmo_account, and replay fails
  const req3 = await authFn(postJson('/api/auth/email/request', { email: 'ok@example.com', turnstileToken: 'ok:auth_email:otp3' }), CTX);
  const { challengeId: cid3 } = (await req3.json()) as { challengeId: string };
  const goodCode = emailsSent[2].code;
  const [vA, vB] = await Promise.all([
    authFn(postJson('/api/auth/email/verify', { challengeId: cid3, email: 'ok@example.com', code: goodCode }), CTX),
    authFn(postJson('/api/auth/email/verify', { challengeId: cid3, email: 'ok@example.com', code: goodCode }), CTX),
  ]);
  const statuses = [vA.status, vB.status].sort();
  assert.deepEqual(statuses, [200, 404], 'only one concurrent verify wins via ETag CAS');
});

test('5. Trial anti-abuse (1 per install AND account), folder clone blocked, account deletion keeps tombstones (NC-5a..d)', async (t) => {
  const { store, emailsSent } = setupEnv(t);

  // Account 1 via email OTP (Gmail with dots + plus tag)
  const r1 = await authFn(postJson('/api/auth/email/request', { email: 'T.estHost+1@gmail.com', turnstileToken: 'ok:auth_email:t5a' }), CTX);
  const { challengeId } = (await r1.json()) as { challengeId: string };
  const v1 = await authFn(postJson('/api/auth/email/verify', { challengeId, email: 'T.estHost+1@gmail.com', code: emailsSent[0].code }), CTX);
  const cookie1 = v1.headers.get('set-cookie')!.split(';')[0];

  const reqA = ((await (await requestFn(postJson('/api/request', { machine: MACHINE_A, name: 'HostA', players: 50, token: 'a'.repeat(32) }), CTX)).json()) as { request: string }).request;
  const linkA = await (await portalFn(postJson('/api/account/link-server', { machine: MACHINE_A, folder: FOLDER_A, request: reqA }, { Cookie: cookie1 }), CTX)).json() as { accountClaim: string };
  assert.equal((await shopFn(postJson('/api/licence-trial', { machine: MACHINE_A, request: reqA, token: 'a'.repeat(32), folder: FOLDER_A, accountClaim: linkA.accountClaim }), CTX)).status, 200);

  // NC-5a: Same Hub account on Machine B & Folder B -> 409 trial-used
  const reqB = ((await (await requestFn(postJson('/api/request', { machine: MACHINE_B, name: 'HostB', players: 50, token: 'b'.repeat(32) }), CTX)).json()) as { request: string }).request;
  const linkB = await (await portalFn(postJson('/api/account/link-server', { machine: MACHINE_B, folder: FOLDER_B, request: reqB }, { Cookie: cookie1 }), CTX)).json() as { accountClaim: string };
  assert.equal((await shopFn(postJson('/api/licence-trial', { machine: MACHINE_B, request: reqB, token: 'b'.repeat(32), folder: FOLDER_B, accountClaim: linkB.accountClaim }), CTX)).status, 409);

  // Account 2 (different user)
  const r2 = await authFn(postJson('/api/auth/email/request', { email: 'other@example.org', turnstileToken: 'ok:auth_email:t5b' }), CTX);
  const cid2 = ((await r2.json()) as { challengeId: string }).challengeId;
  const v2 = await authFn(postJson('/api/auth/email/verify', { challengeId: cid2, email: 'other@example.org', code: emailsSent[1].code }), CTX);
  const cookie2 = v2.headers.get('set-cookie')!.split(';')[0];

  // NC-5c: Folder cloned to brand-new Machine B -> still 409 trial-used because FOLDER_A is locked!
  const linkClone = await (await portalFn(postJson('/api/account/link-server', { machine: MACHINE_B, folder: FOLDER_A, request: reqB }, { Cookie: cookie2 }), CTX)).json() as { accountClaim: string };
  assert.equal((await shopFn(postJson('/api/licence-trial', { machine: MACHINE_B, request: reqB, token: 'b'.repeat(32), folder: FOLDER_A, accountClaim: linkClone.accountClaim }), CTX)).status, 409);

  // Delete Account 1 -> PII cleared, session gone, then sign up again with Gmail dot-variant -> still 409 trial-used (NC-5d)
  const delRes = await portalFn(new Request('https://hnmo.au/api/account/me', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', Cookie: cookie1 },
    body: JSON.stringify({ confirm: 'DELETE' }),
  }), CTX);
  assert.equal(delRes.status, 200);
  const storedAccount = [...store.data.entries()].find(([k]) => k.startsWith('accounts/'))![1];
  const parsedAccount = JSON.parse(storedAccount) as AccountRecord;
  assert.equal(parsedAccount.emailSealed, null);
  assert.ok(parsedAccount.deletedAt);

  // Wait cooldown cleanly or use dot-variant raw address:
  const r3 = await authFn(postJson('/api/auth/email/request', { email: 'testhost@gmail.com', turnstileToken: 'ok:auth_email:t5d' }), CTX);
  const cid3 = ((await r3.json()) as { challengeId: string }).challengeId;
  const v3 = await authFn(postJson('/api/auth/email/verify', { challengeId: cid3, email: 'testhost@gmail.com', code: emailsSent[2].code }), CTX);
  const cookie3 = v3.headers.get('set-cookie')!.split(';')[0];
  const linkReuse = await (await portalFn(postJson('/api/account/link-server', { machine: MACHINE_B, folder: FOLDER_B, request: reqB }, { Cookie: cookie3 }), CTX)).json() as { accountClaim: string };
  assert.equal((await shopFn(postJson('/api/licence-trial', { machine: MACHINE_B, request: reqB, token: 'b'.repeat(32), folder: FOLDER_B, accountClaim: linkReuse.accountClaim }), CTX)).status, 409);
  void openAccountText;
});

test('6. Desktop & Mobile external PKCE auth flow, exchange replay & wrong verifier rejection (NC-6a..c)', async (t) => {
  const { emailsSent, setGoogleClaims } = setupEnv(t);
  const verifier = 'v'.repeat(48);
  const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
  const clientState = 'client_state_1234567890';

  // Native desktop/mobile start is headless before opening system browser: must succeed WITHOUT Turnstile token even when TURNSTILE_SECRET_KEY is configured.
  const started = await authFn(postJson('/api/auth/client/start', {
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    clientState,
    redirectKind: 'loopback',
    loopbackPort: 54321,
    platform: 'desktop',
  }), CTX);
  assert.equal(started.status, 200);
  const { pollId, pollSecret, startUrl } = (await started.json()) as { pollId: string; pollSecret: string; startUrl: string };
  assert.ok(startUrl.includes(`/auth/client?`));

  // Email OTP client flow checks pending pollId + state consistency identically to Google flow
  const badEmailFlow = await authFn(postJson('/api/auth/email/request', { email: 'otpclient@example.com', pollId, state: 'wrong_state_123456', turnstileToken: 'ok:auth_email:c0' }), CTX);
  assert.equal(badEmailFlow.status, 400);
  const startedEmail = await (await authFn(postJson('/api/auth/client/start', {
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    clientState: 'email_flow_state_123456',
    redirectKind: 'loopback',
    loopbackPort: 54322,
    platform: 'desktop',
  }), CTX)).json() as { pollId: string };
  const okEmailReq = await authFn(postJson('/api/auth/email/request', { email: 'otpclient@example.com', pollId: startedEmail.pollId, state: 'email_flow_state_123456', turnstileToken: 'ok:auth_email:ce1' }), CTX);
  assert.equal(okEmailReq.status, 200);
  const { challengeId: emailFlowCid } = (await okEmailReq.json()) as { challengeId: string };
  const emailVerifyFlow = await authFn(postJson('/api/auth/email/verify', { challengeId: emailFlowCid, email: 'otpclient@example.com', code: emailsSent[0].code, pollId: startedEmail.pollId, state: 'email_flow_state_123456' }), CTX);
  assert.equal(emailVerifyFlow.status, 200);
  assert.match(((await emailVerifyFlow.json()) as { redirectUrl: string }).redirectUrl, /^http:\/\/127\.0\.0\.1:54322\/auth\/callback\?/);

  // External browser /auth/client loads
  assert.equal((await authFn(new Request(startUrl), CTX)).status, 200);

  // Trigger Google flow for this client session
  const gStart = await authFn(postJson('/api/auth/google/start', { pollId, state: clientState, turnstileToken: 'ok:auth_google:c1' }), CTX);
  const gUrl = new URL(((await gStart.json()) as { url: string }).url);
  setGoogleClaims({ email_verified: true, aud: process.env.GOOGLE_CLIENT_ID, nonce: gUrl.searchParams.get('nonce') });
  const cb = await authFn(new Request(`https://hnmo.au/api/auth/google/callback?code=g1&state=${gUrl.searchParams.get('state')}`), CTX);
  assert.equal(cb.status, 302);
  const loc = new URL(cb.headers.get('location')!);
  assert.equal(loc.origin, 'http://127.0.0.1:54321');
  assert.equal(loc.searchParams.get('state'), clientState);
  const authCode = loc.searchParams.get('authCode')!;

  // Poll also confirms ready once
  const pollRes = await authFn(new Request(`https://hnmo.au/api/auth/client/poll?pollId=${pollId}`, { headers: { 'X-HNMO-Poll-Secret': pollSecret } }), CTX);
  assert.equal(pollRes.status, 200);

  // Immediate poll inside 5s returns 429 cooldown
  assert.equal((await authFn(new Request(`https://hnmo.au/api/auth/client/poll?pollId=${pollId}`, { headers: { 'X-HNMO-Poll-Secret': pollSecret } }), CTX)).status, 429);

  // NC-6a: Wrong PKCE verifier rejected 403
  assert.equal((await authFn(postJson('/api/auth/client/exchange', { pollId, authCode, code_verifier: 'w'.repeat(48) }), CTX)).status, 403);

  // Valid exchange mints accountToken
  const ex = await authFn(postJson('/api/auth/client/exchange', { pollId, authCode, code_verifier: verifier }), CTX);
  assert.equal(ex.status, 200);
  const { accountToken } = (await ex.json()) as { accountToken: string };
  assert.ok(accountToken.length > 20);

  // NC-6b: Replaying authCode fails 403
  assert.equal((await authFn(postJson('/api/auth/client/exchange', { pollId, authCode, code_verifier: verifier }), CTX)).status, 403);
  void emailsSent;
});

test('7. Ephemeral cleanup & NC-7 privacy/wording integrity checks across account/privacy/terms pages', async (t) => {
  const { store } = setupEnv(t);
  await store.setJSON('email-codes/old', { expiresAt: new Date(Date.now() - 48 * 3600_000).toISOString() });
  await store.setJSON('email-codes/fresh', { expiresAt: new Date(Date.now() + 60_000).toISOString() });
  const removed = await cleanupAccountEphemera(store, new Date());
  assert.equal(removed, 1);
  assert.equal(store.data.has('email-codes/fresh'), true);

  // NC-7: Wording negative controls across SSR pages and static Privacy/Terms
  const portalHtml = accountPortalPage({ turnstileSiteKey: '1x', googleEnabled: true });
  const clientHtml = clientAuthPage({ turnstileSiteKey: '1x', googleEnabled: true, pollId: 'p', clientState: 's', challenge: 'c' });
  const claimHtml = claimServerPage({ machine: '1234', folder: 'abcd', requestId: 'r1', signedIn: true, maskedEmail: 'h***@gmail.com' });
  const mobileHtml = mobileReturnPage('hnmo://auth?authCode=a&state=b');
  const root = join(import.meta.dirname, '..', 'public');
  const privacyHtml = readFileSync(join(root, 'privacy', 'index.html'), 'utf8');
  const termsHtml = readFileSync(join(root, 'terms', 'index.html'), 'utf8');

  for (const [label, html] of [['account', portalHtml], ['client', clientHtml], ['claim', claimHtml], ['mobile', mobileHtml], ['privacy', privacyHtml], ['terms', termsHtml]]) {
    const visibleCheck = outsideAgreement(label, html)
      .replaceAll('license.hnmo', '')
      .replaceAll('/api/account/licence/', '/api/account/plan/')
      .replaceAll('data.licences', 'data.plans');
    assert.doesNotMatch(html, /github\.com/i, `${label} must have no GitHub links`);
    assert.doesNotMatch(html, /GOOGLE_CLIENT_SECRET|ACCOUNT_SESSION_SECRET|TURNSTILE_SECRET_KEY/i, `${label} must not leak secret names`);
    assert.doesNotMatch(visibleCheck, /\b(Licences?|Giấy phép)\b/i, `${label} must use Server plan / Gói máy chủ instead of Licence/Giấy phép`);
    assert.doesNotMatch(visibleCheck, /\bLicense\b/i, `${label} must use Server plan instead of License`);
  }
  assertGuardStillBites(termsHtml, ['licence', 'licences', 'License', 'Giấy phép'], (page, html) =>
    /\b(Licences?|Giấy phép)\b/i.test(outsideAgreement(page, html)) || /\bLicense\b/i.test(outsideAgreement(page, html)));
  // Ensure nested privacy/terms links are outside any data-vi parent attribute so VI switch preserves clickable links.
  assert.doesNotMatch(portalHtml, /<p[^>]*data-vi="[^"]*">[^<]*<a href="\/privacy\/"/);
  assert.ok(existsSync(join(root, 'privacy', 'index.html')));
  assert.ok(existsSync(join(root, 'terms', 'index.html')));

  // AL-18: signed-in /account guard check (renders the signed-in account view and forbids 10-player / 14-day / Server plan text)
  const forbiddenAccountText = /10 players|10 người chơi|14-day|14 days|14 ngày|Eligible for|Đủ điều kiện|already claimed|Đã sử dụng|Server plan|Gói máy chủ|See Server plans|View Server plans|Linked Server plans|Gói máy chủ đã liên kết|anti-abuse|payment reference/i;
  assert.doesNotMatch(portalHtml, forbiddenAccountText, 'accountPortalPage must not render 10-player, 14-day, trial, or Server plan wording');
  assert.equal(portalHtml.includes('id="account-trial"'), false);
  assert.equal(portalHtml.includes('id="account-plans"'), false);

  const inlineScriptMatch = portalHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inlineScriptMatch, 'accountPortalPage inline script present');
  const els: Record<string, { hidden: boolean; textContent: string; listeners: Record<string, Array<() => void>> }> = {
    'portal-signed-out': { hidden: false, textContent: '', listeners: {} },
    'portal-signed-in': { hidden: true, textContent: '', listeners: {} },
    'account-email': { hidden: false, textContent: '', listeners: {} },
    'account-methods': { hidden: false, textContent: '', listeners: {} },
    'logout-btn': { hidden: false, textContent: 'Sign out', listeners: {} },
    'delete-account-btn': { hidden: false, textContent: 'Delete account', listeners: {} },
    'auth-status': { hidden: false, textContent: '', listeners: {} },
  };
  const docMock = {
    documentElement: { lang: 'en' },
    getElementById(id: string) {
      const target = els[id];
      if (!target) return null;
      return {
        get hidden() { return target.hidden; },
        set hidden(v: boolean) { target.hidden = v; },
        get textContent() { return target.textContent; },
        set textContent(v: string) { target.textContent = v; },
        style: {},
        addEventListener(type: string, fn: () => void) { (target.listeners[type] ??= []).push(fn); },
      };
    },
    querySelector() { return null; },
  };
  vm.runInNewContext(inlineScriptMatch[1], {
    document: docMock,
    location: { href: '', reload() {} },
    alert() {},
    prompt: () => null,
    setInterval: () => 0,
    clearInterval() {},
    fetch: async (url: string) => {
      if (url === '/api/account/me') {
        return {
          ok: true,
          json: async () => ({
            signedIn: true,
            account: { id: 'acc-guard', maskedEmail: 'h***@gmail.com', authMethods: ['google'] },
          }),
        };
      }
      return { ok: false, json: async () => ({}) };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(els['portal-signed-out'].hidden, true, 'signed-in /account hides signed-out view');
  assert.equal(els['portal-signed-in'].hidden, false, 'signed-in /account shows signed-in view');
  assert.equal(els['account-email'].textContent, 'h***@gmail.com');
  assert.equal(els['account-methods'].textContent, 'google');
  assert.ok((els['logout-btn'].listeners.click ?? []).length > 0, 'Sign out button wired');
  assert.ok(!accountPortalPage({ turnstileSiteKey: '1x', googleEnabled: true }).includes('delete-account-btn'), 'owner 20 Dec: no self-service Delete account button');
});

test('3c. A failed Google token exchange reports only Google\'s short error code', async () => {
  assert.equal(await googleTokenErrorCode(Response.json({ error: 'invalid_client', error_description: 'Unauthorized' }, { status: 401 })), 'invalid_client');
  assert.equal(await googleTokenErrorCode(Response.json({ error: 'x<script>' }, { status: 400 })), 'unknown');
  assert.equal(await googleTokenErrorCode(new Response('not json', { status: 500 })), 'unknown');
});

test('without EMAIL_SIGN_IN the pages offer Google only and no code is asked for', async () => {
  const { accountPortalPage, clientAuthPage } = await import('../netlify/lib/account-pages.mts');
  const pages = () => [
    accountPortalPage({ turnstileSiteKey: 'site-key', googleEnabled: true }),
    clientAuthPage({ turnstileSiteKey: 'site-key', googleEnabled: true, pollId: 'p', clientState: 's', challenge: 'c' }),
  ];
  for (const page of pages()) assert.match(page, /id="email-request-form"/);
  delete process.env.EMAIL_SIGN_IN;
  useStoreForTests(memoryStore());
  try {
    for (const page of pages()) {
      assert.doesNotMatch(page, /id="email-request-form"/);
      assert.match(page, /id="google-btn"/);
      assert.equal(page.match(/id="turnstile-widget"/g)?.length, 1);
    }
    const answer = await authFn(new Request('https://hnmo.au/api/auth/email/request', { method: 'POST', body: '{}' }), CTX);
    assert.equal(answer.status, 503);
    assert.deepEqual(await answer.json(), { error: 'email-unavailable' });
  } finally {
    useStoreForTests(null);
    process.env.EMAIL_SIGN_IN = 'on';
  }
});
