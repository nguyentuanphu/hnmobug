import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_OFF_CATALOG_FEATURE_IDS,
  evaluateHostFeatures,
} from '../netlify/lib/features.mts';
import {
  resolveOwnerAlertsConfig,
  type AlertFetchFn,
} from '../netlify/lib/download-analytics-and-owner-alerts.mts';
import {
  bindReferralAttribution,
  computeHostReferralRewards,
  defaultHostReferralProgramConfig,
  hashGoogleAccountId,
  hashMonthlySubnet,
  recordReferralTelemetryHeartbeat,
  REFERRAL_PROGRAM_FEATURE_ID,
  revokeReferralAttribution,
  type ReferralAttributionRecord,
} from '../netlify/lib/host-referral-program.mts';

const REF_MACHINE = '0123456789abcdef';
const NEW_MACHINE_1 = '1111222233334444';
const NEW_MACHINE_2 = '2222333344445555';
const NEW_MACHINE_3 = '3333444455556666';

test('HUB-111-REFERRAL: default OFF (fail-closed) in both feature catalog and referral engine', async () => {
  assert.ok(DEFAULT_OFF_CATALOG_FEATURE_IDS.includes(REFERRAL_PROGRAM_FEATURE_ID));
  const featureEval = evaluateHostFeatures(
    { enforceFeatureGates: false, globalDisable: [], hostOverrides: {} },
    REF_MACHINE,
    [],
  );
  assert.equal(featureEval.enabledFeatures.includes(REFERRAL_PROGRAM_FEATURE_ID), false);

  const cfg = defaultHostReferralProgramConfig();
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.defaultEnabled, false);

  const g1 = hashGoogleAccountId('google-ref', 'salt');
  const g2 = hashGoogleAccountId('google-new', 'salt');
  const sub = hashMonthlySubnet('203.0.113.10', 'monthly-salt');

  const bindRes = bindReferralAttribution({
    config: cfg,
    existingRecords: [],
    referralCode: 'ALPHA1',
    referrerGoogleIdHash: g1,
    referredGoogleIdHash: g2,
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_MACHINE,
    referredMachineId: NEW_MACHINE_1,
    subnetHashMonthly: sub,
  });
  assert.equal(bindRes.ok, false);
  if (!bindRes.ok) assert.equal(bindRes.error, 'referral_program_disabled');

  const hbRes = await recordReferralTelemetryHeartbeat({
    config: cfg,
    records: [],
    attributionId: 'ref_123456789012',
    onlineHoursDelta: 6,
    realHumanLoginsDelta: 1,
  });
  assert.equal(hbRes.ok, false);
  if (!hbRes.ok) assert.equal(hbRes.error, 'referral_program_disabled');
});

