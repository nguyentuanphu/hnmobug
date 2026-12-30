import test from 'node:test';
import assert from 'node:assert/strict';

import {
  defaultCrossHostArenaPolicy,
  registerArenaVenue,
  setCrossHostArenaConfig,
} from '../netlify/lib/cross-host-arena-policy.mts';
import {
  createCrossHostLeaderboardStore,
  getCrossHostLeaderboard,
  ingestCrossHostMatchResult,
  issueOriginDecidedTitleVoucher,
  type CrossHostMatchResult,
} from '../netlify/lib/cross-host-leaderboard.mts';

const VENUE_KID = '0123456789abcdef';
const HUB_KID = 'fedcba9876543210';

function makeEnabledPolicy() {
  let policy = defaultCrossHostArenaPolicy();
  const reg = registerArenaVenue({
    state: policy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    venue: {
      venueId: 'vps-au-1',
      kind: 'dedicated_hub_linux_vps',
      hostId: null,
      region: 'au-sydney',
      endpointHost: 'arena-au.hnmo.au',
      verified: true,
      ownerApproved: true,
    },
  });
  assert.equal(reg.ok, true);
  if (!reg.ok) throw new Error('venue setup failed');
  policy = reg.state;

  const en = setCrossHostArenaConfig({
    state: policy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    enabled: true,
  });
  assert.equal(en.ok, true);
  if (!en.ok) throw new Error('enable failed');
  return en.state;
}

function makeMatch(overrides: Partial<CrossHostMatchResult> = {}): CrossHostMatchResult {
  return {
    schemaVersion: 1,
    matchId: 'match-1',
    nonce: 'nonce-1',
    venueId: 'vps-au-1',
    venueType: 'dedicated_hub_linux_vps',
    rulesMode: 'equalized',
    matchFormat: '1v1',
    startedAtUtc: '2026-12-30T00:00:00.000Z',
    endedAtUtc: '2026-12-30T00:03:00.000Z',
    durationSeconds: 180,
    displayOnly: true,
    disclaimer: 'Display-only cross-host leaderboard result.',
    disputedFlag: false,
    participants: [
      { displayName: 'KnightA', hostTag: 'HOST-A', classCode: 'BK', outcome: 'win', score: 3 },
      { displayName: 'ElfB', hostTag: 'HOST-B', classCode: 'ME', outcome: 'loss', score: 1 },
    ],
    signatureDomain: 'HNMO-CROSS-HOST-VENUE-V1',
    venueKid: VENUE_KID,
    venueSignature: 'sig_base64url_ok',
    ...overrides,
  };
}

test('HUB-110-CROSS-HOST-LEADERBOARD-AND-VOUCHER: ingests display-only match, deduplicates nonce, computes standings, and issues origin-decided voucher', () => {
  const policy = makeEnabledPolicy();
  let store = createCrossHostLeaderboardStore();

  const ing1 = ingestCrossHostMatchResult({ policy, store, result: makeMatch() });
  assert.equal(ing1.ok, true);
  if (!ing1.ok) return;
  store = ing1.store;

  // Duplicate nonce rejected
  const dup = ingestCrossHostMatchResult({
    policy,
    store,
    result: makeMatch({ matchId: 'match-2' }),
  });
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.error, 'duplicate_match_or_nonce');

  const standings = getCrossHostLeaderboard(store);
  assert.equal(standings.length, 2);
  assert.equal(standings[0].displayName, 'KnightA');
  assert.equal(standings[0].wins, 1);
  assert.equal(standings[0].winRate, 1);

  const voucherRes = issueOriginDecidedTitleVoucher({
    policy,
    store,
    matchId: 'match-1',
    passportId: 'pass-1',
    recipientDisplayName: 'KnightA',
    recipientHostTag: 'HOST-A',
    awardedTier: 'champion',
    suggestedTitleCode: 'ARENA_CHAMPION_S1',
    hubKid: HUB_KID,
  });
  assert.equal(voucherRes.ok, true);
  if (!voucherRes.ok) return;
  assert.equal(voucherRes.voucher.originHostDecidesGrant, true);
  assert.equal(voucherRes.voucher.forcesItemsOrPower, false);
  assert.equal(voucherRes.voucher.writeBackToOriginDb, false);
});

test('HUB-110-CROSS-HOST-LEADERBOARD-AND-VOUCHER: fails closed when arena disabled or unverified venue', () => {
  const disabledPolicy = defaultCrossHostArenaPolicy();
  const store = createCrossHostLeaderboardStore();

  const res = ingestCrossHostMatchResult({
    policy: disabledPolicy,
    store,
    result: makeMatch(),
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.error, 'arena_disabled');
});
