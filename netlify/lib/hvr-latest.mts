// HVR (HNMO VPS Remote) release state, dedicated HVR Ed25519 key resolution, and Cloudflare R2 verification.
// Kept isolated under config/hvr-latest, HUB_HVR_SIGNING_PRIVATE_KEY_PEM, and <HVR_UPDATES_URL>/hvr/releases/<tag>/
// (bucket `hnmo-hvr`) so HNMO game keys and updates stay completely untouched.
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { purge } from './cdn.mts';
import { licenceKey, type Store } from './hub.mts';
import { keyIdOf, normalizePemEnv, parseEd25519PrivatePem, publicSpkiHex, type Ed25519SigningKey } from './keys.mts';
import { compareTags, MAX_ATTEMPTS, TAG } from './latest-state.mts';
import { buildKey } from './license.mts';
import { SHA256, MAX_MANIFEST_BYTES, readBounded } from './release-files.mts';
import { hvrStorage } from './updates.mts';

export const HVR_LATEST_KEY = 'config/hvr-latest';
export const HVR_SIGN_DOMAIN = 'HNMO-HVR-MANIFEST-V1\n';
export const HVR_ARTIFACT = 'hnmo-vps-remote';
export const HVR_KEY_PURPOSE = 'hnmo-hvr-release';

export type HvrSigningKey = Ed25519SigningKey;

export interface PublicHvrReleaseKey {
  publicPem: string;
  keyId: string;
  purpose: typeof HVR_KEY_PURPOSE;
  algorithm: 'Ed25519';
}

export const publicHvrReleaseKey = (key: HvrSigningKey): PublicHvrReleaseKey => ({
  publicPem: key.publicPem,
  keyId: key.keyId,
  purpose: HVR_KEY_PURPOSE,
  algorithm: 'Ed25519',
});

async function forbiddenHvrSpkiSet(store: Store, env: NodeJS.ProcessEnv): Promise<Set<string>> {
  const forbidden = new Set<string>();
  const add = (spki: string | null) => {
    if (spki) forbidden.add(spki);
  };
  add(publicSpkiHex(env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM, true));
  add(publicSpkiHex(env.HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM, true));
  try {
    add(publicSpkiHex(buildKey(), false));
  } catch {
    // Ignore buildKey load error only if absent; env key remains valid when distinct.
  }
  const [lic, rel] = await Promise.all([
    licenceKey(store),
    store.get('keys/release', { type: 'json' }) as Promise<{ publicPem?: string } | null>,
  ]);
  if (lic?.publicPem) add(publicSpkiHex(lic.publicPem, false));
  if (rel?.publicPem) add(publicSpkiHex(rel.publicPem, false));
  return forbidden;
}

function resolveActiveHvrKeySync(forbidden: Set<string>, env: NodeJS.ProcessEnv): HvrSigningKey | null {
  const key = parseEd25519PrivatePem(env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM);
  if (!key) return null;

  const optionalPubPem = normalizePemEnv(env.HUB_HVR_SIGNING_PUBLIC_KEY_PEM);
  if (optionalPubPem && publicSpkiHex(optionalPubPem, false) !== key.spkiDerHex) return null;

  return forbidden.has(key.spkiDerHex) ? null : key;
}

/**
 * Loads the dedicated HVR Ed25519 signing key (`HUB_HVR_SIGNING_PRIVATE_KEY_PEM`, optional matching
 * `HUB_HVR_SIGNING_PUBLIC_KEY_PEM`) and fails closed if missing/invalid or reusing any HNMO/admin key.
 */
export async function resolveHvrSigningKey(
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
): Promise<HvrSigningKey | null> {
  return resolveActiveHvrKeySync(await forbiddenHvrSpkiSet(store, env), env);
}