test('HUB-111-REFERRAL: enforces verified Google, anti-self-referral, duplicate machine, and subnet collision', () => {
  const cfg = { ...defaultHostReferralProgramConfig(), enabled: true };
  const g1 = hashGoogleAccountId('google-ref', 'salt');
  const g2 = hashGoogleAccountId('google-new', 'salt');
  const sub1 = hashMonthlySubnet('198.51.100.12', 'monthly-salt');
  const sub2 = hashMonthlySubnet('203.0.113.55', 'monthly-salt');

  // Unverified Google rejected
  const unverified = bindReferralAttribution({
    config: cfg,
    existingRecords: [],
    referralCode: 'ALPHA1',
    referrerGoogleIdHash: g1,
    referredGoogleIdHash: g2,
    referrerGoogleVerified: true,
    referredGoogleVerified: false,
    referrerMachineId: REF_MACHINE,
    referredMachineId: NEW_MACHINE_1,
    subnetHashMonthly: sub1,
  });
  assert.equal(unverified.ok, false);
  if (!unverified.ok) assert.equal(unverified.error, 'unverified_google');

  // Same Google account rejected (self-referral)
  const sameGoogle = bindReferralAttribution({
    config: cfg,
    existingRecords: [],
    referralCode: 'ALPHA1',
    referrerGoogleIdHash: g1,
    referredGoogleIdHash: g1,
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_MACHINE,
    referredMachineId: NEW_MACHINE_1,
    subnetHashMonthly: sub1,
  });
  assert.equal(sameGoogle.ok, false);
  if (!sameGoogle.ok) assert.equal(sameGoogle.error, 'self_referral');

  // Same machineId rejected (self-referral)
  const sameMachine = bindReferralAttribution({
    config: cfg,
    existingRecords: [],
    referralCode: 'ALPHA1',
    referrerGoogleIdHash: g1,
    referredGoogleIdHash: g2,
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_MACHINE,
    referredMachineId: REF_MACHINE,
    subnetHashMonthly: sub1,
  });
  assert.equal(sameMachine.ok, false);
  if (!sameMachine.ok) assert.equal(sameMachine.error, 'self_referral');

  // Valid binding succeeds with 14-day welcome bonus (autoChargeOnExpiry=false)
  const valid = bindReferralAttribution({
    config: cfg,
    existingRecords: [],
    referralCode: 'ALPHA1',
    referrerGoogleIdHash: g1,
    referredGoogleIdHash: g2,
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_MACHINE,
    referredMachineId: NEW_MACHINE_1,
    subnetHashMonthly: sub1,
  });
  assert.equal(valid.ok, true);
  if (!valid.ok) return;
  assert.equal(valid.value.record.status, 'observing');
  assert.equal(valid.value.welcomeBonus.trialDays, 14);
  assert.equal(valid.value.welcomeBonus.autoChargeOnExpiry, false);

  // Duplicate referred machine rejected
  const dupMachine = bindReferralAttribution({
    config: cfg,
    existingRecords: [valid.value.record],
    referralCode: 'ALPHA1',
    referrerGoogleIdHash: g1,
    referredGoogleIdHash: hashGoogleAccountId('google-other', 'salt'),
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_MACHINE,
    referredMachineId: NEW_MACHINE_1,
    subnetHashMonthly: sub2,
  });
  assert.equal(dupMachine.ok, false);
  if (!dupMachine.ok) assert.equal(dupMachine.error, 'duplicate_machine');

  // Same monthly subnet for same referrer triggers pending_review
  const subnetCollision = bindReferralAttribution({
    config: cfg,
    existingRecords: [valid.value.record],
    referralCode: 'ALPHA1',
    referrerGoogleIdHash: g1,
    referredGoogleIdHash: hashGoogleAccountId('google-other2', 'salt'),
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_MACHINE,
    referredMachineId: NEW_MACHINE_2,
    subnetHashMonthly: sub1,
  });
  assert.equal(subnetCollision.ok, true);
  if (subnetCollision.ok) {
    assert.equal(subnetCollision.value.record.status, 'pending_review');
  }
});

