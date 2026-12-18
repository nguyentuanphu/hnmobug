// Console-managed Hub keys and secrets with strict per-purpose isolation ("one key, one purpose") and per-purpose
// HKDF-SHA256 AES-256-GCM wrapping derived from LICENCE_KEY_SECRET (info = "hnmo-hub-wrap-v1/<purpose>").
// Env overrides always win when configured; otherwise Blob keys stored under separate purpose paths are used.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { licenceKey, type Store } from './hub.mts';
import { keyIdOf, normalizePemEnv, parseEd25519PrivatePem, publicSpkiHex, type Ed25519SigningKey } from './keys.mts';
import { mutate, TransientError } from './ledger.mts';
import { buildKey } from './license.mts';

export const ED25519_MANAGED_PURPOSES = ['hvr', 'admin-auth', 'hub-link'] as const;
export type ManagedEd25519Purpose = (typeof ED25519_MANAGED_PURPOSES)[number];

export const ALL_MANAGED_PURPOSES = ['hvr', 'admin-auth', 'hub-link', 'hvr-publish'] as const;
export type ManagedKeyPurpose = (typeof ALL_MANAGED_PURPOSES)[number];

export const HVR_KEY_PURPOSE = 'hnmo-hvr-release';
export const ADMIN_AUTH_KEY_PURPOSE = 'admin';
export const HUB_LINK_KEY_PURPOSE = 'hnmo-host-link';

export const WRAP_INFO_PREFIX = 'hnmo-hub-wrap-v1/';
export const MANAGED_KEY_AUDIT_KEY = 'audit/hub-keys';
export const HVR_HISTORY_KEY = 'keys/hvr-history';
export const MAX_MANAGED_KEY_AUDIT = 50;
export const MAX_HVR_HISTORY = 50;

export const MANAGED_BLOB_PATHS: Record<ManagedKeyPurpose, string> = {
  'hvr': 'keys/hvr',
  'admin-auth': 'keys/admin-auth',
  'hub-link': 'keys/hub-link',
  'hvr-publish': 'keys/hvr-publish',
};

export const MANAGED_ENV_NAMES: Record<ManagedKeyPurpose, string> = {
  'hvr': 'HUB_HVR_SIGNING_PRIVATE_KEY_PEM',
  'admin-auth': 'HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM',
  'hub-link': 'HUB_LINK_SIGNING_PRIVATE_KEY_PEM',
  'hvr-publish': 'HVR_PUBLISH_KEY',
};

const PURPOSE_LABELS: Record<ManagedEd25519Purpose, string> = {
  'hvr': HVR_KEY_PURPOSE,
  'admin-auth': ADMIN_AUTH_KEY_PURPOSE,
  'hub-link': HUB_LINK_KEY_PURPOSE,
};

export interface SealedPurposeSecret {
  v: 1;
  purpose: ManagedKeyPurpose;
  iv: string;
  tag: string;
  data: string;
}

export interface StoredManagedEd25519Key extends SealedPurposeSecret {
  purpose: ManagedEd25519Purpose;
  keyId: string;
  publicPem: string;
  made: string;
}

export interface StoredHvrPublishKey extends SealedPurposeSecret {
  purpose: 'hvr-publish';
  fingerprint: string;
  made: string;
}

export interface HvrRetiredKeyEntry {
  keyId: string;
  publicPem: string;
  made: string;
  retiredAt: string;
}

export interface ResolvedEd25519Key extends Ed25519SigningKey {
  source: 'env' | 'blob';
  made: string | null;
}

export interface PublicPurposeKey {
  publicPem: string;
  keyId: string;
  purpose: string;
  algorithm: 'Ed25519';
}

export interface ManagedKeyPublicInfo {
  purpose: ManagedEd25519Purpose;
  configured: boolean;
  source: 'env' | 'blob' | null;
  keyId: string | null;
  publicPem: string | null;
  made: string | null;
  envVar: string;
  envOverridden: boolean;
  blobConfigured: boolean;
  blobKeyId: string | null;
  blobMade: string | null;
  retiredCount?: number;
}

