// Customer/host accounts, Google OAuth + JWKS verification, 6-digit email OTP, PKCE handoff, and trial account locks
// (tracker i122: design-i122-hub-google-signup-2026-12-16.md). Isolated from console auth (auth.mts).
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
  verify as edOrRsaVerify,
  type JsonWebKey as CryptoJsonWebKey,
} from 'node:crypto';
import { cookies } from './auth.mts';
import { isDemoPath } from './demo-pages.mts';
import { hub, HUB_SECRET_SPECS, normalizeIp, resolveHubSecret, type Store } from './hub.mts';
import { mutate } from './ledger.mts';

export const ACCOUNT_COOKIE = 'hnmo_account';
export const HOST_ACCOUNT_AUDIENCE = 'hnmo-host-account' as const;
export const ACCOUNT_SESSION_DAYS = 30;
export const ACCOUNT_ABSOLUTE_DAYS = 365;
export const ACCOUNT_MAX_CLOCK_SKEW_MS = 5 * 60_000;
export const RECENT_AUTH_WINDOW_MS = 15 * 60_000;
export const OTP_TTL_MS = 10 * 60_000;
export const OAUTH_STATE_TTL_MS = 10 * 60_000;
export const CLIENT_AUTH_TTL_MS = 5 * 60_000;
export const ACCOUNT_CLAIM_TTL_MS = 10 * 60_000;
export const CLEANUP_AGE_MS = 24 * 3600 * 1000;

export interface SealedAccountText { iv: string; tag: string; data: string }

export type AuthMethod = 'google' | 'email';

export interface SignInHistoryEntry {
  at: string;
  method: AuthMethod;
  ip: string;
}

export interface AccountRecord {
  id: string;
  emailSealed: SealedAccountText | null;
  emailHash: string;
  canonicalEmailHash: string;
  googleSubHash: string | null;
  displayName: string | null;
  verifiedMethods: AuthMethod[];
  signInHistory?: SignInHistoryEntry[];
  createdAt: string;
  lastLoginAt: string;
  disabledAt?: string | null;
  deletedAt: string | null;
}

export interface AccountSession {
  id: string;
  accountId: string;
  clientType: 'web' | 'desktop' | 'mobile' | 'server';
  /** The computer of a server's session: it serves only this one (lib/server-sessions.mts). */
  machine?: string;
  /** The HNMO folder on that computer, once it is known. */
  folder?: string;
  /** When a server first used it; only then do the older ones of its folder end. */
  usedAt?: string;
  /** Ended by a newer sign-in of the same folder or by unlinking the computer. */
  endedAt?: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  ip: string;
}

export interface AuthenticatedAccount {
  account: AccountRecord;
  session: AccountSession;
  /** When the token that came with the request ends (ms); the session itself may go on longer. */
  tokenExp: number;
  /** Whether it came as a bearer token, not as the browser's cookie. */
  bearer: boolean;
}

export interface EmailChallengeRecord {
  id: string;
  emailHash: string;
  canonicalEmailHash: string;
  emailSealed: SealedAccountText;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  clientAuthPollId?: string;
  clientAuthState?: string;
  nextPath?: string;
  createdAt: string;
  expiresAt: string;
}

export interface ClientFlowMeta {
  pollId: string;
  codeChallenge: string;
  redirectKind: 'loopback' | 'custom-scheme' | 'universal-link';
  loopbackPort?: number;
  clientState: string;
}

export interface OAuthStateRecord {
  id: string;
  nonceHash: string;
  webVerifierSealed?: SealedAccountText;
  nextPath?: string;
  clientFlow?: ClientFlowMeta;
  createdAt: string;
  expiresAt: string;
}

