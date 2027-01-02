import assert from 'node:assert/strict';
import test from 'node:test';

import { makeLicenceKey, privatePem } from '../netlify/lib/keys.mts';
import {
  defaultOwnerSwitchRegistryState,
  evaluateHostHmbEntitlements,
  HMB_FEATURE_KEYS,
  issuePerHostTestGrant,
  OWNER_SWITCH_REGISTRY,
  verifyPerHostTestGrant,
} from '../netlify/lib/owner-switch-registry.mts';
import {
  evaluateReferralTierEntitlements,
  type ReferralTimeGateConfig,
  type ReferralTimeGateRecord,
} from '../netlify/lib/referral-timegate-entitlement.mts';

process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const HOST_A = '0123456789abcdef';
const HOST_B = 'fedcba9876543210';

test('HMB-T01: all 3 switches default OFF and signed per-hostId grant unlocks ONLY that host with §12.2 hardening', () => {
  for (const key of HMB_FEATURE_KEYS) {
    const def = OWNER_SWITCH_REGISTRY.find((d) => d.key === key);
    assert.ok(def, `Missing ${key} in OWNER_SWITCH_REGISTRY`);
    assert.equal(def.defaultValue, false);
    assert.equal(def.signingDomain, 'HNMO-FEATURE-POLICY-V1\n');
  }

  const registryState = defaultOwnerSwitchRegistryState();
  assert.equal(registryState.switches.autoplay_human_loop, false);
  assert.equal(registryState.switches.smart_bots_v2, false);
  assert.equal(registryState.switches.mobile_afk_companion, false);

  const key = makeLicenceKey();
  const now = new Date('2026-12-31T00:50:00Z');
  const issued = issuePerHostTestGrant({
    hostId: HOST_A,
    featureKeys: ['autoplay_human_loop', 'smart_bots_v2', 'mobile_afk_companion'],
    permanent: false,
    ttlSeconds: 7 * 24 * 3600,
    revision: 1,
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    now,
  });
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  // Unlocks HOST_A even while global switches are OFF
  const evalA = evaluateHostHmbEntitlements({
    hostId: HOST_A,
    registryState,
    testGrantEnvelope: issued.envelope,
    publicKeyPem: key.publicPem,
    now,
  });
  assert.equal(evalA.lockedDown, false);
  assert.equal(evalA.unlocked.autoplay_human_loop, true);
  assert.equal(evalA.unlocked.smart_bots_v2, true);
  assert.equal(evalA.unlocked.mobile_afk_companion, true);

  // Wrong hostId (HOST_B) fails closed
  const evalB = evaluateHostHmbEntitlements({
    hostId: HOST_B,
    registryState,
    testGrantEnvelope: issued.envelope,
    publicKeyPem: key.publicPem,
    now,
  });
  assert.equal(evalB.unlocked.autoplay_human_loop, false);
  assert.equal(evalB.unlocked.smart_bots_v2, false);
  assert.equal(evalB.unlocked.mobile_afk_companion, false);

  // Clock rollback fails closed (§12.2)
  const rollback = verifyPerHostTestGrant({
    envelope: issued.envelope,
    publicKeyPem: key.publicPem,
    expectedHostId: HOST_A,
    clockHighWaterUtc: '2026-12-31T01:00:00Z',
    now,
  });
  assert.equal(rollback.ok, false);
  if (!rollback.ok) assert.equal(rollback.reason, 'clock_rollback_detected');

  // Expired TTL fails closed
  const expired = verifyPerHostTestGrant({
    envelope: issued.envelope,
    publicKeyPem: key.publicPem,
    expectedHostId: HOST_A,
    now: new Date('2027-01-10T00:00:00Z'),
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.reason, 'grant_expired');
});

test('HMB-T02 & HMB-T03: referral ladder unlocks HMB features and Hub-BLOCKED/REVOKED locks down everything immediately', () => {
  const tgConfig: ReferralTimeGateConfig = {
    featureId: 'referral:host-program',
    enabled: true,
    minDistinctDays: 3,
    minActiveUptimeHours: 6,
    minRealHumanLogins: 1,
    qualificationWindowDays: 14,
    monthlyCap: 10,
    revokedReferrerHashes: [],
    revokedMachineIds: [],
    revision: 1,
    updatedAtUtc: '2026-12-31T00:00:00Z',
  };

  const makeQualified = (idx: number): ReferralTimeGateRecord => ({
    attributionId: `attr_${idx}`,
    referrerGoogleIdHash: 'ref_hash_a',
    referredGoogleIdHash: `referred_${idx}`,
    referrerMachineId: HOST_A,
    referredMachineId: `100000000000000${idx}`,
    stage: 'Qualified',
    observedSydneyDays: ['2026-12-28', '2026-12-29', '2026-12-30'],
    activeUptimeHours: 8,
    realHumanLogins: 2,
    installedAtUtc: '2026-12-28T00:00:00Z',
    windowEndsAtUtc: '2027-01-11T00:00:00Z',
    qualifiedAtUtc: '2026-12-30T12:00:00Z',
    revocationReason: null,
  });

  const now = new Date('2026-12-31T00:50:00Z');
  const ent = evaluateReferralTierEntitlements({
    config: tgConfig,
    records: [makeQualified(1), makeQualified(2), makeQualified(3)],
    machineId: HOST_A,
    referrerGoogleIdHash: 'ref_hash_a',
    now,
  });
  assert.equal(ent.revoked, false);
  assert.deepEqual(ent.hmbUnlocks, []);

  const entTier3 = evaluateReferralTierEntitlements({
    config: tgConfig,
    records: [makeQualified(1), makeQualified(2), makeQualified(3), makeQualified(4), makeQualified(5)],
    machineId: HOST_A,
    referrerGoogleIdHash: 'ref_hash_a',
    now,
  });
  // Hardcoded 5-host ladder removed: unlocks are controlled solely by owner-saved referral/steps.json.
  assert.deepEqual(entTier3.hmbUnlocks, []);

  // HMB-T03: Hub-BLOCKED locks down GameServer + local Admin + Remote Admin + all 3 entitlements
  const registryState = defaultOwnerSwitchRegistryState();
  const locked = evaluateHostHmbEntitlements({
    hostId: HOST_A,
    registryState,
    hubBlocked: true,
    referralUnlocks: ent.hmbUnlocks,
    now,
  });
  assert.equal(locked.lockedDown, true);
  assert.equal(locked.gameServerAllowed, false);
  assert.equal(locked.localAdminPanelAllowed, false);
  assert.equal(locked.remoteAdminAllowed, false);
  assert.equal(locked.unlocked.autoplay_human_loop, false);
  assert.equal(locked.unlocked.smart_bots_v2, false);
  assert.equal(locked.unlocked.mobile_afk_companion, false);

  const refBlocked = evaluateReferralTierEntitlements({
    config: tgConfig,
    records: [makeQualified(1), makeQualified(2), makeQualified(3)],
    machineId: HOST_A,
    referrerGoogleIdHash: 'ref_hash_a',
    hubBlocked: true,
    now,
  });
  assert.equal(refBlocked.revoked, true);
  assert.deepEqual(refBlocked.activeFeatures, []);
  assert.deepEqual(refBlocked.hmbUnlocks, []);
});
