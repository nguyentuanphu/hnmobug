// AL-17: Host first-download sign-in gate, open client/API exceptions, encrypted per-account record + deletion,
// per-day Console statistics, and EN/VI copy verification across /downloads/, /, /privacy/, /terms/, and /account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import {
  clearJwksCacheForTests,
  createSession,
  openAccountText,
  sanitizeNextPath,
  upsertVerifiedAccount,
} from '../netlify/lib/accounts.mts';
import { sign as signConsoleCookie } from '../netlify/lib/auth.mts';
import { ACCOUNT_DOWNLOADS_PREFIX, readAccountDownloads, readGatedDownloadStats } from '../netlify/lib/gated-downloads.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey } from '../netlify/lib/keys.mts';
import { useTurnstileVerifierForTests } from '../netlify/lib/turnstile.mts';
import authFn from '../netlify/functions/account-auth.mts';
import portalFn from '../netlify/functions/account-portal.mts';
import consoleFn from '../netlify/functions/console.mts';
import latestFn from '../netlify/functions/latest.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import { memoryStore } from './memory-store.mts';

// The website holds the macOS download of one version back (see download-policy.mts); these tests look at the open state.
process.env.MACOS_DOWNLOAD_HOLD = '';
// Owner, 20 Dec 2026: self-delete is off in production; these tests exercise the wipe path behind the switch.
process.env.HNMO_ACCOUNT_SELF_DELETE = '1';

const ENV_DEFAULTS = {
  SESSION_SECRET: 's'.repeat(40),
  LICENCE_KEY_SECRET: 'k'.repeat(40),
  CONSOLE_SLUG: 'a1b2c3d4e5f6a7b8',
  UPDATE_TOKEN_SECRET: 'u'.repeat(40),
  ACCOUNT_SESSION_SECRET: 'a'.repeat(40),
  ACCOUNT_PII_SECRET: 'p'.repeat(40),
  ACCOUNT_HASH_SALT: 'h'.repeat(32),
  GOOGLE_CLIENT_ID: 'client-id-gated.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'client-secret-gated',
  TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
  TURNSTILE_SECRET_KEY: 'turnstile-secret-gated',
  EMAIL_SIGN_IN: 'on',
  EMAIL_API_KEY: 'email-key-gated',
  EMAIL_API_URL: 'https://email.example.test/send',
  UPDATES_URL: 'https://cdn.example/hnmo',
};
Object.assign(process.env, ENV_DEFAULTS);

const CTX = { ip: '203.0.113.77' };
const PUBLIC_ROOT = join(import.meta.dirname, '..', 'public');
const SHOWCASE_JS = readFileSync(join(PUBLIC_ROOT, 'showcase.js'), 'utf8');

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
  const prevFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  Object.assign(process.env, ENV_DEFAULTS);

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaJwk = { ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'rsa-gated', alg: 'RS256', use: 'sig' };
  const emailsSent: { to: string; code: string }[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    if (u === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [rsaJwk] }, { headers: { 'Cache-Control': 'max-age=3600' } });
    }
    if (u === 'https://oauth2.googleapis.com/token') {
      const nowSec = Math.floor(Date.now() / 1000);
      const id_token = makeJwt({
        iss: 'https://accounts.google.com',
        aud: process.env.GOOGLE_CLIENT_ID,
        sub: 'google-sub-gated',
        email: 'google.host@gmail.com',
        email_verified: true,
        name: 'Google Host',
        exp: nowSec + 600,
        nonce: nonceSeen,
      }, rsa.privateKey, 'rsa-gated');
      return Response.json({ id_token });
    }
    if (u === process.env.EMAIL_API_URL) {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { to: string[]; text: string };
      const m = /\b(\d{6})\b/.exec(payload.text);
      emailsSent.push({ to: payload.to[0], code: m?.[1] ?? '' });
      return Response.json({ id: 'mail-gated' });
    }
    if (u.startsWith(`${ENV_DEFAULTS.UPDATES_URL}/releases/`)) {
      return new Response(null, { status: 200, headers: { 'content-length': '4096' } });
    }
    return new Response('blocked', { status: 599 });
  }) as typeof fetch;

  let nonceSeen = '';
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
    useTurnstileVerifierForTests(null);
    useStoreForTests(null);
    clearJwksCacheForTests();
    globalThis.fetch = prevFetch;
    for (const k of Object.keys(ENV_DEFAULTS)) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  const setGoogleNonceFromAuthUrl = (authUrl: string) => {
    nonceSeen = new URL(authUrl).searchParams.get('nonce') ?? '';
  };

  return { store, emailsSent, setGoogleNonceFromAuthUrl };
}

