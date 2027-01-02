import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BRANDING_ASSET_LIMITS,
  issueCustomBrandingEntitlement,
  validateBrandingAssetUrl,
  type CustomBrandingPackInput,
} from '../netlify/lib/custom-branding-pack-policy.mts';
import { type ReferralAttributionRecord } from '../netlify/lib/host-referral-program.mts';

const MACHINE_ID = '0123456789abcdef';
const REF_HASH = 'a'.repeat(64);
const SHA_GOOD = 'b'.repeat(64);

function samplePack(): CustomBrandingPackInput {
  return {
    machineId: MACHINE_ID,
    serverDisplayName: 'Aurora MU',
    assets: [
      {
        slot: 'logo',
        url: 'https://cdn.auroramu.example/brand/logo.png',
        sha256: SHA_GOOD,
        sizeBytes: 120_000,
        width: 256,
        height: 256,
      },
      {
        slot: 'banner',
        url: 'https://cdn.auroramu.example/brand/banner.webp',
        sha256: SHA_GOOD,
        sizeBytes: 500_000,
        width: 1280,
        height: 400,
      },
    ],
  };
}

test('HUB-W3-CUSTOM-BRANDING: fails closed without Milestone 1 or owner override, and unlocks with either', () => {
  const denied = issueCustomBrandingEntitlement({
    pack: samplePack(),
    referrerGoogleIdHash: REF_HASH,
    referralRecords: [],
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.error, 'branding_not_entitled');

  const qualifiedRecord: ReferralAttributionRecord = {
    attributionId: 'ref_123456789012',
    referralCode: 'ALPHA1',
    referrerGoogleIdHash: REF_HASH,
    referredGoogleIdHash: 'c'.repeat(64),
    referrerMachineId: MACHINE_ID,
    referredMachineId: 'fedcba9876543210',
    subnetHashMonthly: 'd'.repeat(64),
    status: 'qualified',
    observedSydneyDays: ['2026-12-28', '2026-12-29', '2026-12-30'],
    distinctDaysCount: 3,
    cumulativeOnlineHours: 7,
    realHumanLoginCount: 2,
    createdAtUtc: '2026-12-28T00:00:00Z',
    windowEndsAtUtc: '2027-01-11T00:00:00Z',
    qualifiedAtUtc: '2026-12-30T01:00:00Z',
    revocationReason: null,
  };

  const viaMilestone = issueCustomBrandingEntitlement({
    pack: samplePack(),
    referrerGoogleIdHash: REF_HASH,
    referralRecords: [qualifiedRecord],
  });
  // Unapproved 1-host custom-branding gift was removed by owner decision: only owner override unlocks it.
  assert.equal(viaMilestone.ok, false);
  if (!viaMilestone.ok) assert.equal(viaMilestone.error, 'branding_not_entitled');

  const viaOverride = issueCustomBrandingEntitlement({
    pack: samplePack(),
    ownerOverrideEnabled: true,
  });
  assert.equal(viaOverride.ok, true);
  if (viaOverride.ok) {
    assert.equal(viaOverride.entitlement.unlockedBy, 'owner_override');
  }

  const globalKill = issueCustomBrandingEntitlement({
    pack: samplePack(),
    ownerOverrideEnabled: true,
    globallyDisabled: true,
  });
  assert.equal(globalKill.ok, false);
  if (!globalKill.ok) assert.equal(globalKill.error, 'branding_globally_disabled');
});

test('HUB-W3-CUSTOM-BRANDING: rejects HTTP, GitHub/GitLab, private IPs, oversized files, and oversized dimensions', () => {
  assert.equal(validateBrandingAssetUrl('http://cdn.example.com/logo.png').ok, false);
  assert.equal(validateBrandingAssetUrl('https://127.0.0.1/logo.png').ok, false);

  const ghRes = validateBrandingAssetUrl('https://raw.githubusercontent.com/org/repo/main/logo.png');
  assert.equal(ghRes.ok, false);
  if (!ghRes.ok) assert.equal(ghRes.error, 'forbidden_code_host_url');

  const glRes = validateBrandingAssetUrl('https://gitlab.com/org/repo/-/raw/main/logo.png');
  assert.equal(glRes.ok, false);
  if (!glRes.ok) assert.equal(glRes.error, 'forbidden_code_host_url');

  const tooBigPack = samplePack();
  tooBigPack.assets[0].sizeBytes = BRANDING_ASSET_LIMITS.logo.maxBytes + 1;
  const bigRes = issueCustomBrandingEntitlement({ pack: tooBigPack, ownerOverrideEnabled: true });
  assert.equal(bigRes.ok, false);
  if (!bigRes.ok) assert.equal(bigRes.error, 'asset_too_large');

  const tooWidePack = samplePack();
  tooWidePack.assets[1].width = BRANDING_ASSET_LIMITS.banner.maxWidth + 1;
  const dimRes = issueCustomBrandingEntitlement({ pack: tooWidePack, ownerOverrideEnabled: true });
  assert.equal(dimRes.ok, false);
  if (!dimRes.ok) assert.equal(dimRes.error, 'asset_dimensions_exceeded');
});