function parseHvrPublicKeyMapEntries(raw: unknown): Array<{ expectedKeyId?: string; pem: string }> {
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

/**
 * Resolves all trusted HVR Ed25519 verification keys keyed by lowercase 16-hex `keyId`:
 * includes the active key (`HUB_HVR_SIGNING_PRIVATE_KEY_PEM`) plus any rotated/previous HVR public
 * keys configured in `HUB_HVR_SIGNING_KEY_MAP` (JSON map `{ "<keyId>": "<SPKI PEM>" }`, JSON array
 * of SPKI PEMs, or concatenated PEM blocks). Every key is validated as Ed25519 and isolated from all
 * HNMO/admin/licence/package/build keys.
 */
export async function resolveHvrVerificationKeys(
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
  preloaded?: { active?: HvrSigningKey | null; forbidden?: Set<string> },
): Promise<Map<string, PublicHvrReleaseKey>> {
  const keys = new Map<string, PublicHvrReleaseKey>();
  const forbidden = preloaded?.forbidden ?? await forbiddenHvrSpkiSet(store, env);
  const active = preloaded && 'active' in preloaded ? preloaded.active : await resolveHvrSigningKey(store, env);
  if (active && !forbidden.has(active.spkiDerHex)) {
    keys.set(active.keyId.toLowerCase(), publicHvrReleaseKey(active));
  }

  for (const entry of parseHvrPublicKeyMapEntries(env.HUB_HVR_SIGNING_KEY_MAP)) {
    const cleanPem = normalizePemEnv(entry.pem);
    if (!cleanPem) continue;
    try {
      const pub = createPublicKey(cleanPem);
      if (pub.asymmetricKeyType !== 'ed25519') continue;
      const canonicalPem = pub.export({ type: 'spki', format: 'pem' }).toString();
      const spkiHex = pub.export({ type: 'spki', format: 'der' }).toString('hex');
      if (forbidden.has(spkiHex)) continue;
      const keyId = keyIdOf(canonicalPem).toLowerCase();
      if (entry.expectedKeyId && entry.expectedKeyId !== keyId) continue;
      if (!keys.has(keyId)) {
        keys.set(keyId, {
          publicPem: canonicalPem,
          keyId,
          purpose: HVR_KEY_PURPOSE,
          algorithm: 'Ed25519',
        });
      }
    } catch {
      // Ignore malformed entry without exposing errors or trusting invalid keys.
    }
  }
  return keys;
}

/**
 * Resolves the trusted HVR public key matching a stored `keyId` (or the active signing key when `keyId` is unset).
 */
export async function resolveHvrKeyForId(
  store: Store,
  keyId?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ active: HvrSigningKey | null; matched: PublicHvrReleaseKey | null }> {
  const forbidden = await forbiddenHvrSpkiSet(store, env);
  const active = resolveActiveHvrKeySync(forbidden, env);

  if (!keyId) {
    return { active, matched: active ? publicHvrReleaseKey(active) : null };
  }
  const keys = await resolveHvrVerificationKeys(store, env, { active, forbidden });
  return { active, matched: keys.get(keyId.trim().toLowerCase()) ?? null };
}

export const HVR_ASSETS = {
  windowsExe: 'HVR.exe',
  windowsZip: 'HVR-Windows-x64.zip',
  linuxTar: 'HVR-linux-control-plane.tar.gz',
} as const;

export type HvrAssetKind = keyof typeof HVR_ASSETS;

export interface HvrAssetEntry {
  file: string;
  sha256: string;
  size: number;
}

export interface HvrManifestDoc {
  schemaVersion: 1;
  artifactType: typeof HVR_ARTIFACT;
  channel: 'official';
  version: string;
  releaseDate: string;
  commit: string;
  keyId: string;
  lockfileSha256?: string;
  notes?: { en?: string; vi?: string };
  assets: {
    windowsExe: HvrAssetEntry;
    windowsZip: HvrAssetEntry;
    linuxTar: HvrAssetEntry;
  };
}

export interface HvrLatestRelease {
  tag: string;
  notes: string;
  notesVi?: string;
  published: string;
  commit?: string;
  keyId?: string;
  highWaterTag?: string;
  revision?: number;
  frozen?: boolean;
  manifestSha256?: string;
  assets?: HvrManifestDoc['assets'];
}

const SAFE_ASSET_FILE = /^[A-Za-z0-9._-]{1,80}$/;
const HVR_MANIFEST_KEYS = new Set([
  'schemaVersion',
  'artifactType',
  'channel',
  'version',
  'releaseDate',
  'commit',
  'keyId',
  'lockfileSha256',
  'notes',
  'assets',
]);
const HIGHER = (a: string, b: string): string => (!a ? b : !b ? a : compareTags(a, b) >= 0 ? a : b);

function cleanAssetEntry(raw: unknown, expectedFile: string): HvrAssetEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.file !== expectedFile || !SAFE_ASSET_FILE.test(r.file)) return null;
  if (typeof r.sha256 !== 'string' || !SHA256.test(r.sha256)) return null;
  if (!Number.isSafeInteger(r.size) || (r.size as number) <= 0) return null;
  return { file: r.file, sha256: r.sha256.toLowerCase(), size: r.size as number };
}

