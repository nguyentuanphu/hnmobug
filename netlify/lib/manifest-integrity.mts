// HUB-110-MANIFEST-INTEGRITY: Strict SHA-256 validation, HTTPS-only download URL allowlist,
// anti-downgrade semver monotonicity check, and manifest integrity verification.
import { compareTags, TAG } from './latest-state.mts';

export const STRICT_SHA256_RE = /^[0-9a-f]{64}$/;

export const DEFAULT_ALLOWED_DOWNLOAD_ORIGINS = [
  'https://hnmo.au',
  'https://download.hnmo.au',
  'https://files.hnmo.au',
] as const;

export function isValidLowerSha256(value: unknown): value is string {
  return typeof value === 'string' && STRICT_SHA256_RE.test(value);
}

export function resolveAllowedDownloadOrigins(
  extraOrigins: readonly (string | null | undefined)[] = [],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const origins = new Set<string>(DEFAULT_ALLOWED_DOWNLOAD_ORIGINS);
  for (const candidate of [env.UPDATES_URL, env.HUB_URL, ...extraOrigins]) {
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore malformed env/extra origins; never widen allowlist.
    }
  }
  return Array.from(origins);
}

export function isHttpsUrlNoCredentials(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function isAllowedDownloadUrl(
  rawUrl: unknown,
  allowedOrigins: readonly string[] = resolveAllowedDownloadOrigins(),
): boolean {
  if (!isHttpsUrlNoCredentials(rawUrl)) return false;
  const parsed = new URL((rawUrl as string).trim());
  return allowedOrigins.includes(parsed.origin);
}

export function assertSemverMonotonic(
  currentTag: string | null | undefined,
  nextTag: string,
  opts: { allowRollback?: boolean } = {},
): { ok: true } | { ok: false; error: 'invalid_tag' | 'downgrade_blocked' } {
  if (!TAG.test(nextTag)) {
    return { ok: false, error: 'invalid_tag' };
  }
  if (currentTag && TAG.test(currentTag) && !opts.allowRollback && compareTags(nextTag, currentTag) < 0) {
    return { ok: false, error: 'downgrade_blocked' };
  }
  return { ok: true };
}

export interface ManifestFileInput {
  path?: unknown;
  sha256?: unknown;
  url?: unknown;
}

export interface ManifestIntegrityInput {
  version?: unknown;
  manifestSha256?: unknown;
  targetManifestSha256?: Record<string, unknown>;
  files?: ManifestFileInput[];
  downloadUrl?: unknown;
}

export function validateReleaseManifestIntegrity(
  manifest: ManifestIntegrityInput,
  allowedOrigins: readonly string[] = resolveAllowedDownloadOrigins(),
): { ok: true } | { ok: false; error: 'invalid_version' | 'invalid_sha256' | 'invalid_download_url' } {
  if (typeof manifest.version !== 'string' || !TAG.test(manifest.version)) {
    return { ok: false, error: 'invalid_version' };
  }
  if (manifest.manifestSha256 !== undefined && !isValidLowerSha256(manifest.manifestSha256)) {
    return { ok: false, error: 'invalid_sha256' };
  }
  if (manifest.targetManifestSha256 !== undefined) {
    for (const digest of Object.values(manifest.targetManifestSha256)) {
      if (!isValidLowerSha256(digest)) {
        return { ok: false, error: 'invalid_sha256' };
      }
    }
  }
  if (manifest.downloadUrl !== undefined && manifest.downloadUrl !== '' && !isAllowedDownloadUrl(manifest.downloadUrl, allowedOrigins)) {
    return { ok: false, error: 'invalid_download_url' };
  }
  if (Array.isArray(manifest.files)) {
    for (const file of manifest.files) {
      if (!isValidLowerSha256(file?.sha256)) {
        return { ok: false, error: 'invalid_sha256' };
      }
      if (file?.url !== undefined && file.url !== '' && !isAllowedDownloadUrl(file.url, allowedOrigins)) {
        return { ok: false, error: 'invalid_download_url' };
      }
    }
  }
  return { ok: true };
}
