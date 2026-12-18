// What a release's manifest.json must look like, and how it is read safely (shared by the publish check and the
// update check). The manifest is public data from the release storage: never trusted before it is checked.
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import type { Store } from './hub.mts';
import { keyIdOf } from './keys.mts';

export const SHA256 = /^[0-9a-f]{64}$/i;
/** A manifest bigger than this is refused (the 1.0.6 one is about 1.2 MB). */
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
export const MAX_MANIFEST_FILES = 20000;
export const RELEASE_KEY_PATH = 'keys/release';
export const VALID_OS_TARGETS = new Set(['win-x64', 'macos', 'linux-x64', 'linux-arm64']);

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
  | { ok: true; files: ManifestFile[]; sha256: string; packageTarget?: string }
  | { ok: false; reason: 'invalid-manifest' | 'version-mismatch' };

/** Reads manifest bytes: the version inside must be the tag; files a non-empty list of unique {path, sha256} objects. */
export function parseManifest(bytes: Uint8Array, tag: string): ParsedManifest {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return { ok: false, reason: 'invalid-manifest' };
  }
  const manifest = raw as { version?: unknown; files?: unknown; buildMetadata?: unknown } | null;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return { ok: false, reason: 'invalid-manifest' };
  if (manifest.version !== tag) return { ok: false, reason: typeof manifest.version === 'string' ? 'version-mismatch' : 'invalid-manifest' };
  if (!Array.isArray(manifest.files) || manifest.files.length === 0 || manifest.files.length > MAX_MANIFEST_FILES) return { ok: false, reason: 'invalid-manifest' };
  const files: ManifestFile[] = [];
  const seenPaths = new Set<string>();
  for (const entry of manifest.files as unknown[]) {
    const f = entry as Partial<ManifestFile> | null;
    if (!f || typeof f !== 'object' || Array.isArray(f) || !safeRelativePath(f.path) || typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) {
      return { ok: false, reason: 'invalid-manifest' };
    }
    const folded = f.path.toLowerCase();
    if (seenPaths.has(folded)) return { ok: false, reason: 'invalid-manifest' };
    seenPaths.add(folded);
    files.push({
      path: f.path,
      sha256: f.sha256,
      ...(typeof f.size === 'number' && Number.isFinite(f.size) && f.size >= 0 ? { size: f.size } : {}),
      ...(f.exec === true ? { exec: true } : {}),
    });
  }
  const meta = manifest.buildMetadata;
  const packageTarget = meta && typeof meta === 'object' && !Array.isArray(meta) && typeof (meta as { packageTarget?: unknown }).packageTarget === 'string'
    ? (meta as { packageTarget: string }).packageTarget
    : undefined;
  return { ok: true, files, sha256, ...(packageTarget !== undefined ? { packageTarget } : {}) };
}

const FORBIDDEN_TARGET_PATTERNS: Record<string, readonly string[]> = {
  'win-x64': [
    'runtime/linux-',
    'runtime/osx-',
    'runtimes/linux-',
    'runtimes/osx-',
    'postgres/linux-',
    'postgres/osx-',
    'start hnmo.app/',
    '.so',
    '.dylib',
  ],
  macos: [
    'runtime/win-',
    'runtime/linux-',
    'runtimes/win-',
    'runtimes/linux-',
    'server/win-',
    'server/linux-',
    'postgres/win-',
    'postgres/linux-',
    'postgres/bin/',
    'postgres/lib/',
    'launcher/hnmo.tray',
    'start hnmo.desktop',
    'start-installed-linux.sh',
    '.exe',
    '.so',
    '.deb',
    '.msi',
    '.appimage',
  ],
  'linux-x64': [
    'runtime/win-',
    'runtime/osx-',
    'runtime/linux-arm64',
    'runtimes/win-',
    'runtimes/osx-',
    'runtimes/linux-arm64',
    'postgres/win-',
    'postgres/osx-',
    'postgres/linux-arm64',
    'postgres/bin/',
    'postgres/lib/',
    'launcher/hnmo.tray',
    'start hnmo.app/',
    '.exe',
    '.dylib',
  ],
  'linux-arm64': [
    'runtime/win-',
    'runtime/osx-',
    'runtime/linux-x64',
    'runtimes/win-',
    'runtimes/osx-',
    'runtimes/linux-x64',
    'postgres/win-',
    'postgres/osx-',
    'postgres/linux-x64',
    'postgres/bin/',
    'postgres/lib/',
    'launcher/hnmo.tray',
    'start hnmo.app/',
    '.exe',
    '.dylib',
  ],
};

const MACOS_FORBIDDEN_EXACT = new Set(['server/hnmo.startup', 'web/hnmo']);

