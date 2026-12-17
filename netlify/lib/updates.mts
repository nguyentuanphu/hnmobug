// Shared manifest resolution and withdrawal checks for /api/update-check and /api/update-file.
import type { LicenceRecord, hub } from './hub.mts';
import { compareTags, TAG } from './latest-state.mts';
import { MAX_MANIFEST_BYTES, parseManifest, readBounded, type ManifestFile } from './release-files.mts';

export type { ManifestFile };

export const updatesUrl = (): string => (process.env.UPDATES_URL || '').trim().replace(/\/+$/, '');
export const hvrUpdatesUrl = (): string => (process.env.HVR_UPDATES_URL || '').trim().replace(/\/+$/, '');

const isSafeStorageBase = (base: string): boolean => {
  const storage = URL.canParse(base) ? new URL(base) : null;
  return Boolean(
    storage?.protocol === 'https:' &&
    !storage.username &&
    !storage.password &&
    !storage.search &&
    !storage.hash &&
    !/(^|\.)(github\.com|githubusercontent\.com|github\.io)$/i.test(storage.hostname),
  );
};

/**
 * The release storage's public address (UPDATES_URL) when it is safe to send people and servers there: https, no
 * login, query or fragment, and not a code host. Null otherwise.
 */
export const releaseStorage = (): string | null => {
  const base = updatesUrl();
  return isSafeStorageBase(base) ? base : null;
};

/**
 * Public HTTPS address of the dedicated HVR Cloudflare R2 bucket (`hnmo-hvr`, via `HVR_UPDATES_URL`).
 * Never falls back to `UPDATES_URL` (the HNMO game bucket) and refuses if configured identically to `UPDATES_URL`.
 */
export const hvrStorage = (): string | null => {
  const base = hvrUpdatesUrl();
  if (!isSafeStorageBase(base)) return null;
  const hnmoBase = updatesUrl();
  if (hnmoBase && base === hnmoBase) return null;
  return base;
};

/**
 * config/latest: the newest release and the guard around it. `tag` is what servers and the download link get (empty: none
 * offered). `highWaterTag` is the highest version ever offered; the package workflow can only go above it. `revision`
 * counts the writes. `frozen` means the owner moved back or unpublished by hand: the workflow stays out until the owner
 * resumes it in the console. `manifestSha256` pins the checked manifest bytes. The first release records have only
 * tag, url, notes and published (read as revision 0, high-water = tag).
 */
export interface LatestRelease {
  tag: string;
  url: string;
  notes: string;
  published: string;
  highWaterTag?: string;
  revision?: number;
  frozen?: boolean;
  manifestSha256?: string;
  /** Newest published release tag verified to include macOS assets (empty string when none exists yet). */
  macosTag?: string;
  /** Publish timestamp of `macosTag` when it differs from `tag`. */
  macosPublished?: string;
}

// The offered package's build metadata (manifest.json "buildMetadata", written by HNMO's build-metadata.py): which
// commit built it. Passed on to the launcher, which only shows it; the version alone decides whether it is an update.
export type BuildMetadata = Record<string, string | number | boolean | null>;

interface StoredManifest {
  version?: string;
  sha256?: string;
  files?: ManifestFile[];
  buildMetadata?: unknown;
  // Cache format 2 (build metadata and signed manifests): always set, so an older entry can be told apart and re-read.
  format?: number;
  // A signed release: base64 of the exact bytes of releases/<v>/manifest.json and releases/<v>/manifest.json.sig,
  // kept together in this one cache entry so they are always a pair.
  signedManifest?: string;
  manifestSignature?: string;
}

export interface ResolvedManifest {
  files: ManifestFile[];
  buildMetadata: BuildMetadata | null;
  // Present together, only for a signed release (see StoredManifest).
  signedManifest?: string;
  manifestSignature?: string;
}

const CACHE_FORMAT = 2;
const MAX_SIGNATURE_BYTES = 4096;

