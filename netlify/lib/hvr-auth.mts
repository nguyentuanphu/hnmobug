// HVR (dktx) Google Sign-In Hub Relay helpers: completely isolated from AdminPanel relay (admin-auth.mts),
// owner console auth (auth.mts), and licence/package/HVR-release/hub-link signing keys ("one key, one purpose").
// Signs relay assertions exclusively with dedicated key slot `keys/hvr-auth` (env override HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM).
import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as edVerify } from 'node:crypto';
import { CLEANUP_AGE_MS, canonicalHubOrigin, normalizeEmail } from './accounts.mts';
import { type Store } from './hub.mts';
import { HVR_AUTH_KEY_PURPOSE, resolveHvrAuthKey, type SealedPurposeSecret } from './hub-keys.mts';
import { parseEd25519PrivatePem, publicSpkiHex, type Ed25519SigningKey } from './keys.mts';
import { buildKey } from './license.mts';

export const HVR_RELAY_COOKIE = 'hnmo_hvr_relay';
export const HVR_STATE_TTL_MS = 5 * 60_000;
export const HVR_CODE_TTL_MS = 120_000;
export const HVR_ASSERTION_TTL_SEC = 120;
export const HVR_SCHEMA_VERSION = 1;
export const HVR_AUTH_SIGN_DOMAIN = 'HNMO-HVR-IDENTITY-V1\n';
export const HVR_AUTH_PURPOSE = HVR_AUTH_KEY_PURPOSE; // 'hvr-google-signin-v1'
export const HVR_AUTH_RETIRED_GRACE_MS = 10 * 60_000;

export const HVR_CALLBACK_PATH = '/api/auth/google/callback';
const EXACT_LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const KEY_ID_RE = /^[0-9a-f]{16}$/i;
const STRICT_BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export type HvrAuthSigningKey = Ed25519SigningKey;

export interface HvrAuthBaseSettings {
  googleClientId: string;
  googleClientSecret: string;
  licenceKeySecret: string;
}

export interface HvrAuthSettings extends HvrAuthBaseSettings {
  signingKey: HvrAuthSigningKey;
}

export interface HvrOAuthStateRecord {
  id: string;
  callback: string;
  clientState: string;
  nonce: string;
  codeChallenge: string | null;
  googleNonceHash: string;
  browserSecretHash: string;
  googleVerifierSealed: SealedPurposeSecret;
  createdAt: string;
  expiresAt: string;
}

export interface HvrRelayCodeRecord {
  codeHash: string;
  callback: string;
  nonce: string;
  codeChallenge: string | null;
  sub: string;
  email: string;
  name: string | null;
  emailVerified: true;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
}

export interface HvrAuthAssertionClaims {
  schemaVersion: 1;
  purpose: typeof HVR_AUTH_PURPOSE;
  keyId: string;
  iss: string;
  aud: string;
  nonce: string;
  jti: string;
  iat: number;
  nbf: number;
  exp: number;
  sub: string;
  email: string;
  emailVerified: true;
  name?: string;
}

export interface HvrAuthAssertionEnvelope {
  ok?: boolean;
  keyId?: string;
  payloadB64: string;
  signatureB64: string;
}

export interface HvrAuthTrustedKey {
  keyId: string;
  publicKeyPem: string;
  purpose?: string;
}

/**
 * Loads the dedicated HVR-auth Ed25519 signing key (`HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM`) and refuses
 * reuse with package, HVR-release, admin-auth, hub-link, or embedded build keys ("one key, one purpose").
 */
export function hvrAuthEnvSigningKey(env: NodeJS.ProcessEnv = process.env): HvrAuthSigningKey | null {
  const key = parseEd25519PrivatePem(env.HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM);
  if (!key) return null;

  for (const otherPem of [
    env.HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM,
    env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM,
    env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM,
    env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM,
  ]) {
    const spki = publicSpkiHex(otherPem, true);
    if (spki && spki === key.spkiDerHex) return null;
  }

  try {
    const buildSpki = publicSpkiHex(buildKey(), false);
    if (buildSpki && buildSpki === key.spkiDerHex) return null;
  } catch {
    // Ignore buildKey load error only if absent; env key remains valid when distinct.
  }
  return key;
}

