// Shared manifest resolution and withdrawal checks for /api/update-check and /api/update-file.
import type { LicenceRecord, hub } from './hub.mts';
import { compareTags, LEGACY_MACOS_CUTOFF_TAG, TAG } from './latest-state.mts';
import {
  hasAllowedTargetFiles,
  MAX_MANIFEST_BYTES,
  readBounded,
  readTrustedReleaseKeys,
  VALID_OS_TARGETS,
  validateTargetManifest,
  verifyManifestSignatureBytes,
  type ManifestFile,
} from './release-files.mts';

export type { ManifestFile };
export { VALID_OS_TARGETS };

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

export interface MacosHistoryEntry {
  tag: string;
  published: string;
  manifestSha256?: string;
  commitSha?: string;
}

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
  /** SHA-256 of the verified `manifest-macos.json` for `macosTag` when per-OS macOS manifest is active. */
  macosManifestSha256?: string;
  /** Source git commit SHA bound to `macosTag` when supplied by the release publisher. */
  macosCommitSha?: string;
  /** Verified macOS tags ordered ascending so rollbacks clamp macosTag <= target without losing prior verified tags. */
  macosHistory?: MacosHistoryEntry[];
  /** Verified SHA-256 digests of non-macOS per-OS manifests for `tag`. */
  targetManifestSha256?: Record<string, string>;
  /** Transient read flag set by normalizeLatest when raw `macosTag` was present and malformed (never persisted). */
  macosMalformed?: boolean;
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

/** One object of the release storage (size limited): its bytes, 'missing' only for 404/410, anything else an error. */
async function fetchObject(url: string, limit: number): Promise<Fetched> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (res.status === 404 || res.status === 410) return { status: 'missing' };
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

/** The version the hosts' update check names now: latest.json at the root of the release storage. '' when there is none, null without a usable answer. */
export async function offeredVersion(now = new Date()): Promise<string | null> {
  const base = releaseStorage()?.replace(/\/+$/, '');
  if (!base) return null;
  const file = await fetchObject(`${base}/latest.json?at=${now.getTime()}`, 64 * 1024); // the query passes the CDN's copy
  if (file.status === 'missing') return '';
  const doc = file.status === 'ok' ? parseJson(file.bytes) as Record<string, unknown> | null | undefined : null;
  return doc?.artifactType === 'hnmo-latest' && typeof doc.version === 'string' && /^\d+\.\d+\.\d+$/.test(doc.version) ? doc.version : null;
}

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

export function cleanOsTarget(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return VALID_OS_TARGETS.has(trimmed) ? trimmed : undefined;
}

type FetchManifestOutcome =
  | { kind: 'ok'; entry: StoredManifest }
  | { kind: 'absent' }
  | { kind: 'failure'; allowLegacyCacheFallback: boolean };

/**
 * Fetches and validates `releases/<tag>/<fileName>` and `<fileName>.sig`. Distinguishes genuine absence (`404`/`410`
 * for both manifest and signature) from verification failures and storage errors so callers never fall back past
 * a signature error or storage failure.
 */
async function fetchManifest(
  base: string,
  tag: string,
  pinned: string | null | undefined,
  fileName: string,
  trustedKeys: ReadonlyMap<string, string>,
  target: string | null,
): Promise<FetchManifestOutcome> {
  const releaseUrl = `${base}/releases/${encodeURIComponent(tag)}`;
  const manifest = await fetchObject(`${releaseUrl}/${fileName}`, MAX_MANIFEST_BYTES);
  const signature = await fetchObject(`${releaseUrl}/${fileName}.sig`, MAX_SIGNATURE_BYTES);

  if (manifest.status === 'error') return { kind: 'failure', allowLegacyCacheFallback: !pinned && target === null };
  if (manifest.status === 'missing') {
    // Only treat as absent when the paired .sig is also missing (404/410); a stray .sig or storage error is a failure.
    if (signature.status === 'missing') return { kind: 'absent' };
    return { kind: 'failure', allowLegacyCacheFallback: false };
  }

  const parsed = validateTargetManifest(manifest.bytes, tag, target);
  if (!parsed.ok) {
    return { kind: 'failure', allowLegacyCacheFallback: !pinned && target === null };
  }
  if (pinned && parsed.sha256 !== pinned) {
    return { kind: 'failure', allowLegacyCacheFallback: false };
  }
  const buildMetadata = cleanBuildMetadata((parseJson(manifest.bytes) as { buildMetadata?: unknown }).buildMetadata);
  const entry: StoredManifest = { format: CACHE_FORMAT, version: tag, sha256: parsed.sha256, files: parsed.files, buildMetadata };

  if (signature.status === 'error') return { kind: 'failure', allowLegacyCacheFallback: false };
  if (signature.status === 'missing') {
    // For macOS > 1.0.7 or whenever release keys exist for macOS per-OS manifests, an unsigned manifest is refused.
    if (target === 'macos' && (!TAG.test(tag) || compareTags(tag, LEGACY_MACOS_CUTOFF_TAG) > 0 || trustedKeys.size > 0)) {
      return { kind: 'failure', allowLegacyCacheFallback: false };
    }
    return { kind: 'ok', entry };
  }
  if (!looksLikeSignature(signature.bytes)) return { kind: 'failure', allowLegacyCacheFallback: false };
  if (trustedKeys.size > 0 && !verifyManifestSignatureBytes(manifest.bytes, signature.bytes, trustedKeys).ok) {
    return { kind: 'failure', allowLegacyCacheFallback: false };
  }
  return {
    kind: 'ok',
    entry: {
      ...entry,
      signedManifest: Buffer.from(manifest.bytes).toString('base64'),
      manifestSignature: Buffer.from(signature.bytes).toString('base64'),
    },
  };
}

