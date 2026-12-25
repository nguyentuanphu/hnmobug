// The licence key: an Ed25519 key only for licences (the HNMO build key stays on the developer's computer). The hub makes
// it once, when the console asks; its private half is kept in the store encrypted (AES-256-GCM) with LICENCE_KEY_SECRET,
// a setting of the site, so the store alone can't sign. Its public half goes into HNMO (licence-pub.pem).
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as edSign, type KeyObject } from 'node:crypto';

const wrapKey = (): Buffer => {
  const s = process.env.LICENCE_KEY_SECRET || '';
  if (s.length < 32) throw new Error('LICENCE_KEY_SECRET is missing or shorter than 32 characters');
  return createHash('sha256').update(s).digest();
};

export interface StoredKey { publicPem: string; iv: string; tag: string; data: string; made: string }
export interface Ed25519SigningKey {
  privateKey: KeyObject;
  publicPem: string;
  spkiDerHex: string;
  keyId: string;
}

/** First 16 hex characters of the SHA-256 over a public key's SPKI DER encoding. */
export const keyIdOf = (publicPem: string): string =>
  createHash('sha256').update(createPublicKey(publicPem).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16);

export const normalizePemEnv = (raw: unknown): string =>
  typeof raw === 'string' ? raw.replace(/\\n/g, '\n').trim() : '';

/** Parses a PKCS#8 Ed25519 private key PEM (supporting escaped `\\n` in env vars); returns null on any mismatch/error. */
export function parseEd25519PrivatePem(raw: unknown): Ed25519SigningKey | null {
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

/** Extracts lowercase hex SPKI DER from an Ed25519 public or private PEM (null if missing or malformed). */
export function publicSpkiHex(raw: unknown, isPrivate = false): string | null {
  const pem = normalizePemEnv(raw);
  if (!pem) return null;
  try {
    const pub = isPrivate ? createPublicKey(createPrivateKey({ key: pem, format: 'pem' })) : createPublicKey(pem);
    return pub.export({ type: 'spki', format: 'der' }).toString('hex');
  } catch {
    return null;
  }
}

export function makeLicenceKey(now = new Date()): StoredKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', wrapKey(), iv);
  const data = Buffer.concat([cipher.update(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()), cipher.final()]);
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
    made: now.toISOString(),
  };
}

export function privatePem(key: StoredKey): string {
  const decipher = createDecipheriv('aes-256-gcm', wrapKey(), Buffer.from(key.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(key.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(key.data, 'base64')), decipher.final()]).toString();
}

export interface LicenceBody {
  licensee: string;
  maxPlayers: number;
  expires: string | null;
  machine: string | null;
  issued: string;
  id: string;
  /** Folders allowed at once on the computer (left out for one). */
  folders?: number;
  /** Counts the shop's changes to this licence (same id, newer revision = newer entitlement). */
  revision?: number;
  /** Paid or granted commercial feature packs unlocked on this licence (omitted when none). */
  features?: string[];
  /** Game seasons covered by this licence (omitted for older or unrestricted licences). */
  seasons?: Season[];
  /** Whether legacy (computer-name) machine IDs may still be used (false for newly issued post-cutover licences). */
  legacyAllowed?: boolean;
}

export const VALID_SEASONS = ['s6', 's9', 'arena', 'classic'] as const;
export type Season = (typeof VALID_SEASONS)[number];
const VALID_SEASON_SET = new Set<string>(VALID_SEASONS);

/** Normalizes, deduplicates, and filters supported season keys while preserving order. */
export function normalizeSeasons(value: unknown): Season[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<Season>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (VALID_SEASON_SET.has(clean)) seen.add(clean as Season);
  }
  return [...seen];
}

const FEATURE_ID_RE = /^[a-z0-9][a-z0-9:_-]{1,47}$/;

/** Normalizes, deduplicates, sorts, and caps feature/sub-feature identifiers (`[a-z0-9][a-z0-9:_-]{1,47}`). */
export function normalizeFeatureIds(value: unknown, max = 64): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (!FEATURE_ID_RE.test(clean)) continue;
    seen.add(clean);
    if (seen.size >= max) break;
  }
  return [...seen].sort();
}

export function mergeFeatureIds(...lists: Array<readonly string[] | undefined>): string[] {
  const combined: string[] = [];
  for (const list of lists) {
    if (list) combined.push(...list);
  }
  return normalizeFeatureIds(combined);
}

/** A licence file as HNMO reads it (server/src/Integrity/PlayerLicense.cs). */
/** Folders a licence may allow at once: a whole number 1 to 50; more than 50 counts as 50, anything else as 1. */
export function clampFolders(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return 1;
  return Math.min(value, 50);
}

export function signPayload(domain: string, payloadBytes: Buffer, privateKeyPem: string): string {
  const message = Buffer.concat([Buffer.from(domain, 'utf8'), payloadBytes]);
  return edSign(null, message, privateKeyPem).toString('base64');
}

export function signLicence(body: LicenceBody, privateKeyPem: string): string {
  const features = body.features !== undefined ? normalizeFeatureIds(body.features) : [];
  const { features: _drop, ...base } = body;
  const checked: LicenceBody = {
    ...base,
    ...(body.folders === undefined ? {} : { folders: clampFolders(body.folders) }),
    ...(features.length > 0 ? { features } : {}),
  };
  const payload = Buffer.from(JSON.stringify(checked));
  const signature = edSign(null, payload, privateKeyPem);
  return JSON.stringify({ payload: payload.toString('base64'), signature: signature.toString('base64') }, null, 2) + '\n';
}

/** Any short secret text kept in the store, encrypted the same way (AES-256-GCM with LICENCE_KEY_SECRET). */
export interface SealedText { iv: string; tag: string; data: string }

export function sealText(text: string): SealedText {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', wrapKey(), iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function openText(sealed: SealedText): string {
  const decipher = createDecipheriv('aes-256-gcm', wrapKey(), Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
}
