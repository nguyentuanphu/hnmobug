// Netlify Function: HVR (dktx) Google Sign-In Hub Relay (aligned with #506 contract 7896757984 + review hardening).
// Strictly isolated from /api/admin-auth/*: dedicated Ed25519 key (keys/hvr-auth), domain HNMO-HVR-IDENTITY-V1\n,
// purpose hvr-google-signin-v1. Reuses the same Hub account (upsertVerifiedAccount) and NEVER emits hostLink receipts.
// No host-registered HVR instance store exists in hnmobug, so Hub shows an explicit EN/VI confirmation page naming
// the receiving callback origin before minting any relay code.
// Replay note: every assertion carries a unique `jti` and caller `nonce`; HVR MUST keep a `jti`/`nonce` replay cache
// for the full assertion lifetime (`exp` plus any accepted clock skew).
// Endpoints:
//   GET  /api/hvr-auth/public-key -> active public key + recent retired keys for rotation grace (cached 60s)
//   GET  /api/hvr-auth/start      -> validates callback/state/nonce + mandatory PKCE S256, binds cookie, 302 to Google OAuth
//   GET  /api/hvr-auth/callback   -> verifies Google OAuth + ID token JWKS, refuses disabled accounts generically,
//                                    stores pending consent record, 303 to /api/hvr-auth/confirm
//   GET  /api/hvr-auth/confirm    -> renders zero-JS EN/VI confirmation page naming receiving host origin + VPS IP notice
//   POST /api/hvr-auth/confirm    -> single-use CSRF + cookie check; approve mints relay code, cancel/disabled -> signin_refused
//   POST /api/hvr-auth/exchange   -> single-use server-to-server check { code, callback, nonce, verifier }, returns Ed25519 assertion and,
//                                    next to it, the account's own linked servers (names and versions, never an address)
import { createHash, randomBytes, randomUUID, sign as edSign } from 'node:crypto';
import {
  accountHash,
  canonicalHubOrigin,
  googleTokenErrorCode,
  hubSiteOrigin,
  normalizeEmail,
  upsertVerifiedAccount,
  verifyGoogleIdTokenWithMatcher,
  type AccountRecord,
} from '../lib/accounts.mts';
import { cookies } from '../lib/auth.mts';
import { clientIp, hub, ipHash, json } from '../lib/hub.mts';
import {
  forbiddenSpkiForPurpose,
  resolveRetiredHvrAuthPublicKeys,
  unwrapPurposeSecret,
  wrapPurposeSecret,
} from '../lib/hub-keys.mts';
import {
  HVR_ASSERTION_TTL_SEC,
  HVR_AUTH_PURPOSE,
  HVR_AUTH_RETIRED_GRACE_MS,
  HVR_AUTH_SIGN_DOMAIN,
  HVR_CODE_TTL_MS,
  HVR_CONSENT_COOKIE,
  HVR_CONSENT_TTL_MS,
  HVR_GENERIC_REFUSAL_ERROR,
  HVR_RELAY_COOKIE,
  HVR_SCHEMA_VERSION,
  HVR_STATE_TTL_MS,
  hvrAuthBaseSettings,
  hvrConsentCookieHeader,
  hvrDigest,
  hvrRelayCookieHeader,
  renderHvrConsentPage,
  resolveHvrAuthSigningKey,
  safeEqualUtf8,
  signHvrCookieValue,
  unsignHvrCookieValue,
  validateHvrCallbackUrl,
  type HvrAuthAssertionClaims,
  type HvrConsentRecord,
  type HvrOAuthStateRecord,
  type HvrRelayCodeRecord,
} from '../lib/hvr-auth.mts';
import { ownServers, type OwnServer } from '../lib/host-links.mts';
import { mutate } from '../lib/ledger.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const STATE_RE = /^[A-Za-z0-9._~-]{16,256}$/;
const NONCE_RE = /^[A-Za-z0-9._~-]{16,256}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const GOOGLE_STATE_RE = /^[A-Za-z0-9_-]{16,80}$/;
const CONSENT_ID_RE = /^[A-Za-z0-9_-]{16,80}$/;
const CSRF_TOKEN_RE = /^[A-Za-z0-9_-]{16,80}$/;
const SAFE_OAUTH_ERR_RE = /^[A-Za-z0-9_-]{1,64}$/;

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer',
} as const;

