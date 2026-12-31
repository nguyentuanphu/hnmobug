// Netlify Function: AdminPanel Google Sign-In Model A (Hub Relay).
// Endpoints:
//   POST /api/admin-auth/start     -> registers short-lived PKCE/nonce relay transaction, returns same-origin relayStartUrl
//   GET  /api/admin-auth/relay     -> (and /auth/admin-relay alias) binds browser cookie + 302 to Google OAuth
//   GET  /api/admin-auth/callback  -> verifies Google OAuth + ID token JWKS, issues single-use relayCode, 302 to AdminPanel
//   POST /api/admin-auth/exchange  -> single-use PKCE/callback check, returns raw Ed25519-signed hnmo-admin-oidc-v1 assertion,
//                                     the host link and the server's own sign-in (accountToken)
import { createHash, randomBytes, randomUUID, sign as edSign } from 'node:crypto';
import { canonicalHubOrigin, googleTokenErrorCode, hubSiteOrigin, verifyGoogleIdTokenWithMatcher } from '../lib/accounts.mts';
import {
  ADMIN_ASSERTION_TTL_SEC,
  ADMIN_AUTH_ASSERTION_TYP,
  ADMIN_AUTH_PURPOSE,
  ADMIN_AUTH_SIGN_DOMAIN,
  ADMIN_CODE_TTL_MS,
  ADMIN_RELAY_COOKIE,
  ADMIN_TX_TTL_MS,
  adminAuthBaseSettings,
  adminDigest,
  adminRelayCookieHeader,
  resolveAdminAuthSigningKey,
  safeEqualUtf8,
  signAdminCookieValue,
  unsignAdminCookieValue,
  validateAdminCallbackUrl,
  type AdminAuthTxRecord,
  type AdminOAuthStateRecord,
  type AdminRelayCodeRecord,
} from '../lib/admin-auth.mts';
import { cookies } from '../lib/auth.mts';
import { clientIp, hub, ipHash, json } from '../lib/hub.mts';
import { issueAdminHostLinkOnExchange, readHostLinkStatus, readMachineOwnerHint, verifyHostLinkReceiptProof } from '../lib/host-links.mts';
import { resolveHubLinkKey } from '../lib/hub-keys.mts';
import { openText, sealText } from '../lib/keys.mts';
import { mutate } from '../lib/ledger.mts';
import { cleanFolder } from '../lib/limits.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import { cleanMachine } from '../lib/report.mts';
import { createServerSession } from '../lib/server-sessions.mts';
import { signHostAuthToken } from '../lib/remote-admin.mts';
import { privatePem } from '../lib/keys.mts';
import { ensureLicenceKey } from '../lib/hub.mts';
import { checkAutoErrorKey } from '../lib/shop.mts';

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const NONCE_HASH_RE = /^[A-Za-z0-9_-]{16,128}$/;
const STATE_RE = /^[A-Za-z0-9._~-]{16,256}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const TX_ID_RE = /^[0-9a-f]{32}$/;
const GOOGLE_STATE_RE = /^[A-Za-z0-9_-]{16,80}$/;

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer',
} as const;

const pkceS256 = (verifier: string): string =>
  createHash('sha256').update(verifier, 'ascii').digest('base64url');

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

const redirect302 = (location: string, headers: Record<string, string> = {}) =>
  new Response(null, { status: 302, headers: { Location: location, ...NO_STORE_HEADERS, ...headers } });

