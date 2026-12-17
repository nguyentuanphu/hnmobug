// AdminPanel Google Sign-In Model A (Hub Relay) helpers: completely isolated from Hub customer accounts (accounts.mts),
// owner console auth (auth.mts), and licence/package/release signing keys ("one key, one purpose").
// Signs relay assertions exclusively with dedicated env HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM (Ed25519).
import { createHash, createHmac, createPrivateKey, createPublicKey, timingSafeEqual, type KeyObject } from 'node:crypto';
import { CLEANUP_AGE_MS } from './accounts.mts';
import { isUnsafeNonLoopbackHost } from './directory.mts';
import { licenceKey, type Store } from './hub.mts';
import { keyIdOf, type SealedText } from './keys.mts';
import { buildKey } from './license.mts';

export const ADMIN_RELAY_COOKIE = 'hnmo_admin_relay';
export const ADMIN_TX_TTL_MS = 5 * 60_000;
export const ADMIN_CODE_TTL_MS = 2 * 60_000;
export const ADMIN_ASSERTION_TTL_SEC = 120;
export const ADMIN_AUTH_ASSERTION_TYP = 'hnmo-admin-oidc-v1';
export const ADMIN_AUTH_PURPOSE = 'hnmo-admin-oidc-relay';

const CALLBACK_PATH_RE = /^(?:\/(?:[A-Za-z0-9][A-Za-z0-9_-]{2,39}(?:\/(?:s9|arena|classic))?|(?:s9|arena|classic)))?\/auth\/google\/callback$/;
const EXACT_LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface AdminAuthSigningKey {
  privateKey: KeyObject;
  publicPem: string;
  spkiDerHex: string;
  keyId: string;
}

export interface AdminAuthSettings {
  googleClientId: string;
  googleClientSecret: string;
  licenceKeySecret: string;
  signingKey: AdminAuthSigningKey;
}

export interface AdminAuthTxRecord {
  id: string;
  status: 'pending' | 'relayed' | 'consumed';
  challenge: string;
  nonceHash: string;
  callbackUrl: string;
  state: string;
  machine: string;
  legacyMachine: string | null;
  folder: string;
  legacyFolder: string;
  createdAt: string;
  expiresAt: string;
}

export interface AdminOAuthStateRecord {
  id: string;
  txId: string;
  googleNonceHash: string;
  browserSecretHash: string;
  googleVerifierSealed: SealedText;
  createdAt: string;
  expiresAt: string;
}

export interface AdminRelayCodeRecord {
  codeHash: string;
  txId: string;
  challenge: string;
  nonceHash: string;
  callbackUrl: string;
  machine: string;
  legacyMachine: string | null;
  folder: string;
  legacyFolder: string;
  sub: string;
  email: string;
  emailVerified: true;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
}

const normalizePemEnv = (raw: unknown): string =>
  typeof raw === 'string' ? raw.replace(/\\n/g, '\n').trim() : '';

function parseEd25519PrivatePem(raw: unknown): AdminAuthSigningKey | null {
  const pem = normalizePemEnv(raw);
  if (!pem) return null;
  try {
    const privateKey = createPrivateKey({ key: pem, format: 'pem' });
    if (privateKey.asymmetricKeyType !== 'ed25519') return null;
    const pubKey = createPublicKey(privateKey);
    const spkiDerHex = pubKey.export({ type: 'spki', format: 'der' }).toString('hex');
    const publicPem = pubKey.export({ type: 'spki', format: 'pem' }).toString();
    return { privateKey, publicPem, spkiDerHex, keyId: keyIdOf(publicPem) };
  } catch {
    return null;
  }
}

function publicSpkiHex(raw: unknown, isPrivate = false): string | null {
  const pem = normalizePemEnv(raw);
  if (!pem) return null;
  try {
    const pub = isPrivate ? createPublicKey(createPrivateKey({ key: pem, format: 'pem' })) : createPublicKey(pem);
    return pub.export({ type: 'spki', format: 'der' }).toString('hex');
  } catch {
    return null;
  }
}

/**
 * Loads the dedicated Model A Ed25519 signing key (`HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM`) and refuses
 * key reuse with `HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM` or the embedded build key ("one key, one purpose").
 */
export function adminAuthEnvSigningKey(env: NodeJS.ProcessEnv = process.env): AdminAuthSigningKey | null {
  const key = parseEd25519PrivatePem(env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM);
  if (!key) return null;

  const pkgSpki = publicSpkiHex(env.HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM, true);
  if (pkgSpki && pkgSpki === key.spkiDerHex) return null;

  try {
    const buildSpki = publicSpkiHex(buildKey(), false);
    if (buildSpki && buildSpki === key.spkiDerHex) return null;
  } catch {
    // Ignore buildKey load error only if absent; env key remains valid when distinct.
  }
  return key;
}