/** Returns true when every file path in `files` is valid for `target` (no cross-platform binaries or runtimes). */
export function hasAllowedTargetFiles(files: readonly Pick<ManifestFile, 'path'>[], target: string): boolean {
  const rules = FORBIDDEN_TARGET_PATTERNS[target];
  if (!rules) return false;
  for (const f of files) {
    const norm = f.path.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    if (target === 'macos' && MACOS_FORBIDDEN_EXACT.has(norm)) return false;
    const base = norm.slice(norm.lastIndexOf('/') + 1);
    for (const rule of rules) {
      if (rule.startsWith('.')) {
        if (norm.endsWith(rule) || base.includes(`${rule}.`)) return false;
      } else if (norm.includes(rule)) {
        return false;
      }
    }
  }
  return true;
}

export type TargetManifestResult =
  | { ok: true; files: ManifestFile[]; sha256: string }
  | { ok: false; reason: 'invalid-manifest' | 'version-mismatch' | 'cross-platform-manifest' };

/** Parses a manifest and validates target-specific packageTarget and cross-platform file boundaries when `target` is set. */
export function validateTargetManifest(bytes: Uint8Array, tag: string, target: string | null): TargetManifestResult {
  const parsed = parseManifest(bytes, tag);
  if (!parsed.ok) return parsed;
  if (target) {
    if (parsed.packageTarget !== undefined && parsed.packageTarget !== target) {
      return { ok: false, reason: 'cross-platform-manifest' };
    }
    if (!hasAllowedTargetFiles(parsed.files, target)) {
      return { ok: false, reason: 'cross-platform-manifest' };
    }
  }
  return { ok: true, files: parsed.files, sha256: parsed.sha256 };
}

const isCanonicalBase64 = (text: string): boolean =>
  text.length > 0 && text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text) && Buffer.from(text, 'base64').toString('base64') === text;

export type SignatureCheck =
  | { ok: true; keyId: string }
  | { ok: false; reason: 'invalid-signature' | 'wrong-key-id' | 'no-release-key' };

/** Parses a JSON Ed25519 manifest signature file and cryptographically verifies it against `trustedKeys` (keyId -> SPKI PEM). */
export function verifyManifestSignatureBytes(
  manifestBytes: Uint8Array,
  sigBytes: Uint8Array,
  trustedKeys: ReadonlyMap<string, string>,
): SignatureCheck {
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(sigBytes)) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'invalid-signature' };
    parsed = raw as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'invalid-signature' };
  }
  if (
    parsed.schemaVersion !== 1
    || parsed.algorithm !== 'Ed25519'
    || typeof parsed.keyId !== 'string'
    || !/^[0-9a-f]{16}$/i.test(parsed.keyId)
    || typeof parsed.signature !== 'string'
    || !isCanonicalBase64(parsed.signature)
  ) {
    return { ok: false, reason: 'invalid-signature' };
  }
  const sigRaw = Buffer.from(parsed.signature, 'base64');
  if (sigRaw.length !== 64) return { ok: false, reason: 'invalid-signature' };
  if (trustedKeys.size === 0) return { ok: false, reason: 'no-release-key' };
  const keyId = parsed.keyId.toLowerCase();
  const publicPem = trustedKeys.get(keyId);
  if (!publicPem) return { ok: false, reason: 'wrong-key-id' };
  try {
    if (!edVerify(null, Buffer.from(manifestBytes), createPublicKey(publicPem), sigRaw)) {
      return { ok: false, reason: 'invalid-signature' };
    }
    return { ok: true, keyId };
  } catch {
    return { ok: false, reason: 'invalid-signature' };
  }
}

/** Reads trusted release Ed25519 verification keys from `keys/release` (`ok: false` only on store read error). */
export async function readTrustedReleaseKeys(
  store: Pick<Store, 'get'>,
): Promise<{ ok: true; keys: Map<string, string> } | { ok: false }> {
  let raw: unknown;
  try {
    raw = await store.get(RELEASE_KEY_PATH, { type: 'json' });
  } catch {
    return { ok: false };
  }
  const keys = new Map<string, string>();
  const pem = raw && typeof raw === 'object' ? (raw as { publicPem?: unknown }).publicPem : undefined;
  if (typeof pem === 'string' && pem.trim()) {
    try {
      const pub = createPublicKey(pem);
      if (pub.asymmetricKeyType === 'ed25519') {
        const canonical = pub.export({ type: 'spki', format: 'pem' }).toString();
        keys.set(keyIdOf(canonical).toLowerCase(), canonical);
      }
    } catch {
      // Malformed stored key yields an empty trust map (fail closed).
    }
  }
  return { ok: true, keys };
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