const MAX_METADATA_KEYS = 32;
const MAX_METADATA_KEY = 64;
const MAX_METADATA_TEXT = 200;

/** A flat object of short texts, numbers, booleans and nulls, or null: anything else is dropped whole. */
export function cleanBuildMetadata(value: unknown): BuildMetadata | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 || entries.length > MAX_METADATA_KEYS) return null;
  const clean: BuildMetadata = {};
  for (const [key, item] of entries) {
    if (key.length > MAX_METADATA_KEY) return null;
    if (item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item)) || (typeof item === 'string' && item.length <= MAX_METADATA_TEXT)) {
      clean[key] = item;
    } else {
      return null;
    }
  }
  return clean;
}

const cleanFiles = (files: unknown): ManifestFile[] | null =>
  Array.isArray(files) ? (files as ManifestFile[]).filter((f) => typeof f?.path === 'string' && typeof f?.sha256 === 'string') : null;

type Fetched = { status: 'ok'; bytes: Uint8Array } | { status: 'missing' } | { status: 'error' };

/** One object of the release storage (size limited): its bytes, 'missing' only for a 404, anything else an error. */
async function fetchObject(url: string, limit: number): Promise<Fetched> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (res.status === 404) return { status: 'missing' };
    if (!res.ok) return { status: 'error' };
    const bytes = await readBounded(res, limit);
    return bytes ? { status: 'ok', bytes } : { status: 'error' };
  } catch {
    return { status: 'error' };
  }
}

const parseJson = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
};

/** HNMO's manifest.json.sig format ({schemaVersion: 1, algorithm: Ed25519, keyId, signature}); the launcher verifies it. */
function looksLikeSignature(bytes: Uint8Array): boolean {
  const sig = parseJson(bytes) as Record<string, unknown> | undefined;
  return Boolean(sig && typeof sig === 'object' && sig.schemaVersion === 1 && sig.algorithm === 'Ed25519'
    && typeof sig.keyId === 'string' && typeof sig.signature === 'string' && sig.signature.length > 0);
}

const fromCache = (cached: StoredManifest, files: ManifestFile[]): ResolvedManifest => ({
  files,
  buildMetadata: cleanBuildMetadata(cached.buildMetadata),
  ...(typeof cached.signedManifest === 'string' && typeof cached.manifestSignature === 'string'
    ? { signedManifest: cached.signedManifest, manifestSignature: cached.manifestSignature }
    : {}),
});

/**
 * Reads releases/<tag>/manifest.json (size limited, must hash to `pinned` when known, name the tag and pass the shape
 * check) and, for a signed release, manifest.json.sig. The manifest is read first: the upload writes the signature
 * before the manifest and both are write-once, so a stored manifest of a signed release always has its signature next
 * to it. Only a 404 counts as "no signature"; a signature that can't be read or isn't the format makes it null: the hub
 * never offers a signed release without its pair.
 */
export const VALID_OS_TARGETS = new Set(['win-x64', 'macos', 'linux-x64', 'linux-arm64']);

export function cleanOsTarget(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return VALID_OS_TARGETS.has(trimmed) ? trimmed : undefined;
}

async function fetchManifest(base: string, tag: string, pinned?: string | null, fileName = 'manifest.json'): Promise<StoredManifest | null> {
  const releaseUrl = `${base}/releases/${encodeURIComponent(tag)}`;
  const manifest = await fetchObject(`${releaseUrl}/${fileName}`, MAX_MANIFEST_BYTES);
  if (manifest.status !== 'ok') return null;
  const parsed = parseManifest(manifest.bytes, tag);
  if (!parsed.ok || (pinned && parsed.sha256 !== pinned)) return null;
  const buildMetadata = cleanBuildMetadata((parseJson(manifest.bytes) as { buildMetadata?: unknown }).buildMetadata);
  const entry: StoredManifest = { format: CACHE_FORMAT, version: tag, sha256: parsed.sha256, files: parsed.files, buildMetadata };

  const signature = await fetchObject(`${releaseUrl}/${fileName}.sig`, MAX_SIGNATURE_BYTES);
  if (signature.status === 'error') return null;
  if (signature.status === 'missing') return entry;
  if (!looksLikeSignature(signature.bytes)) return null;
  return {
    ...entry,
    signedManifest: Buffer.from(manifest.bytes).toString('base64'),
    manifestSignature: Buffer.from(signature.bytes).toString('base64'),
  };
}