export interface HvrPublishKeyStatus {
  purpose: 'hvr-publish';
  configured: boolean;
  source: 'env' | 'blob' | null;
  fingerprint: string | null;
  made: string | null;
  envVar: 'HVR_PUBLISH_KEY';
  envOverridden: boolean;
  blobConfigured: boolean;
  blobFingerprint: string | null;
  blobMade: string | null;
}

export type ManagedKeyStatus = ManagedKeyPublicInfo | HvrPublishKeyStatus;

export interface ManagedKeysStatusMap {
  hvr: ManagedKeyPublicInfo;
  'admin-auth': ManagedKeyPublicInfo;
  'hub-link': ManagedKeyPublicInfo;
  'hvr-publish': HvrPublishKeyStatus;
}

export interface ManagedKeyAuditEntry {
  timestamp: string;
  deviceId: string;
  purpose: ManagedKeyPurpose;
  action: 'create' | 'rotate';
  keyId?: string;
  fingerprint?: string;
}

export class ManagedKeyError extends Error {
  readonly code: 'exists' | 'not-created' | 'config' | 'invalid-purpose';
  readonly status: number;

  constructor(code: 'exists' | 'not-created' | 'config' | 'invalid-purpose', status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const isManagedPurpose = (value: unknown): value is ManagedKeyPurpose =>
  typeof value === 'string' && (ALL_MANAGED_PURPOSES as readonly string[]).includes(value);

export const secretFingerprint = (secret: string): string =>
  createHash('sha256').update(secret, 'utf8').digest('hex').slice(0, 16);

const safeSecretEqual = (a: string, b: string): boolean => {
  if (!a || !b) return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

/**
 * Derives a dedicated 32-byte AES-256-GCM wrapping key via HKDF-SHA256 from LICENCE_KEY_SECRET
 * bound strictly to `info = "hnmo-hub-wrap-v1/<purpose>"` so wrapping keys never cross purposes.
 */
export function purposeWrapKey(purpose: ManagedKeyPurpose, env: NodeJS.ProcessEnv = process.env): Buffer {
  const root = env.LICENCE_KEY_SECRET || '';
  if (root.trim().length < 32) {
    throw new ManagedKeyError('config', 503, 'LICENCE_KEY_SECRET is missing or shorter than 32 characters');
  }
  const info = Buffer.from(`${WRAP_INFO_PREFIX}${purpose}`, 'utf8');
  return Buffer.from(hkdfSync('sha256', Buffer.from(root, 'utf8'), Buffer.alloc(0), info, 32));
}

export function wrapPurposeSecret(
  purpose: ManagedKeyPurpose,
  plaintext: string,
  env: NodeJS.ProcessEnv = process.env,
): SealedPurposeSecret {
  const wrap = purposeWrapKey(purpose, env);
  const iv = randomBytes(12);
  try {
    const cipher = createCipheriv('aes-256-gcm', wrap, iv);
    cipher.setAAD(Buffer.from(`${WRAP_INFO_PREFIX}${purpose}`, 'utf8'));
    const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return {
      v: 1,
      purpose,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    };
  } finally {
    wrap.fill(0);
  }
}

export function unwrapPurposeSecret(
  expectedPurpose: ManagedKeyPurpose,
  sealed: SealedPurposeSecret,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (
    !sealed ||
    sealed.v !== 1 ||
    sealed.purpose !== expectedPurpose ||
    typeof sealed.iv !== 'string' ||
    typeof sealed.tag !== 'string' ||
    typeof sealed.data !== 'string'
  ) {
    throw new Error('Malformed sealed secret');
  }
  const wrap = purposeWrapKey(expectedPurpose, env);
  try {
    const decipher = createDecipheriv('aes-256-gcm', wrap, Buffer.from(sealed.iv, 'base64'));
    decipher.setAAD(Buffer.from(`${WRAP_INFO_PREFIX}${expectedPurpose}`, 'utf8'));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
  } finally {
    wrap.fill(0);
  }
}

export function parseHvrPublicKeyMapEntries(raw: unknown): Array<{ expectedKeyId?: string; pem: string }> {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return [];
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text) as unknown;
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
      const entries: Array<{ expectedKeyId?: string; pem: string }> = [];
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (/^[0-9a-f]{16}$/i.test(k) && typeof v === 'string') {
          entries.push({ expectedKeyId: k.toLowerCase(), pem: v });
        }
      }
      return entries;
    } catch {
      return [];
    }
  }
  if (text.startsWith('[')) {
    try {
      const arr = JSON.parse(text) as unknown;
      if (!Array.isArray(arr)) return [];
      return arr.filter((v): v is string => typeof v === 'string').map((pem) => ({ pem }));
    } catch {
      return [];
    }
  }
  const pemText = normalizePemEnv(text);
  const blocks = pemText.match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/g);
  return blocks ? blocks.map((pem) => ({ pem })) : [];
}

