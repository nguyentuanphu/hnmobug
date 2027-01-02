import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSignedFeaturePolicy } from '../netlify/lib/features.mts';
import { applyReferralPlayerLimit, developerRules, FIVE_HOST_REFERRAL_PLAYER_LIMIT } from '../netlify/lib/host-rules.mts';
import { REFERRAL_TIMEGATE_RECORDS_KEY, type ReferralTimeGateRecord } from '../netlify/lib/referral-timegate-entitlement.mts';
import type { Store } from '../netlify/lib/hub.mts';

function makeMemoryStore(initial: Record<string, unknown> = {}): Store {
  const map = new Map<string, unknown>(Object.entries(initial));
  return {
    async get(key: string) {
      return (map.get(key) ?? null) as never;
    },
    async setJSON(key: string, value: unknown) {
      map.set(key, value);
    },
    async delete(key: string) {
      map.delete(key);
    },
    async list() {
      return { blobs: [], directories: [] } as never;
    },
  } as unknown as Store;
}

function makeRecords(machineId: string, count: number, stage: ReferralTimeGateRecord['stage'] = 'Qualified'): ReferralTimeGateRecord[] {
  return Array.from({ length: count }, (_, i) => ({
    attributionId: `attr-${i}`,
    referrerGoogleIdHash: 'a'.repeat(16),
    referredGoogleIdHash: 'b'.repeat(16),
    referrerMachineId: machineId,
    referredMachineId: `${i}`.padStart(16, '0'),
    stage,
    observedSydneyDays: [],
    activeUptimeHours: 48,
    realHumanLogins: 5,
    installedAtUtc: '2027-01-01T00:00:00Z',
    windowEndsAtUtc: '2027-01-15T00:00:00Z',
    qualifiedAtUtc: stage === 'Qualified' ? '2027-01-02T00:00:00Z' : null,
    revocationReason: null,
  }));
}

test('Row 49: applyReferralPlayerLimit uses separate referralPlayers=25 and leaves host.players untouched', () => {
  assert.equal(applyReferralPlayerLimit(undefined, 4), undefined);
  const raised = applyReferralPlayerLimit(undefined, 5);
  assert.equal(raised?.host?.players, null);
  assert.equal(raised?.host?.referralPlayers, FIVE_HOST_REFERRAL_PLAYER_LIMIT);

  // Developer machine keeps players=MAX_HOST_LIMIT (100,000) and preserves referralPlayers independently
  const devWithoutGift = developerRules(undefined);
  assert.equal(devWithoutGift.host?.players, 100_000);
  assert.equal(devWithoutGift.host?.referralPlayers ?? null, null);

  // Explicit lower host limit (e.g. 5) or linked limit (e.g. 8) must NOT receive referralPlayers=25
  const loweredHost = { offline: null, linked: null, host: { features: {}, players: 5, bots: null } };
  assert.equal(applyReferralPlayerLimit(loweredHost, 5)?.host?.referralPlayers ?? null, null);
  const loweredLinked = { offline: null, linked: { features: {}, players: 8, bots: null }, host: null };
  assert.equal(applyReferralPlayerLimit(loweredLinked, 5)?.host?.referralPlayers ?? null, null);

  // Linked limit >= 10 (e.g. 10) MAY receive referralPlayers=25
  const freeLinked = { offline: null, linked: { features: {}, players: 10, bots: null }, host: null };
  assert.equal(applyReferralPlayerLimit(freeLinked, 5)?.host?.referralPlayers, 25);
});

test('Row 49: buildSignedFeaturePolicy puts referralPlayers=25 in the real signed policy only at 5+ qualified hosts', async () => {
  const hostMachine = 'a1b2c3d4e5f60708';
  const prevSecret = process.env.LICENCE_KEY_SECRET;
  delete process.env.LICENCE_KEY_SECRET;
  try {
    // 4 qualified hosts -> no referralPlayers in policy
    const store4 = makeMemoryStore({ [REFERRAL_TIMEGATE_RECORDS_KEY]: makeRecords(hostMachine, 4) });
    const policy4 = await buildSignedFeaturePolicy(store4, hostMachine);
    assert.equal(policy4.hostRules?.host?.referralPlayers ?? null, null);
    assert.equal(policy4.hostRules?.host?.players ?? null, null);

    // 5 qualified hosts -> NO unapproved referralPlayers=25 in policy (owner decision)
    const store5 = makeMemoryStore({ [REFERRAL_TIMEGATE_RECORDS_KEY]: makeRecords(hostMachine, 5) });
    const policy5 = await buildSignedFeaturePolicy(store5, hostMachine);
    assert.equal(policy5.hostRules?.host?.referralPlayers ?? null, null);
    assert.equal(policy5.hostRules?.host?.players ?? null, null);

    // Drop back to 4 qualified + 1 revoked -> no referralPlayers in policy
    const recordsDropped = makeRecords(hostMachine, 4).concat(makeRecords(hostMachine, 1, 'Revoked'));
    const storeDropped = makeMemoryStore({ [REFERRAL_TIMEGATE_RECORDS_KEY]: recordsDropped });
    const policyDropped = await buildSignedFeaturePolicy(storeDropped, hostMachine);
    assert.equal(policyDropped.hostRules?.host?.referralPlayers ?? null, null);
  } finally {
    if (prevSecret !== undefined) process.env.LICENCE_KEY_SECRET = prevSecret;
  }
});
