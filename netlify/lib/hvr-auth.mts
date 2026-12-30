// HVR (dktx) Google Sign-In Hub Relay helpers: completely isolated from AdminPanel relay (admin-auth.mts),
// owner console auth (auth.mts), and licence/package/HVR-release/hub-link signing keys ("one key, one purpose").
// Signs relay assertions exclusively with dedicated key slot `keys/hvr-auth` (env override HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM).
// No host-registered HVR instance store exists in hnmobug, so Hub renders an explicit EN/VI confirmation page
// naming the receiving callback origin before minting any single-use relay code.
// Contract note: every assertion carries a unique `jti` and caller `nonce`; HVR MUST maintain a `jti`/`nonce`
// replay cache for at least the assertion lifetime (`exp` plus any allowed clock skew).
import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as edVerify } from 'node:crypto';
import { CLEANUP_AGE_MS, canonicalHubOrigin, normalizeEmail } from './accounts.mts';
import { type Store } from './hub.mts';
import { HVR_AUTH_KEY_PURPOSE, resolveHvrAuthKey, type SealedPurposeSecret } from './hub-keys.mts';
import { parseEd25519PrivatePem, publicSpkiHex, type Ed25519SigningKey } from './keys.mts';
import { buildKey } from './license.mts';

export const HVR_RELAY_COOKIE = 'hnmo_hvr_relay';
export const HVR_CONSENT_COOKIE = 'hnmo_hvr_consent';
export const HVR_STATE_TTL_MS = 5 * 60_000;
export const HVR_CONSENT_TTL_MS = 3 * 60_000;
export const HVR_CODE_TTL_MS = 120_000;
export const HVR_ASSERTION_TTL_SEC = 120;
export const HVR_SCHEMA_VERSION = 1;
export const HVR_AUTH_SIGN_DOMAIN = 'HNMO-HVR-IDENTITY-V1\n';
export const HVR_AUTH_PURPOSE = HVR_AUTH_KEY_PURPOSE; // 'hvr-google-signin-v1'
export const HVR_AUTH_RETIRED_GRACE_MS = 10 * 60_000;
export const HVR_GENERIC_REFUSAL_ERROR = 'signin_refused';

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
  codeChallenge: string;
  googleNonceHash: string;
  browserSecretHash: string;
  googleVerifierSealed: SealedPurposeSecret;
  createdAt: string;
  expiresAt: string;
}

export interface HvrConsentRecord {
  id: string;
  callback: string;
  clientState: string;
  nonce: string;
  codeChallenge: string;
  sub: string;
  email: string;
  name: string | null;
  emailVerified: true;
  browserSecretHash: string;
  csrfHash: string;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
}

export interface HvrRelayCodeRecord {
  codeHash: string;
  callback: string;
  nonce: string;
  codeChallenge: string;
  sub: string;
  email: string;
  name: string | null;
  emailVerified: true;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
}

/**
 * Signed identity assertion claims returned by `POST /api/hvr-auth/exchange`.
 * HVR MUST keep a `jti`/`nonce` replay cache until `exp` (+ any accepted clock skew)
 * because stateless Ed25519 signature verification alone does not prevent assertion replay.
 */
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
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length > 0 && bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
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

export function hvrConsentCookieHeader(value: string, maxAgeSeconds: number, origin: string): string {
  const isHttps = origin.startsWith('https://');
  return `${HVR_CONSENT_COOKIE}=${encodeURIComponent(value)}; Path=/api/hvr-auth/confirm; Max-Age=${maxAgeSeconds}; HttpOnly; ${isHttps ? 'Secure; ' : ''}SameSite=Lax`;
}

/** Escapes all five HTML-significant characters for text nodes and quoted attributes. */
export function escapeHvrHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Renders the zero-JS EN/VI Hub confirmation page displayed after Google verifies the user and BEFORE
 * any relay code is minted or redirected to `callback`. Names the exact receiving host origin and notes
 * that Hub sign-in history records the VPS IP used for code exchange.
 */