export async function handleAdminAuth(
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

  // Public metadata for the dedicated admin-auth verification key (never exposes any private key).
  if (path === '/api/admin-auth/public-key') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'GET only' }, 405, NO_STORE_HEADERS);
    const signingKey = await resolveAdminAuthSigningKey(store);
    if (!signingKey) return json({ error: 'none' }, 404, NO_STORE_HEADERS);
    return json({
      publicPem: signingKey.publicPem,
      keyId: signingKey.keyId,
      purpose: ADMIN_AUTH_PURPOSE,
      algorithm: 'Ed25519',
    }, 200, NO_STORE_HEADERS);
  }

  if (path === '/api/admin-auth/link-check') {
    if (req.method !== 'POST') return json({ error: 'POST only' }, 405, NO_STORE_HEADERS);
    const ipRate = await consumeRateLimit(store, `admin-auth-linkcheck/ip-${ipKey}`, 60, 60_000, now);
    if (!ipRate.allowed) {
      return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(ipRate.retryAfterSeconds) });
    }
    const body = await parseJson(req);
    const machine = cleanMachine(body?.machine);
    if (!machine) return json({ error: 'invalid-machine' }, 400, NO_STORE_HEADERS);

    const machRate = await consumeRateLimit(store, `admin-auth-linkcheck/m-${machine}`, 30, 60_000, now);
    if (!machRate.allowed) {
      return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(machRate.retryAfterSeconds) });
    }

    // Require caller proof: host autoErrorKey OR a validly signed hostLink receipt matching `machine`.
    const receiptProof = await verifyHostLinkReceiptProof(store, machine, body?.receipt, now);
    const hasAutoKeyProof = receiptProof.valid ? false : await checkAutoErrorKey(store, machine, body?.autoErrorKey);
    if (!receiptProof.valid && !hasAutoKeyProof) {
      return json({ error: 'proof-required' }, 401, NO_STORE_HEADERS);
    }

    const status = await readHostLinkStatus(store, machine);
    const missingForReceipt = receiptProof.valid && !status.exists;
    const wrongAccountForReceipt =
      receiptProof.valid &&
      status.exists &&
      Boolean(status.accountId) &&
      receiptProof.claims.accountId !== status.accountId;
    const staleRev = receiptProof.valid && status.rev !== null && receiptProof.claims.rev < status.rev;
    const active = status.active && !staleRev && !wrongAccountForReceipt && !missingForReceipt;
    const revoked = status.revoked || staleRev || wrongAccountForReceipt || missingForReceipt;
    const reason =
      status.reason ??
      (missingForReceipt || wrongAccountForReceipt ? 'account-deleted' : staleRev ? 'superseded' : undefined);
    return json({
      active,
      revoked,
      rev: status.rev,
      purpose: ADMIN_AUTH_PURPOSE,
      ...(reason ? { reason } : {}),
    }, 200, NO_STORE_HEADERS);
  }

  const baseSettings = adminAuthBaseSettings();
  const signingKey = baseSettings ? await resolveAdminAuthSigningKey(store) : null;
  if (!baseSettings || !signingKey) {
    return json({ error: 'admin-auth-unavailable' }, 503, NO_STORE_HEADERS);
  }
  const settings = { ...baseSettings, signingKey };

  // 1. POST /api/admin-auth/start
  if (path === '/api/admin-auth/start') {
    if (req.method !== 'POST') return json({ error: 'POST only' }, 405, NO_STORE_HEADERS);
    const rate = await consumeRateLimit(store, `admin-auth-start/ip-${ipKey}`, 30, 15 * 60_000, now);
    if (!rate.allowed) return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(rate.retryAfterSeconds) });

    const body = await parseJson(req);
    if (!body) return json({ error: 'invalid-json' }, 400, NO_STORE_HEADERS);

    const challenge = typeof body.challenge === 'string' ? body.challenge.trim() : '';
    const nonceHash = typeof body.nonceHash === 'string' ? body.nonceHash.trim() : '';
    const state = typeof body.state === 'string' ? body.state.trim() : '';
    const callbackUrl = validateAdminCallbackUrl(body.callbackUrl);
    const machine = cleanMachine(body.machine);

    const rawLegacyMachine = typeof body.legacyMachine === 'string' ? body.legacyMachine.trim() : '';
    const parsedLegacyMachine = rawLegacyMachine ? cleanMachine(rawLegacyMachine) : null;
    if (rawLegacyMachine && !parsedLegacyMachine) return json({ error: 'invalid-legacy-machine' }, 400, NO_STORE_HEADERS);
    const legacyMachine = parsedLegacyMachine && parsedLegacyMachine !== machine ? parsedLegacyMachine : null;

    const rawFolder = typeof body.folder === 'string' ? body.folder.trim() : '';
    const folder = rawFolder ? cleanFolder(rawFolder) : '';
    if (rawFolder && !folder) return json({ error: 'invalid-folder' }, 400, NO_STORE_HEADERS);

    const rawLegacyFolder = typeof body.legacyFolder === 'string' ? body.legacyFolder.trim() : '';
    const parsedLegacyFolder = rawLegacyFolder ? cleanFolder(rawLegacyFolder) : '';
    if (rawLegacyFolder && !parsedLegacyFolder) return json({ error: 'invalid-legacy-folder' }, 400, NO_STORE_HEADERS);
    const legacyFolder = parsedLegacyFolder && parsedLegacyFolder !== folder ? parsedLegacyFolder : '';

    if (
      !CHALLENGE_RE.test(challenge)
      || !NONCE_HASH_RE.test(nonceHash)
      || !STATE_RE.test(state)
      || !callbackUrl
      || !machine
    ) {
      return json({ error: 'invalid-admin-auth-params' }, 400, NO_STORE_HEADERS);
    }

    const machineRate = await consumeRateLimit(store, `admin-auth-start/m-${machine}`, 40, 15 * 60_000, now);
    if (!machineRate.allowed) {
      return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(machineRate.retryAfterSeconds) });
    }

    const txId = randomBytes(16).toString('hex');
    const tx: AdminAuthTxRecord = {
      id: txId,
      status: 'pending',
      challenge,
      nonceHash,
      callbackUrl,
      state,
      machine,
      legacyMachine,
      folder,
      legacyFolder,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ADMIN_TX_TTL_MS).toISOString(),
    };
    await store.setJSON(`admin-auth-tx/${txId}`, tx, { onlyIfNew: true });

    const relayStartUrl = `${origin}/api/admin-auth/relay?${new URLSearchParams({ tx: txId }).toString()}`;
    return json({ relayStartUrl, txId }, 200, NO_STORE_HEADERS);
  }

  // 2. GET /api/admin-auth/relay (and /auth/admin-relay via Netlify rewrite)
  if (path === '/api/admin-auth/relay' || path === '/auth/admin-relay') {
    if (req.method !== 'GET') return json({ error: 'GET only' }, 405, NO_STORE_HEADERS);
    const rate = await consumeRateLimit(store, `admin-auth-relay/ip-${ipKey}`, 30, 15 * 60_000, now);
    if (!rate.allowed) return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(rate.retryAfterSeconds) });

    const txId = (url.searchParams.get('tx') || '').trim();
    const optionalState = url.searchParams.get('state');
    if (!TX_ID_RE.test(txId)) return json({ error: 'invalid-tx' }, 403, NO_STORE_HEADERS);

    // Atomically transition pending -> relayed so a tx link is single-use
    const tx = await mutate<AdminAuthTxRecord, AdminAuthTxRecord | null>(store, `admin-auth-tx/${txId}`, async current => {
      if (!current || current.status !== 'pending' || Date.parse(current.expiresAt) <= now.getTime()) {
        return { keep: null };
      }
      if (optionalState !== null && optionalState !== current.state) {
        return { keep: null };
      }
      const next: AdminAuthTxRecord = { ...current, status: 'relayed' };
      return { next, result: next };
    });
    if (!tx) return json({ error: 'invalid-tx' }, 403, NO_STORE_HEADERS);

    const googleState = randomBytes(24).toString('base64url');
    const googleNonce = randomBytes(24).toString('base64url');
    const googleVerifier = randomBytes(32).toString('base64url');
    const browserSecret = randomBytes(24).toString('base64url');
    const expiresAt = new Date(now.getTime() + ADMIN_TX_TTL_MS).toISOString();

    const stateRec: AdminOAuthStateRecord = {
      id: googleState,
      txId: tx.id,
      googleNonceHash: adminDigest('google-nonce', googleNonce),
      browserSecretHash: adminDigest('browser', browserSecret),
      googleVerifierSealed: sealText(googleVerifier),
      createdAt: now.toISOString(),
      expiresAt,
    };
    await store.setJSON(`admin-auth-state/${googleState}`, stateRec, { onlyIfNew: true });

    const cookieVal = signAdminCookieValue({ s: googleState, b: browserSecret, exp: Date.parse(expiresAt) });
    const googleParams = new URLSearchParams({
      client_id: settings.googleClientId,
      redirect_uri: `${origin}/api/admin-auth/callback`,
      response_type: 'code',
      scope: 'openid email',
      state: googleState,
      nonce: googleNonce,
      code_challenge: pkceS256(googleVerifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });

    return redirect302(`https://accounts.google.com/o/oauth2/v2/auth?${googleParams.toString()}`, {
      'Set-Cookie': adminRelayCookieHeader(cookieVal, Math.floor(ADMIN_TX_TTL_MS / 1000), origin),
    });
  }

  // 3. GET /api/admin-auth/callback
  if (path === '/api/admin-auth/callback') {
    if (req.method !== 'GET') return json({ error: 'GET only' }, 405, NO_STORE_HEADERS);
    const clearCookie = { 'Set-Cookie': adminRelayCookieHeader('', 0, origin) };
    const rate = await consumeRateLimit(store, `admin-auth-cb/ip-${ipKey}`, 30, 15 * 60_000, now);
    if (!rate.allowed) {
      return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, ...clearCookie, 'Retry-After': String(rate.retryAfterSeconds) });
    }

    const googleState = url.searchParams.get('state') || '';
    const googleCode = url.searchParams.get('code') || '';
    const googleError = url.searchParams.get('error') || '';
    const cookiePayload = unsignAdminCookieValue<{ s?: string; b?: string; exp?: number }>(cookies(req)[ADMIN_RELAY_COOKIE]);

    if (
      !GOOGLE_STATE_RE.test(googleState)
      || !cookiePayload?.s
      || !cookiePayload.b
      || typeof cookiePayload.exp !== 'number'
      || cookiePayload.exp <= now.getTime()
      || !safeEqualUtf8(cookiePayload.s, googleState)
    ) {
      return json({ error: 'invalid-state' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    // Atomically consume Hub-to-Google OAuth state (single-use)
    const stateRec = await mutate<AdminOAuthStateRecord, AdminOAuthStateRecord | null>(store, `admin-auth-state/${googleState}`, async current => {
      if (!current || Date.parse(current.expiresAt) <= now.getTime()) return { keep: null };
      return { next: { ...current, expiresAt: new Date(0).toISOString() }, result: current };
    });
    await store.delete(`admin-auth-state/${googleState}`);

    if (!stateRec || !safeEqualUtf8(adminDigest('browser', cookiePayload.b), stateRec.browserSecretHash)) {
      return json({ error: 'invalid-state' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    const tx = await mutate<AdminAuthTxRecord, AdminAuthTxRecord | null>(store, `admin-auth-tx/${stateRec.txId}`, async current => {
      if (!current || current.status !== 'relayed' || Date.parse(current.expiresAt) <= now.getTime()) {
        return { keep: null };
      }
      return { next: { ...current, status: 'consumed' }, result: current };
    });
    await store.delete(`admin-auth-tx/${stateRec.txId}`);
    if (!tx) {
      return json({ error: 'invalid-tx' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    if (googleError) {
      const target = `${tx.callbackUrl}?${new URLSearchParams({ error: googleError.slice(0, 64), state: tx.state }).toString()}`;
      return redirect302(target, clearCookie);
    }

    if (!googleCode || googleCode.length > 2048) {
      return json({ error: 'missing-code' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    const googleVerifier = openText(stateRec.googleVerifierSealed);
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
          redirect_uri: `${origin}/api/admin-auth/callback`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!tokenRes.ok) {
        // Google's short error code only (invalid_client, invalid_grant…): never the code, verifier or secret.
        const reason = await googleTokenErrorCode(tokenRes);
        console.warn(`[admin-auth] google token exchange failed: http ${tokenRes.status} ${reason}`);
        return json({ error: 'oauth-exchange-failed', reason }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
      }
      tokenPayload = (await tokenRes.json()) as { id_token?: string };
    } catch {
      return json({ error: 'oauth-exchange-failed' }, 502, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    const verified = await verifyGoogleIdTokenWithMatcher(
      tokenPayload.id_token,
      settings.googleClientId,
      rawNonce => safeEqualUtf8(adminDigest('google-nonce', rawNonce), stateRec.googleNonceHash),
      send,
      now,
    );
    if (!verified) {
      return json({ error: 'invalid-id-token' }, 403, { ...NO_STORE_HEADERS, ...clearCookie });
    }

    const relayCode = randomBytes(24).toString('base64url');
    const codeHash = adminDigest('relay-code', relayCode);
    const codeRec: AdminRelayCodeRecord = {
      codeHash,
      txId: tx.id,
      challenge: tx.challenge,
      nonceHash: tx.nonceHash,
      callbackUrl: tx.callbackUrl,
      machine: tx.machine,
      legacyMachine: tx.legacyMachine,
      folder: tx.folder,
      legacyFolder: tx.legacyFolder,
      sub: verified.sub,
      email: verified.email,
      displayName: verified.name ?? null,
      emailVerified: true,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ADMIN_CODE_TTL_MS).toISOString(),
      consumedAt: null,
    };
    await store.setJSON(`admin-auth-code/${codeHash}`, codeRec, { onlyIfNew: true });

    const backUrl = `${tx.callbackUrl}?${new URLSearchParams({ code: relayCode, state: tx.state }).toString()}`;
    return redirect302(backUrl, clearCookie);
  }

  // 4. POST /api/admin-auth/exchange
  if (path === '/api/admin-auth/exchange') {
    if (req.method !== 'POST') return json({ error: 'POST only' }, 405, NO_STORE_HEADERS);
    const rate = await consumeRateLimit(store, `admin-auth-exchange/ip-${ipKey}`, 30, 15 * 60_000, now);
    if (!rate.allowed) return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(rate.retryAfterSeconds) });

    const body = await parseJson(req);
    if (!body) return json({ error: 'invalid-json' }, 400, NO_STORE_HEADERS);

    const relayCode = typeof body.code === 'string' ? body.code.trim() : '';
    const codeVerifier = typeof body.code_verifier === 'string' ? body.code_verifier : '';
    const callbackUrl = typeof body.callbackUrl === 'string' ? body.callbackUrl.trim() : '';

    if (!callbackUrl) return json({ error: 'invalid-callback' }, 400, NO_STORE_HEADERS);
    if (!relayCode || relayCode.length < 16 || relayCode.length > 256 || !PKCE_VERIFIER_RE.test(codeVerifier)) {
      return json({ error: 'invalid-exchange' }, 403, NO_STORE_HEADERS);
    }

    const hubLinkKey = await resolveHubLinkKey(store);
    if (!hubLinkKey) {
      return json({ error: 'hub-link-unavailable' }, 503, NO_STORE_HEADERS);
    }

    const codeHash = adminDigest('relay-code', relayCode);
    const computedChallenge = pkceS256(codeVerifier);

    type ExchangeResult = { ok: true; record: AdminRelayCodeRecord } | { ok: false };
    const outcome = await mutate<AdminRelayCodeRecord, ExchangeResult>(store, `admin-auth-code/${codeHash}`, async current => {
      if (!current || current.consumedAt || Date.parse(current.expiresAt) <= now.getTime()) {
        return { keep: { ok: false } };
      }
      // Single-use invalidation on first presentation regardless of PKCE/callback match
      const invalidated: AdminRelayCodeRecord = { ...current, consumedAt: now.toISOString() };
      if (!safeEqualUtf8(computedChallenge, current.challenge) || !safeEqualUtf8(callbackUrl, current.callbackUrl)) {
        return { next: invalidated, result: { ok: false } };
      }
      return { next: invalidated, result: { ok: true, record: current } };
    });

    await store.delete(`admin-auth-code/${codeHash}`);
    if (!outcome.ok) {
      return json({ error: 'invalid-exchange' }, 403, NO_STORE_HEADERS);
    }

    const rec = outcome.record;
    const linkOutcome = await issueAdminHostLinkOnExchange(
      store,
      hubLinkKey,
      {
        origin,
        email: rec.email,
        displayName: rec.displayName ?? null,
        googleSub: rec.sub,
        machine: rec.machine,
        legacyMachine: rec.legacyMachine,
        folder: rec.folder,
        ip,
      },
      now,
    );
    if (!linkOutcome.ok) {
      const hint = linkOutcome.reason === 'machine-owned'
        ? await readMachineOwnerHint(store, rec.machine)
        : null;
      return json({ error: linkOutcome.reason, ...(hint ?? {}) }, 403, NO_STORE_HEADERS);
    }

    const iat = Math.floor(now.getTime() / 1000);
    const payloadObj = {
      typ: ADMIN_AUTH_ASSERTION_TYP,
      purpose: ADMIN_AUTH_PURPOSE,
      iss: canonicalHubOrigin(),
      aud: rec.callbackUrl,
      keyId: signingKey.keyId,
      jti: randomUUID(),
      iat,
      exp: iat + ADMIN_ASSERTION_TTL_SEC,
      nonce: rec.nonceHash,
      nonceHash: rec.nonceHash,
      machine: rec.machine,
      legacyMachine: rec.legacyMachine,
      folder: rec.folder,
      provider: 'google',
      sub: rec.sub,
      email: rec.email,
      emailVerified: true,
    };

    const payloadBytes = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    // Domain-separated Ed25519 signature over `HNMO-ADMIN-AUTH-V1\n` + UTF-8 payloadBytes with dedicated admin-auth key only.
    const message = Buffer.concat([Buffer.from(ADMIN_AUTH_SIGN_DOMAIN, 'utf8'), payloadBytes]);
    const signature = edSign(null, message, signingKey.privateKey);

    // The computer is linked now: its server gets a sign-in of its own, with which it asks for its licence. The sign-in to
    // the admin panel doesn't depend on it.
    let accountToken: string | undefined;
    try {
      accountToken = (await createServerSession(store, { accountId: linkOutcome.accountId, machine: rec.machine, folder: rec.folder, clientType: 'server', ip }, now)).bearerToken;
    } catch (error) {
      console.warn(`[admin-auth] no server session: ${error instanceof Error ? error.name : 'error'}`);
    }

    let hostToken: string | undefined;
    if (linkOutcome.accountId) {
      try {
        const docKey = await ensureLicenceKey(store);
        hostToken = signHostAuthToken({
          hostId: rec.machine,
          accountId: linkOutcome.accountId,
          privateKeyPem: privatePem(docKey),
          publicKeyPem: docKey.publicPem,
          ttlSeconds: 3600,
          now,
        });
      } catch (error) {
        console.warn(`[admin-auth] no host token: ${error instanceof Error ? error.name : 'error'}`);
      }
    }

    return json({
      payload: payloadBytes.toString('base64'),
      signature: signature.toString('base64'),
      keyId: signingKey.keyId,
      purpose: ADMIN_AUTH_PURPOSE,
      ...(accountToken ? { accountToken } : {}),
      ...(hostToken ? { hostToken } : {}),
      hostLink: linkOutcome.hostLink,
    }, 200, NO_STORE_HEADERS);
  }

  return json({ error: 'not-found' }, 404, NO_STORE_HEADERS);
}

export default async (req: Request, context: { ip?: string } = {}) => handleAdminAuth(req, context);

export const config = { path: '/api/admin-auth/*' };
