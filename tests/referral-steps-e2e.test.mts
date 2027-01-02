import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSignedFeaturePolicy } from '../netlify/lib/features.mts';
import {
  REFERRAL_EARNED_STORE_KEY,
  REFERRAL_STEPS_STORE_KEY,
  addReferralStep,
  defaultReferralStepsConfig,
  readEarnedStoreFromStore,
  removeReferralStep,
} from '../netlify/lib/referral-steps.mts';
import {
  REFERRAL_TIMEGATE_CONFIG_KEY,
  defaultReferralTimeGateConfig,
  toggleReferralProgramSwitch,
} from '../netlify/lib/referral-timegate-entitlement.mts';

const REFERRAL_TIMEGATE_RECORDS_STORE_KEY = 'referral/timegate-records-v1';

function makeMemoryStore() {
  const map = new Map<string, unknown>();
  return {
    map,
    async get(key: string) {
      return map.has(key) ? structuredClone(map.get(key)) : null;
    },
    async getJSON<T>(key: string): Promise<T | null> {
      return map.has(key) ? (structuredClone(map.get(key)) as T) : null;
    },
    async setJSON(key: string, value: unknown) {
      map.set(key, structuredClone(value));
    },
    async set(key: string, value: unknown) {
      map.set(key, structuredClone(value));
    },
  };
}

test('E2E referral steps: set 3-host step -> 3rd host qualifies -> policy has gift -> remove step -> gift stays -> other account does not get it', async () => {
  const store = makeMemoryStore();
  const now = new Date('2027-01-03T03:20:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  const MACHINE_B = 'bbbbbbbbbbbbbbbb';

  // 1. Enable referral program & owner sets step to 3 hosts -> Advanced Auto Play (forever)
  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(now), true, now));
  const emptySteps = removeReferralStep(defaultReferralStepsConfig(now), 'step_default_5_autoplay', now, 'owner');
  assert.equal(emptySteps.ok, true);
  if (!emptySteps.ok) return;
  const custom3 = addReferralStep(emptySteps.config, { requiredHosts: 3, gift: 'autoplay_human_loop', durationDays: null }, now, 'owner');
  assert.equal(custom3.ok, true);
  if (!custom3.ok) return;
  await store.setJSON(REFERRAL_STEPS_STORE_KEY, custom3.config);

  // 2. Qualify 3 referred hosts for Account A (MACHINE_A / ghash_alpha)
  const records = [1, 2, 3].map((i) => ({
    attributionId: `ref_${i}`,
    referrerGoogleIdHash: 'ghash_alpha',
    referredGoogleIdHash: `ghash_ref_${i}`,
    referrerMachineId: MACHINE_A,
    referredMachineId: `${i}`.padStart(16, '0'),
    stage: 'Qualified',
    observedSydneyDays: ['2027-01-01', '2027-01-02', '2027-01-03'],
    activeUptimeHours: 24,
    realHumanLogins: 2,
    installedAtUtc: '2027-01-01T00:00:00Z',
    windowEndsAtUtc: '2027-01-31T00:00:00Z',
    qualifiedAtUtc: now.toISOString(),
    revocationReason: null,
  }));
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, records);

  // 3. Build signed policy for Account A -> contains autoplay_human_loop & NO unapproved 25-player cap
  const policyA = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policyA.enabledFeatures.includes('autoplay_human_loop'), true);
  assert.equal(policyA.hostRules?.host?.referralPlayers, undefined);

  // Confirm stored in referral/earned.json under Account A's Google hash
  const earnedAfter = await readEarnedStoreFromStore(store as any);
  assert.equal(earnedAfter.ok, true);
  if (!earnedAfter.ok) return;
  assert.equal(earnedAfter.store.byGoogleAccount.ghash_alpha?.[0]?.gift, 'autoplay_human_loop');
  assert.equal(earnedAfter.store.byGoogleAccount.ghash_alpha?.[0]?.expiresAtUtc, null);

  // 4. Owner removes the step AND count drops — Account A STILL keeps the earned gift!
  const removed = removeReferralStep(custom3.config, custom3.step.id, now, 'owner');
  assert.equal(removed.ok, true);
  if (!removed.ok) return;
  await store.setJSON(REFERRAL_STEPS_STORE_KEY, removed.config);
  const policyAAfterRemove = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policyAAfterRemove.enabledFeatures.includes('autoplay_human_loop'), true);

  // 5. Account B (different Google account, 0 referrals) does NOT receive the gift
  const policyB = await buildSignedFeaturePolicy(store as any, MACHINE_B, [], now);
  assert.equal(policyB.enabledFeatures.includes('autoplay_human_loop'), false);
});

test('corrupt/unreadable referral/earned.json is never overwritten with an empty list', async () => {
  const brokenStore = {
    wrote: false,
    async get(key: string) {
      if (key === REFERRAL_EARNED_STORE_KEY) throw new Error('disk read failure');
      return null;
    },
    async setJSON() {
      this.wrote = true;
    },
  };
  const res = await readEarnedStoreFromStore(brokenStore as any);
  assert.equal(res.ok, false);
  assert.equal(brokenStore.wrote, false);
});
