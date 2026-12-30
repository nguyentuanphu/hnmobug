// HUB-W3-CUSTOM-BRANDING-PACK-API:
// Hub-side Custom Server Branding Policy & Signed Entitlement.
// Unlocked at Referral Milestone 1 (tier_1_brand_and_hd / 'custom-branding') OR explicit Hub owner override.
// Validates HTTPS-only logo/banner/icon URLs, max file size & dimensions, rejects GitHub/GitLab/HTTP/private URLs.

import { createHash } from 'node:crypto';
import { validateAlertWebhookUrl } from './alert-webhook.mts';
import { isValidLowerSha256 } from './manifest-integrity.mts';
import {
  computeHostReferralRewards,
  type ReferralAttributionRecord,
} from './host-referral-program.mts';

export const CUSTOM_BRANDING_FEATURE_ID = 'custom-branding';
export const MAX_BRANDING_URL_LENGTH = 512;

export const BRANDING_ASSET_LIMITS = {
  logo: { maxBytes: 512 * 1024, maxWidth: 512, maxHeight: 512 },
  banner: { maxBytes: 2 * 1024 * 1024, maxWidth: 1920, maxHeight: 600 },
  icon: { maxBytes: 256 * 1024, maxWidth: 256, maxHeight: 256 },
} as const;

export type BrandingAssetSlot = keyof typeof BRANDING_ASSET_LIMITS;

const FORBIDDEN_CODE_HOST_RE = /(?:^|\.)(?:github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org)$/i;

export interface BrandingAssetSpec {
  slot: BrandingAssetSlot;
  url: string;
  sha256: string;
  sizeBytes: number;
  width: number;
  height: number;
}

export interface CustomBrandingPackInput {
  machineId: string;
  serverDisplayName: string;
  assets: BrandingAssetSpec[];
}

export interface SignedBrandingEntitlement {
  schemaVersion: 1;
  featureId: typeof CUSTOM_BRANDING_FEATURE_ID;
  machineId: string;
  unlockedBy: 'referral_milestone_1' | 'owner_override';
  serverDisplayName: string;
  assets: BrandingAssetSpec[];
  contentDigestSha256: string;
  issuedAtUtc: string;
  expiresAtUtc: string;
}

export type BrandingPolicyResult =
  | { ok: true; entitlement: SignedBrandingEntitlement }
  | {
      ok: false;
      status: 400 | 403;
      error:
        | 'branding_not_entitled'
        | 'branding_globally_disabled'
        | 'invalid_machine_id'
        | 'invalid_server_name'
        | 'empty_assets'
        | 'duplicate_asset_slot'
        | 'invalid_asset_url'
        | 'forbidden_code_host_url'
        | 'invalid_asset_checksum'
        | 'asset_too_large'
        | 'asset_dimensions_exceeded';
    };

export function validateBrandingAssetUrl(
  rawUrl: unknown,
): { ok: true; url: string } | { ok: false; error: 'invalid_asset_url' | 'forbidden_code_host_url' } {
  if (typeof rawUrl !== 'string') return { ok: false, error: 'invalid_asset_url' };
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_BRANDING_URL_LENGTH) {
    return { ok: false, error: 'invalid_asset_url' };
  }
  const checked = validateAlertWebhookUrl(trimmed);
  if (!checked.ok) {
    return { ok: false, error: 'invalid_asset_url' };
  }
  if (FORBIDDEN_CODE_HOST_RE.test(checked.url.hostname)) {
    return { ok: false, error: 'forbidden_code_host_url' };
  }
  return { ok: true, url: checked.url.toString() };
}