export interface ClientAuthRecord {
  pollId: string;
  pollSecretHash: string;
  codeChallenge: string;
  clientState: string;
  nonce?: string;
  redirectKind: 'loopback' | 'custom-scheme' | 'universal-link';
  loopbackPort?: number;
  status: 'pending' | 'ready' | 'consumed';
  authCodeHash?: string;
  authCodePending?: string;
  accountId?: string;
  clientType: 'desktop' | 'mobile';
  createdAt: string;
  expiresAt: string;
}

export interface AccountClaimRecord {
  id: string;
  accountId: string;
  machine: string;
  folder: string;
  requestId: string | null;
  canonicalEmailHash: string;
  googleSubHash: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt?: string;
}

export const sessionSecret = (env: NodeJS.ProcessEnv = process.env): Buffer =>
  resolveHubSecret(HUB_SECRET_SPECS.accountSession, env).value as Buffer;

export const piiKey = (env: NodeJS.ProcessEnv = process.env): Buffer =>
  resolveHubSecret(HUB_SECRET_SPECS.accountPii, env).value as Buffer;

export const hashSalt = (env: NodeJS.ProcessEnv = process.env): string =>
  resolveHubSecret(HUB_SECRET_SPECS.accountHash, env).value as string;

export function sealAccountText(text: string, env: NodeJS.ProcessEnv = process.env): SealedAccountText {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', piiKey(env), iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function openAccountText(sealed: SealedAccountText, env: NodeJS.ProcessEnv = process.env): string {
  const decipher = createDecipheriv('aes-256-gcm', piiKey(env), Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
}

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length < 3 || trimmed.length > 254 || /\s/.test(trimmed)) return null;
  const parts = trimmed.split('@');
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || !domain || local.length > 64 || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) {
    return null;
  }
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local) || !/^[a-z0-9.-]+$/i.test(domain)) {
    return null;
  }
  return trimmed;
}

export function canonicalEmail(normalized: string): string {
  const [local, domain] = normalized.split('@');
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    const plusIdx = local.indexOf('+');
    const base = (plusIdx >= 0 ? local.slice(0, plusIdx) : local).replace(/\./g, '');
    return `${base}@gmail.com`;
  }
  return normalized;
}

export function accountHash(kind: string, value: string, env: NodeJS.ProcessEnv = process.env): string {
  return createHash('sha256').update(`${hashSalt(env)}|${kind}|${value}`, 'utf8').digest('hex');
}

export function accountIpHash(ip: string, env: NodeJS.ProcessEnv = process.env): string {
  return createHash('sha256').update(`${hashSalt(env)}|ip|${ip.trim()}`, 'utf8').digest('hex').slice(0, 24);
}

/** The address of an account as the owner of the Hub reads it; empty when it has none or it can't be opened. */
export function accountEmail(account: Pick<AccountRecord, 'emailSealed'> | null | undefined, env: NodeJS.ProcessEnv = process.env): string {
  try {
    return account?.emailSealed ? openAccountText(account.emailSealed, env) : '';
  } catch {
    return '';
  }
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const head = local.slice(0, 1);
  return `${head}***@${domain}`;
}

export function otpCodeHash(challengeId: string, code: string, env: NodeJS.ProcessEnv = process.env): string {
  return createHmac('sha256', hashSalt(env)).update(`${challengeId}|${code}`, 'utf8').digest('hex');
}