function normalizeRetiredHvrEntries(raw: unknown): HvrRetiredKeyEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: HvrRetiredKeyEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.publicPem !== 'string') continue;
    const cleanPem = normalizePemEnv(r.publicPem);
    try {
      const pub = createPublicKey(cleanPem);
      if (pub.asymmetricKeyType !== 'ed25519') continue;
      const canonicalPem = pub.export({ type: 'spki', format: 'pem' }).toString();
      const kid = keyIdOf(canonicalPem).toLowerCase();
      if (typeof r.keyId === 'string' && /^[0-9a-f]{16}$/i.test(r.keyId) && r.keyId.toLowerCase() !== kid) continue;
      if (seen.has(kid)) continue;
      seen.add(kid);
      out.push({
        keyId: kid,
        publicPem: canonicalPem,
        made: typeof r.made === 'string' ? r.made : '',
        retiredAt: typeof r.retiredAt === 'string' ? r.retiredAt : '',
      });
    } catch {
      // Ignore malformed entry.
    }
  }
  return out;
}

async function readStoredEd25519Record(store: Store, purpose: ManagedEd25519Purpose): Promise<StoredManagedEd25519Key | null> {
  try {
    const raw = await store.get(MANAGED_BLOB_PATHS[purpose], { type: 'json' });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    if (
      typeof rec.publicPem !== 'string' ||
      typeof rec.iv !== 'string' ||
      typeof rec.tag !== 'string' ||
      typeof rec.data !== 'string'
    ) {
      return null;
    }
    return raw as StoredManagedEd25519Key;
  } catch {
    return null;
  }
}

async function readStoredHvrPublishRecord(store: Store): Promise<StoredHvrPublishKey | null> {
  try {
    const raw = await store.get(MANAGED_BLOB_PATHS['hvr-publish'], { type: 'json' });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    if (rec.v !== 1 || rec.purpose !== 'hvr-publish' || typeof rec.iv !== 'string' || typeof rec.tag !== 'string' || typeof rec.data !== 'string') {
      return null;
    }
    return raw as StoredHvrPublishKey;
  } catch {
    return null;
  }
}

/**
 * Collects SPKI DER hex fingerprints of every key that MUST remain isolated from `targetPurpose`:
 * - `keys/licence`
 * - `keys/release`
 * - `hnmo-pub.pem` (`buildKey()`, `HNMO_PUBLIC_KEY` / `HNMO_UPDATE_PUBLIC_KEY`)
 * - `HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM`
 * - All other managed Ed25519 purposes (both env overrides and Blob records)
 * - Retired HVR public keys (when `targetPurpose !== 'hvr'`)
 */