test('HUB-111-REFERRAL: 3-day / 6h / >=1 real human threshold, bot exclusion, owner alert, milestones (1/3/5/10), and clawback', async () => {
  const cfg = { ...defaultHostReferralProgramConfig(), enabled: true };
  const gRef = hashGoogleAccountId('google-ref', 'salt');
  const gNew = hashGoogleAccountId('google-new', 'salt');
  const sub = hashMonthlySubnet('203.0.113.10', 'monthly-salt');

  const d1 = new Date('2026-12-01T01:00:00Z');
  const d2 = new Date('2026-12-02T01:00:00Z');
  const d3 = new Date('2026-12-03T01:00:00Z');

  const bound = bindReferralAttribution({
    config: cfg,
    existingRecords: [],
    referralCode: 'FOUNDER1',
    referrerGoogleIdHash: gRef,
    referredGoogleIdHash: gNew,
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_MACHINE,
    referredMachineId: NEW_MACHINE_1,
    subnetHashMonthly: sub,
    now: d1,
  });
  assert.equal(bound.ok, true);
  if (!bound.ok) return;
  let records: ReferralAttributionRecord[] = [bound.value.record];

  // Day 1: 3h + bot-only login (excluded!) -> not qualified
  const step1 = await recordReferralTelemetryHeartbeat({
    config: cfg,
    records,
    attributionId: bound.value.record.attributionId,
    onlineHoursDelta: 3,
    realHumanLoginsDelta: 5,
    isBotTraffic: true,
    now: d1,
  });
  assert.equal(step1.ok, true);
  if (!step1.ok) return;
  assert.equal(step1.value.newlyQualified, false);
  assert.equal(step1.value.record.realHumanLoginCount, 0);
  records = [step1.value.record];

  // Day 2: 3h + 1 real human login (2 days total < 3 days) -> still observing
  const step2 = await recordReferralTelemetryHeartbeat({
    config: cfg,
    records,
    attributionId: bound.value.record.attributionId,
    onlineHoursDelta: 3,
    realHumanLoginsDelta: 1,
    now: d2,
  });
  assert.equal(step2.ok, true);
  if (!step2.ok) return;
  assert.equal(step2.value.newlyQualified, false);
  assert.equal(step2.value.record.distinctDaysCount, 2);
  records = [step2.value.record];

  // Day 3: 0.5h -> reaches 3 distinct days, 6.5h >= 6h, 1 real human -> QUALIFIED + owner alert!
  const alertPayloads: string[] = [];
  const fetchSpy: AlertFetchFn = async (_url, init) => {
    alertPayloads.push(String(init?.body ?? ''));
    return new Response('ok', { status: 200 });
  };
  const alertsConfig = resolveOwnerAlertsConfig({
    HNMO_OWNER_DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/111/secret',
  });

  const step3 = await recordReferralTelemetryHeartbeat({
    config: cfg,
    records,
    attributionId: bound.value.record.attributionId,
    onlineHoursDelta: 0.5,
    realHumanLoginsDelta: 0,
    now: d3,
    alertsConfig,
    alertFetchFn: fetchSpy,
  });
  assert.equal(step3.ok, true);
  if (!step3.ok) return;
  assert.equal(step3.value.newlyQualified, true);
  assert.equal(step3.value.record.status, 'qualified');
  assert.deepEqual(step3.value.rewards.unlockedTiers, ['tier_1_brand_and_hd']);
  assert.ok(step3.value.rewards.unlockedFeatures.includes('custom-branding'));
  assert.equal(alertPayloads.length, 1);
  assert.match(alertPayloads[0], /referral_host_qualified/);

  // Clawback revokes tier_1 unlock
  const revoked = revokeReferralAttribution({
    config: cfg,
    records: [step3.value.record],
    attributionId: step3.value.record.attributionId,
    reason: 'account_unlinked',
  });
  assert.equal(revoked.ok, true);
  if (revoked.ok) {
    assert.equal(revoked.value.record.status, 'revoked');
    assert.equal(revoked.value.rewards.qualifiedCount, 0);
    assert.deepEqual(revoked.value.rewards.unlockedTiers, []);
  }

  // Milestone ladder 1 / 3 / 5 / 10 verification
  const mkQualified = (idx: number): ReferralAttributionRecord => ({
    ...bound.value.record,
    attributionId: `ref_00000000000${idx}`,
    referredMachineId: `${idx}`.padStart(16, '0'),
    status: 'qualified',
    qualifiedAtUtc: d3.toISOString(),
  });
  const tenQualified = Array.from({ length: 10 }, (_, i) => mkQualified(i + 1));
  const tier10 = computeHostReferralRewards(tenQualified, gRef);
  assert.equal(tier10.qualifiedCount, 10);
  assert.deepEqual(tier10.unlockedTiers, [
    'tier_1_brand_and_hd',
    'tier_3_engagement_early_access',
    'tier_5_ai_transmog_scale',
    'tier_10_founding_partner',
  ]);
  assert.equal(tier10.raisedFreePlayerCap, 25);
  assert.equal(tier10.raisedFreeSeasonCap, 2);
  assert.ok(tier10.unlockedFeatures.includes('homepage-spotlight'));

  // Monthly cap (10/month) blocks 11th binding in same month
  const eleventh = bindReferralAttribution({
    config: cfg,
    existingRecords: tenQualified,
    referralCode: 'FOUNDER1',
    referrerGoogleIdHash: gRef,
    referredGoogleIdHash: hashGoogleAccountId('google-11th', 'salt'),
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_MACHINE,
    referredMachineId: NEW_MACHINE_3,
    subnetHashMonthly: sub,
    now: d3,
  });
  assert.equal(eleventh.ok, false);
  if (!eleventh.ok) assert.equal(eleventh.error, 'monthly_cap_exceeded');
});
