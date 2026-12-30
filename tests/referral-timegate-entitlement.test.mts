import test from 'node:test';
import assert from 'node:assert/strict';

import referralEntitlementFn from '../netlify/functions/referral-entitlement.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem } from '../netlify/lib/keys.mts';
import { hashGoogleAccountId } from '../netlify/lib/host-referral-program.mts';
import {
  accumulateReferralUptime,
  defaultReferralTimeGateConfig,
  evaluateReferralTierEntitlements,
  installReferralTimeGate,
  REFERRAL_TIMEGATE_CONFIG_KEY,
  REFERRAL_TIMEGATE_RECORDS_KEY,
  revokeReferralEntitlementInstant,
  signReferralEntitlement,
  toggleReferralProgramSwitch,
  verifyReferralEntitlement,
  type ReferralTimeGateRecord,
} from '../netlify/lib/referral-timegate-entitlement.mts';
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const REF_M = '0123456789abcdef';
const NEW_M1 = '1111222233334444';

test('HUB-110-W5-REFERRAL-TIMEGATE: defaults OFF (fail-closed) in engine and GET /api/referral-entitlement', async () => {
  const cfg = defaultReferralTimeGateConfig();
  assert.equal(cfg.enabled, false);

  const denied = evaluateReferralTierEntitlements({
    config: cfg,
    records: [],
    machineId: REF_M,
  });
  assert.equal(denied.programEnabled, false);
  assert.deepEqual(denied.activeFeatures, []);
  assert.equal(denied.tiers.every((t) => t.enabled === false), true);

  const store = memoryStore();
  useStoreForTests(store);
  const res = await referralEntitlementFn(
    new Request(`https://hnmo.au/api/referral-entitlement?machine=${REF_M}`),
  );
  assert.equal(res.status, 403);
  const body = (await res.json()) as { error: string; enabled: boolean };
  assert.equal(body.error, 'referral_program_disabled');
  assert.equal(body.enabled, false);
  useStoreForTests(null);
});

test('HUB-110-W5-REFERRAL-TIMEGATE: Installed -> Verifying -> Qualified lifecycle, anti-abuse, and Ed25519 sign/verify', () => {
  const cfg = toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true);
  const gRef = hashGoogleAccountId('ref-acc', 'salt');
  const gNew = hashGoogleAccountId('new-acc', 'salt');

  // Self-referral blocked (same google or same machine)
  const selfGoogle = installReferralTimeGate({
    config: cfg,
    existingRecords: [],
    attributionId: 'ref_100000000001',
    referrerGoogleIdHash: gRef,
    referredGoogleIdHash: gRef,
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_M,
    referredMachineId: NEW_M1,
  });
  assert.equal(selfGoogle.ok, false);
  if (!selfGoogle.ok) assert.equal(selfGoogle.error, 'self_referral');

  const d1 = new Date('2026-12-01T01:00:00Z');
  const d2 = new Date('2026-12-02T01:00:00Z');
  const d3 = new Date('2026-12-03T01:00:00Z');

  const installed = installReferralTimeGate({
    config: cfg,
    existingRecords: [],
    attributionId: 'ref_100000000001',
    referrerGoogleIdHash: gRef,
    referredGoogleIdHash: gNew,
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_M,
    referredMachineId: NEW_M1,
    now: d1,
  });
  assert.equal(installed.ok, true);
  if (!installed.ok) return;
  assert.equal(installed.record.stage, 'Installed');

  // Day 1 -> Verifying
  const u1 = accumulateReferralUptime({
    config: cfg,
    records: [installed.record],
    attributionId: installed.record.attributionId,
    uptimeHoursDelta: 3,
    realHumanLoginsDelta: 1,
    now: d1,
  });
  assert.equal(u1.ok, true);
  if (!u1.ok) return;
  assert.equal(u1.record.stage, 'Verifying');

  // Day 2 -> still Verifying
  const u2 = accumulateReferralUptime({
    config: cfg,
    records: [u1.record],
    attributionId: installed.record.attributionId,
    uptimeHoursDelta: 2.5,
    realHumanLoginsDelta: 0,
    now: d2,
  });
  assert.equal(u2.ok, true);
  if (!u2.ok) return;
  assert.equal(u2.record.stage, 'Verifying');

  // Day 3 -> Qualified (3 distinct days, 6.5h >= 6h, >= 1 human)
  const u3 = accumulateReferralUptime({
    config: cfg,
    records: [u2.record],
    attributionId: installed.record.attributionId,
    uptimeHoursDelta: 1,
    realHumanLoginsDelta: 0,
    now: d3,
  });
  assert.equal(u3.ok, true);
  if (!u3.ok) return;
  assert.equal(u3.record.stage, 'Qualified');

  const ent = evaluateReferralTierEntitlements({
    config: cfg,
    records: [u3.record],
    machineId: REF_M,
    now: d3,
  });
  assert.equal(ent.tiers[0].enabled, true);
  assert.equal(ent.tiers[0].expiryPolicy, 'permanent');
  assert.equal(ent.tiers[0].expiresAtUtc, null);
  assert.ok(ent.activeFeatures.includes('custom-branding'));

  // Ed25519 sign & verify + tamper detection
  const key = makeLicenceKey();
  const signed = signReferralEntitlement(ent, privatePem(key));
  assert.equal(verifyReferralEntitlement(signed, [key.publicPem]), true);

  const tampered = structuredClone(signed);
  tampered.payload.tiers[3].enabled = true;
  assert.equal(verifyReferralEntitlement(tampered, [key.publicPem]), false);
});