/** Resolves the dedicated admin-auth signing key and fails closed if it matches stored licence or release keys. */
export async function resolveAdminAuthSigningKey(
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AdminAuthSigningKey | null> {
  const key = adminAuthEnvSigningKey(env);
  if (!key) return null;

  const [lic, rel] = await Promise.all([
    licenceKey(store),
    store.get('keys/release', { type: 'json' }) as Promise<{ publicPem?: string } | null>,
  ]);
  if (lic?.publicPem && publicSpkiHex(lic.publicPem, false) === key.spkiDerHex) return null;
  if (rel?.publicPem && publicSpkiHex(rel.publicPem, false) === key.spkiDerHex) return null;
  return key;
}

/** Returns Hub Google relay credentials, wrap secret, and dedicated Ed25519 key, or null if any is missing/invalid. */
export function adminAuthSettings(env: NodeJS.ProcessEnv = process.env): AdminAuthSettings | null {
  const googleClientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  const licenceKeySecret = (env.LICENCE_KEY_SECRET || '').trim();
  const signingKey = adminAuthEnvSigningKey(env);
  if (!googleClientId || !googleClientSecret || licenceKeySecret.length < 32 || !signingKey) {
    return null;
  }
  return { googleClientId, googleClientSecret, licenceKeySecret, signingKey };
}

/**
 * Validates AdminPanel's OAuth callbackUrl strictly:
 * - HTTPS required globally, except exact loopback (`localhost`, `127.0.0.1`, `[::1]`) may use `http:`
 * - Rejects credentials, query strings, fragments, control chars, traversal, and private/internal non-loopback hosts
 * - Path must end cleanly with `/auth/google/callback` (optional `/<adminPath>` and/or `/s9`, `/arena`, `/classic` prefix).
 */
export function validateAdminCallbackUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (
    raw.length < 10
    || raw.length > 512
    || /[\u0000-\u001f\u007f\s]/.test(raw)
    || raw.includes('..')
    || raw.includes('\\')
    || !URL.canParse(raw)
  ) {
    return null;
  }
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash) return null;
  if (!CALLBACK_PATH_RE.test(url.pathname)) return null;

  const host = url.hostname.toLowerCase();
  const isExactLoopback = EXACT_LOOPBACK_HOSTS.has(host);
  if (url.protocol === 'http:') {
    if (!isExactLoopback) return null;
  } else if (url.protocol === 'https:') {
    if (!isExactLoopback && isUnsafeNonLoopbackHost(host)) return null;
  } else {
    return null;
  }

  return url.origin + url.pathname;
}

const adminHmacKey = (env: NodeJS.ProcessEnv = process.env): Buffer => {
  const s = (env.LICENCE_KEY_SECRET || '').trim();
  if (s.length < 32) throw new Error('LICENCE_KEY_SECRET is missing or shorter than 32 characters');
  return createHash('sha256').update(`hnmo-admin-auth|hmac|${s}`, 'utf8').digest();
};

export function adminDigest(kind: string, value: string, env: NodeJS.ProcessEnv = process.env): string {
  return createHmac('sha256', adminHmacKey(env)).update(`${kind}|${value}`, 'utf8').digest('hex');
}

export function safeEqualUtf8(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function signAdminCookieValue(payload: object, env: NodeJS.ProcessEnv = process.env): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', adminHmacKey(env)).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function unsignAdminCookieValue<T>(token: string | undefined, env: NodeJS.ProcessEnv = process.env): T | null {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, mac] = parts;
  const expected = createHmac('sha256', adminHmacKey(env)).update(body).digest('base64url');
  if (!safeEqualUtf8(mac, expected)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

export function adminRelayCookieHeader(value: string, maxAgeSeconds: number, origin: string): string {
  const isHttps = origin.startsWith('https://');
  return `${ADMIN_RELAY_COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; ${isHttps ? 'Secure; ' : ''}SameSite=Lax`;
}

/** Deletes expired ephemeral admin-auth transactions, OAuth relay states, and relay codes older than CLEANUP_AGE_MS. */
export async function cleanupAdminAuthEphemera(store: Store, now = new Date()): Promise<number> {
  const cutoff = now.getTime() - CLEANUP_AGE_MS;
  let removed = 0;
  for (const prefix of ['admin-auth-tx/', 'admin-auth-state/', 'admin-auth-code/']) {
    const { blobs } = await store.list({ prefix });
    for (const blob of blobs) {
      const rec = (await store.get(blob.key, { type: 'json' })) as { expiresAt?: string } | null;
      if (!rec?.expiresAt || Date.parse(rec.expiresAt) < cutoff) {
        await store.delete(blob.key);
        removed++;
      }
    }
  }
  return removed;
}