async function seedRelease(store: ReturnType<typeof memoryStore>) {
  const licKey = makeLicenceKey();
  await store.setJSON('keys/licence', licKey);
  await store.setJSON('config/latest', {
    tag: '1.0.8',
    macosTag: '1.0.8',
    url: `${ENV_DEFAULTS.UPDATES_URL}/releases/1.0.8/HNMO.zip`,
    notes: 'Release 1.0.8',
    published: '2026-12-19T00:00:00Z',
  });
  await store.setJSON('releases/1.0.8/manifest', {
    version: '1.0.8',
    files: [{ path: 'server/HNMO.Startup.dll', sha256: 'a'.repeat(64), size: 512 }],
  });
}

test('sanitizeNextPath blocks external and off-route open redirects', () => {
  assert.equal(sanitizeNextPath('/download?os=windows&from=fb'), '/download?os=windows&from=fb');
  assert.equal(sanitizeNextPath('/downloads/'), '/downloads/');
  assert.equal(sanitizeNextPath('/setup.html'), '/setup.html');
  assert.equal(sanitizeNextPath('https://evil.example/steal'), null);
  assert.equal(sanitizeNextPath('//evil.example/steal'), null);
  assert.equal(sanitizeNextPath('/\\evil.example'), null);
  assert.equal(sanitizeNextPath('/api/account/me'), null);
  assert.equal(sanitizeNextPath('/download\r\nLocation: https://evil.example'), null);
});

test('1. Signed-out visitor is sent to sign in and returns straight to download (email OTP + Google OAuth)', async (t) => {
  const { store, emailsSent, setGoogleNonceFromAuthUrl } = setupEnv(t);
  await seedRelease(store);

  // A. Signed-out host downloads redirect 302 to /account?next=... with Cache-Control: no-store
  for (const query of ['', '?os=windows&from=fb', '?os=macos', '?os=linux', '?os=linux-tar', '?os=linux-arm64', '?os=linux-arm64-tar', '?os=all']) {
    const res = await latestFn(new Request(`https://hnmo.au/download${query}`));
    assert.equal(res.status, 302, `expected 302 sign-in redirect for /download${query}`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const loc = res.headers.get('location') ?? '';
    assert.equal(
      loc,
      `https://hnmo.au/account?next=${encodeURIComponent(`/download${query}`)}`,
      `redirect location for /download${query}`,
    );
  }

  // Visiting /account?next=... renders the bilingual download continuation banner and keeps #72's hub_auth Turnstile action + reset
  const accountPageRes = await portalFn(new Request('https://hnmo.au/account?next=%2Fdownload%3Fos%3Dwindows%26from%3Dfb'), CTX);
  assert.equal(accountPageRes.status, 200);
  const accountPageHtml = await accountPageRes.text();
  assert.match(accountPageHtml, /id="auth-next-banner"/);
  assert.match(accountPageHtml, /NEXT_PATH = "\/download\?os=windows&from=fb"/);
  assert.match(accountPageHtml, /class="cf-turnstile"[^>]*data-action="hub_auth"/);
  assert.match(accountPageHtml, /turnstile\.reset\('#turnstile-widget'\)/);

  // Flow 1: 6-digit email OTP preserves `next`, sets session cookie, returns redirectUrl, and serves R2 zip on return
  const reqOtp = await authFn(new Request('https://hnmo.au/api/auth/email/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au' },
    body: JSON.stringify({ email: 'host.otp@example.com', lang: 'en', turnstileToken: 'ok:hub_auth:dl1', next: '/download?os=windows&from=fb' }),
  }), CTX);
  assert.equal(reqOtp.status, 200);
  const { challengeId } = (await reqOtp.json()) as { challengeId: string };
  assert.equal(emailsSent.length, 1);

  const verifyOtp = await authFn(new Request('https://hnmo.au/api/auth/email/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au' },
    body: JSON.stringify({ challengeId, email: 'host.otp@example.com', code: emailsSent[0].code }),
  }), CTX);
  assert.equal(verifyOtp.status, 200);
  const verifyBody = (await verifyOtp.json()) as { ok: boolean; redirectUrl: string };
  assert.equal(verifyBody.redirectUrl, '/download?os=windows&from=fb');
  const otpCookie = verifyOtp.headers.getSetCookie().find(c => c.startsWith('hnmo_account='))!.split(';')[0];

  const returnedDl = await latestFn(new Request(`https://hnmo.au${verifyBody.redirectUrl}`, { headers: { Cookie: otpCookie } }));
  assert.equal(returnedDl.status, 302);
  assert.equal(returnedDl.headers.get('location'), `${ENV_DEFAULTS.UPDATES_URL}/releases/1.0.8/HNMO-windows-x64.zip`);

  // Flow 2: Google OAuth PKCE preserves `next`, redirects callback straight to /download?os=linux-tar&from=yt with cookie, and serves R2 archive
  const gStart = await authFn(new Request('https://hnmo.au/api/auth/google/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au' },
    body: JSON.stringify({ turnstileToken: 'ok:hub_auth:dl2', next: '/download?os=linux-tar&from=yt' }),
  }), CTX);
  assert.equal(gStart.status, 200);
  const { url: googleAuthUrl } = (await gStart.json()) as { url: string };
  setGoogleNonceFromAuthUrl(googleAuthUrl);
  const stateId = new URL(googleAuthUrl).searchParams.get('state')!;

  const gCb = await authFn(new Request(`https://hnmo.au/api/auth/google/callback?code=g-code-1&state=${encodeURIComponent(stateId)}`), CTX);
  assert.equal(gCb.status, 302);
  assert.equal(gCb.headers.get('location'), 'https://hnmo.au/download?os=linux-tar&from=yt');
  const googleCookie = gCb.headers.getSetCookie().find(c => c.startsWith('hnmo_account='))!.split(';')[0];

  const gDl = await latestFn(new Request(gCb.headers.get('location')!, { headers: { Cookie: googleCookie } }));
  assert.equal(gDl.status, 302);
  assert.equal(gDl.headers.get('location'), `${ENV_DEFAULTS.UPDATES_URL}/releases/1.0.8/HNMO-linux-x64.tar.gz`);
});

