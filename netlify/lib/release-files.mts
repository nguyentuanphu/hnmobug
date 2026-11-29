// What a release's manifest.json must look like, and how it is read safely (shared by the publish check and the
// update check). The manifest is public data from the release storage: never trusted before it is checked.
import { createHash } from 'node:crypto';

export const SHA256 = /^[0-9a-f]{64}$/i;
/** A manifest bigger than this is refused (the real one is a few hundred KB at most). */
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
export const MAX_MANIFEST_FILES = 20000;

export interface ManifestFile {
  path: string;
  sha256: string;
  size?: number;
  exec?: boolean;
}

/** A relative path inside the HNMO folder: no leading slash, no backslash, drive or stream colon, no `.`/`..`/empty part. */
export function safeRelativePath(path: unknown): path is string {
  if (typeof path !== 'string' || !path || path.length > 400) return false;
  if (/[\u0000-\u001f\u007f\\:]/.test(path) || path.startsWith('/')) return false;
  return path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

export type ParsedManifest =
  | { ok: true; files: ManifestFile[]; sha256: string }
  | { ok: false; reason: 'invalid-manifest' | 'version-mismatch' };

/** Reads manifest bytes: the version inside must be the tag; files a non-empty list of {path, sha256} objects. */
export function parseManifest(bytes: Uint8Array, tag: string): ParsedManifest {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return { ok: false, reason: 'invalid-manifest' };
  }
  const manifest = raw as { version?: unknown; files?: unknown } | null;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return { ok: false, reason: 'invalid-manifest' };
  if (manifest.version !== tag) return { ok: false, reason: typeof manifest.version === 'string' ? 'version-mismatch' : 'invalid-manifest' };
  if (!Array.isArray(manifest.files) || manifest.files.length === 0 || manifest.files.length > MAX_MANIFEST_FILES) return { ok: false, reason: 'invalid-manifest' };
  const files: ManifestFile[] = [];
  for (const entry of manifest.files as unknown[]) {
    const f = entry as Partial<ManifestFile> | null;
    if (!f || typeof f !== 'object' || Array.isArray(f) || !safeRelativePath(f.path) || typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) {
      return { ok: false, reason: 'invalid-manifest' };
    }
    files.push({
      path: f.path,
      sha256: f.sha256,
      ...(typeof f.size === 'number' && Number.isFinite(f.size) && f.size >= 0 ? { size: f.size } : {}),
      ...(f.exec === true ? { exec: true } : {}),
    });
  }
  return { ok: true, files, sha256 };
}

/** The body of a response, or null when it is longer than the limit (checked while reading, not after). */
export async function readBounded(res: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** The files to probe on the storage: all of them when there are 50 or fewer, else the first 50 and the last 50. */
export function sampleHashes(files: ManifestFile[]): string[] {
  const unique = [...new Set(files.map((f) => f.sha256))];
  return unique.length <= 50 ? unique : [...unique.slice(0, 50), ...unique.slice(-50)];
}