/** Validates an unsigned HVR manifest JSON object (used both during remote signing and publish verification). */
export function hvrManifestProblem(doc: Record<string, unknown>, expectedTag?: string): string | null {
  if (Object.keys(doc).some((k) => !HVR_MANIFEST_KEYS.has(k))) return 'unexpected-field';
  if (doc.schemaVersion !== 1 || doc.artifactType !== HVR_ARTIFACT) return 'not-hvr-manifest';
  if (doc.channel !== 'official') return 'not-official';
  if (typeof doc.version !== 'string' || !TAG.test(doc.version)) return 'invalid-version';
  if (expectedTag !== undefined && doc.version !== expectedTag) return 'version-mismatch';
  if (
    typeof doc.releaseDate !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(doc.releaseDate) ||
    Number.isNaN(Date.parse(`${doc.releaseDate}T00:00:00Z`)) ||
    new Date(`${doc.releaseDate}T00:00:00Z`).toISOString().slice(0, 10) !== doc.releaseDate
  ) {
    return 'bad-release-date';
  }
  if (typeof doc.commit !== 'string' || !doc.commit.trim() || doc.commit.length > 80) return 'bad-commit';
  if (typeof doc.keyId !== 'string' || !/^[0-9a-f]{16}$/i.test(doc.keyId)) return 'bad-key-id';
  if (doc.lockfileSha256 !== undefined && (typeof doc.lockfileSha256 !== 'string' || !SHA256.test(doc.lockfileSha256))) {
    return 'bad-lockfile-sha256';
  }
  if (doc.notes !== undefined) {
    if (!doc.notes || typeof doc.notes !== 'object' || Array.isArray(doc.notes)) return 'bad-notes';
    for (const [k, v] of Object.entries(doc.notes as Record<string, unknown>)) {
      if (!['en', 'vi'].includes(k) || typeof v !== 'string' || v.length > 4000) return 'bad-notes';
    }
  }
  if (!doc.assets || typeof doc.assets !== 'object' || Array.isArray(doc.assets)) return 'missing-assets';
  const assets = doc.assets as Record<string, unknown>;
  for (const [kind, file] of Object.entries(HVR_ASSETS) as Array<[HvrAssetKind, string]>) {
    if (!cleanAssetEntry(assets[kind], file)) return `bad-asset-${kind}`;
  }
  return null;
}

export function normalizeHvrLatest(raw: unknown): HvrLatestRelease | null {
  const r = raw as Partial<HvrLatestRelease> | null;
  if (!r || typeof r !== 'object' || typeof r.tag !== 'string') return null;
  const tag = r.tag;
  const highWaterTag = HIGHER(
    typeof r.highWaterTag === 'string' && TAG.test(r.highWaterTag) ? r.highWaterTag : '',
    TAG.test(tag) ? tag : '',
  );
  let cleanAssets: HvrManifestDoc['assets'] | undefined;
  if (r.assets && typeof r.assets === 'object') {
    const exe = cleanAssetEntry(r.assets.windowsExe, HVR_ASSETS.windowsExe);
    const zip = cleanAssetEntry(r.assets.windowsZip, HVR_ASSETS.windowsZip);
    const tar = cleanAssetEntry(r.assets.linuxTar, HVR_ASSETS.linuxTar);
    if (exe && zip && tar) cleanAssets = { windowsExe: exe, windowsZip: zip, linuxTar: tar };
  }
  return {
    tag,
    notes: typeof r.notes === 'string' ? r.notes : '',
    ...(typeof r.notesVi === 'string' && r.notesVi ? { notesVi: r.notesVi } : {}),
    published: typeof r.published === 'string' ? r.published : '',
    ...(typeof r.commit === 'string' && r.commit ? { commit: r.commit } : {}),
    ...(typeof r.keyId === 'string' && r.keyId ? { keyId: r.keyId } : {}),
    highWaterTag,
    revision: Number.isInteger(r.revision) && (r.revision as number) >= 0 ? (r.revision as number) : 0,
    ...(r.frozen === true ? { frozen: true } : {}),
    ...(typeof r.manifestSha256 === 'string' && SHA256.test(r.manifestSha256)
      ? { manifestSha256: r.manifestSha256 }
      : {}),
    ...(cleanAssets ? { assets: cleanAssets } : {}),
  };
}