test('2. Client download, manifest, signature, /api/latest, /api/download-status, and server update-check stay open with NO account', async (t) => {
  const { store } = setupEnv(t);
  await seedRelease(store);

  assert.equal((await latestFn(new Request('https://hnmo.au/api/latest'))).status, 200);
  assert.equal((await latestFn(new Request('https://hnmo.au/api/download-status'))).status, 200);

  const clientDl = await latestFn(new Request('https://hnmo.au/download?os=client'));
  assert.equal(clientDl.status, 302);
  assert.equal(clientDl.headers.get('location'), `${ENV_DEFAULTS.UPDATES_URL}/releases/1.0.8/HNMO-client.zip`);

  const manDl = await latestFn(new Request('https://hnmo.au/download?os=client-manifest'));
  assert.equal(manDl.status, 302);
  assert.equal(manDl.headers.get('location'), `${ENV_DEFAULTS.UPDATES_URL}/releases/1.0.8/HNMO-client.manifest.json`);

  const sigDl = await latestFn(new Request('https://hnmo.au/download?os=client-signature'));
  assert.equal(sigDl.status, 302);
  assert.equal(sigDl.headers.get('location'), `${ENV_DEFAULTS.UPDATES_URL}/releases/1.0.8/HNMO-client.manifest.json.sig`);

  // Running server update-check still works with zero account session
  const upRes = await updateCheckFn(new Request('https://hnmo.au/api/update-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machineId: '1122334455667788', buildStamp: 'HNMO-open' }),
  }), CTX);
  assert.equal(upRes.status, 200);

  // Client downloads do not write account-download or gated-download records
  const acctBlobs = await store.list({ prefix: ACCOUNT_DOWNLOADS_PREFIX });
  assert.equal(acctBlobs.blobs.length, 0);
  const gatedStats = await readGatedDownloadStats(store);
  assert.equal(gatedStats.total, 0);
});