export async function forbiddenSpkiForPurpose(
  store: Store,
  targetPurpose: ManagedEd25519Purpose,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Set<string>> {
  const forbidden = new Set<string>();
  const add = (spki: string | null) => {
    if (spki) forbidden.add(spki);
  };

  add(publicSpkiHex(env.HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM, true));
  try {
    add(publicSpkiHex(buildKey(), false));
  } catch {
    // Ignore absent build key file in minimal unit test environments.
  }

  for (const other of ED25519_MANAGED_PURPOSES) {
    if (other === targetPurpose) continue;
    add(publicSpkiHex(env[MANAGED_ENV_NAMES[other]], true));
  }
  if (targetPurpose !== 'hvr') {
    for (const entry of parseHvrPublicKeyMapEntries(env.HUB_HVR_SIGNING_KEY_MAP)) {
      add(publicSpkiHex(entry.pem, false));
    }
  }

  const otherBlobPurposes = ED25519_MANAGED_PURPOSES.filter((p) => p !== targetPurpose);
  const [lic, rel, hvrHistoryRaw, ...otherBlobs] = await Promise.all([
    licenceKey(store).catch(() => null),
    (store.get('keys/release', { type: 'json' }) as Promise<{ publicPem?: string } | null>).catch(() => null),
    targetPurpose !== 'hvr'
      ? (store.get(HVR_HISTORY_KEY, { type: 'json' }).catch(() => null))
      : Promise.resolve(null),
    ...otherBlobPurposes.map((p) => readStoredEd25519Record(store, p)),
  ]);

  if (lic?.publicPem) add(publicSpkiHex(lic.publicPem, false));
  if (rel?.publicPem) add(publicSpkiHex(rel.publicPem, false));
  for (const blobRec of otherBlobs) {
    if (blobRec?.publicPem) add(publicSpkiHex(blobRec.publicPem, false));
  }
  if (targetPurpose !== 'hvr') {
    for (const retired of normalizeRetiredHvrEntries(hvrHistoryRaw)) {
      add(publicSpkiHex(retired.publicPem, false));
    }
  }

  return forbidden;
}

function validateEnvEd25519Key(
  purpose: ManagedEd25519Purpose,
  forbidden: Set<string>,
  env: NodeJS.ProcessEnv,
): ResolvedEd25519Key | null {
  const key = parseEd25519PrivatePem(env[MANAGED_ENV_NAMES[purpose]]);
  if (!key) return null;
  if (purpose === 'hvr') {
    const optionalPubPem = normalizePemEnv(env.HUB_HVR_SIGNING_PUBLIC_KEY_PEM);
    if (optionalPubPem && publicSpkiHex(optionalPubPem, false) !== key.spkiDerHex) return null;
  }
  return forbidden.has(key.spkiDerHex) ? null : { ...key, source: 'env', made: null };
}

function unwrapStoredEd25519Key(
  purpose: ManagedEd25519Purpose,
  stored: StoredManagedEd25519Key,
  forbidden: Set<string>,
  env: NodeJS.ProcessEnv,
): ResolvedEd25519Key | null {
  try {
    const pem = unwrapPurposeSecret(purpose, stored, env);
    const key = parseEd25519PrivatePem(pem);
    if (!key) return null;
    if (publicSpkiHex(stored.publicPem, false) !== key.spkiDerHex) return null;
    if (stored.keyId && stored.keyId.toLowerCase() !== key.keyId.toLowerCase()) return null;
    if (forbidden.has(key.spkiDerHex)) return null;
    return { ...key, source: 'blob', made: stored.made || null };
  } catch {
    return null;
  }
}

/**
 * Resolves the active Ed25519 key for `purpose`:
 * 1. If the env PEM override is non-empty, env strictly wins (and fails closed if invalid/colliding).
 * 2. Otherwise falls back to the HKDF-wrapped Blob key under `keys/<purpose>`, validating uniqueness.
 */
export async function resolveManagedEd25519Key(
  store: Store,
  purpose: ManagedEd25519Purpose,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedEd25519Key | null> {
  const envRaw = (env[MANAGED_ENV_NAMES[purpose]] || '').trim();
  const forbidden = await forbiddenSpkiForPurpose(store, purpose, env);
  if (envRaw) {
    return validateEnvEd25519Key(purpose, forbidden, env);
  }
  const stored = await readStoredEd25519Record(store, purpose);
  if (!stored) return null;
  return unwrapStoredEd25519Key(purpose, stored, forbidden, env);
}

export const resolveHvrKey = (store: Store, env: NodeJS.ProcessEnv = process.env) =>
  resolveManagedEd25519Key(store, 'hvr', env);

export const resolveAdminAuthKey = (store: Store, env: NodeJS.ProcessEnv = process.env) =>
  resolveManagedEd25519Key(store, 'admin-auth', env);

export const resolveHubLinkKey = (store: Store, env: NodeJS.ProcessEnv = process.env) =>
  resolveManagedEd25519Key(store, 'hub-link', env);

export const publicManagedKey = (purpose: ManagedEd25519Purpose, key: Ed25519SigningKey): PublicPurposeKey => ({
  publicPem: key.publicPem,
  keyId: key.keyId,
  purpose: PURPOSE_LABELS[purpose],
  algorithm: 'Ed25519',
});

export const publicHubLinkKey = (key: Ed25519SigningKey): PublicPurposeKey =>
  publicManagedKey('hub-link', key);

/** Lists retired HVR public keys archived in Blobs during Console rotations (never includes private keys). */
export async function resolveRetiredHvrPublicKeys(
  store: Store,
  forbidden: Set<string>,
): Promise<HvrRetiredKeyEntry[]> {
  try {
    const raw = await store.get(HVR_HISTORY_KEY, { type: 'json' });
    return normalizeRetiredHvrEntries(raw).filter((entry) => {
      const spki = publicSpkiHex(entry.publicPem, false);
      return spki !== null && !forbidden.has(spki);
    });
  } catch {
    return [];
  }
}

const isPublishSecretForbidden = (secret: string, env: NodeJS.ProcessEnv): boolean => {
  const candidates = [env.RELEASE_PUBLISH_KEY, env.HUB_KEY, env.LICENCE_KEY_SECRET];
  return candidates.some((other) => {
    const trimmed = (other || '').trim();
    return Boolean(trimmed) && safeSecretEqual(secret, trimmed);
  });
};

/**
 * Resolves `HVR_PUBLISH_KEY`: env override wins when set; otherwise unwraps `keys/hvr-publish` from Blobs.
 * Fails closed if missing, shorter than 32 chars, or identical to RELEASE_PUBLISH_KEY / HUB_KEY / LICENCE_KEY_SECRET.
 */
export async function resolveHvrPublishKey(
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ secret: string; source: 'env' | 'blob'; fingerprint: string; made: string | null } | null> {
  const envSecret = (env.HVR_PUBLISH_KEY || '').trim();
  if (envSecret) {
    if (envSecret.length < 32 || isPublishSecretForbidden(envSecret, env)) return null;
    return { secret: envSecret, source: 'env', fingerprint: secretFingerprint(envSecret), made: null };
  }
  const stored = await readStoredHvrPublishRecord(store);
  if (!stored) return null;
  try {
    const secret = unwrapPurposeSecret('hvr-publish', stored, env).trim();
    if (secret.length < 32 || isPublishSecretForbidden(secret, env)) return null;
    const fp = secretFingerprint(secret);
    if (stored.fingerprint && stored.fingerprint !== fp) return null;
    return { secret, source: 'blob', fingerprint: fp, made: stored.made || null };
  } catch {
    return null;
  }
}

function generateFreshDistinctEd25519Key(
  purpose: ManagedEd25519Purpose,
  forbidden: Set<string>,
  previousSpki?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): StoredManagedEd25519Key {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spkiHex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
    if (forbidden.has(spkiHex) || (previousSpki && previousSpki === spkiHex)) continue;
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const sealed = wrapPurposeSecret(purpose, privatePem, env);
    return {
      ...sealed,
      purpose,
      keyId: keyIdOf(publicPem),
      publicPem,
      made: new Date().toISOString(),
    };
  }
  throw new ManagedKeyError('config', 503, 'Could not generate distinct Ed25519 key');
}

export async function listManagedKeyAuditSafe(store: Store, limit = 20): Promise<ManagedKeyAuditEntry[]> {
  try {
    const raw = await store.get(MANAGED_KEY_AUDIT_KEY, { type: 'json' });
    if (!Array.isArray(raw)) return [];
    const out: ManagedKeyAuditEntry[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const r = item as Record<string, unknown>;
      if (
        typeof r.timestamp !== 'string' ||
        typeof r.deviceId !== 'string' ||
        !isManagedPurpose(r.purpose) ||
        (r.action !== 'create' && r.action !== 'rotate')
      ) {
        continue;
      }
      out.push({
        timestamp: r.timestamp,
        deviceId: r.deviceId,
        purpose: r.purpose,
        action: r.action,
        ...(typeof r.keyId === 'string' ? { keyId: r.keyId } : {}),
        ...(typeof r.fingerprint === 'string' ? { fingerprint: r.fingerprint } : {}),
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function appendManagedKeyAudit(store: Store, entry: ManagedKeyAuditEntry): Promise<ManagedKeyAuditEntry[]> {
  return mutate<ManagedKeyAuditEntry[], ManagedKeyAuditEntry[]>(
    store,
    MANAGED_KEY_AUDIT_KEY,
    async (stored) => {
      const existing = Array.isArray(stored) ? stored : [];
      const next = [entry, ...existing].slice(0, MAX_MANAGED_KEY_AUDIT);
      return { next, result: next };
    },
  );
}

async function archiveRetiredHvrPublicKey(
  store: Store,
  oldKey: StoredManagedEd25519Key,
  retiredAt: string,
): Promise<void> {
  const cleanPem = normalizePemEnv(oldKey.publicPem);
  if (!cleanPem) return;
  let canonicalPem = cleanPem;
  let kid = oldKey.keyId?.toLowerCase() || '';
  try {
    const pub = createPublicKey(cleanPem);
    if (pub.asymmetricKeyType !== 'ed25519') return;
    canonicalPem = pub.export({ type: 'spki', format: 'pem' }).toString();
    kid = keyIdOf(canonicalPem).toLowerCase();
  } catch {
    return;
  }
  await mutate<HvrRetiredKeyEntry[], HvrRetiredKeyEntry[]>(
    store,
    HVR_HISTORY_KEY,
    async (stored) => {
      const existing = normalizeRetiredHvrEntries(stored).filter((e) => e.keyId !== kid);
      const next = [{ keyId: kid, publicPem: canonicalPem, made: oldKey.made || retiredAt, retiredAt }, ...existing].slice(
        0,
        MAX_HVR_HISTORY,
      );
      return { next, result: next };
    },
  );
}

export async function createOrRotateEd25519Key(
  store: Store,
  purpose: ManagedEd25519Purpose,
  action: 'create' | 'rotate',
  deviceId: string,
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<{ key: ManagedKeyPublicInfo; entry: ManagedKeyAuditEntry; audit: ManagedKeyAuditEntry[] }> {
  // Fail fast if LICENCE_KEY_SECRET is unusable before mutating history or Blobs.
  purposeWrapKey(purpose, env).fill(0);

  const blobKey = MANAGED_BLOB_PATHS[purpose];
  const existing = await readStoredEd25519Record(store, purpose);
  if (action === 'create' && existing) {
    throw new ManagedKeyError('exists', 409, `Key already exists for ${purpose}`);
  }
  if (action === 'rotate' && !existing) {
    throw new ManagedKeyError('not-created', 409, `No key created yet for ${purpose}`);
  }

  const forbidden = await forbiddenSpkiForPurpose(store, purpose, env);
  if (purpose === 'hvr') {
    for (const retired of await resolveRetiredHvrPublicKeys(store, forbidden)) {
      const spki = publicSpkiHex(retired.publicPem, false);
      if (spki) forbidden.add(spki);
    }
  }

  let outcome: { stored: StoredManagedEd25519Key; retired?: StoredManagedEd25519Key | null } | { err: 'exists' | 'not-created' };
  try {
    outcome = await mutate<StoredManagedEd25519Key | null, { stored: StoredManagedEd25519Key; retired?: StoredManagedEd25519Key | null } | { err: 'exists' | 'not-created' }>(
      store,
      blobKey,
      async (current) => {
        const cur = current && typeof current === 'object' && 'publicPem' in current ? (current as StoredManagedEd25519Key) : null;
        if (action === 'create' && cur) return { keep: { err: 'exists' } };
        if (action === 'rotate' && !cur) return { keep: { err: 'not-created' } };
        const prevSpki = cur?.publicPem ? publicSpkiHex(cur.publicPem, false) : null;
        const next = generateFreshDistinctEd25519Key(purpose, forbidden, prevSpki, env);
        next.made = now.toISOString();
        return { next, result: { stored: next, retired: cur } };
      },
    );
  } catch (err) {
    if (err instanceof TransientError) throw new ManagedKeyError('config', 503, 'Key record changed concurrently');
    throw err;
  }

  if ('err' in outcome) {
    if (outcome.err === 'exists') throw new ManagedKeyError('exists', 409, `Key already exists for ${purpose}`);
    throw new ManagedKeyError('not-created', 409, `No key created yet for ${purpose}`);
  }

  const { stored, retired } = outcome;
  if (purpose === 'hvr' && action === 'rotate' && retired) {
    await archiveRetiredHvrPublicKey(store, retired, now.toISOString());
  }

  const entry: ManagedKeyAuditEntry = {
    timestamp: stored.made,
    deviceId: deviceId || 'unknown',
    purpose,
    action,
    keyId: stored.keyId,
  };
  const audit = await appendManagedKeyAudit(store, entry);
  const all = await listManagedKeysStatus(store, env);
  return { key: all[purpose], entry, audit };
}

export async function createOrRotateHvrPublishKey(
  store: Store,
  action: 'create' | 'rotate',
  deviceId: string,
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<{
  status: HvrPublishKeyStatus;
  secret: string;
  fingerprint: string;
  made: string;
  entry: ManagedKeyAuditEntry;
  audit: ManagedKeyAuditEntry[];
}> {
  purposeWrapKey('hvr-publish', env).fill(0);

  let generatedSecret = '';
  let generatedFingerprint = '';
  for (let i = 0; i < 5; i++) {
    const candidate = randomBytes(32).toString('hex');
    if (!isPublishSecretForbidden(candidate, env)) {
      generatedSecret = candidate;
      generatedFingerprint = secretFingerprint(candidate);
      break;
    }
  }
  if (!generatedSecret) {
    throw new ManagedKeyError('config', 503, 'Could not generate HVR publish key');
  }

  const made = now.toISOString();
  const sealed = wrapPurposeSecret('hvr-publish', generatedSecret, env);
  const record: StoredHvrPublishKey = {
    ...sealed,
    purpose: 'hvr-publish',
    fingerprint: generatedFingerprint,
    made,
  };

  let outcome: StoredHvrPublishKey | { err: 'exists' | 'not-created' };
  try {
    outcome = await mutate<StoredHvrPublishKey | null, StoredHvrPublishKey | { err: 'exists' | 'not-created' }>(
      store,
      MANAGED_BLOB_PATHS['hvr-publish'],
      async (current) => {
        const cur = current && typeof current === 'object' && 'data' in current ? (current as StoredHvrPublishKey) : null;
        if (action === 'create' && cur) return { keep: { err: 'exists' } };
        if (action === 'rotate' && !cur) return { keep: { err: 'not-created' } };
        return { next: record, result: record };
      },
    );
  } catch (err) {
    if (err instanceof TransientError) throw new ManagedKeyError('config', 503, 'Key record changed concurrently');
    throw err;
  }

  if ('err' in outcome) {
    if (outcome.err === 'exists') throw new ManagedKeyError('exists', 409, 'HVR_PUBLISH_KEY already exists');
    throw new ManagedKeyError('not-created', 409, 'HVR_PUBLISH_KEY has not been created yet');
  }

  const entry: ManagedKeyAuditEntry = {
    timestamp: made,
    deviceId: deviceId || 'unknown',
    purpose: 'hvr-publish',
    action,
    fingerprint: generatedFingerprint,
  };
  const audit = await appendManagedKeyAudit(store, entry);
  const all = await listManagedKeysStatus(store, env);
  return {
    status: all['hvr-publish'],
    secret: generatedSecret,
    fingerprint: generatedFingerprint,
    made,
    entry,
    audit,
  };
}

export async function listManagedKeysStatus(
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ManagedKeysStatusMap> {
  const [hvrActive, adminActive, hubLinkActive, hvrBlob, adminBlob, hubLinkBlob, hvrPubActive, hvrPubBlob, hvrHistRaw] =
    await Promise.all([
      resolveHvrKey(store, env),
      resolveAdminAuthKey(store, env),
      resolveHubLinkKey(store, env),
      readStoredEd25519Record(store, 'hvr'),
      readStoredEd25519Record(store, 'admin-auth'),
      readStoredEd25519Record(store, 'hub-link'),
      resolveHvrPublishKey(store, env),
      readStoredHvrPublishRecord(store),
      store.get(HVR_HISTORY_KEY, { type: 'json' }).catch(() => null),
    ]);

  const edStatus = (
    purpose: ManagedEd25519Purpose,
    active: ResolvedEd25519Key | null,
    blob: StoredManagedEd25519Key | null,
    extra?: { retiredCount: number },
  ): ManagedKeyPublicInfo => {
    const envVar = MANAGED_ENV_NAMES[purpose];
    const envOverridden = Boolean((env[envVar] || '').trim());
    return {
      purpose,
      configured: active !== null,
      source: active?.source ?? null,
      keyId: active?.keyId ?? null,
      publicPem: active?.publicPem ?? null,
      made: active?.made ?? null,
      envVar,
      envOverridden,
      blobConfigured: blob !== null,
      blobKeyId: blob?.keyId ?? null,
      blobMade: blob?.made ?? null,
      ...(extra ?? {}),
    };
  };

  const retiredCount = normalizeRetiredHvrEntries(hvrHistRaw).length;
  const pubEnvSet = Boolean((env.HVR_PUBLISH_KEY || '').trim());

  return {
    'hvr': edStatus('hvr', hvrActive, hvrBlob, { retiredCount }),
    'admin-auth': edStatus('admin-auth', adminActive, adminBlob),
    'hub-link': edStatus('hub-link', hubLinkActive, hubLinkBlob),
    'hvr-publish': {
      purpose: 'hvr-publish',
      configured: hvrPubActive !== null,
      source: hvrPubActive?.source ?? null,
      fingerprint: hvrPubActive?.fingerprint ?? null,
      made: hvrPubActive?.made ?? null,
      envVar: 'HVR_PUBLISH_KEY',
      envOverridden: pubEnvSet,
      blobConfigured: hvrPubBlob !== null,
      blobFingerprint: hvrPubBlob?.fingerprint ?? null,
      blobMade: hvrPubBlob?.made ?? null,
    },
  };
}
