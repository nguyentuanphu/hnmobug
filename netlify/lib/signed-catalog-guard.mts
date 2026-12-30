// HUB-110-SIGNED-PRESET-AND-HDPACK-CATALOG: Pure TS Hub Signed Preset & Optional
// HD Asset Pack Catalog Guard: enforces Ed25519 signature, lowercase 64-hex SHA-256,
// minimum HNMO semver, HTTPS R2 URL allowlist, and Free/Starter/Pro/Enterprise tier gating
// before issuing a short-lived R2 download descriptor.
import { isAllowedDownloadUrl, isValidLowerSha256 } from './manifest-integrity.mts';
import type { HubPlanTier } from './season-entitlement-matrix.mts';
import { compareSemver, parseStrictSemver } from './version-compat.mts';

const KEY_ID_RE = /^[0-9a-f]{16}$/;
export const DEFAULT_CATALOG_DESCRIPTOR_TTL_MS = 5 * 60 * 1000;

const TIER_RANK: Record<HubPlanTier, number> = {
  Free: 0,
  Starter: 1,
  Pro: 2,
  Enterprise: 3,
};

export type SignedCatalogKind = 'balance-preset' | 'seasonal-event' | 'hd-texture-pack';

export interface SignedCatalogEntry {
  id: string;
  kind: SignedCatalogKind;
  titleEn: string;
  titleVi: string;
  version: string;
  minHnmoVersion: string;
  requiredTier: HubPlanTier;
  sha256: string;
  signatureVerified: boolean;
  signatureKeyId: string | null;
  r2Url: string;
}

export interface CatalogDownloadDescriptor {
  entryId: string;
  kind: SignedCatalogKind;
  version: string;
  sha256: string;
  signatureKeyId: string;
  downloadUrl: string;
  expiresAt: string;
}

export type CatalogAccessResult =
  | {
      ok: true;
      descriptor: CatalogDownloadDescriptor;
    }
  | {
      ok: false;
      status: 400 | 403;
      error:
        | 'unsigned_entry_rejected'
        | 'invalid_checksum'
        | 'invalid_version'
        | 'version_below_minimum'
        | 'tier_not_entitled'
        | 'disallowed_download_url';
    };

export function requestSignedCatalogDownload(params: {
  entry: SignedCatalogEntry;
  hostVersion: string;
  hostTier: HubPlanTier;
  allowedOrigins?: readonly string[];
  ttlMs?: number;
  now?: Date;
}): CatalogAccessResult {
  const { entry } = params;

  if (!entry.signatureVerified || !entry.signatureKeyId || !KEY_ID_RE.test(entry.signatureKeyId)) {
    return { ok: false, status: 403, error: 'unsigned_entry_rejected' };
  }
  if (!isValidLowerSha256(entry.sha256)) {
    return { ok: false, status: 400, error: 'invalid_checksum' };
  }

  const parsedHost = parseStrictSemver(params.hostVersion);
  const parsedMin = parseStrictSemver(entry.minHnmoVersion);
  const parsedEntryVer = parseStrictSemver(entry.version);
  if (!parsedHost || !parsedMin || !parsedEntryVer) {
    return { ok: false, status: 400, error: 'invalid_version' };
  }
  if (compareSemver(parsedHost, parsedMin) < 0) {
    return { ok: false, status: 403, error: 'version_below_minimum' };
  }

  if (TIER_RANK[params.hostTier] < TIER_RANK[entry.requiredTier]) {
    return { ok: false, status: 403, error: 'tier_not_entitled' };
  }

  if (!isAllowedDownloadUrl(entry.r2Url, params.allowedOrigins)) {
    return { ok: false, status: 400, error: 'disallowed_download_url' };
  }

  const nowMs = (params.now ?? new Date()).getTime();
  const ttlMs = Math.max(1000, Math.min(params.ttlMs ?? DEFAULT_CATALOG_DESCRIPTOR_TTL_MS, DEFAULT_CATALOG_DESCRIPTOR_TTL_MS));
  return {
    ok: true,
    descriptor: {
      entryId: entry.id,
      kind: entry.kind,
      version: entry.version,
      sha256: entry.sha256,
      signatureKeyId: entry.signatureKeyId,
      downloadUrl: entry.r2Url,
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
    },
  };
}
