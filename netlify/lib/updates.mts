// Shared manifest resolution and withdrawal checks for /api/update-check and /api/update-file.
import type { LicenceRecord, hub } from './hub.mts';
import { MAX_MANIFEST_BYTES, parseManifest, readBounded, type ManifestFile } from './release-files.mts';

export type { ManifestFile };

export const updatesUrl = (): string => (process.env.UPDATES_URL || '').trim().replace(/\/+$/, '');

/**
 * The release storage's public address (UPDATES_URL) when it is safe to send people and servers there: https, no
 * login, query or fragment, and not a code host. Null otherwise.
 */
export const releaseStorage = (): string | null => {
  const base = updatesUrl();
  const storage = URL.canParse(base) ? new URL(base) : null;
  return storage?.protocol === 'https:' && !storage.username && !storage.password && !storage.search && !storage.hash &&
    !/(^|\.)(github\.com|githubusercontent\.com|github\.io)$/i.test(storage.hostname) ? base : null;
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
}

interface StoredManifest {
  version?: string;
  sha256?: string;
  files?: ManifestFile[];
}

const cleanFiles = (files: unknown): ManifestFile[] | null =>
  Array.isArray(files) ? (files as ManifestFile[]).filter((f) => typeof f?.path === 'string' && typeof f?.sha256 === 'string') : null;

/**
 * The files of a release's manifest. The cached copy (releases/<tag>/manifest) is used only when the version inside is
 * the tag and, when the release's checked manifest hash is known (`pinned`), its hash is that one; otherwise the manifest
 * is fetched (size limited), must hash to the pinned value, name the tag and pass the shape check, and is cached with its hash.
 */
export async function resolveManifestFiles(store: ReturnType<typeof hub>, tag: string, pinned?: string | null): Promise<ManifestFile[] | null> {
  const cached = (await store.get(`releases/${tag}/manifest`, { type: 'json' })) as StoredManifest | null;
  const cachedFiles = cached?.version === tag ? cleanFiles(cached.files) : null;
  if (cachedFiles && (!pinned || cached?.sha256 === pinned)) return cachedFiles;

  const base = updatesUrl();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/releases/${encodeURIComponent(tag)}/manifest.json`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const bytes = await readBounded(res, MAX_MANIFEST_BYTES);
    if (!bytes) return null;
    const parsed = parseManifest(bytes, tag);
    if (!parsed.ok || (pinned && parsed.sha256 !== pinned)) return null;
    await store.setJSON(`releases/${tag}/manifest`, { version: tag, sha256: parsed.sha256, files: parsed.files });
    return parsed.files;
  } catch {
    return null;
  }
}

export async function isLicenceWithdrawn(store: ReturnType<typeof hub>, licenceId: string): Promise<boolean> {
  const issued = (await store.get(`licences/${licenceId}`, { type: 'json' })) as LicenceRecord | null;
  return issued?.revoked ? true : Boolean(await store.get(`withdrawn/${licenceId}`));
}