export function validateBrandingAssetSpec(
  asset: BrandingAssetSpec,
): { ok: true; normalized: BrandingAssetSpec } | {
  ok: false;
  error:
    | 'invalid_asset_url'
    | 'forbidden_code_host_url'
    | 'invalid_asset_checksum'
    | 'asset_too_large'
    | 'asset_dimensions_exceeded';
} {
  const limits = BRANDING_ASSET_LIMITS[asset.slot];
  if (!limits) return { ok: false, error: 'invalid_asset_url' };

  const urlCheck = validateBrandingAssetUrl(asset.url);
  if (!urlCheck.ok) return urlCheck;

  if (!isValidLowerSha256(asset.sha256)) {
    return { ok: false, error: 'invalid_asset_checksum' };
  }

  if (
    !Number.isInteger(asset.sizeBytes) ||
    asset.sizeBytes <= 0 ||
    asset.sizeBytes > limits.maxBytes
  ) {
    return { ok: false, error: 'asset_too_large' };
  }

  if (
    !Number.isInteger(asset.width) ||
    !Number.isInteger(asset.height) ||
    asset.width <= 0 ||
    asset.height <= 0 ||
    asset.width > limits.maxWidth ||
    asset.height > limits.maxHeight
  ) {
    return { ok: false, error: 'asset_dimensions_exceeded' };
  }

  return {
    ok: true,
    normalized: {
      slot: asset.slot,
      url: urlCheck.url,
      sha256: asset.sha256,
      sizeBytes: asset.sizeBytes,
      width: asset.width,
      height: asset.height,
    },
  };
}

export function issueCustomBrandingEntitlement(params: {
  pack: CustomBrandingPackInput;
  referrerGoogleIdHash?: string;
  referralRecords?: readonly ReferralAttributionRecord[];
  ownerOverrideEnabled?: boolean;
  globallyDisabled?: boolean;
  ttlDays?: number;
  now?: Date;
}): BrandingPolicyResult {
  if (params.globallyDisabled) {
    return { ok: false, status: 403, error: 'branding_globally_disabled' };
  }

  const machineId = params.pack.machineId.trim().toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(machineId)) {
    return { ok: false, status: 400, error: 'invalid_machine_id' };
  }

  let unlockedBy: 'referral_milestone_1' | 'owner_override' | null = null;
  if (params.ownerOverrideEnabled === true) {
    unlockedBy = 'owner_override';
  } else if (params.referrerGoogleIdHash && params.referralRecords) {
    const rewards = computeHostReferralRewards(
      params.referralRecords,
      params.referrerGoogleIdHash,
    );
    if (rewards.unlockedFeatures.includes(CUSTOM_BRANDING_FEATURE_ID)) {
      unlockedBy = 'referral_milestone_1';
    }
  }

  if (!unlockedBy) {
    return { ok: false, status: 403, error: 'branding_not_entitled' };
  }

  const serverDisplayName = params.pack.serverDisplayName.trim();
  if (!serverDisplayName || serverDisplayName.length > 64) {
    return { ok: false, status: 400, error: 'invalid_server_name' };
  }

  if (!Array.isArray(params.pack.assets) || params.pack.assets.length === 0) {
    return { ok: false, status: 400, error: 'empty_assets' };
  }

  const seenSlots = new Set<BrandingAssetSlot>();
  const normalizedAssets: BrandingAssetSpec[] = [];
  for (const rawAsset of params.pack.assets) {
    if (seenSlots.has(rawAsset.slot)) {
      return { ok: false, status: 400, error: 'duplicate_asset_slot' };
    }
    seenSlots.add(rawAsset.slot);
    const checked = validateBrandingAssetSpec(rawAsset);
    if (!checked.ok) {
      return { ok: false, status: 400, error: checked.error };
    }
    normalizedAssets.push(checked.normalized);
  }

  normalizedAssets.sort((a, b) => a.slot.localeCompare(b.slot));

  const now = params.now ?? new Date();
  const ttlDays = Math.max(1, Math.min(30, params.ttlDays ?? 14));
  const expiresAt = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000);
  const contentDigestSha256 = createHash('sha256')
    .update(JSON.stringify({ machineId, serverDisplayName, assets: normalizedAssets }))
    .digest('hex');

  return {
    ok: true,
    entitlement: {
      schemaVersion: 1,
      featureId: CUSTOM_BRANDING_FEATURE_ID,
      machineId,
      unlockedBy,
      serverDisplayName,
      assets: normalizedAssets,
      contentDigestSha256,
      issuedAtUtc: now.toISOString(),
      expiresAtUtc: expiresAt.toISOString(),
    },
  };
}