test('3. Encrypted gated download records store email/time/OS/version/source, feed per-day Console stats, and wipe when account is deleted', async (t) => {
  const { store } = setupEnv(t);
  await seedRelease(store);

  const acc1 = await upsertVerifiedAccount(store, { email: 'RecordOne@example.com', method: 'email', ip: CTX.ip });
  const { cookieValue: s1 } = await createSession(store, acc1.id, 'web', CTX.ip);
  const acc2 = await upsertVerifiedAccount(store, { email: 'RecordTwo@example.com', method: 'google', googleSub: 'sub-rec-2', ip: CTX.ip });
  const { cookieValue: s2 } = await createSession(store, acc2.id, 'web', CTX.ip);

  // Record 2 downloads for acc1 and 1 for acc2
  assert.equal((await latestFn(new Request('https://hnmo.au/download?os=windows&from=fb', { headers: { Cookie: `hnmo_account=${encodeURIComponent(s1)}` } }))).status, 302);
  assert.equal((await latestFn(new Request('https://hnmo.au/download?os=macos&from=yt', { headers: { Cookie: `hnmo_account=${encodeURIComponent(s1)}` } }))).status, 302);
  assert.equal((await latestFn(new Request('https://hnmo.au/download?os=linux', { headers: { Cookie: `hnmo_account=${encodeURIComponent(s2)}` } }))).status, 302);
  // HEAD does not create duplicate records
  assert.equal((await latestFn(new Request('https://hnmo.au/download?os=windows', { method: 'HEAD', headers: { Cookie: `hnmo_account=${encodeURIComponent(s1)}` } }))).status, 302);

  // Verify encrypted record contents and NO plaintext email at rest
  const rec1 = await readAccountDownloads(store, acc1.id);
  assert.ok(rec1 && rec1.downloads.length === 2);
  const rawBlob1 = JSON.stringify(rec1);
  assert.equal(rawBlob1.toLowerCase().includes('recordone@example.com'), false, 'email must be encrypted at rest');
  assert.equal(rec1.downloads[0].os, 'macos');
  assert.equal(rec1.downloads[0].version, '1.0.8');
  assert.equal(rec1.downloads[0].from, 'yt');
  assert.ok(Date.parse(rec1.downloads[0].at) > 0);
  assert.equal(openAccountText(rec1.downloads[0].emailSealed!), 'recordone@example.com');
  assert.equal(rec1.downloads[1].os, 'windows');
  assert.equal(rec1.downloads[1].from, 'fb');
  assert.equal(openAccountText(rec1.downloads[1].emailSealed!), 'recordone@example.com');

  // Verify Console /api/stats exposes per-day gated download counts without leaking PII
  await store.setJSON('devices/owner-stats', { id: 'owner-stats' });
  const ownerTok = signConsoleCookie({ d: 'owner-stats', exp: Date.now() + 60_000 });
  const statsRes = await consoleFn(new Request(`https://hnmo.au/c/${ENV_DEFAULTS.CONSOLE_SLUG}/api/stats`, {
    headers: { Cookie: `hnmo_session=${ownerTok}; hnmo_device=${ownerTok}`, 'X-Console': '1' },
  }), CTX);
  assert.equal(statsRes.status, 200);
  const statsJson = (await statsRes.json()) as {
    gatedDownloads: { total: number; byOs: Record<string, number>; byDay: Array<{ day: string; total: number; byOs: Record<string, number> }> };
  };
  assert.equal(statsJson.gatedDownloads.total, 3);
  assert.deepEqual(statsJson.gatedDownloads.byOs, { windows: 1, macos: 1, linux: 1 });
  assert.equal(statsJson.gatedDownloads.byDay.length, 1);
  assert.equal(statsJson.gatedDownloads.byDay[0].total, 3);
  assert.doesNotMatch(JSON.stringify(statsJson.gatedDownloads), /recordone|recordtwo|@example\.com/i);

  // Self-service DELETE /api/account/me removes acc1's download record completely
  const delRes1 = await portalFn(new Request('https://hnmo.au/api/account/me', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', Cookie: `hnmo_account=${encodeURIComponent(s1)}` },
    body: JSON.stringify({ confirm: 'DELETE' }),
  }), CTX);
  assert.equal(delRes1.status, 200);
  assert.equal(await readAccountDownloads(store, acc1.id), null, 'self-delete removes account download records');

  // Owner Console deleteHostAccount also removes acc2's download record completely
  const delRes2 = await consoleFn(new Request(`https://hnmo.au/c/${ENV_DEFAULTS.CONSOLE_SLUG}/api/host-account-action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `hnmo_session=${ownerTok}; hnmo_device=${ownerTok}`, 'X-Console': '1' },
    body: JSON.stringify({ accountId: acc2.id, action: 'delete' }),
  }), CTX);
  assert.equal(delRes2.status, 200);
  assert.equal(await readAccountDownloads(store, acc2.id), null, 'console delete removes account download records');

  // Zero account-download blobs remain
  assert.equal((await store.list({ prefix: ACCOUNT_DOWNLOADS_PREFIX })).blobs.length, 0);
  void s2;
});

test('4. EN and VI copy across /privacy/, /downloads/, /, and /terms/ reflects host sign-in download gate & /downloads/ banner handles signed-in state', async () => {
  const privacyHtml = readFileSync(join(PUBLIC_ROOT, 'privacy', 'index.html'), 'utf8');
  const downloadsHtml = readFileSync(join(PUBLIC_ROOT, 'downloads', 'index.html'), 'utf8');
  const homeHtml = readFileSync(join(PUBLIC_ROOT, 'index.html'), 'utf8');
  const termsHtml = readFileSync(join(PUBLIC_ROOT, 'terms', 'index.html'), 'utf8');

  // /privacy/ drops old "Free downloads with no account" & explains stored download record + deletion in EN & VI
  assert.doesNotMatch(privacyHtml, /Free downloads with no account|Tải miễn phí không cần tài khoản/i);
  assert.match(privacyHtml, /Host server download records linked to your account/i);
  assert.match(privacyHtml, /Bản ghi lượt tải máy chủ gắn với tài khoản của bạn/i);
  assert.match(privacyHtml, /To delete your Hub account and its stored IP addresses and download records, contact us via Support/i);
  assert.match(privacyHtml, /Để xóa tài khoản Hub cùng các địa chỉ IP và bản ghi lượt tải đã lưu, hãy liên hệ qua trang Hỗ trợ/i);

  // /downloads/ and home page both use "Sign in to download" / "Đăng nhập để tải" and drop "no account required"
  for (const [label, html] of [['downloads', downloadsHtml], ['home', homeHtml]]) {
    assert.match(html, /Sign in to download/, `${label} EN`);
    assert.match(html, /Đăng nhập để tải/, `${label} VI`);
    assert.doesNotMatch(html, /no account required|không cần tạo tài khoản/i, `${label} drops no-account claim`);
  }

  // /terms/ states hub account requirement in EN & VI
  assert.match(termsHtml, /sign in with an HNMO Hub account/i);
  assert.match(termsHtml, /đăng nhập tài khoản Hub HNMO/i);

  // /downloads/ showcase.js propagates ?from= to sign-in link and flips notice when /api/account/me says signedIn
  const signedInNote = { textContent: '', attrs: {} as Record<string, string> };
  const signInHref = {
    href: '/account?next=%2Fdownloads%2F',
    textContent: 'Sign in to download',
    setAttribute(k: string, v: string) { if (k === 'href') this.href = v; },
    getAttribute(k: string) { return k === 'href' ? this.href : null; },
  };
  const banner = {
    querySelector(sel: string) {
      if (sel === '[data-download-auth-note]') return signedInNote;
      if (sel === '[data-download-auth-actions]') return { querySelector: (s: string) => (s.includes('/account') ? signInHref : null) };
      return null;
    },
  };
  const ctx: Record<string, unknown> = {
    document: {
      documentElement: { lang: 'en' },
      querySelector(sel: string) {
        if (sel === '[data-account-download-banner]') return banner;
        return null;
      },
      querySelectorAll() { return []; },
      getElementById() { return null; },
    },
    location: { origin: 'https://hnmo.au', search: '?from=fb', pathname: '/downloads/' },
    navigator: { language: 'en-US' },
    localStorage: { getItem: () => null, setItem() {} },
    URL,
    URLSearchParams,
    fetch: async (url: string) => {
      if (url === '/api/account/me') {
        return { ok: true, json: async () => ({ signedIn: true, account: { maskedEmail: 'h***@gmail.com' } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
  vm.runInNewContext(SHOWCASE_JS, ctx);
  await new Promise(r => setImmediate(r));
  assert.match(signedInNote.textContent, /Signed in \(h\*\*\*@gmail\.com\)/);
  assert.equal(signInHref.href, '/account');
  assert.equal(signInHref.textContent, 'My account');
});