const PUBLIC_KEY_HEADERS = {
  'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
  'X-Content-Type-Options': 'nosniff',
} as const;

const pkceS256 = (verifier: string): string =>
  createHash('sha256').update(verifier, 'ascii').digest('base64url');

async function parseJson(req: Request, maxBytes = 8192): Promise<Record<string, unknown> | null> {
  const raw = await req.text();
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function parseForm(req: Request, maxBytes = 4096): Promise<URLSearchParams | null> {
  const ct = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/x-www-form-urlencoded') return null;
  const raw = await req.text();
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) return null;
  return new URLSearchParams(raw);
}

const redirectWithCookies = (
  location: string,
  status: 302 | 303 = 302,
  setCookies: readonly string[] = [],
): Response => {
  const headers = new Headers({ Location: location, ...NO_STORE_HEADERS });
  for (const cookie of setCookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status, headers });
};

const redirect302 = (location: string, headers: Record<string, string> = {}) =>
  new Response(null, { status: 302, headers: { Location: location, ...NO_STORE_HEADERS, ...headers } });

const redirect303 = (location: string, setCookies: readonly string[] = []) =>
  redirectWithCookies(location, 303, setCookies);

const hasStrictHubOrigin = (req: Request, hubOrigin: string): boolean => {
  const fetchSite = (req.headers.get('sec-fetch-site') || '').trim().toLowerCase();
  if (fetchSite === 'cross-site') return false;
  const reqOrigin = req.headers.get('origin');
  if (!reqOrigin) return true;
  return reqOrigin === hubOrigin;
};

const hasAllowedOrigin = (req: Request, hubOrigin: string, callback: string): boolean => {
  const reqOrigin = req.headers.get('origin');
  if (!reqOrigin) return true;
  return reqOrigin === hubOrigin || reqOrigin === new URL(callback).origin;
};

async function isExistingAccountDisabled(
  store: ReturnType<typeof hub>,
  email: string,
  googleSub: string,
): Promise<boolean> {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  const gHash = accountHash('google', googleSub);
  const eHash = accountHash('email', normalized);
  const gPtr = (await store.get(`accounts-by-google/${gHash}`, { type: 'json' })) as { accountId?: string } | null;
  const ePtr = gPtr?.accountId
    ? null
    : (await store.get(`accounts-by-email/${eHash}`, { type: 'json' })) as { accountId?: string } | null;
  const existingId = gPtr?.accountId ?? ePtr?.accountId;
  if (!existingId) return false;
  const existing = (await store.get(`accounts/${existingId}`, { type: 'json' })) as AccountRecord | null;
  return Boolean(existing && !existing.deletedAt && existing.disabledAt);
}

