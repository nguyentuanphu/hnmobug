// Netlify Function: Google OAuth + 6-digit email OTP + Desktop/Mobile PKCE auth handoff (tracker i122).
// Serves: GET /auth/client, GET /auth/mobile-return, POST|GET /api/auth/google/start, GET /api/auth/google/callback,
// POST /api/auth/email/request, POST /api/auth/email/verify, POST /api/auth/client/start,
// GET /api/auth/client/poll, POST /api/auth/client/exchange, POST /api/auth/logout.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { googleTokenErrorCode } from '../lib/accounts.mts';
export { googleTokenErrorCode };
import {
  ACCOUNT_SESSION_DAYS,
  CLIENT_AUTH_TTL_MS,
  OAUTH_STATE_TTL_MS,
  OTP_TTL_MS,
  accountCookie,
  accountHash,
  appendAccountCookies,
  canonicalEmail,
  createSession,
  generateSixDigitCode,
  hubSiteOrigin,
  maskEmail,
  normalizeEmail,
  openAccountText,
  otpCodeHash,
  passesAccountCsrf,
  readAuthenticatedAccount,
  sanitizeNextPath,
  sealAccountText,
  upsertVerifiedAccount,
  verifyGoogleIdToken,
  type AccountRecord,
  type ClientAuthRecord,
  type EmailChallengeRecord,
  type OAuthStateRecord,
} from '../lib/accounts.mts';
import { clientAuthPage, emailSignInEnabled, mobileReturnPage } from '../lib/account-pages.mts';
import { clientIp, hub, ipHash, json, safeEqualUtf8 } from '../lib/hub.mts';
import {
  checkAccountHostLinkAvailability,
  issueAccountHostLinkReceipt,
  readMachineOwnerHint,
  type HostLinkReceiptEnvelope,
} from '../lib/host-links.mts';
import { resolveHubLinkKey } from '../lib/hub-keys.mts';
import { mutate } from '../lib/ledger.mts';
import { cleanFolder } from '../lib/limits.mts';
import { checkPollCadence, consumeRateLimit } from '../lib/rate-limit.mts';
import { cleanMachine } from '../lib/report.mts';
import { createServerSession } from '../lib/server-sessions.mts';
import { turnstileSiteKey, verifyTurnstile } from '../lib/turnstile.mts';
import { sydneyDay } from '../lib/day.mts';

const html = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
      ...headers,
    },
  });

const pkceS256 = (verifier: string): string =>
  createHash('sha256').update(verifier, 'utf8').digest('base64url');

const isValidPkceString = (val: unknown): val is string =>
  typeof val === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(val);

async function parseJson(req: Request, maxBytes = 8192): Promise<Record<string, unknown> | null> {
  const raw = await req.text();
  if (raw.length > maxBytes) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function buildClientCallbackUrl(origin: string, client: Pick<ClientAuthRecord, 'redirectKind' | 'loopbackPort' | 'clientState'>, authCode: string): string {
  const params = new URLSearchParams({ authCode, state: client.clientState });
  if (client.redirectKind === 'loopback' && client.loopbackPort && client.loopbackPort >= 1024 && client.loopbackPort <= 65535) {
    return `http://127.0.0.1:${client.loopbackPort}/auth/callback?${params.toString()}`;
  }
  if (client.redirectKind === 'custom-scheme') {
    return `hnmo://auth?${params.toString()}`;
  }
  return `${origin}/auth/mobile-return?${params.toString()}`;
}

async function validatePendingClientFlow(
  store: ReturnType<typeof hub>,
  pollId: unknown,
  state: unknown,
  now: Date,
): Promise<OAuthStateRecord['clientFlow'] | null> {
  if (typeof pollId !== 'string' || !pollId.trim() || typeof state !== 'string' || !state) return null;
  const client = (await store.get(`client-auth/${pollId.trim()}`, { type: 'json' })) as ClientAuthRecord | null;
  if (!client || client.status !== 'pending' || Date.parse(client.expiresAt) <= now.getTime() || !safeEqualUtf8(client.clientState, state)) {
    return null;
  }
  return {
    pollId: client.pollId,
    codeChallenge: client.codeChallenge,
    redirectKind: client.redirectKind,
    ...(client.loopbackPort ? { loopbackPort: client.loopbackPort } : {}),
    clientState: client.clientState,
  };
}

async function sendOtpEmail(
  toEmail: string,
  code: string,
  lang: 'en' | 'vi',
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const apiKey = (env.EMAIL_API_KEY || '').trim();
  if (!apiKey) return false;
  const endpoint = (env.EMAIL_API_URL || 'https://api.resend.com/emails').trim();
  const from = (env.EMAIL_FROM || 'HNMO <noreply@hnmo.au>').trim();
  const subject = lang === 'vi'
    ? `${code} là mã xác nhận HNMO của bạn`
    : `${code} is your HNMO verification code`;
  const text = lang === 'vi'
    ? `Mã xác nhận tài khoản HNMO của bạn là: ${code}\n\nMã có hiệu lực trong 10 phút để đăng nhập quản lý Gói server tại hnmo.au. Nếu bạn không yêu cầu, hãy bỏ qua thư này.`
    : `Your HNMO verification code is: ${code}\n\nThis code expires in 10 minutes and signs you in to manage your Server plans on hnmo.au. If you did not request it, ignore this email.`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [toEmail], subject, text }),
    signal: AbortSignal.timeout(8000),
  });
  return res.ok;
}