test('HUB-110-W5-REFERRAL-TIMEGATE: enforces Permanent vs 30/90-day expiry and Hub instant toggle/revoke', async () => {
  const cfg = toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true);
  const gRef = hashGoogleAccountId('ref-acc', 'salt');
  const baseTime = new Date('2026-10-01T00:00:00Z');

  const records: ReferralTimeGateRecord[] = Array.from({ length: 5 }, (_, idx) => ({
    attributionId: `ref_20000000000${idx}`,
    referrerGoogleIdHash: gRef,
    referredGoogleIdHash: hashGoogleAccountId(`new-${idx}`, 'salt'),
    referrerMachineId: REF_M,
    referredMachineId: `${idx + 1}`.padStart(16, '0'),
    stage: 'Qualified',
    observedSydneyDays: ['2026-09-29', '2026-09-30', '2026-10-01'],
    activeUptimeHours: 8,
    realHumanLogins: 2,
    installedAtUtc: '2026-09-29T00:00:00Z',
    windowEndsAtUtc: '2026-10-13T00:00:00Z',
    qualifiedAtUtc: baseTime.toISOString(),
    revocationReason: null,
  }));

  // At +35 days: Tier 1 (permanent) active, Tier 2 (30d) EXPIRED, Tier 3 (90d) active!
  const day35 = new Date(baseTime.getTime() + 35 * 24 * 60 * 60 * 1000);
  const entDay35 = evaluateReferralTierEntitlements({
    config: cfg,
    records,
    machineId: REF_M,
    now: day35,
  });
  assert.equal(entDay35.tiers[0].enabled, true); // Tier 1 permanent
  assert.equal(entDay35.tiers[1].enabled, false); // Tier 2 30d expired
  assert.equal(entDay35.tiers[2].enabled, true); // Tier 3 90d still active

  // At +95 days: Tier 1 still active (permanent), Tier 2 & Tier 3 expired!
  const day95 = new Date(baseTime.getTime() + 95 * 24 * 60 * 60 * 1000);
  const entDay95 = evaluateReferralTierEntitlements({
    config: cfg,
    records,
    machineId: REF_M,
    now: day95,
  });
  assert.equal(entDay95.tiers[0].enabled, true);
  assert.equal(entDay95.tiers[1].enabled, false);
  assert.equal(entDay95.tiers[2].enabled, false);

  // Instant revoke immediately fails closed
  const revoked = revokeReferralEntitlementInstant({
    config: cfg,
    records,
    machineId: REF_M,
    reason: 'abuse_suspended',
    now: day35,
  });
  const entRevoked = evaluateReferralTierEntitlements({
    config: revoked.config,
    records: revoked.records,
    machineId: REF_M,
    now: day35,
  });
  assert.equal(entRevoked.revoked, true);
  assert.deepEqual(entRevoked.activeFeatures, []);

  // API endpoint returns 200 signed envelope when enabled & valid
  const store = memoryStore();
  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, cfg as never);
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_KEY, records as never);
  useStoreForTests(store);
  const okRes = await referralEntitlementFn(
    new Request(`https://hnmo.au/api/referral-entitlement?machine=${REF_M}`),
  );
  assert.equal(okRes.status, 200);
  const okBody = (await okRes.json()) as {
    payload: { machineId: string };
    signatureBase64: string;
    publicKeyPem: string;
  };
  assert.equal(
    verifyReferralEntitlement(
      { payload: okBody.payload as never, signatureBase64: okBody.signatureBase64 },
      [okBody.publicKeyPem],
    ),
    true,
  );
  useStoreForTests(null);
});