/**
 * A release's files, its build metadata (null when the manifest has none) and, for a signed release, the signed
 * manifest pair. The cached copy (releases/<tag>/manifest) is used only when the version inside is the tag and, when the
 * release's checked manifest hash is known (`pinned`), its hash is that one. A cache entry from before format 2 is read
 * again from the storage once; if the storage can't be read it is used as before (files only, unsigned).
 */
export async function resolveManifest(store: ReturnType<typeof hub>, tag: string, pinned?: string | null, target?: string): Promise<ResolvedManifest | null> {
  const cleanTarget = cleanOsTarget(target);
  if (cleanTarget) {
    const cacheKey = `releases/${tag}/manifest-${cleanTarget}`;
    const cachedOs = (await store.get(cacheKey, { type: 'json' })) as StoredManifest | null;
    const cachedOsFiles = cachedOs?.version === tag ? cleanFiles(cachedOs.files) : null;
    const osWhole = cachedOs && (typeof cachedOs.signedManifest === 'string') === (typeof cachedOs.manifestSignature === 'string');
    if (cachedOs && cachedOsFiles && cachedOs.format === CACHE_FORMAT && osWhole) return fromCache(cachedOs, cachedOsFiles);

    const base = updatesUrl();
    if (base) {
      const freshOs = await fetchManifest(base, tag, null, `manifest-${cleanTarget}.json`);
      if (freshOs) {
        await store.setJSON(cacheKey, freshOs);
        return fromCache(freshOs, freshOs.files ?? []);
      }
    }
    // Versions > 1.0.7 decouple macOS shipping cleanly: never fall back to portable/Windows/Linux manifest.json.
    // Preserve portable fallback ONLY for already-published legacy versions (<= 1.0.7).
    if (cleanTarget === 'macos' && (!TAG.test(tag) || compareTags(tag, '1.0.7') > 0)) return null;
  }

  const cached = (await store.get(`releases/${tag}/manifest`, { type: 'json' })) as StoredManifest | null;
  const cachedFiles = cached?.version === tag && (!pinned || cached.sha256 === pinned) ? cleanFiles(cached.files) : null;
  const whole = cached && (typeof cached.signedManifest === 'string') === (typeof cached.manifestSignature === 'string');
  if (cached && cachedFiles && cached.format === CACHE_FORMAT && whole) return fromCache(cached, cachedFiles);

  const older = cachedFiles && cached?.format === undefined ? { files: cachedFiles, buildMetadata: null } : null;
  const base = updatesUrl();
  if (!base) return older;
  const fresh = await fetchManifest(base, tag, pinned);
  if (!fresh) return older;
  await store.setJSON(`releases/${tag}/manifest`, fresh);
  return fromCache(fresh, fresh.files ?? []);
}

/** The files of a release's manifest (see resolveManifest). */
export async function resolveManifestFiles(store: ReturnType<typeof hub>, tag: string, pinned?: string | null, target?: string): Promise<ManifestFile[] | null> {
  return (await resolveManifest(store, tag, pinned, target))?.files ?? null;
}

export async function isLicenceWithdrawn(store: ReturnType<typeof hub>, licenceId: string): Promise<boolean> {
  const issued = (await store.get(`licences/${licenceId}`, { type: 'json' })) as LicenceRecord | null;
  return issued?.revoked ? true : Boolean(await store.get(`withdrawn/${licenceId}`));
}