/** Resolves the dedicated HVR-auth signing key (env override or HKDF-wrapped Blob) and fails closed on reuse. */
export async function resolveHvrAuthSigningKey(
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
): Promise<HvrAuthSigningKey | null> {
  return resolveHvrAuthKey(store, env);
}

/** Returns Hub Google relay credentials and wrap secret (or null if missing/invalid). */
export function hvrAuthBaseSettings(env: NodeJS.ProcessEnv = process.env): HvrAuthBaseSettings | null {
  const googleClientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  const licenceKeySecret = (env.LICENCE_KEY_SECRET || '').trim();
  if (!googleClientId || !googleClientSecret || licenceKeySecret.length < 32) {
    return null;
  }
  return { googleClientId, googleClientSecret, licenceKeySecret };
}

/** Returns Hub Google relay credentials, wrap secret, and env Ed25519 key, or null if any is missing/invalid. */
export function hvrAuthSettings(env: NodeJS.ProcessEnv = process.env): HvrAuthSettings | null {
  const base = hvrAuthBaseSettings(env);
  const signingKey = hvrAuthEnvSigningKey(env);
  if (!base || !signingKey) return null;
  return { ...base, signingKey };
}

function isDisallowedHttpsHost(host: string): boolean {
  if (!host || host === 'metadata' || host.endsWith('.internal') || host.endsWith('.arpa')) return true;
  if (host.startsWith('[') && host.endsWith(']')) {
    const inner = host.slice(1, -1).toLowerCase();
    // Reject link-local IPv6 (`fe80::/10`) and unspecified (`::`) while allowing `[::1]` and global/ULA mesh IPv6.
    if (inner === '::' || /^fe[89ab][0-9a-f]*:/i.test(inner)) return true;
    return false;
  }
  // Reject bare integer/hex/octal obfuscated IPv4 while allowing normal dotted IPv4 (e.g. Tailscale 100.64/10, LAN HTTPS).
  if (/^(\d+|0x[0-9a-f]+)(\.(\d+|0x[0-9a-f]+))*$/i.test(host)) {
    if (!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(host)) return true;
    const parts = host.split('.').map(Number);
    if (parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
    const [a, b] = parts;
    // Block unspecified (0/8), link-local/cloud metadata (169.254/16), and multicast/reserved (224+).
    if (a === 0 || (a === 169 && b === 254) || a >= 224) return true;
    return false;
  }
  if (!host.includes('.') || host.startsWith('.') || host.endsWith('.')) return true;
  return false;
}

/**
 * Validates HVR's OAuth callback URL strictly per the dktx #506 contract:
 * - Pathname must be exactly `/api/auth/google/callback`
 * - Rejects userinfo, query strings, fragments, control chars, whitespace, traversal, backslashes, percent-encoding, and port 0
 * - `http:` allowed ONLY on exact loopback (`localhost`, `127.0.0.1`, `[::1]`) on any valid port
 * - `https:` allowed on loopback, custom domains, Tailscale `*.ts.net`, and non-metadata mesh/LAN HTTPS hosts
 *   (Hub NEVER fetches `callback`; it only issues a 302 redirect to the user's browser and pins `aud` to `callback`).
 */
export function validateHvrCallbackUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (
    raw.length < 10
    || raw.length > 512
    || /[\u0000-\u001f\u007f\s]/.test(raw)
    || raw.includes('..')
    || raw.includes('\\')
    || raw.includes('?')
    || raw.includes('#')
    || raw.includes('%')
    || /^https?:\/\/[^/]*@/.test(raw)
    || !URL.canParse(raw)
  ) {
    return null;
  }
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash || url.port === '0') return null;
  if (url.pathname !== HVR_CALLBACK_PATH) return null;

  const host = url.hostname.toLowerCase();
  const isExactLoopback = EXACT_LOOPBACK_HOSTS.has(host);
  if (url.protocol === 'http:') {
    if (!isExactLoopback) return null;
  } else if (url.protocol === 'https:') {
    if (!isExactLoopback && isDisallowedHttpsHost(host)) return null;
  } else {
    return null;
  }

  return url.origin + url.pathname;
}