export function generateSixDigitCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function signAccountValue(payload: object, env: NodeJS.ProcessEnv = process.env): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', sessionSecret(env)).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function unsignAccountValue<T>(token: string | undefined, env: NodeJS.ProcessEnv = process.env): T | null {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, mac] = parts;
  const expected = createHmac('sha256', sessionSecret(env)).update(body).digest('base64url');
  if (mac.length !== expected.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

export const ACCOUNT_SIGNED_IN_COOKIE = 'hnmo_signed_in';

export function accountCookie(value: string, maxAgeSeconds: number, origin?: string): string {
  const isHttps = !origin || origin.startsWith('https://');
  return `${ACCOUNT_COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; ${isHttps ? 'Secure; ' : ''}SameSite=Lax`;
}

export function accountSignedInHintCookie(signedIn: boolean, maxAgeSeconds: number, origin?: string): string {
  const isHttps = !origin || origin.startsWith('https://');
  return `${ACCOUNT_SIGNED_IN_COOKIE}=${signedIn ? '1' : ''}; Path=/; Max-Age=${signedIn ? maxAgeSeconds : 0}; ${isHttps ? 'Secure; ' : ''}SameSite=Lax`;
}

export function appendAccountCookies(headers: Headers, value: string, maxAgeSeconds: number, origin?: string): void {
  headers.append('Set-Cookie', accountCookie(value, maxAgeSeconds, origin));
  headers.append('Set-Cookie', accountSignedInHintCookie(Boolean(value && maxAgeSeconds > 0), maxAgeSeconds, origin));
}

export function canonicalHubOrigin(env: NodeJS.ProcessEnv = process.env): string {
  for (const candidate of [env.HUB_ORIGIN]) {
    if (candidate && URL.canParse(candidate)) {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'https:') return parsed.origin;
    }
  }
  return 'https://hnmo.au';
}

const ALLOWED_NEXT_PATHS = new Set(['/download', '/downloads', '/downloads/', '/setup.html', '/account', '/account/claim']);

/** Validates an optional post-sign-in return URL to safe same-origin page/download routes (prevents open redirects). */
export function sanitizeNextPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256 || /[\u0000-\u001f\u007f\s\\]/.test(trimmed) || trimmed.includes('..')) return null;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) return null;
  try {
    const parsed = new URL(trimmed, 'https://hnmo.au');
    if (parsed.origin !== 'https://hnmo.au') return null;
    if (!ALLOWED_NEXT_PATHS.has(parsed.pathname) && !isDemoPath(parsed.pathname)) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

export function hubSiteOrigin(req: Request, env: NodeJS.ProcessEnv = process.env): string {
  if (URL.canParse(req.url)) {
    const reqUrl = new URL(req.url);
    // Respect Netlify branch deploy and preview URLs (<branch>--hnmobug.netlify.app) over site-wide HUB_ORIGIN
    // so the console and Model A relay keep working when a network blocks hnmo.au.
    if (reqUrl.protocol === 'https:' && /^[a-z0-9-]+--hnmobug\.netlify\.app$/i.test(reqUrl.hostname)) {
      return reqUrl.origin;
    }
  }
  if (env.HUB_ORIGIN && URL.canParse(env.HUB_ORIGIN)) {
    const parsed = new URL(env.HUB_ORIGIN);
    if (parsed.protocol === 'https:') return parsed.origin;
  }
  if (URL.canParse(req.url)) return new URL(req.url).origin;
  return 'https://hnmo.au';
}

function parseBearerHeader(req: Request): { present: boolean; token: string } {
  const raw = (req.headers.get('authorization') || '').trim();
  const match = /^Bearer(?:\s+([\s\S]*))?$/i.exec(raw);
  if (!match) return { present: false, token: '' };
  return { present: true, token: (match[1] ?? '').trim() };
}

/** Returns true when a browser request carries a cross-site Origin or Sec-Fetch-Site header. */
export function isCrossSiteMutation(req: Request, env: NodeJS.ProcessEnv = process.env): boolean {
  const fetchSite = (req.headers.get('sec-fetch-site') || '').trim().toLowerCase();
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return true;
  const origin = req.headers.get('origin');
  if (origin && origin !== hubSiteOrigin(req, env)) return true;
  return false;
}

/** Verifies browser same-origin CSRF boundary or non-empty Bearer + X-HNMO-Account on mutating endpoints. */
export function passesAccountCsrf(req: Request, env: NodeJS.ProcessEnv = process.env): boolean {
  const { token } = parseBearerHeader(req);
  if (token && req.headers.get('x-hnmo-account') === '1') {
    return true;
  }
  const fetchSite = (req.headers.get('sec-fetch-site') || '').trim().toLowerCase();
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return false;
  const expected = hubSiteOrigin(req, env);
  const origin = req.headers.get('origin');
  if (origin) return origin === expected;
  return fetchSite === 'same-origin';
}

export async function createSession(
  store: Store,
  accountId: string,
  clientType: AccountSession['clientType'],
  ip: string,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
  server?: { machine: string; folder?: string },
): Promise<{ session: AccountSession; cookieValue: string; bearerToken: string }> {
  const id = randomUUID();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + ACCOUNT_SESSION_DAYS * 86_400_000).toISOString();
  const session: AccountSession = {
    id,
    accountId,
    clientType,
    ...(server ? { machine: server.machine, ...(server.folder ? { folder: server.folder } : {}) } : {}),
    createdAt,
    expiresAt,
    lastSeenAt: createdAt,
    ip: normalizeIp(ip) || 'unknown',
  };
  const signed = signAccountValue({ sid: id, aid: accountId, aud: HOST_ACCOUNT_AUDIENCE, exp: Date.parse(expiresAt) }, env);
  await store.setJSON(`account-sessions/${id}`, session);
  return { session, cookieValue: signed, bearerToken: signed };
}

