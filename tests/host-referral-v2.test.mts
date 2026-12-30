import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_OFF_CATALOG_FEATURE_IDS,
  evaluateHostFeatures,
} from '../netlify/lib/features.mts';
import {
  defaultHostReferralV2Config,
  MS_STUDIO_AND_CUSTOM_SWITCHES,
  projectHostReferralV2,
  recordClampedUptimeHeartbeat,
  type ReferralV2Attribution,
} from '../netlify/lib/host-referral.mts';

const HOST_ID = '0123456789abcdef';

test('MS-AF-01: map-studio:enabled + 5 custom:* switches default OFF in feature catalog and referral v2', () => {
  for (const sw of MS_STUDIO_AND_CUSTOM_SWITCHES) {
    assert.ok(DEFAULT_OFF_CATALOG_FEATURE_IDS.includes(sw), `${sw} must be in DEFAULT_OFF_CATALOG_FEATURE_IDS`);
  }

  const featureEval = evaluateHostFeatures(
    { enforceFeatureGates: false, globalDisable: [], hostOverrides: {} },
    HOST_ID,
    [],
  );
  for (const sw of MS_STUDIO_AND_CUSTOM_SWITCHES) {
    assert.equal(featureEval.enabledFeatures.includes(sw), false);
  }

  const cfg = defaultHostReferralV2Config();
  assert.equal(cfg.enabled, false);
  const proj = projectHostReferralV2({ config: cfg, records: [], hostId: HOST_ID });
  assert.equal(proj.enabled, false);
  assert.equal(proj.currentTier, 'none');
  assert.equal(proj.unlockedSwitches['map-studio:enabled'], false);
});

test('MS-AF-01: clamped uptime prevents clock-jump spoofing and periodic lease caps signedPackLeaseExpiresAtUtc', () => {
  const cfg = {
    ...defaultHostReferralV2Config(),
    enabled: true,
    rewardValidityMode: 'periodic' as const,
    periodicDurationDays: 30 as const,
    signedPackLeaseTtlDays: 30,
  };

  const t0 = new Date('2026-12-01T00:00:00Z');
  let rec: ReferralV2Attribution = {
    attributionId: 'ref_100000000001',
    referrerGoogleIdHash: 'a'.repeat(64),
    referredGoogleIdHash: 'b'.repeat(64),
    referrerMachineId: HOST_ID,
    referredMachineId: '1111222233334444',
    stage: 'installed',
    observedSydneyDays: [],
    uptimeHours: 0,
    realHumanLogins: 0,
    lastHeartbeatAtUtc: t0.toISOString(),
    installedAtUtc: t0.toISOString(),
    windowEndsAtUtc: new Date(t0.getTime() + 14 * 86400_000).toISOString(),
    qualifiedAtUtc: null,
    revocationReason: null,
  };

  // Only 2 real hours elapsed, but client claims 20 hours -> clamped to 2!
  const t2h = new Date(t0.getTime() + 2 * 3600_000);
  rec = recordClampedUptimeHeartbeat({
    config: cfg,
    record: rec,
    reportedHoursDelta: 20,
    realHumanLoginsDelta: 1,
    now: t2h,
  });
  assert.equal(rec.stage, 'verifying');
  assert.equal(rec.uptimeHours, 2);

  // Build 3 qualified hosts for Tier 2 (map-studio:enabled)
  const qualified3: ReferralV2Attribution[] = Array.from({ length: 3 }, (_, i) => ({
    ...rec,
    attributionId: `ref_20000000000${i}`,
    referredMachineId: `${i + 1}`.padStart(16, '0'),
    stage: 'qualified',
    uptimeHours: 24,
    qualifiedAtUtc: '2026-12-10T00:00:00Z',
  }));

  // At 2026-12-25 (15 days after qualification), periodic 30d reward ends 2027-01-09,
  // so signedPackLeaseExpiresAtUtc (normally +30d = 2027-01-24) is capped to 2027-01-09!
  const dec25 = new Date('2026-12-25T00:00:00Z');
  const proj = projectHostReferralV2({
    config: cfg,
    records: qualified3,
    hostId: HOST_ID,
    now: dec25,
  });
  assert.equal(proj.currentTier, 'tier_2_map_studio');
  assert.equal(proj.unlockedSwitches['map-studio:enabled'], true);
  assert.equal(proj.unlockedSwitches['custom:titles-and-crest-glow'], false);
  assert.equal(proj.rewardExpiresAtUtc, '2027-01-09T00:00:00.000Z');
  assert.equal(proj.signedPackLeaseExpiresAtUtc, '2027-01-09T00:00:00.000Z');

  // Instant revoke drops all unlocks immediately
  const revokedProj = projectHostReferralV2({
    config: { ...cfg, revokedHosts: [HOST_ID] },
    records: qualified3,
    hostId: HOST_ID,
    now: dec25,
  });
  assert.equal(revokedProj.enabled, false);
  assert.equal(revokedProj.unlockedSwitches['map-studio:enabled'], false);
});