const hvrHmacKey = (env: NodeJS.ProcessEnv = process.env): Buffer => {
  const s = (env.LICENCE_KEY_SECRET || '').trim();
  if (s.length < 32) throw new Error('LICENCE_KEY_SECRET is missing or shorter than 32 characters');
  return createHash('sha256').update(`hnmo-hvr-auth|hmac|${s}`, 'utf8').digest();
};

export function hvrDigest(kind: string, value: string, env: NodeJS.ProcessEnv = process.env): string {
  return createHmac('sha256', hvrHmacKey(env)).update(`${kind}|${value}`, 'utf8').digest('hex');
}

export function safeEqualUtf8(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function signHvrCookieValue(payload: object, env: NodeJS.ProcessEnv = process.env): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', hvrHmacKey(env)).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function unsignHvrCookieValue<T>(token: string | undefined, env: NodeJS.ProcessEnv = process.env): T | null {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, mac] = parts;
  const expected = createHmac('sha256', hvrHmacKey(env)).update(body).digest('base64url');
  if (!safeEqualUtf8(mac, expected)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

export function hvrRelayCookieHeader(value: string, maxAgeSeconds: number, origin: string): string {
  const isHttps = origin.startsWith('https://');
  return `${HVR_RELAY_COOKIE}=${encodeURIComponent(value)}; Path=/api/hvr-auth; Max-Age=${maxAgeSeconds}; HttpOnly; ${isHttps ? 'Secure; ' : ''}SameSite=Lax`;
}

/**
 * Verifies an HVR-auth Ed25519 assertion envelope strictly against the `HNMO-HVR-IDENTITY-V1\n` domain,
 * `schemaVersion: 1`, `purpose: 'hvr-google-signin-v1'`, issuer, audience (`callback`), `nonce`, and timestamps.
 */
export function verifyHvrAuthAssertion(
  envelope: unknown,
  expected: { callback: string; nonce: string; issuer?: string; clockSkewSec?: number },
  trustedKeys: readonly HvrAuthTrustedKey[],
  now = new Date(),
): { ok: true; claims: HvrAuthAssertionClaims } | { ok: false; reason: string } {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    return { ok: false, reason: 'malformed-envelope' };
  }
  const env = envelope as HvrAuthAssertionEnvelope;
  if (
    typeof env.payloadB64 !== 'string'
    || typeof env.signatureB64 !== 'string'
    || !env.payloadB64
    || !env.signatureB64
    || !STRICT_BASE64URL_RE.test(env.payloadB64)
    || !STRICT_BASE64URL_RE.test(env.signatureB64)
  ) {
    return { ok: false, reason: 'malformed-encoding' };
  }

  let payloadBytes: Buffer;
  let sigBytes: Buffer;
  let claims: Record<string, unknown>;
  try {
    payloadBytes = Buffer.from(env.payloadB64, 'base64url');
    sigBytes = Buffer.from(env.signatureB64, 'base64url');
    if (sigBytes.length !== 64) return { ok: false, reason: 'invalid-signature' };
    claims = JSON.parse(payloadBytes.toString('utf8')) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'malformed-payload' };
  }
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) {
    return { ok: false, reason: 'malformed-payload' };
  }

  const claimKeyId = typeof claims.keyId === 'string' ? claims.keyId.toLowerCase() : '';
  if (!KEY_ID_RE.test(claimKeyId)) return { ok: false, reason: 'invalid-key-id' };
  if (env.keyId !== undefined && (typeof env.keyId !== 'string' || env.keyId.toLowerCase() !== claimKeyId)) {
    return { ok: false, reason: 'key-id-mismatch' };
  }

  const matchedKey = trustedKeys.find((k) => k.keyId.toLowerCase() === claimKeyId);
  if (!matchedKey) return { ok: false, reason: 'unknown-key' };
  if (matchedKey.purpose !== undefined && matchedKey.purpose !== HVR_AUTH_PURPOSE) {
    return { ok: false, reason: 'wrong-key-purpose' };
  }

  try {
    const pub = createPublicKey(matchedKey.publicKeyPem);
    if (pub.asymmetricKeyType !== 'ed25519') return { ok: false, reason: 'wrong-key-type' };
    const signedMsg = Buffer.concat([Buffer.from(HVR_AUTH_SIGN_DOMAIN, 'utf8'), payloadBytes]);
    if (!edVerify(null, signedMsg, pub, sigBytes)) return { ok: false, reason: 'invalid-signature' };
  } catch {
    return { ok: false, reason: 'invalid-signature' };
  }

  if (claims.schemaVersion !== HVR_SCHEMA_VERSION) return { ok: false, reason: 'wrong-schema-version' };
  if (claims.purpose !== HVR_AUTH_PURPOSE) return { ok: false, reason: 'wrong-purpose' };

  const expectedIssuer = expected.issuer ?? canonicalHubOrigin();
  if (claims.iss !== expectedIssuer) return { ok: false, reason: 'wrong-issuer' };
  if (typeof claims.aud !== 'string' || !safeEqualUtf8(claims.aud, expected.callback)) {
    return { ok: false, reason: 'wrong-audience' };
  }
  if (typeof claims.nonce !== 'string' || !safeEqualUtf8(claims.nonce, expected.nonce)) {
    return { ok: false, reason: 'nonce-mismatch' };
  }
  if (claims.emailVerified !== true) return { ok: false, reason: 'email-not-verified' };
  if (typeof claims.sub !== 'string' || !claims.sub.trim()) return { ok: false, reason: 'missing-sub' };
  if (typeof claims.jti !== 'string' || !claims.jti.trim()) return { ok: false, reason: 'missing-jti' };
  if (typeof claims.email !== 'string' || !normalizeEmail(claims.email)) return { ok: false, reason: 'invalid-email' };
  if (claims.name !== undefined && typeof claims.name !== 'string') return { ok: false, reason: 'invalid-name' };

  const iat = claims.iat;
  const nbf = claims.nbf;
  const exp = claims.exp;
  if (
    typeof iat !== 'number' || !Number.isInteger(iat)
    || typeof nbf !== 'number' || !Number.isInteger(nbf)
    || typeof exp !== 'number' || !Number.isInteger(exp)
  ) {
    return { ok: false, reason: 'invalid-timestamps' };
  }
  if (nbf > iat || exp <= iat || exp - iat > HVR_ASSERTION_TTL_SEC) {
    return { ok: false, reason: 'invalid-ttl' };
  }
  const skew = expected.clockSkewSec ?? 0;
  const nowSec = Math.floor(now.getTime() / 1000);
  if (nowSec < nbf - skew) return { ok: false, reason: 'not-yet-valid' };
  if (nowSec >= exp + skew) return { ok: false, reason: 'expired' };

  return { ok: true, claims: claims as unknown as HvrAuthAssertionClaims };
}

/** Deletes expired ephemeral HVR-auth OAuth relay states and relay codes older than CLEANUP_AGE_MS. */
export async function cleanupHvrAuthEphemera(store: Store, now = new Date()): Promise<number> {
  const cutoff = now.getTime() - CLEANUP_AGE_MS;
  let removed = 0;
  for (const prefix of ['hvr-auth-state/', 'hvr-auth-code/']) {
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