/** The signed content of the request's account token (bearer first, else the cookie), while it holds; the session isn't looked at. */
export function readAccountToken(
  req: Request,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): { sid: string; aid: string; exp: number; bearer: boolean } | null {
  const { present, token } = parseBearerHeader(req);
  const parsed = unsignAccountValue<{ sid?: string; aid?: string; aud?: string; d?: unknown; exp?: number }>(present ? token : cookies(req)[ACCOUNT_COOKIE], env);
  if (!parsed?.sid || !parsed.aid || parsed.d !== undefined || (parsed.aud !== undefined && parsed.aud !== HOST_ACCOUNT_AUDIENCE) || typeof parsed.exp !== 'number' || parsed.exp <= now.getTime()) return null;
  return { sid: parsed.sid, aid: parsed.aid, exp: parsed.exp, bearer: present };
}

export async function readAuthenticatedAccount(
  req: Request,
  store: Store = hub(),
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<AuthenticatedAccount | null> {
  const parsed = readAccountToken(req, now, env);
  if (!parsed) return null;

  const session = (await store.get(`account-sessions/${parsed.sid}`, { type: 'json' })) as AccountSession | null;
  const nowMs = now.getTime();
  if (!session || session.endedAt || session.accountId !== parsed.aid || Date.parse(session.expiresAt) <= nowMs) return null;
  const createdMs = Date.parse(session.createdAt);
  if (!Number.isFinite(createdMs) || createdMs > nowMs + ACCOUNT_MAX_CLOCK_SKEW_MS || nowMs >= createdMs + ACCOUNT_ABSOLUTE_DAYS * 86_400_000) {
    return null;
  }

  const account = (await store.get(`accounts/${session.accountId}`, { type: 'json' })) as AccountRecord | null;
  if (!account || account.deletedAt || account.disabledAt) return null;
  return { account, session, tokenExp: parsed.exp, bearer: parsed.bearer };
}

export async function upsertVerifiedAccount(
  store: Store,
  input: { email: string; displayName?: string | null; method: AuthMethod; googleSub?: string | null; ip?: string },
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<AccountRecord> {
  const normalized = normalizeEmail(input.email);
  if (!normalized) throw new Error('Invalid email');
  const canon = canonicalEmail(normalized);
  const eHash = accountHash('email', normalized, env);
  const cHash = accountHash('canon-email', canon, env);
  const gHash = input.googleSub ? accountHash('google', input.googleSub, env) : null;
  const at = now.toISOString();
  const realIp = (input.ip ? normalizeIp(input.ip) : '') || 'unknown';
  const historyEntry: SignInHistoryEntry = { at, method: input.method, ip: realIp };

  let existingId: string | null = null;
  if (gHash) {
    const ptr = (await store.get(`accounts-by-google/${gHash}`, { type: 'json' })) as { accountId?: string } | null;
    if (ptr?.accountId) existingId = ptr.accountId;
  }
  if (!existingId) {
    const ptr = (await store.get(`accounts-by-email/${eHash}`, { type: 'json' })) as { accountId?: string } | null;
    if (ptr?.accountId) existingId = ptr.accountId;
  }

  if (existingId) {
    const updated = await mutate<AccountRecord, AccountRecord | null>(store, `accounts/${existingId}`, async current => {
      if (!current || current.deletedAt) return { keep: null };
      if (gHash && current.googleSubHash) {
        const expectedBuf = Buffer.from(current.googleSubHash, 'utf8');
        const givenBuf = Buffer.from(gHash, 'utf8');
        if (expectedBuf.length !== givenBuf.length || !timingSafeEqual(expectedBuf, givenBuf)) {
          throw new Error('google_sub_mismatch');
        }
      }
      const methods = current.verifiedMethods.includes(input.method)
        ? current.verifiedMethods
        : [...current.verifiedMethods, input.method];
      const history = [historyEntry, ...(Array.isArray(current.signInHistory) ? current.signInHistory : [])];
      const next: AccountRecord = {
        ...current,
        emailSealed: current.emailSealed ?? sealAccountText(normalized, env),
        canonicalEmailHash: cHash,
        googleSubHash: current.googleSubHash ?? gHash,
        displayName: input.displayName?.trim() ? input.displayName.trim().slice(0, 80) : current.displayName,
        verifiedMethods: methods,
        signInHistory: history,
        lastLoginAt: at,
      };
      return { next, result: next };
    });
    if (updated) {
      if (gHash) await store.setJSON(`accounts-by-google/${gHash}`, { accountId: updated.id, createdAt: at }, { onlyIfNew: true });
      await store.setJSON(`accounts-by-email/${eHash}`, { accountId: updated.id, createdAt: at }, { onlyIfNew: true });
      return updated;
    }
  }

  const id = randomUUID();
  const created: AccountRecord = {
    id,
    emailSealed: sealAccountText(normalized, env),
    emailHash: eHash,
    canonicalEmailHash: cHash,
    googleSubHash: gHash,
    displayName: input.displayName?.trim() ? input.displayName.trim().slice(0, 80) : null,
    verifiedMethods: [input.method],
    signInHistory: [historyEntry],
    createdAt: at,
    lastLoginAt: at,
    deletedAt: null,
  };
  await store.setJSON(`accounts/${id}`, created, { onlyIfNew: true });
  const emailClaim = await store.setJSON(`accounts-by-email/${eHash}`, { accountId: id, createdAt: at }, { onlyIfNew: true });
  if (emailClaim.modified === false) {
    const race = (await store.get(`accounts-by-email/${eHash}`, { type: 'json' })) as { accountId?: string } | null;
    if (race?.accountId && race.accountId !== id) {
      await store.delete(`accounts/${id}`);
      const winner = (await store.get(`accounts/${race.accountId}`, { type: 'json' })) as AccountRecord | null;
      if (winner && !winner.deletedAt) return winner;
    }
  }
  if (gHash) {
    await store.setJSON(`accounts-by-google/${gHash}`, { accountId: id, createdAt: at }, { onlyIfNew: true });
  }
  return created;
}

export async function linkLicenceToAccount(store: Store, accountId: string, licenceId: string, now = new Date()): Promise<void> {
  await mutate<{ accountId: string; licenceIds: string[]; updatedAt: string }, void>(store, `account-licences/${accountId}`, async current => {
    const existing = current?.licenceIds ?? [];
    if (existing.includes(licenceId)) return { keep: undefined };
    return {
      next: { accountId, licenceIds: [...existing, licenceId], updatedAt: now.toISOString() },
      result: undefined,
    };
  });
}

export async function issueAccountClaimToken(
  store: Store,
  account: AccountRecord,
  machine: string,
  folder: string,
  requestId: string | null = null,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const id = randomUUID();
  const expiresAt = new Date(now.getTime() + ACCOUNT_CLAIM_TTL_MS).toISOString();
  const record: AccountClaimRecord = {
    id,
    accountId: account.id,
    machine,
    folder,
    requestId,
    canonicalEmailHash: account.canonicalEmailHash,
    googleSubHash: account.googleSubHash,
    createdAt: now.toISOString(),
    expiresAt,
  };
  await store.setJSON(`account-claims/${id}`, record);
  return signAccountValue({ cid: id, aid: account.id, m: machine, f: folder, exp: Date.parse(expiresAt) }, env);
}

export async function consumeAccountClaim(
  store: Store,
  token: unknown,
  machine: string,
  folder: string,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<AccountClaimRecord | null> {
  if (typeof token !== 'string') return null;
  const signed = unsignAccountValue<{ cid?: string; aid?: string; m?: string; f?: string; exp?: number }>(token, env);
  if (!signed?.cid || !signed.aid || signed.m !== machine || signed.f !== folder || typeof signed.exp !== 'number' || signed.exp <= now.getTime()) {
    return null;
  }
  return mutate<AccountClaimRecord, AccountClaimRecord | null>(store, `account-claims/${signed.cid}`, async current => {
    if (!current || current.usedAt || current.accountId !== signed.aid || current.machine !== machine || current.folder !== folder) {
      return { keep: null };
    }
    if (Date.parse(current.expiresAt) <= now.getTime()) return { keep: null };
    const next: AccountClaimRecord = { ...current, usedAt: now.toISOString() };
    return { next, result: next };
  });
}

// ---------- Google OAuth ID token verification (JWKS via native node:crypto) ----------

interface CachedJwks {
  /** When the person last signed in to Google (seconds); only there when it was asked for and Google sent it. */
  authTime?: number;
  keys: (CryptoJsonWebKey & { kid?: string; alg?: string })[];
  expiresAtMs: number;
}
let jwksCache: CachedJwks | null = null;
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

export const clearJwksCacheForTests = (): void => { jwksCache = null; };

async function googleJwks(send: typeof fetch, nowMs: number): Promise<(CryptoJsonWebKey & { kid?: string; alg?: string })[]> {
  if (jwksCache && jwksCache.expiresAtMs > nowMs) return jwksCache.keys;
  const res = await send(GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error('Failed to load Google certs');
  const data = (await res.json()) as { keys?: (CryptoJsonWebKey & { kid?: string; alg?: string })[] };
  if (!Array.isArray(data?.keys) || data.keys.length === 0) throw new Error('Invalid JWKS');
  const cc = res.headers.get('cache-control') || '';
  const maxAgeMatch = /max-age=(\d+)/.exec(cc);
  const ttlSec = maxAgeMatch ? Math.min(86_400, Math.max(60, Number(maxAgeMatch[1]))) : 3600;
  jwksCache = { keys: data.keys, expiresAtMs: nowMs + ttlSec * 1000 };
  return data.keys;
}

export interface VerifiedGoogleClaims {
  sub: string;
  email: string;
  name: string | null;
  authTime?: number;
}

/** Verifies a Google OIDC ID token against Google JWKS with caller-supplied nonce matching (independent of ACCOUNT_HASH_SALT). */
export async function verifyGoogleIdTokenWithMatcher(
  idToken: unknown,
  expectedClientId: string,
  matchesNonce: (rawNonce: string) => boolean,
  send: typeof fetch = fetch,
  now = new Date(),
): Promise<VerifiedGoogleClaims | null> {
  if (typeof idToken !== 'string' || !expectedClientId) return null;
  const segments = idToken.split('.');
  if (segments.length !== 3) return null;
  const [rawHeader, rawPayload, rawSig] = segments;

  let header: { alg?: string; kid?: string };
  let claims: { iss?: unknown; aud?: unknown; sub?: unknown; email?: unknown; email_verified?: unknown; nonce?: unknown; exp?: unknown; iat?: unknown; nbf?: unknown; name?: unknown; auth_time?: unknown };
  try {
    header = JSON.parse(Buffer.from(rawHeader, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(rawPayload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if ((header.alg !== 'RS256' && header.alg !== 'ES256') || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  let keys: (CryptoJsonWebKey & { kid?: string; alg?: string })[];
  try {
    keys = await googleJwks(send, now.getTime());
  } catch {
    return null;
  }

  const jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) return null;

  const signingInput = Buffer.from(`${rawHeader}.${rawPayload}`, 'utf8');
  const sigBytes = Buffer.from(rawSig, 'base64url');
  let validSig = false;
  try {
    const pub = createPublicKey({ key: jwk, format: 'jwk' });
    validSig = header.alg === 'ES256'
      ? edOrRsaVerify('sha256', signingInput, { key: pub, dsaEncoding: 'ieee-p1363' }, sigBytes)
      : edOrRsaVerify('RSA-SHA256', signingInput, pub, sigBytes);
  } catch {
    validSig = false;
  }
  if (!validSig) return null;

  const nowSec = Math.floor(now.getTime() / 1000);
  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') return null;
  if (claims.aud !== expectedClientId) return null;
  if (claims.email_verified !== true) return null;
  if (typeof claims.sub !== 'string' || !claims.sub.trim() || typeof claims.email !== 'string') return null;
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= nowSec - 60) return null;
  if (claims.iat !== undefined && (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat) || claims.iat > nowSec + 60)) return null;
  if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf > nowSec + 60)) return null;
  if (typeof claims.nonce !== 'string' || !matchesNonce(claims.nonce)) return null;

  const email = normalizeEmail(claims.email);
  if (!email) return null;
  return {
    sub: claims.sub.trim(),
    email,
    name: typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim().slice(0, 80) : null,
    ...(typeof claims.auth_time === 'number' && Number.isFinite(claims.auth_time) ? { authTime: claims.auth_time } : {}),
  };
}

export async function verifyGoogleIdToken(
  idToken: unknown,
  expectedClientId: string,
  expectedNonceHash: string,
  send: typeof fetch = fetch,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<VerifiedGoogleClaims | null> {
  return verifyGoogleIdTokenWithMatcher(
    idToken,
    expectedClientId,
    rawNonce => {
      const nonceHash = accountHash('nonce', rawNonce, env);
      return nonceHash.length === expectedNonceHash.length && timingSafeEqual(Buffer.from(nonceHash), Buffer.from(expectedNonceHash));
    },
    send,
    now,
  );
}

/** Deletes expired ephemeral records older than CLEANUP_AGE_MS (called by daily digest schedule). */
export async function cleanupAccountEphemera(store: Store, now = new Date()): Promise<number> {
  const cutoff = now.getTime() - CLEANUP_AGE_MS;
  let removed = 0;
  for (const prefix of ['email-codes/', 'oauth-states/', 'client-auth/', 'turnstile-used/', 'account-claims/']) {
    const { blobs } = await store.list({ prefix });
    for (const blob of blobs) {
      const rec = (await store.get(blob.key, { type: 'json' })) as { expiresAt?: string; at?: string } | null;
      const stamp = rec?.expiresAt ?? rec?.at;
      if (!stamp || Date.parse(stamp) < cutoff) {
        await store.delete(blob.key);
        removed++;
      }
    }
  }
  return removed;
}

/** The `error` field of a failed Google token answer, reduced to a short safe word for logs and the error page. */
export async function googleTokenErrorCode(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    const code = typeof body.error === 'string' ? body.error : '';
    return /^[a-z_]{1,40}$/.test(code) ? code : 'unknown';
  } catch {
    return 'unknown';
  }
}