export async function readHvrLatest(store: Store): Promise<HvrLatestRelease | null> {
  return normalizeHvrLatest(await store.get(HVR_LATEST_KEY, { type: 'json' }));
}

export interface NextHvrLatest {
  tag: string;
  notes: string;
  notesVi?: string;
  published: string;
  commit?: string;
  keyId?: string;
  frozen?: boolean;
  manifestSha256?: string;
  assets?: HvrManifestDoc['assets'];
}

export type HvrOutcome<R> = { busy: true } | { busy: false; result: R; committed: HvrLatestRelease | null };

export async function updateHvrLatest<R>(
  store: Store,
  decide: (current: HvrLatestRelease | null) => { next?: NextHvrLatest; result: R },
): Promise<HvrOutcome<R>> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const read = await store.getWithMetadata(HVR_LATEST_KEY, { type: 'json', consistency: 'strong' });
    if (read && !read.etag) throw new Error('Missing ETag for config/hvr-latest');
    const current = read ? normalizeHvrLatest(read.data) : null;
    const { next, result } = decide(current);
    if (!next) return { busy: false, result, committed: null };
    const record: HvrLatestRelease = {
      tag: next.tag,
      notes: next.notes,
      ...(next.notesVi ? { notesVi: next.notesVi } : {}),
      published: next.published,
      ...(next.commit ? { commit: next.commit } : {}),
      ...(next.keyId ? { keyId: next.keyId } : {}),
      highWaterTag: HIGHER(current?.highWaterTag ?? '', TAG.test(next.tag) ? next.tag : ''),
      revision: (current?.revision ?? 0) + 1,
      ...(next.frozen ? { frozen: true } : {}),
      ...(next.manifestSha256 ? { manifestSha256: next.manifestSha256 } : {}),
      ...(next.assets ? { assets: next.assets } : {}),
    };
    const written = await store.setJSON(HVR_LATEST_KEY, record, read ? { onlyIfMatch: read.etag } : { onlyIfNew: true });
    if (written.modified) return { busy: false, result, committed: record };
    if (attempt + 1 < MAX_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, Math.random() * (4 << Math.min(attempt, 4))));
  }
  return { busy: true };
}

export const purgeHvrLatest = (): Promise<boolean> => purge('hvr-latest');

export type HvrVerification =
  | { ok: true; manifest: HvrManifestDoc; manifestSha256: string }
  | { ok: false; kind: 'storage' }
  | { ok: false; kind: 'missing'; reason: string; missing?: string[] };

/**
 * Verifies that every HVR package artifact, signed manifest, and Ed25519 signature exists
 * cleanly on the HVR Cloudflare R2 bucket `hnmo-hvr` (<HVR_UPDATES_URL>/hvr/releases/<tag>/)
 * and verifies against the dedicated HVR Ed25519 key (never HNMO's releaseKey or updates bucket).
 */