function cachedPairVerifies(cached: StoredManifest, trustedKeys: ReadonlyMap<string, string>): boolean {
  if (typeof cached.signedManifest !== 'string' || typeof cached.manifestSignature !== 'string') return false;
  if (trustedKeys.size === 0) return true;
  const manifestBytes = Buffer.from(cached.signedManifest, 'base64');
  const sigBytes = Buffer.from(cached.manifestSignature, 'base64');
  return verifyManifestSignatureBytes(manifestBytes, sigBytes, trustedKeys).ok;
}

/**
 * A release's files, its build metadata (null when the manifest has none) and, for a signed release, the signed
 * manifest pair. Legacy `<= 1.0.7` macOS falls back to `manifest.json` ONLY when `manifest-macos.json` is genuinely
 * absent (`404`/`410`), never past a bad signature, pin mismatch, or storage error. Versions `> 1.0.7` never fall back
 * from `manifest-macos.json` to `manifest.json`.
 */
export async function resolveManifest(
  store: ReturnType<typeof hub>,
  tag: string,
  pinned?: string | null,
  target?: string,
  targetPinned?: string | null,
): Promise<ResolvedManifest | null> {
  const keysRes = await readTrustedReleaseKeys(store);
  if (!keysRes.ok) return null;
  const trustedKeys = keysRes.keys;
  const isNewerThanLegacy = !TAG.test(tag) || compareTags(tag, LEGACY_MACOS_CUTOFF_TAG) > 0;

  const cleanTarget = cleanOsTarget(target);
  if (cleanTarget) {
    const cacheKey = `releases/${tag}/manifest-${cleanTarget}`;
    const cachedOs = (await store.get(cacheKey, { type: 'json' })) as StoredManifest | null;
    const cachedOsFiles = cachedOs?.version === tag && (!targetPinned || cachedOs.sha256 === targetPinned)
      ? cleanFiles(cachedOs.files)
      : null;
    const osWhole = cachedOs && (typeof cachedOs.signedManifest === 'string') === (typeof cachedOs.manifestSignature === 'string');
    const macCacheAllowed = cleanTarget !== 'macos'
      || (cachedOsFiles !== null
        && hasAllowedTargetFiles(cachedOsFiles, 'macos')
        && (!isNewerThanLegacy || (Boolean(cachedOs?.signedManifest) && cachedPairVerifies(cachedOs!, trustedKeys))));
    if (
      cachedOs
      && cachedOsFiles
      && cachedOs.format === CACHE_FORMAT
      && osWhole
      && hasAllowedTargetFiles(cachedOsFiles, cleanTarget)
      && macCacheAllowed
      && (trustedKeys.size === 0 || !cachedOs.signedManifest || cachedPairVerifies(cachedOs, trustedKeys))
    ) {
      return fromCache(cachedOs, cachedOsFiles);
    }

    const base = updatesUrl();
    if (base) {
      const freshOs = await fetchManifest(base, tag, targetPinned, `manifest-${cleanTarget}.json`, trustedKeys, cleanTarget);
      if (freshOs.kind === 'ok') {
        await store.setJSON(cacheKey, freshOs.entry);
        return fromCache(freshOs.entry, freshOs.entry.files ?? []);
      }
      if (freshOs.kind === 'failure') return null;
    }
    // Versions > 1.0.7 decouple macOS shipping cleanly: never fall back to portable/Windows/Linux manifest.json.
    // Preserve portable fallback ONLY for already-published legacy versions (<= 1.0.7) when manifest-macos is absent.
    if (cleanTarget === 'macos' && isNewerThanLegacy) return null;
  }

  const cached = (await store.get(`releases/${tag}/manifest`, { type: 'json' })) as StoredManifest | null;
  const cachedFiles = cached?.version === tag && (!pinned || cached.sha256 === pinned) ? cleanFiles(cached.files) : null;
  const whole = cached && (typeof cached.signedManifest === 'string') === (typeof cached.manifestSignature === 'string');
  if (
    cached
    && cachedFiles
    && cached.format === CACHE_FORMAT
    && whole
    && (trustedKeys.size === 0 || !cached.signedManifest || cachedPairVerifies(cached, trustedKeys))
  ) {
    return fromCache(cached, cachedFiles);
  }

  const older = cachedFiles && cached?.format === undefined ? { files: cachedFiles, buildMetadata: null } : null;
  const base = updatesUrl();
  if (!base) return older;
  const fresh = await fetchManifest(base, tag, pinned, 'manifest.json', trustedKeys, null);
  if (fresh.kind === 'ok') {
    await store.setJSON(`releases/${tag}/manifest`, fresh.entry);
    return fromCache(fresh.entry, fresh.entry.files ?? []);
  }
  if (!older || pinned) return null;
  if (fresh.kind === 'absent') return older;
  return fresh.allowLegacyCacheFallback ? older : null;
}

/** The files of a release's manifest (see resolveManifest). */
export async function resolveManifestFiles(
  store: ReturnType<typeof hub>,
  tag: string,
  pinned?: string | null,
  target?: string,
  targetPinned?: string | null,
): Promise<ManifestFile[] | null> {
  return (await resolveManifest(store, tag, pinned, target, targetPinned))?.files ?? null;
}

export async function isLicenceWithdrawn(store: ReturnType<typeof hub>, licenceId: string): Promise<boolean> {
  const issued = (await store.get(`licences/${licenceId}`, { type: 'json' })) as LicenceRecord | null;
  return issued?.revoked ? true : Boolean(await store.get(`withdrawn/${licenceId}`));
}
