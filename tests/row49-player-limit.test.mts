import assert from 'node:assert/strict';
import test from 'node:test';
import { applyReferralPlayerLimit, FIVE_HOST_REFERRAL_PLAYER_LIMIT } from '../netlify/lib/host-rules.mts';

test('Row 49: applyReferralPlayerLimit raises playerLimit to 25 only at 5+ qualified referred hosts', () => {
  // 4 hosts -> unchanged (normal free limit 10)
  assert.equal(applyReferralPlayerLimit(undefined, 4), undefined);

  // 5 hosts -> signed host.players = 25
  const raised = applyReferralPlayerLimit(undefined, 5);
  assert.equal(raised?.host?.players, FIVE_HOST_REFERRAL_PLAYER_LIMIT);
  assert.equal(raised?.host?.players, 25);

  // Host drops back to 4 -> no raise (normal free limit 10)
  const dropped = applyReferralPlayerLimit(undefined, 4);
  assert.equal(dropped?.host?.players ?? null, null);

  // Existing higher owner limit (e.g. 50) is never lowered
  const higher = applyReferralPlayerLimit({ offline: null, linked: null, host: { features: {}, players: 50, bots: null } }, 5);
  assert.equal(higher?.host?.players, 50);

  // Existing lower override (e.g. 10) is raised to 25 at 5 hosts
  const lower = applyReferralPlayerLimit({ offline: null, linked: null, host: { features: {}, players: 10, bots: null } }, 5);
  assert.equal(lower?.host?.players, 25);
});