export async function verifyHvrRelease(tag: string, store: Store): Promise<HvrVerification> {
  const base = hvrStorage();
  if (!base) return { ok: false, kind: 'storage' };
  const release = `${base}/hvr/releases/${encodeURIComponent(tag)}`;

  const head = async (url: string, expectedSize?: number): Promise<'present' | 'missing' | 'size-mismatch' | 'error'> => {
    try {
      const res = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8000) });
      if (res.status === 200) {
        const len = Number(res.headers.get('content-length'));
        if (!Number.isFinite(len) || len <= 0) return 'missing';
        if (expectedSize !== undefined && len !== expectedSize) return 'size-mismatch';
        return 'present';
      }
      return res.status >= 500 || res.status === 429 || res.status === 408 ? 'error' : 'missing';
    } catch {
      return 'error';
    }
  };

  const fetchBytes = async (url: string, limit: number): Promise<{ kind: 'ok'; bytes: Uint8Array } | { kind: 'missing' | 'error' }> => {
    try {
      const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000) });
      if (res.status !== 200) return { kind: res.status >= 500 || res.status === 429 || res.status === 408 ? 'error' : 'missing' };
      const bytes = await readBounded(res, limit);
      return bytes ? { kind: 'ok', bytes } : { kind: 'missing' };
    } catch {
      return { kind: 'error' };
    }
  };

  const [manRes, sigRes] = await Promise.all([
    fetchBytes(`${release}/hvr-manifest.json`, MAX_MANIFEST_BYTES),
    fetchBytes(`${release}/hvr-manifest.json.sig`, 8192),
  ]);

  if (manRes.kind === 'error' || sigRes.kind === 'error') return { ok: false, kind: 'storage' };
  if (manRes.kind !== 'ok') return { ok: false, kind: 'missing', reason: 'manifest-missing', missing: ['hvr-manifest.json'] };
  if (sigRes.kind !== 'ok') return { ok: false, kind: 'missing', reason: 'signature-missing', missing: ['hvr-manifest.json.sig'] };

  if (manRes.bytes[0] === 0xef && manRes.bytes[1] === 0xbb && manRes.bytes[2] === 0xbf) {
    return { ok: false, kind: 'missing', reason: 'invalid-manifest' };
  }

  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manRes.bytes));
  } catch {
    return { ok: false, kind: 'missing', reason: 'invalid-manifest' };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, kind: 'missing', reason: 'invalid-manifest' };
  }
  const problem = hvrManifestProblem(doc as Record<string, unknown>, tag);
  if (problem) return { ok: false, kind: 'missing', reason: problem };

  const manifest = doc as HvrManifestDoc;
  const activeKey = await resolveHvrSigningKey(store);
  if (!activeKey) return { ok: false, kind: 'missing', reason: 'no_hvr_release_key' };
  const hvrKey = publicHvrReleaseKey(activeKey);
  if (manifest.keyId.toLowerCase() !== hvrKey.keyId.toLowerCase()) {
    return { ok: false, kind: 'missing', reason: 'key-mismatch' };
  }

  let sigRaw: Buffer;
  try {
    const sigJson = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(sigRes.bytes)) as {
      schemaVersion?: unknown;
      algorithm?: unknown;
      keyId?: unknown;
      signature?: unknown;
    };
    if (
      sigJson.schemaVersion !== 1 ||
      sigJson.algorithm !== 'ed25519' ||
      typeof sigJson.keyId !== 'string' ||
      sigJson.keyId.toLowerCase() !== hvrKey.keyId.toLowerCase() ||
      typeof sigJson.signature !== 'string'
    ) {
      return { ok: false, kind: 'missing', reason: 'invalid-signature' };
    }
    sigRaw = Buffer.from(sigJson.signature, 'base64');
  } catch {
    return { ok: false, kind: 'missing', reason: 'invalid-signature' };
  }

  const signedPayload = Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), Buffer.from(manRes.bytes)]);
  if (sigRaw.length !== 64 || !edVerify(null, signedPayload, hvrKey.publicPem, sigRaw)) {
    return { ok: false, kind: 'missing', reason: 'invalid-signature' };
  }

  const assetChecks = await Promise.all(
    (Object.values(manifest.assets) as HvrAssetEntry[]).map(async (asset) => ({
      file: asset.file,
      status: await head(`${release}/${asset.file}`, asset.size),
    })),
  );
  if (assetChecks.some((c) => c.status === 'error')) return { ok: false, kind: 'storage' };
  const badFiles = assetChecks.filter((c) => c.status !== 'present').map((c) => c.file);
  if (badFiles.length > 0) {
    return { ok: false, kind: 'missing', reason: 'archive-missing', missing: badFiles };
  }

  const manifestSha256 = createHash('sha256').update(manRes.bytes).digest('hex');
  return { ok: true, manifest, manifestSha256 };
}