export async function handleHvrAuth(
  req: Request,
  context: { ip?: string } = {},
  send: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  const now = new Date();
  const origin = hubSiteOrigin(req);
  const ip = clientIp(req, context);
  const ipKey = ipHash(ip || 'unknown');

  // Public metadata for the dedicated hvr-auth verification key (never exposes any private key).
  if (path === '/api/hvr-auth/public-key') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return json({ ok: false, error: 'GET only' }, 405, NO_STORE_HEADERS);
    }
    const signingKey = await resolveHvrAuthSigningKey(store);
    if (!signingKey) return json({ ok: false, error: 'none' }, 404, NO_STORE_HEADERS);
    if (req.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { ...PUBLIC_KEY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    const forbidden = await forbiddenSpkiForPurpose(store, 'hvr-auth');
    const cutoffMs = now.getTime() - HVR_AUTH_RETIRED_GRACE_MS;
    const retired = (await resolveRetiredHvrAuthPublicKeys(store, forbidden)).filter((entry) => {
      if (entry.keyId.toLowerCase() === signingKey.keyId.toLowerCase()) return false;
      const retiredMs = Date.parse(entry.retiredAt);
      return Number.isFinite(retiredMs) && retiredMs >= cutoffMs;
    });
    const keys = [
      {
        keyId: signingKey.keyId,
        publicKeyPem: signingKey.publicPem,
        purpose: HVR_AUTH_PURPOSE,
        algorithm: 'Ed25519' as const,
        active: true,
        made: (signingKey as { made?: string | null }).made ?? null,
      },
      ...retired.map((entry) => ({
        keyId: entry.keyId,
        publicKeyPem: entry.publicPem,
        purpose: HVR_AUTH_PURPOSE,
        algorithm: 'Ed25519' as const,
        active: false,
        made: entry.made || null,
        retiredAt: entry.retiredAt,
      })),
    ];
    const previous = retired[0]
      ? { keyId: retired[0].keyId, publicKeyPem: retired[0].publicPem, retiredAt: retired[0].retiredAt }
      : null;

    return json({
      ok: true,
      keyId: signingKey.keyId,
      algorithm: 'Ed25519',
      purpose: HVR_AUTH_PURPOSE,
      domainPrefix: HVR_AUTH_SIGN_DOMAIN,
      publicKeyPem: signingKey.publicPem,
      keys,
      previous,
    }, 200, PUBLIC_KEY_HEADERS);
  }

  const baseSettings = hvrAuthBaseSettings();
  const signingKey = baseSettings ? await resolveHvrAuthSigningKey(store) : null;
  if (!baseSettings || !signingKey) {
    return json({ ok: false, error: 'hvr-auth-unavailable' }, 503, NO_STORE_HEADERS);
  }
  const settings = { ...baseSettings, signingKey };

  // 1. GET /api/hvr-auth/start?callback=<encoded>&state=<state>&nonce=<nonce>&code_challenge=<b64url>&code_challenge_method=S256
  if (path === '/api/hvr-auth/start') {
    if (req.method !== 'GET') return json({ ok: false, error: 'GET only' }, 405, NO_STORE_HEADERS);
    const rate = await consumeRateLimit(store, `hvr-auth-start/ip-${ipKey}`, 30, 15 * 60_000, now);
    if (!rate.allowed) {
      return json({ ok: false, error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(rate.retryAfterSeconds) });
    }

    const callback = validateHvrCallbackUrl(url.searchParams.get('callback'));
    const clientState = (url.searchParams.get('state') || '').trim();
    const nonce = (url.searchParams.get('nonce') || '').trim();
    const rawChallenge = url.searchParams.get('code_challenge');
    const rawMethod = url.searchParams.get('code_challenge_method');

    if (!callback || !STATE_RE.test(clientState) || !NONCE_RE.test(nonce)) {
      return json({ ok: false, error: 'invalid-hvr-auth-params' }, 400, NO_STORE_HEADERS);
    }

    // PKCE S256 is mandatory on /start: reject missing challenge, missing method, or any non-S256 downgrade.
    if (rawMethod !== 'S256' || typeof rawChallenge !== 'string' || !CHALLENGE_RE.test(rawChallenge)) {
      return json({ ok: false, error: 'invalid-pkce-params' }, 400, NO_STORE_HEADERS);
    }
    const codeChallenge = rawChallenge;

    const googleState = randomBytes(24).toString('base64url');
    const googleNonce = randomBytes(24).toString('base64url');
    const googleVerifier = randomBytes(32).toString('base64url');
    const browserSecret = randomBytes(24).toString('base64url');
    const expiresAt = new Date(now.getTime() + HVR_STATE_TTL_MS).toISOString();

    const stateRec: HvrOAuthStateRecord = {
      id: googleState,
      callback,
      clientState,
      nonce,
      codeChallenge,
      googleNonceHash: hvrDigest('google-nonce', googleNonce),
      browserSecretHash: hvrDigest('browser', browserSecret),
      googleVerifierSealed: wrapPurposeSecret('hvr-auth', googleVerifier),
      createdAt: now.toISOString(),
      expiresAt,
    };
    await store.setJSON(`hvr-auth-state/${googleState}`, stateRec, { onlyIfNew: true });

    const cookieVal = signHvrCookieValue({ s: googleState, b: browserSecret, exp: Date.parse(expiresAt) });
    const googleParams = new URLSearchParams({
      client_id: settings.googleClientId,
      redirect_uri: `${origin}/api/hvr-auth/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state: googleState,
      nonce: googleNonce,
      code_challenge: pkceS256(googleVerifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });

    return redirect302(`https://accounts.google.com/o/oauth2/v2/auth?${googleParams.toString()}`, {
      'Set-Cookie': hvrRelayCookieHeader(cookieVal, Math.floor(HVR_STATE_TTL_MS / 1000), origin),
    });
  }

  // 2. GET /api/hvr-auth/callback
  if (path === '/api/hvr-auth/callback') {
    if (req.method !== 'GET') return json({ ok: false, error: 'GET only' }, 405, NO_STORE_HEADERS);
    const clearCookie = { 'Set-Cookie': hvrRelayCookieHeader('', 0, origin) };
    const rate = await consumeRateLimit(store, `hvr-auth-cb/ip-${ipKey}`, 30, 15 * 60_000, now);
    if (!rate.allowed) {
      return json({ ok: false, error: 'limit' }, 429, { ...NO_STORE_HEADERS, ...clearCookie, 'Retry-After': String(rate.retryAfterSeconds) });
    }

    const googleState = url.searchParams.get('state') || '';
    const googleCode = url.searchParams.get('code') || '';
    const googleError = url.searchParams.get('error') || '';
    const cookiePayload = unsignHvrCookieValue<{ s?: string; b?: string; exp?: number }>(cookies(req)[HVR_RELAY_COOKIE]);

    if (
      !GOOGLE_STATE_RE.test(googleState)
      || !cookiePayload?.s
      || !cookiePayload.b
      || typeof cookiePayload.exp !== 'number'
      || cookiePayload.exp <= now.getTime()
      || !safeEqualUtf8(cookiePayload.s, googleState)
    ) {
      return json({ ok: false, error: 'invalid-state' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    // Atomically consume Hub-to-Google OAuth state (single-use).
    const stateRec = await mutate<HvrOAuthStateRecord, HvrOAuthStateRecord | null>(store, `hvr-auth-state/${googleState}`, async (current) => {
      if (!current || Date.parse(current.expiresAt) <= now.getTime()) return { keep: null };
      return { next: { ...current, expiresAt: new Date(0).toISOString() }, result: current };
    });
    await store.delete(`hvr-auth-state/${googleState}`);

    if (!stateRec || !safeEqualUtf8(hvrDigest('browser', cookiePayload.b), stateRec.browserSecretHash)) {
      return json({ ok: false, error: 'invalid-state' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    // Re-validate stored callback and mandatory PKCE challenge defensively before issuing any consent or redirect.
    const callback = validateHvrCallbackUrl(stateRec.callback);
    if (!callback) {
      return json({ ok: false, error: 'invalid-callback' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }
    if (typeof stateRec.codeChallenge !== 'string' || !CHALLENGE_RE.test(stateRec.codeChallenge)) {
      return json({ ok: false, error: 'invalid-state' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    if (googleError) {
      const safeErr = SAFE_OAUTH_ERR_RE.test(googleError) ? googleError : 'oauth_error';
      const target = `${callback}?${new URLSearchParams({ error: safeErr, state: stateRec.clientState }).toString()}`;
      return redirect302(target, clearCookie);
    }

    if (!googleCode || googleCode.length > 2048) {
      return json({ ok: false, error: 'missing-code' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    const googleVerifier = unwrapPurposeSecret('hvr-auth', stateRec.googleVerifierSealed);
    let tokenPayload: { id_token?: string } = {};
    try {
      const tokenRes = await send('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: settings.googleClientId,
          client_secret: settings.googleClientSecret,
          code: googleCode,
          code_verifier: googleVerifier,
          grant_type: 'authorization_code',
          redirect_uri: `${origin}/api/hvr-auth/callback`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!tokenRes.ok) {
        const reason = await googleTokenErrorCode(tokenRes);
        console.warn(`[hvr-auth] google token exchange failed: http ${tokenRes.status} ${reason}`);
        return json({ ok: false, error: 'oauth-exchange-failed', reason }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
      }
      tokenPayload = (await tokenRes.json()) as { id_token?: string };
    } catch {
      return json({ ok: false, error: 'oauth-exchange-failed' }, 502, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    const verified = await verifyGoogleIdTokenWithMatcher(
      tokenPayload.id_token,
      settings.googleClientId,
      (rawNonce) => safeEqualUtf8(hvrDigest('google-nonce', rawNonce), stateRec.googleNonceHash),
      send,
      now,
    );
    if (!verified) {
      return json({ ok: false, error: 'invalid-id-token' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    // Disabled Hub account: return generic error=signin_refused so account status is never disclosed to the callback URL.
    if (await isExistingAccountDisabled(store, verified.email, verified.sub)) {
      const refusedTarget = `${callback}?${new URLSearchParams({ error: HVR_GENERIC_REFUSAL_ERROR, state: stateRec.clientState }).toString()}`;
      return redirect302(refusedTarget, clearCookie);
    }

    // Store pending consent record and redirect to Hub confirmation page BEFORE minting any relay code.
    const consentId = randomBytes(24).toString('base64url');
    const consentBrowserSecret = randomBytes(24).toString('base64url');
    const csrfToken = randomBytes(24).toString('base64url');
    const consentExpiresAt = new Date(now.getTime() + HVR_CONSENT_TTL_MS).toISOString();
    const consentRec: HvrConsentRecord = {
      id: consentId,
      callback,
      clientState: stateRec.clientState,
      nonce: stateRec.nonce,
      codeChallenge: stateRec.codeChallenge,
      sub: verified.sub,
      email: verified.email,
      name: verified.name ?? null,
      emailVerified: true,
      browserSecretHash: hvrDigest('consent-browser', consentBrowserSecret),
      csrfHash: hvrDigest('consent-csrf', csrfToken),
      createdAt: now.toISOString(),
      expiresAt: consentExpiresAt,
      consumedAt: null,
    };
    await store.setJSON(`hvr-auth-consent/${consentId}`, consentRec, { onlyIfNew: true });

    const consentCookieVal = signHvrCookieValue({
      c: consentId,
      b: consentBrowserSecret,
      f: csrfToken,
      exp: Date.parse(consentExpiresAt),
    });
    return redirect303('/api/hvr-auth/confirm', [
      hvrRelayCookieHeader('', 0, origin),
      hvrConsentCookieHeader(consentCookieVal, Math.floor(HVR_CONSENT_TTL_MS / 1000), origin),
    ]);
  }

  // 2b. GET / POST /api/hvr-auth/confirm — explicit host confirmation page before issuing any relay code
  if (path === '/api/hvr-auth/confirm') {
    if (req.method !== 'GET' && req.method !== 'POST') {
      return json({ ok: false, error: 'GET or POST only' }, 405, NO_STORE_HEADERS);
    }
    const clearConsentCookie = hvrConsentCookieHeader('', 0, origin);
    const rate = await consumeRateLimit(store, `hvr-auth-confirm/ip-${ipKey}`, 30, 15 * 60_000, now);
    if (!rate.allowed) {
      return json({ ok: false, error: 'limit' }, 429, {
        ...NO_STORE_HEADERS,
        'Set-Cookie': clearConsentCookie,
        'Retry-After': String(rate.retryAfterSeconds),
      });
    }

    if (req.method === 'POST') {
      if (!hasStrictHubOrigin(req, origin)) {
        return json({ ok: false, error: 'invalid-origin' }, 403, NO_STORE_HEADERS);
      }
      const form = await parseForm(req);
      if (!form) {
        return json({ ok: false, error: 'invalid-form' }, 400, NO_STORE_HEADERS);
      }
      const cookiePayload = unsignHvrCookieValue<{ c?: string; b?: string; f?: string; exp?: number }>(
        cookies(req)[HVR_CONSENT_COOKIE],
      );
      if (
        !cookiePayload?.c
        || !cookiePayload.b
        || !cookiePayload.f
        || typeof cookiePayload.exp !== 'number'
        || cookiePayload.exp <= now.getTime()
        || !CONSENT_ID_RE.test(cookiePayload.c)
        || !CSRF_TOKEN_RE.test(cookiePayload.f)
      ) {
        return json({ ok: false, error: 'invalid-consent' }, 403, { ...NO_STORE_HEADERS, 'Set-Cookie': clearConsentCookie });
      }

      const consentId = cookiePayload.c;
      const decision = (form.get('decision') || '').trim();
      const csrf = form.get('csrf') || '';
      const hasValidCsrfForm = CSRF_TOKEN_RE.test(csrf);

      type ConfirmResult = { ok: true; record: HvrConsentRecord } | { ok: false };
      const outcome = await mutate<HvrConsentRecord, ConfirmResult>(store, `hvr-auth-consent/${consentId}`, async (current) => {
        if (!current || current.consumedAt || Date.parse(current.expiresAt) <= now.getTime()) {
          return { keep: { ok: false } };
        }
        // Single-use invalidation on first presentation regardless of decision or CSRF validity.
        const invalidated: HvrConsentRecord = { ...current, consumedAt: now.toISOString() };
        if (
          !hasValidCsrfForm
          || !safeEqualUtf8(hvrDigest('consent-browser', cookiePayload.b!), current.browserSecretHash)
          || !safeEqualUtf8(hvrDigest('consent-csrf', cookiePayload.f!), current.csrfHash)
          || !safeEqualUtf8(hvrDigest('consent-csrf', csrf), current.csrfHash)
        ) {
          return { next: invalidated, result: { ok: false } };
        }
        return { next: invalidated, result: { ok: true, record: current } };
      });
      await store.delete(`hvr-auth-consent/${consentId}`);

      if (!outcome.ok) {
        return json({ ok: false, error: 'invalid-consent' }, 403, { ...NO_STORE_HEADERS, 'Set-Cookie': clearConsentCookie });
      }

      const rec = outcome.record;
      const callback = validateHvrCallbackUrl(rec.callback);
      if (!callback || typeof rec.codeChallenge !== 'string' || !CHALLENGE_RE.test(rec.codeChallenge)) {
        return json({ ok: false, error: 'invalid-consent' }, 403, { ...NO_STORE_HEADERS, 'Set-Cookie': clearConsentCookie });
      }

      if (decision !== 'approve') {
        const refusedTarget = `${callback}?${new URLSearchParams({ error: HVR_GENERIC_REFUSAL_ERROR, state: rec.clientState }).toString()}`;
        return redirect303(refusedTarget, [clearConsentCookie]);
      }

      if (await isExistingAccountDisabled(store, rec.email, rec.sub)) {
        const refusedTarget = `${callback}?${new URLSearchParams({ error: HVR_GENERIC_REFUSAL_ERROR, state: rec.clientState }).toString()}`;
        return redirect303(refusedTarget, [clearConsentCookie]);
      }

      const relayCode = randomBytes(24).toString('base64url');
      const codeHash = hvrDigest('relay-code', relayCode);
      const codeRec: HvrRelayCodeRecord = {
        codeHash,
        callback,
        nonce: rec.nonce,
        codeChallenge: rec.codeChallenge,
        sub: rec.sub,
        email: rec.email,
        name: rec.name,
        emailVerified: true,
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + HVR_CODE_TTL_MS).toISOString(),
        consumedAt: null,
      };
      await store.setJSON(`hvr-auth-code/${codeHash}`, codeRec, { onlyIfNew: true });

      const backUrl = `${callback}?${new URLSearchParams({ code: relayCode, state: rec.clientState }).toString()}`;
      return redirect303(backUrl, [clearConsentCookie]);
    }

    // GET /api/hvr-auth/confirm
    const cookiePayload = unsignHvrCookieValue<{ c?: string; b?: string; f?: string; exp?: number }>(
      cookies(req)[HVR_CONSENT_COOKIE],
    );
    if (
      !cookiePayload?.c
      || !cookiePayload.b
      || !cookiePayload.f
      || typeof cookiePayload.exp !== 'number'
      || cookiePayload.exp <= now.getTime()
      || !CONSENT_ID_RE.test(cookiePayload.c)
      || !CSRF_TOKEN_RE.test(cookiePayload.f)
    ) {
      return json({ ok: false, error: 'invalid-consent' }, 403, { ...NO_STORE_HEADERS, 'Set-Cookie': clearConsentCookie });
    }

    const rec = (await store.get(`hvr-auth-consent/${cookiePayload.c}`, { type: 'json' })) as HvrConsentRecord | null;
    if (
      !rec
      || rec.consumedAt
      || Date.parse(rec.expiresAt) <= now.getTime()
      || !safeEqualUtf8(hvrDigest('consent-browser', cookiePayload.b), rec.browserSecretHash)
      || !safeEqualUtf8(hvrDigest('consent-csrf', cookiePayload.f), rec.csrfHash)
    ) {
      return json({ ok: false, error: 'invalid-consent' }, 403, { ...NO_STORE_HEADERS, 'Set-Cookie': clearConsentCookie });
    }

    const callback = validateHvrCallbackUrl(rec.callback);
    if (!callback || typeof rec.codeChallenge !== 'string' || !CHALLENGE_RE.test(rec.codeChallenge)) {
      return json({ ok: false, error: 'invalid-consent' }, 403, { ...NO_STORE_HEADERS, 'Set-Cookie': clearConsentCookie });
    }

    const callbackOrigin = new URL(callback).origin;
    const styleNonce = randomBytes(16).toString('base64');
    const html = renderHvrConsentPage({
      email: rec.email,
      callback,
      csrf: cookiePayload.f,
      styleNonce,
    });
    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        ...NO_STORE_HEADERS,
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          `default-src 'none'; style-src 'nonce-${styleNonce}'; script-src 'none'; img-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${callbackOrigin}`,
      },
    });
  }

  // 3. POST /api/hvr-auth/exchange { code, callback, nonce, verifier }
  if (path === '/api/hvr-auth/exchange') {
    if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405, NO_STORE_HEADERS);
    const rate = await consumeRateLimit(store, `hvr-auth-exchange/ip-${ipKey}`, 30, 15 * 60_000, now);
    if (!rate.allowed) {
      return json({ ok: false, error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(rate.retryAfterSeconds) });
    }

    const body = await parseJson(req);
    if (!body) return json({ ok: false, error: 'invalid-json' }, 400, NO_STORE_HEADERS);

    const relayCode = typeof body.code === 'string' ? body.code.trim() : '';
    const callback = validateHvrCallbackUrl(body.callback);
    const nonce = typeof body.nonce === 'string' ? body.nonce.trim() : '';
    const verifier = typeof body.verifier === 'string' ? body.verifier : '';

    if (!callback) return json({ ok: false, error: 'invalid-callback' }, 400, NO_STORE_HEADERS);
    if (!hasAllowedOrigin(req, origin, callback)) {
      return json({ ok: false, error: 'invalid-origin' }, 403, NO_STORE_HEADERS);
    }
    if (!relayCode || relayCode.length < 16 || relayCode.length > 256 || !NONCE_RE.test(nonce)) {
      return json({ ok: false, error: 'invalid-exchange' }, 403, NO_STORE_HEADERS);
    }

    const codeHash = hvrDigest('relay-code', relayCode);
    const hasValidVerifierSyntax = PKCE_VERIFIER_RE.test(verifier);
    const computedChallenge = hasValidVerifierSyntax ? pkceS256(verifier) : null;

    type ExchangeResult =
      | { ok: true; record: HvrRelayCodeRecord }
      | { ok: false; status: 400 | 401; error: 'invalid-pkce-verifier' | 'invalid-exchange' };
    const outcome = await mutate<HvrRelayCodeRecord, ExchangeResult>(store, `hvr-auth-code/${codeHash}`, async (current) => {
      if (!current || current.consumedAt || Date.parse(current.expiresAt) <= now.getTime()) {
        return {
          keep: hasValidVerifierSyntax
            ? { ok: false, status: 401, error: 'invalid-exchange' }
            : { ok: false, status: 400, error: 'invalid-pkce-verifier' },
        };
      }
      // Single-use invalidation on first presentation regardless of callback/nonce/PKCE match.
      const invalidated: HvrRelayCodeRecord = { ...current, consumedAt: now.toISOString() };
      if (!computedChallenge) {
        return { next: invalidated, result: { ok: false, status: 400, error: 'invalid-pkce-verifier' } };
      }
      if (
        !safeEqualUtf8(callback, current.callback)
        || !safeEqualUtf8(nonce, current.nonce)
        || typeof current.codeChallenge !== 'string'
        || !CHALLENGE_RE.test(current.codeChallenge)
        || !safeEqualUtf8(computedChallenge, current.codeChallenge)
      ) {
        return { next: invalidated, result: { ok: false, status: 401, error: 'invalid-exchange' } };
      }
      return { next: invalidated, result: { ok: true, record: current } };
    });

    await store.delete(`hvr-auth-code/${codeHash}`);
    if (!outcome.ok) {
      return json({ ok: false, error: outcome.error }, outcome.status, NO_STORE_HEADERS);
    }

    const rec = outcome.record;
    if (await isExistingAccountDisabled(store, rec.email, rec.sub)) {
      return json({ ok: false, error: HVR_GENERIC_REFUSAL_ERROR }, 403, NO_STORE_HEADERS);
    }

    // Reuse the SAME Hub account keyed by verified email / Google sub without emitting hostLink receipts or browser sessions.
    const account = await upsertVerifiedAccount(
      store,
      {
        email: rec.email,
        displayName: rec.name ?? null,
        method: 'google',
        googleSub: rec.sub,
        ip,
      },
      now,
    );
    if (account.disabledAt || account.deletedAt) {
      return json({ ok: false, error: HVR_GENERIC_REFUSAL_ERROR }, 403, NO_STORE_HEADERS);
    }

    // A help for the first setup only: the sign-in works without it.
    const servers: OwnServer[] = await ownServers(store, account.id).catch((error: unknown) => {
      console.warn(`[hvr-auth] the list of servers failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return [];
    });

    const iat = Math.floor(now.getTime() / 1000);
    const payloadObj: HvrAuthAssertionClaims = {
      schemaVersion: HVR_SCHEMA_VERSION,
      purpose: HVR_AUTH_PURPOSE,
      keyId: signingKey.keyId,
      iss: canonicalHubOrigin(),
      aud: rec.callback,
      nonce: rec.nonce,
      jti: randomUUID(),
      iat,
      nbf: iat,
      exp: iat + HVR_ASSERTION_TTL_SEC,
      sub: rec.sub,
      email: rec.email,
      emailVerified: true,
      ...(rec.name ? { name: rec.name } : {}),
    };

    const payloadBytes = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    // Domain-separated Ed25519 signature over `HNMO-HVR-IDENTITY-V1\n` + UTF-8 payloadBytes with dedicated hvr-auth key only.
    const message = Buffer.concat([Buffer.from(HVR_AUTH_SIGN_DOMAIN, 'utf8'), payloadBytes]);
    const signature = edSign(null, message, signingKey.privateKey);

    return json({
      ok: true,
      keyId: signingKey.keyId,
      payloadB64: payloadBytes.toString('base64url'),
      signatureB64: signature.toString('base64url'),
      servers,
    }, 200, NO_STORE_HEADERS);
  }

  return json({ ok: false, error: 'not-found' }, 404, NO_STORE_HEADERS);
}

export default async (req: Request, context: { ip?: string } = {}) => handleHvrAuth(req, context);

export const config = { path: '/api/hvr-auth/*' };