export default async (req: Request, context: { ip?: string } = {}) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  const now = new Date();
  const origin = hubSiteOrigin(req);
  const hostname = new URL(origin).hostname;
  const ip = clientIp(req, context);
  const ipKey = ipHash(ip || 'unknown');
  const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();

  // 1. External system-browser OAuth/OTP landing page for Desktop & Mobile apps
  if (path === '/auth/client' && req.method === 'GET') {
    const pollId = (url.searchParams.get('pollId') || '').trim();
    const state = (url.searchParams.get('state') || '').trim();
    const challenge = (url.searchParams.get('challenge') || '').trim();
    if (!pollId || !state || !challenge) return html(mobileReturnPage('/account'), 400);
    const client = (await store.get(`client-auth/${pollId}`, { type: 'json' })) as ClientAuthRecord | null;
    if (!client || client.status !== 'pending' || !safeEqualUtf8(client.codeChallenge, challenge) || !safeEqualUtf8(client.clientState, state) || Date.parse(client.expiresAt) <= now.getTime()) {
      return html(`<!doctype html><html><body><p>Sign-in link expired. Please start again from HNMO.</p></body></html>`, 410);
    }
    return html(clientAuthPage({
      turnstileSiteKey: turnstileSiteKey(),
      googleEnabled: Boolean(googleClientId && googleClientSecret),
      pollId,
      clientState: state,
      challenge,
    }));
  }

  if (path === '/auth/mobile-return' && req.method === 'GET') {
    const authCode = url.searchParams.get('authCode') || '';
    const state = url.searchParams.get('state') || '';
    const deep = authCode && state
      ? `hnmo://auth?${new URLSearchParams({ authCode, state }).toString()}`
      : 'hnmo://auth';
    return html(mobileReturnPage(deep));
  }

  // 2. Native Client / Mobile PKCE Start (headless native HTTP call before opening system browser; protected by IP rate limit)
  if (path === '/api/auth/client/start' && req.method === 'POST') {
    const body = await parseJson(req);
    if (!body) return json({ error: 'invalid-json' }, 400);
    const rate = await consumeRateLimit(store, `auth-client-start/ip-${ipKey}`, 20, 15 * 60_000, now);
    if (!rate.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(rate.retryAfterSeconds) });

    const codeChallenge = body.codeChallenge;
    const method = body.codeChallengeMethod ?? 'S256';
    const clientState = typeof body.clientState === 'string' && /^[A-Za-z0-9._~-]{16,128}$/.test(body.clientState) ? body.clientState : '';
    const redirectKind = body.redirectKind === 'loopback' || body.redirectKind === 'custom-scheme' || body.redirectKind === 'universal-link'
      ? body.redirectKind
      : null;
    const loopbackPort = redirectKind === 'loopback' && Number.isInteger(body.loopbackPort) && (body.loopbackPort as number) >= 1024 && (body.loopbackPort as number) <= 65535
      ? (body.loopbackPort as number)
      : undefined;
    const clientType = body.platform === 'mobile' ? 'mobile' : 'desktop';
    const hasNonceParam = body.nonce !== undefined && body.nonce !== null && body.nonce !== '';
    const nonce = typeof body.nonce === 'string' && /^[A-Za-z0-9._~-]{8,128}$/.test(body.nonce) ? body.nonce : '';

    if (!isValidPkceString(codeChallenge) || method !== 'S256' || !clientState || !redirectKind || (redirectKind === 'loopback' && !loopbackPort) || (hasNonceParam && !nonce)) {
      return json({ error: 'invalid-client-params' }, 400);
    }

    const pollId = randomBytes(16).toString('hex');
    const pollSecret = randomBytes(24).toString('base64url');
    const record: ClientAuthRecord = {
      pollId,
      pollSecretHash: accountHash('poll-secret', pollSecret),
      codeChallenge,
      clientState,
      ...(nonce ? { nonce } : {}),
      redirectKind,
      ...(loopbackPort ? { loopbackPort } : {}),
      status: 'pending',
      clientType,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + CLIENT_AUTH_TTL_MS).toISOString(),
    };
    await store.setJSON(`client-auth/${pollId}`, record, { onlyIfNew: true });
    const startUrl = `${origin}/auth/client?${new URLSearchParams({ pollId, state: clientState, challenge: codeChallenge }).toString()}`;
    return json({ pollId, pollSecret, startUrl, expiresInSeconds: Math.floor(CLIENT_AUTH_TTL_MS / 1000) });
  }

  // 3. Google OAuth Start
  if (path === '/api/auth/google/start' && req.method === 'POST') {
    const rate = await consumeRateLimit(store, `auth-google-start/ip-${ipKey}`, 20, 15 * 60_000, now);
    if (!rate.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(rate.retryAfterSeconds) });

    if (!googleClientId || !googleClientSecret) {
      return json({ error: 'google-not-configured' }, 503);
    }
    const body = await parseJson(req);
    if (!body) return json({ error: 'invalid-json' }, 400);

    const turnstile = await verifyTurnstile(store, body.turnstileToken, 'auth_google', hostname, ip, now);
    if (!turnstile.ok) return json({ error: 'bot-check-failed' }, 403);

    let clientFlow: OAuthStateRecord['clientFlow'];
    if (body.pollId !== undefined && body.pollId !== '') {
      const validFlow = await validatePendingClientFlow(store, body.pollId, body.state, now);
      if (!validFlow) return json({ error: 'invalid-client-session' }, 400);
      clientFlow = validFlow;
    }
    const nextPath = !clientFlow ? sanitizeNextPath(body.next) : null;

    const stateId = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const stateRecord: OAuthStateRecord = {
      id: stateId,
      nonceHash: accountHash('nonce', nonce),
      webVerifierSealed: sealAccountText(codeVerifier),
      ...(clientFlow ? { clientFlow } : {}),
      ...(nextPath ? { nextPath } : {}),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + OAUTH_STATE_TTL_MS).toISOString(),
    };
    await store.setJSON(`oauth-states/${stateId}`, stateRecord, { onlyIfNew: true });

    const googleParams = new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: `${origin}/api/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state: stateId,
      nonce,
      code_challenge: pkceS256(codeVerifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${googleParams.toString()}` });
  }

  // 4. Google OAuth Callback
  if (path === '/api/auth/google/callback' && req.method === 'GET') {
    const rate = await consumeRateLimit(store, `auth-google-cb/ip-${ipKey}`, 20, 15 * 60_000, now);
    if (!rate.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(rate.retryAfterSeconds) });

    if (url.searchParams.get('error')) {
      return html(`<!doctype html><html><body><p>Google sign-in was cancelled.</p><p><a href="/account">Back to HNMO</a></p></body></html>`, 400);
    }

    const code = url.searchParams.get('code') || '';
    const stateId = url.searchParams.get('state') || '';
    if (!code || !stateId || !/^[A-Za-z0-9_-]{16,80}$/.test(stateId)) {
      return json({ error: 'invalid-state' }, 403);
    }

    // Single-use atomic consumption of oauth-states/<stateId>
    const state = await mutate<OAuthStateRecord, OAuthStateRecord | null>(store, `oauth-states/${stateId}`, async current => {
      if (!current || Date.parse(current.expiresAt) <= now.getTime()) return { keep: null };
      return { next: { ...current, expiresAt: new Date(0).toISOString() }, result: current };
    });
    await store.delete(`oauth-states/${stateId}`);
    if (!state || !state.webVerifierSealed) return json({ error: 'invalid-state' }, 403);
    if (!googleClientId || !googleClientSecret) return json({ error: 'google-not-configured' }, 503);

    const codeVerifier = openAccountText(state.webVerifierSealed);
    let tokenPayload: { id_token?: string } = {};
    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: googleClientId,
          client_secret: googleClientSecret,
          code,
          code_verifier: codeVerifier,
          grant_type: 'authorization_code',
          redirect_uri: `${origin}/api/auth/google/callback`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!tokenRes.ok) {
        // Google's own error code only (invalid_client, invalid_grant, redirect_uri_mismatch…): never the code, verifier or secret.
        const reason = await googleTokenErrorCode(tokenRes);
        console.warn(`[account-auth] google token exchange failed: http ${tokenRes.status} ${reason}`);
        return json({ error: 'oauth-exchange-failed', reason }, 403);
      }
      tokenPayload = (await tokenRes.json()) as { id_token?: string };
    } catch {
      return json({ error: 'oauth-exchange-failed' }, 502);
    }

    const verified = await verifyGoogleIdToken(tokenPayload.id_token, googleClientId, state.nonceHash, fetch, now);
    if (!verified) return json({ error: 'invalid-id-token' }, 403);

    let account: AccountRecord;
    try {
      account = await upsertVerifiedAccount(
        store,
        { email: verified.email, displayName: verified.name, method: 'google', googleSub: verified.sub, ip },
        now,
      );
    } catch (err) {
      if (err instanceof Error && err.message === 'google_sub_mismatch') {
        return json({ error: 'google-sub-mismatch' }, 403);
      }
      throw err;
    }
    if (account.disabledAt) return json({ error: 'account-disabled' }, 403);

    if (state.clientFlow) {
      const authCode = randomBytes(24).toString('base64url');
      const updatedClient = await mutate<ClientAuthRecord, ClientAuthRecord | null>(store, `client-auth/${state.clientFlow.pollId}`, async cur => {
        if (!cur || cur.status !== 'pending' || Date.parse(cur.expiresAt) <= now.getTime()) return { keep: null };
        const next: ClientAuthRecord = {
          ...cur,
          status: 'ready',
          authCodeHash: accountHash('auth-code', authCode),
          authCodePending: authCode,
          accountId: account.id,
        };
        return { next, result: next };
      });
      if (!updatedClient) return json({ error: 'client-flow-expired' }, 410);
      const target = buildClientCallbackUrl(origin, updatedClient, authCode);
      if (target.startsWith('hnmo://')) {
        return html(mobileReturnPage(target));
      }
      return Response.redirect(target, 302);
    }

    const nextTarget = sanitizeNextPath(state.nextPath) || '/account';
    const { cookieValue } = await createSession(store, account.id, 'web', ip, now);
    const headers = new Headers({
      Location: `${origin}${nextTarget}`,
      'Cache-Control': 'no-store',
    });
    appendAccountCookies(headers, cookieValue, ACCOUNT_SESSION_DAYS * 86400, origin);
    return new Response(null, { status: 302, headers });
  }

  // 5. Email 6-Digit OTP Request
  if (path === '/api/auth/email/request' && req.method === 'POST') {
    if (!emailSignInEnabled()) return json({ error: 'email-unavailable' }, 503);
    const body = await parseJson(req);
    if (!body) return json({ error: 'invalid-json' }, 400);

    const turnstile = await verifyTurnstile(store, body.turnstileToken, 'auth_email', hostname, ip, now);
    if (!turnstile.ok) return json({ error: 'bot-check-failed' }, 403);

    const email = normalizeEmail(body.email);
    if (!email) return json({ error: 'invalid-email' }, 400);

    let clientPollId: string | undefined;
    let clientState: string | undefined;
    if (body.pollId !== undefined && body.pollId !== '') {
      const validFlow = await validatePendingClientFlow(store, body.pollId, body.state, now);
      if (!validFlow) return json({ error: 'invalid-client-session' }, 400);
      clientPollId = validFlow.pollId;
      clientState = validFlow.clientState;
    }
    const nextPath = !clientPollId ? sanitizeNextPath(body.next) : null;

    const eHash = accountHash('email', email);
    const day = sydneyDay(now);

    const ipShort = await consumeRateLimit(store, `email-req-15m/ip-${ipKey}`, 10, 15 * 60_000, now);
    if (!ipShort.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(ipShort.retryAfterSeconds) });

    const ipDay = await consumeRateLimit(store, `email-req-day-${day}/ip-${ipKey}`, 30, 24 * 3600_000, now);
    if (!ipDay.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(ipDay.retryAfterSeconds) });

    const targetShort = await consumeRateLimit(store, `email-req-15m/e-${eHash}`, 3, 15 * 60_000, now, 60_000);
    if (!targetShort.allowed) return json({ error: 'cooldown' }, 429, { 'Retry-After': String(targetShort.retryAfterSeconds) });

    const targetDay = await consumeRateLimit(store, `email-req-day-${day}/e-${eHash}`, 6, 24 * 3600_000, now);
    if (!targetDay.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(targetDay.retryAfterSeconds) });

    const challengeId = randomBytes(16).toString('hex');
    const code = generateSixDigitCode();
    const record: EmailChallengeRecord = {
      id: challengeId,
      emailHash: eHash,
      canonicalEmailHash: accountHash('canon-email', canonicalEmail(email)),
      emailSealed: sealAccountText(email),
      codeHash: otpCodeHash(challengeId, code),
      attempts: 0,
      maxAttempts: 5,
      ...(clientPollId ? { clientAuthPollId: clientPollId, clientAuthState: clientState } : {}),
      ...(nextPath ? { nextPath } : {}),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + OTP_TTL_MS).toISOString(),
    };
    await store.setJSON(`email-codes/${challengeId}`, record, { onlyIfNew: true });

    const lang = body.lang === 'vi' ? 'vi' : 'en';
    const sent = await sendOtpEmail(email, code, lang);
    if (!sent) {
      await store.delete(`email-codes/${challengeId}`);
      return json({ error: 'email-unavailable' }, 503);
    }

    return json({ challengeId, maskedEmail: maskEmail(email), cooldownSeconds: 60 });
  }

  // 6. Email 6-Digit OTP Verify
  if (path === '/api/auth/email/verify' && req.method === 'POST') {
    const body = await parseJson(req);
    if (!body) return json({ error: 'invalid-json' }, 400);

    const rate = await consumeRateLimit(store, `email-verify-15m/ip-${ipKey}`, 20, 15 * 60_000, now);
    if (!rate.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(rate.retryAfterSeconds) });

    const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
    const email = normalizeEmail(body.email);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!/^[0-9a-f]{32}$/.test(challengeId) || !email || !/^[0-9]{6}$/.test(code)) {
      return json({ error: 'invalid-code' }, 401);
    }

    const eHash = accountHash('email', email);
    const givenHash = otpCodeHash(challengeId, code);

    type VerifyOutcome =
      | { ok: true; record: EmailChallengeRecord }
      | { ok: false; reason: 'missing' | 'expired' | 'invalid' | 'locked'; status: 401 | 404 | 410 };

    const outcome = await mutate<EmailChallengeRecord, VerifyOutcome>(store, `email-codes/${challengeId}`, async current => {
      if (!current) return { keep: { ok: false, reason: 'missing', status: 404 } };
      if (Date.parse(current.expiresAt) <= now.getTime()) return { keep: { ok: false, reason: 'expired', status: 410 } };
      if (current.emailHash !== eHash) return { keep: { ok: false, reason: 'invalid', status: 401 } };
      if (current.attempts >= current.maxAttempts) return { keep: { ok: false, reason: 'locked', status: 410 } };

      const matches = givenHash.length === current.codeHash.length
        && timingSafeEqual(Buffer.from(givenHash, 'hex'), Buffer.from(current.codeHash, 'hex'));
      if (!matches) {
        const nextAttempts = current.attempts + 1;
        return {
          next: { ...current, attempts: nextAttempts },
          result: { ok: false, reason: nextAttempts >= current.maxAttempts ? 'locked' : 'invalid', status: nextAttempts >= current.maxAttempts ? 410 : 401 },
        };
      }
      return {
        next: { ...current, attempts: current.maxAttempts, expiresAt: new Date(0).toISOString() },
        result: { ok: true, record: current },
      };
    });

    if (!outcome.ok) {
      if (outcome.reason === 'locked' || outcome.reason === 'expired') {
        await store.delete(`email-codes/${challengeId}`);
      }
      return json({ error: outcome.reason }, outcome.status);
    }
    await store.delete(`email-codes/${challengeId}`);

    const verifiedEmail = openAccountText(outcome.record.emailSealed);
    const account = await upsertVerifiedAccount(store, { email: verifiedEmail, method: 'email', ip }, now);
    if (account.disabledAt) return json({ error: 'account-disabled' }, 403);

    const pollId = outcome.record.clientAuthPollId || (typeof body.pollId === 'string' ? body.pollId.trim() : '');
    const expectedState = outcome.record.clientAuthState ?? (typeof body.state === 'string' ? body.state : '');
    if (pollId) {
      if (!expectedState) return json({ error: 'invalid-client-session' }, 400);
      const authCode = randomBytes(24).toString('base64url');
      const client = await mutate<ClientAuthRecord, ClientAuthRecord | null>(store, `client-auth/${pollId}`, async cur => {
        if (!cur || cur.status !== 'pending' || Date.parse(cur.expiresAt) <= now.getTime() || !safeEqualUtf8(cur.clientState, expectedState)) {
          return { keep: null };
        }
        const next: ClientAuthRecord = {
          ...cur,
          status: 'ready',
          authCodeHash: accountHash('auth-code', authCode),
          authCodePending: authCode,
          accountId: account.id,
        };
        return { next, result: next };
      });
      if (!client) return json({ error: 'client-flow-expired' }, 410);
      return json({ ok: true, redirectUrl: buildClientCallbackUrl(origin, client, authCode) });
    }

    const nextTarget = sanitizeNextPath(outcome.record.nextPath) || sanitizeNextPath(body.next) || '/account';
    const { cookieValue } = await createSession(store, account.id, 'web', ip, now);
    const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    appendAccountCookies(headers, cookieValue, ACCOUNT_SESSION_DAYS * 86400, origin);
    return new Response(JSON.stringify({ ok: true, redirectUrl: nextTarget }), { status: 200, headers });
  }

  // 7. Native Client Poll (1 per 5s, max 60 per 5m)
  if (path === '/api/auth/client/poll' && req.method === 'GET') {
    const pollId = (url.searchParams.get('pollId') || '').trim();
    const pollSecret = (req.headers.get('x-hnmo-poll-secret') || url.searchParams.get('pollSecret') || '').trim();
    if (!pollId || !pollSecret) return json({ error: 'invalid-poll' }, 400);

    const cadence = await checkPollCadence(store, `client-poll-5m/p-${pollId}`, 60, 5 * 60_000, 5000, now);
    if (!cadence.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(cadence.retryAfterSeconds) });

    const givenHash = accountHash('poll-secret', pollSecret);
    const client = await mutate<ClientAuthRecord, { status: string; authCode?: string; state?: string } | null>(store, `client-auth/${pollId}`, async cur => {
      if (!cur) return { keep: null };
      if (givenHash.length !== cur.pollSecretHash.length || !timingSafeEqual(Buffer.from(givenHash), Buffer.from(cur.pollSecretHash))) {
        return { keep: null };
      }
      if (Date.parse(cur.expiresAt) <= now.getTime()) return { keep: { status: 'expired' } };
      if (cur.status === 'ready' && cur.authCodePending) {
        const authCode = cur.authCodePending;
        const { authCodePending: _cleared, ...rest } = cur;
        return { next: rest, result: { status: 'ready', authCode, state: cur.clientState } };
      }
      return { keep: { status: cur.status, state: cur.clientState } };
    });
    if (!client) return json({ error: 'not-found' }, 404);
    return json(client);
  }

  // 8. Native Client PKCE Exchange
  if (path === '/api/auth/client/exchange' && req.method === 'POST') {
    const rate = await consumeRateLimit(store, `client-exchange-5m/ip-${ipKey}`, 30, 5 * 60_000, now);
    if (!rate.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(rate.retryAfterSeconds) });

    const body = await parseJson(req);
    if (!body) return json({ error: 'invalid-json' }, 400);

    const authCode = typeof body.authCode === 'string' ? body.authCode.trim() : '';
    const codeVerifier = body.code_verifier;
    const pollId = typeof body.pollId === 'string' ? body.pollId.trim() : '';
    if (!authCode || !isValidPkceString(codeVerifier)) return json({ error: 'invalid-exchange' }, 403);

    const hasMachineParam = body.machine !== undefined && body.machine !== null && body.machine !== '';
    const machine = hasMachineParam ? cleanMachine(body.machine) : null;
    if (hasMachineParam && !machine) return json({ error: 'invalid-machine' }, 400);
    const hasNonceParam = body.nonce !== undefined && body.nonce !== null && body.nonce !== '';
    const exchangeNonce = typeof body.nonce === 'string' && /^[A-Za-z0-9._~-]{8,128}$/.test(body.nonce) ? body.nonce : '';
    if (hasNonceParam && !exchangeNonce) return json({ error: 'invalid-nonce' }, 400);

    const legacyMachine = hasMachineParam ? cleanMachine(body.legacyMachine) : null;
    const folder = hasMachineParam ? (cleanFolder(body.folder) || null) : null;
    const signingKey = machine ? await resolveHubLinkKey(store) : null;
    if (machine && !signingKey) return json({ error: 'host-link-unavailable' }, 503);

    const codeDigest = accountHash('auth-code', authCode);
    const challengeExpected = pkceS256(codeVerifier);

    let targetKey = pollId ? `client-auth/${pollId}` : '';
    if (!targetKey) {
      const { blobs } = await store.list({ prefix: 'client-auth/' });
      for (const blob of blobs) {
        const item = (await store.get(blob.key, { type: 'json' })) as ClientAuthRecord | null;
        if (item?.authCodeHash && safeEqualUtf8(item.authCodeHash, codeDigest)) {
          targetKey = blob.key;
          break;
        }
      }
    }
    if (!targetKey) return json({ error: 'invalid-auth-code' }, 403);

    const verifyExchangeCandidate = (cur: ClientAuthRecord | null): { ok: true; record: ClientAuthRecord } | { ok: false; error: 'invalid-auth-code' | 'invalid-nonce' } => {
      if (!cur || cur.status !== 'ready' || Date.parse(cur.expiresAt) <= now.getTime() || !cur.authCodeHash || !cur.accountId) {
        return { ok: false, error: 'invalid-auth-code' };
      }
      const sameCode = codeDigest.length === cur.authCodeHash.length
        && timingSafeEqual(Buffer.from(codeDigest, 'hex'), Buffer.from(cur.authCodeHash, 'hex'));
      if (!sameCode || !safeEqualUtf8(cur.codeChallenge, challengeExpected)) return { ok: false, error: 'invalid-auth-code' };
      if (exchangeNonce && cur.nonce && !safeEqualUtf8(exchangeNonce, cur.nonce)) return { ok: false, error: 'invalid-nonce' };
      return { ok: true, record: cur };
    };

    // Pre-check account status and machine link eligibility BEFORE consuming authCode so failures never burn a sign-in.
    const preRecord = (await store.get(targetKey, { type: 'json' })) as ClientAuthRecord | null;
    const preCheck = verifyExchangeCandidate(preRecord);
    if (!preCheck.ok) return json({ error: preCheck.error }, 403);
    const preAccount = (await store.get(`accounts/${preCheck.record.accountId}`, { type: 'json' })) as AccountRecord | null;
    if (!preAccount || preAccount.deletedAt) return json({ error: 'account-gone' }, 403);
    if (preAccount.disabledAt) return json({ error: 'account-disabled' }, 403);
    if (machine) {
      const availability = await checkAccountHostLinkAvailability(store, preAccount, machine);
      if (!availability.ok) {
        const hint = availability.reason === 'machine-owned'
          ? await readMachineOwnerHint(store, machine, preAccount.id)
          : null;
        return json({ error: availability.reason, ...(hint ?? {}) }, 403);
      }
    }

    const exchanged = await mutate<ClientAuthRecord, { ok: true; record: ClientAuthRecord } | { ok: false; error: 'invalid-auth-code' | 'invalid-nonce' }>(store, targetKey, async cur => {
      const checked = verifyExchangeCandidate(cur);
      if (!checked.ok) return { keep: checked };
      return {
        next: { ...checked.record, status: 'consumed', authCodeHash: undefined, authCodePending: undefined },
        result: { ok: true, record: checked.record },
      };
    });
    if (!exchanged.ok) return json({ error: exchanged.error }, 403);
    const exchangedRecord = exchanged.record;
    if (!exchangedRecord.accountId) return json({ error: 'invalid-auth-code' }, 403);

    const account = (await store.get(`accounts/${exchangedRecord.accountId}`, { type: 'json' })) as AccountRecord | null;
    if (!account || account.deletedAt) return json({ error: 'account-gone' }, 403);
    if (account.disabledAt) return json({ error: 'account-disabled' }, 403);

    let hostLink: HostLinkReceiptEnvelope | undefined;
    if (machine) {
      const boundNonce = exchangeNonce || exchangedRecord.nonce || null;
      const issued = await issueAccountHostLinkReceipt(store, {
        account,
        machine,
        legacyMachine,
        folder,
        nonce: boundNonce,
        now,
        signingKey,
      });
      if (!issued.ok) {
        const hint = issued.reason === 'machine-owned'
          ? await readMachineOwnerHint(store, machine, account.id)
          : null;
        return json(
          { error: issued.reason === 'key-unavailable' ? 'host-link-unavailable' : issued.reason, ...(hint ?? {}) },
          issued.reason === 'key-unavailable' ? 503 : 403,
        );
      }
      hostLink = issued.hostLink;
    }

    const { bearerToken } = machine
      ? await createServerSession(store, { accountId: account.id, machine, folder, clientType: exchangedRecord.clientType, ip }, now)
      : await createSession(store, account.id, exchangedRecord.clientType, ip, now);
    const trialUsed = Boolean(await store.get(`trials-accounts/${account.id}`));
    const emailText = account.emailSealed ? openAccountText(account.emailSealed) : '';
    return json({
      accountToken: bearerToken,
      account: {
        id: account.id,
        maskedEmail: emailText ? maskEmail(emailText) : '***',
        displayName: account.displayName,
        authMethods: account.verifiedMethods,
        trialEligible: !trialUsed,
      },
      ...(hostLink ? { hostLink } : {}),
    });
  }

  // 9. Logout
  if (path === '/api/auth/logout' && req.method === 'POST') {
    if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store, now);
    if (auth) await store.delete(`account-sessions/${auth.session.id}`);
    const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    appendAccountCookies(headers, '', 0, origin);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/api/auth/*', '/auth/*'] };