export function renderHvrConsentPage(input: {
  email: string;
  callback: string;
  csrf: string;
  styleNonce: string;
}): string {
  const safeEmail = escapeHvrHtml(input.email);
  const safeOrigin = escapeHvrHtml(new URL(input.callback).origin);
  const safeCallback = escapeHvrHtml(input.callback);
  const safeCsrf = escapeHvrHtml(input.csrf);
  const safeNonce = escapeHvrHtml(input.styleNonce);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <meta name="referrer" content="no-referrer">
  <title>Confirm HVR sign-in / Xác nhận đăng nhập HVR — HNMO</title>
  <style nonce="${safeNonce}">
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; background: #111411; color: #ece8dc; font: 15px/1.55 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
    .card { width: 100%; max-width: 34rem; background: #191e19; border: 1px solid #2e382e; border-radius: .75rem; padding: 1.5rem; box-shadow: 0 18px 48px rgba(0,0,0,.45); }
    .brand { display: inline-flex; align-items: center; gap: .5rem; font-weight: 700; letter-spacing: .06em; color: #d6a64c; font-size: .85rem; text-transform: uppercase; margin-bottom: .75rem; }
    h1 { margin: 0 0 .25rem; font-size: 1.35rem; line-height: 1.3; }
    .subhead { margin: 0 0 1.1rem; color: #b9b5a6; font-size: 1rem; }
    .box { background: #121612; border: 1px solid #354135; border-radius: .5rem; padding: .85rem 1rem; margin: .85rem 0; word-break: break-word; }
    .origin-box { border-color: #d6a64c; }
    .label { display: block; font-size: .78rem; text-transform: uppercase; letter-spacing: .05em; color: #a7a394; margin-bottom: .25rem; }
    .origin { font-size: 1.12rem; font-weight: 700; color: #f4d28b; }
    .meta { margin: .3rem 0 0; font-size: .82rem; color: #9c988a; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .notice { margin: .9rem 0; padding-left: .85rem; border-left: 3px solid #d6a64c; font-size: .9rem; color: #d9d4c5; }
    .notice p { margin: .35rem 0; }
    .privacy { margin: .85rem 0 1.1rem; font-size: .84rem; color: #b0ac9d; }
    .privacy p { margin: .25rem 0; }
    .actions { display: flex; flex-wrap: wrap; gap: .75rem; }
    button { flex: 1 1 12rem; min-height: 2.85rem; padding: .6rem 1rem; border-radius: .45rem; font: 600 .95rem/1.25 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; cursor: pointer; border: 1px solid transparent; }
    .approve { background: #d6a64c; color: #161812; }
    .approve:hover { background: #e2b661; }
    .cancel { background: transparent; color: #e2ded1; border-color: #4b564b; }
    .cancel:hover { background: #222922; }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand">HNMO Hub</div>
    <h1>Confirm sign-in to HVR host</h1>
    <p class="subhead" lang="vi">Xác nhận đăng nhập vào server HVR</p>
    <div class="box">
      <span class="label">Google account / Tài khoản Google</span>
      <strong>${safeEmail}</strong>
    </div>
    <div class="box origin-box">
      <span class="label">Receiving host / Server nhận xác thực</span>
      <div class="origin">${safeOrigin}</div>
      <p class="meta">${safeCallback}</p>
    </div>
    <div class="notice">
      <p><strong>Security notice:</strong> This host is not pre-registered with HNMO Hub. Only approve if you just started signing in on <strong>${safeOrigin}</strong> and trust it. Never approve an unexpected host.</p>
      <p lang="vi"><strong>Lưu ý bảo mật:</strong> Server này chưa được đăng ký trước với HNMO Hub. Chỉ nhấn đồng ý nếu bạn vừa bắt đầu đăng nhập trên đúng địa chỉ <strong>${safeOrigin}</strong> và tin tưởng nó. Tuyệt đối không đồng ý với server lạ.</p>
    </div>
    <div class="privacy">
      <p>This host receives your name, your e-mail address, and the names, computer ids, versions and seasons of the HNMO servers linked to your account.</p>
      <p lang="vi">Server này nhận tên, email của bạn, cùng tên, mã máy, phiên bản và season của các server HNMO đã liên kết với tài khoản của bạn.</p>
      <p>Your Hub account sign-in history records the VPS / server IP address used to exchange the one-time sign-in code.</p>
      <p lang="vi">Lịch sử đăng nhập trên tài khoản Hub của bạn sẽ ghi nhận địa chỉ IP của VPS / server dùng để đổi mã đăng nhập một lần này.</p>
    </div>
    <form method="post" action="/api/hvr-auth/confirm">
      <input type="hidden" name="csrf" value="${safeCsrf}">
      <div class="actions">
        <button type="submit" name="decision" value="approve" class="approve">Approve &amp; continue<br><span lang="vi">Đồng ý và tiếp tục</span></button>
        <button type="submit" name="decision" value="cancel" class="cancel">Cancel<br><span lang="vi">Hủy</span></button>
      </div>
    </form>
  </main>
</body>
</html>`;
}

/**
 * Verifies an HVR-auth Ed25519 assertion envelope strictly against the `HNMO-HVR-IDENTITY-V1\n` domain,
 * `schemaVersion: 1`, `purpose: 'hvr-google-signin-v1'`, issuer, audience (`callback`), `nonce`, and timestamps.
 * Note: this pure cryptographic check does not store consumed assertions; HVR MUST keep a `jti`/`nonce` replay
 * cache for the assertion lifetime (`exp` plus any accepted clock skew).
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

/** Deletes expired ephemeral HVR-auth OAuth relay states, consent records, and relay codes older than CLEANUP_AGE_MS. */
export async function cleanupHvrAuthEphemera(store: Store, now = new Date()): Promise<number> {
  const cutoff = now.getTime() - CLEANUP_AGE_MS;
  let removed = 0;
  for (const prefix of ['hvr-auth-state/', 'hvr-auth-consent/', 'hvr-auth-code/']) {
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
