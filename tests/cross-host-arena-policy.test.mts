import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CROSS_HOST_ARENA_EVENTS,
  DEFAULT_MAX_CONCURRENT_VENUE_PLAYERS,
  MAX_PASSPORT_TTL_MS,
  MIN_PASSPORT_TTL_MS,
  defaultCrossHostArenaPolicy,
  isCrossHostEventAllowed,
  issueCharacterPassport,
  registerArenaVenue,
  setCrossHostArenaConfig,
  setCrossHostEventToggle,
  validateCharacterPassport,
} from '../netlify/lib/cross-host-arena-policy.mts';

const HOST_ID = '0123456789abcdef';
const KEY_ID = 'fedcba9876543210';

test('HUB-110-CROSS-HOST-ARENA-POLICY: defaults OFF fail-closed, validates venues, and enforces one-way passport TTL', () => {
  const t0 = new Date('2026-12-30T00:00:00.000Z');
  let policy = defaultCrossHostArenaPolicy();
  assert.equal(policy.enabled, false);
  assert.equal(policy.hubMasterGateState, 'off');
  assert.equal(policy.hostOptInEnabled, false);
  assert.equal(policy.adminPanelEnabled, false);
  assert.equal(policy.clientMenuVisible, false);
  assert.equal(policy.balanceMode, 'equalized');

  // Default OFF refuses passport issuance
  const disabledRes = issueCharacterPassport({
    state: policy,
    venueId: 'venue-vps-1',
    snapshot: {
      originHostId: HOST_ID,
      characterName: 'DarkKnight01',
      characterClass: 'BladeKnight',
      totalStatPoints: 5000,
      maxItemLevel: 15,
      maxExcellentOptions: 4,
    },
    now: t0,
  });
  assert.equal(disabledRes.ok, false);
  if (!disabledRes.ok) assert.equal(disabledRes.error, 'arena_disabled');

  // Unverified venue rejected
  const unverified = registerArenaVenue({
    state: policy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    venue: {
      venueId: 'venue-bad',
      kind: 'verified_host_venue',
      hostId: HOST_ID,
      region: 'ap-southeast',
      endpointHost: 'arena.example.com',
      verified: false,
      ownerApproved: true,
    },
  });
  assert.equal(unverified.ok, false);
  if (!unverified.ok) assert.equal(unverified.error, 'unverified_venue_rejected');

  // Register owner Linux VPS venue & enable equalized mode
  const reg = registerArenaVenue({
    state: policy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    venue: {
      venueId: 'venue-vps-1',
      kind: 'dedicated_hub_linux_vps',
      hostId: null,
      region: 'au-sydney',
      endpointHost: 'arena-au.hnmo.au',
      verified: true,
      ownerApproved: true,
    },
  });
  assert.equal(reg.ok, true);
  if (!reg.ok) return;
  policy = reg.state;

  const enabled = setCrossHostArenaConfig({
    state: policy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    enabled: true,
  });
  assert.equal(enabled.ok, true);
  if (!enabled.ok) return;
  policy = enabled.state;

  const issued = issueCharacterPassport({
    state: policy,
    venueId: 'venue-vps-1',
    googleAccountId: 'google-sub-123',
    googleEmailVerified: true,
    linkedServersForGoogleAccount: 1,
    recentPassportsForGoogleAccount: 0,
    activeVenuePlayers: 10,
    snapshot: {
      originHostId: HOST_ID,
      characterName: 'DarkKnight01',
      characterClass: 'BladeKnight',
      totalStatPoints: 9999,
      maxItemLevel: 15,
      maxExcellentOptions: 6,
    },
    ttlMs: MIN_PASSPORT_TTL_MS,
    now: t0,
  });
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  assert.equal(issued.passport.oneWaySnapshot, true);
  assert.equal(issued.passport.allowOriginDbWriteBack, false);
  assert.equal(issued.passport.balanceMode, 'equalized');
  assert.equal(issued.passport.effectiveTotalStatPoints, 2000);

  // Valid at +4m, expired at +6m
  assert.equal(
    validateCharacterPassport({ state: policy, passport: issued.passport, now: new Date(t0.getTime() + 4 * 60_000) }).ok,
    true,
  );
  const expired = validateCharacterPassport({
    state: policy,
    passport: issued.passport,
    now: new Date(t0.getTime() + 6 * 60_000),
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.error, 'passport_expired');
});

test('HUB-110-CROSS-HOST-ARENA-POLICY: enforces signed caps in capped_open mode and rejects unsigned caps', () => {
  const t0 = new Date('2026-12-30T00:00:00.000Z');
  let policy = defaultCrossHostArenaPolicy();

  const reg = registerArenaVenue({
    state: policy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    venue: {
      venueId: 'venue-host-1',
      kind: 'verified_host_venue',
      hostId: HOST_ID,
      region: 'vn-hcm',
      endpointHost: 'arena-vn.hnmo.au',
      verified: true,
      ownerApproved: true,
    },
  });
  assert.equal(reg.ok, true);
  if (!reg.ok) return;
  policy = reg.state;

  // Unsigned caps rejected
  const badCaps = setCrossHostArenaConfig({
    state: policy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    enabled: true,
    balanceMode: 'capped_open',
    signedCaps: {
      maxTotalStatPoints: 4000,
      maxItemLevel: 13,
      maxExcellentOptions: 2,
      signatureVerified: false,
      signatureKeyId: null,
    },
  });
  assert.equal(badCaps.ok, false);
  if (!badCaps.ok) assert.equal(badCaps.error, 'unsigned_caps_rejected');

  const okCaps = setCrossHostArenaConfig({
    state: policy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    enabled: true,
    balanceMode: 'capped_open',
    signedCaps: {
      maxTotalStatPoints: 4000,
      maxItemLevel: 13,
      maxExcellentOptions: 2,
      signatureVerified: true,
      signatureKeyId: KEY_ID,
    },
  });
  assert.equal(okCaps.ok, true);
  if (!okCaps.ok) return;
  policy = okCaps.state;

  const overCap = issueCharacterPassport({
    state: policy,
    venueId: 'venue-host-1',
    googleAccountId: 'google-sub-123',
    googleEmailVerified: true,
    snapshot: {
      originHostId: HOST_ID,
      characterName: 'Elf01',
      characterClass: 'MuseElf',
      totalStatPoints: 4500,
      maxItemLevel: 13,
      maxExcellentOptions: 2,
    },
    ttlMs: MAX_PASSPORT_TTL_MS,
    now: t0,
  });
  assert.equal(overCap.ok, false);
  if (!overCap.ok) assert.equal(overCap.error, 'exceeds_signed_caps');

  // Anti-spam addendum checks: unverified Google login, >3 servers/account, passport rate limit, venue player cap
  const baseSnap = {
    originHostId: HOST_ID,
    characterName: 'Elf01',
    characterClass: 'MuseElf',
    totalStatPoints: 3000,
    maxItemLevel: 13,
    maxExcellentOptions: 2,
  };
  const noGoogle = issueCharacterPassport({
    state: policy,
    venueId: 'venue-host-1',
    googleAccountId: null,
    googleEmailVerified: false,
    snapshot: baseSnap,
    now: t0,
  });
  assert.equal(noGoogle.ok, false);
  if (!noGoogle.ok) assert.equal(noGoogle.error, 'verified_google_login_required');

  const tooManyServers = issueCharacterPassport({
    state: policy,
    venueId: 'venue-host-1',
    googleAccountId: 'google-sub-123',
    googleEmailVerified: true,
    linkedServersForGoogleAccount: 4,
    snapshot: baseSnap,
    now: t0,
  });
  assert.equal(tooManyServers.ok, false);
  if (!tooManyServers.ok) assert.equal(tooManyServers.error, 'max_servers_per_google_account_exceeded');

  const rateLimited = issueCharacterPassport({
    state: policy,
    venueId: 'venue-host-1',
    googleAccountId: 'google-sub-123',
    googleEmailVerified: true,
    recentPassportsForGoogleAccount: 10,
    snapshot: baseSnap,
    now: t0,
  });
  assert.equal(rateLimited.ok, false);
  if (!rateLimited.ok) assert.equal(rateLimited.error, 'passport_rate_limit_exceeded');

  const venueFull = issueCharacterPassport({
    state: policy,
    venueId: 'venue-host-1',
    googleAccountId: 'google-sub-123',
    googleEmailVerified: true,
    activeVenuePlayers: DEFAULT_MAX_CONCURRENT_VENUE_PLAYERS,
    snapshot: baseSnap,
    now: t0,
  });
  assert.equal(venueFull.ok, false);
  if (!venueFull.ok) assert.equal(venueFull.error, 'venue_player_cap_reached');
  assert.equal(DEFAULT_MAX_CONCURRENT_VENUE_PLAYERS, 800);
});

test('HUB-110-CROSS-HOST-PER-EVENT-TOGGLES: all 7 events default OFF and fail closed if master switch OR event toggle is false', () => {
  const t0 = new Date('2026-12-30T01:30:00.000Z');
  let policy = defaultCrossHostArenaPolicy();
  assert.equal(CROSS_HOST_ARENA_EVENTS.length, 7);

  for (const ev of CROSS_HOST_ARENA_EVENTS) {
    assert.equal(policy.eventToggles[ev], false);
    assert.equal(isCrossHostEventAllowed(policy, ev), false);
  }

  const reg = registerArenaVenue({
    state: policy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    venue: {
      venueId: 'oracle-arm64-vps',
      kind: 'dedicated_hub_linux_vps',
      hostId: null,
      region: 'ap-southeast',
      endpointHost: 'arena-arm64.hnmo.au',
      verified: true,
      ownerApproved: true,
    },
  });
  assert.equal(reg.ok, true);
  if (!reg.ok) return;
  policy = reg.state;

  // Toggle duel_1v1 ON while master switch is still OFF -> still fails closed!
  const toggleBeforeMaster = setCrossHostEventToggle({
    state: policy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    eventId: 'duel_1v1',
    enabled: true,
  });
  assert.equal(toggleBeforeMaster.ok, true);
  if (!toggleBeforeMaster.ok) return;
  assert.equal(isCrossHostEventAllowed(toggleBeforeMaster.state, 'duel_1v1'), false);

  // Enable master switch -> duel_1v1 allowed, remaining 6 events still fail closed
  const enabledRes = setCrossHostArenaConfig({
    state: toggleBeforeMaster.state,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    enabled: true,
  });
  assert.equal(enabledRes.ok, true);
  if (!enabledRes.ok) return;
  policy = enabledRes.state;

  assert.equal(isCrossHostEventAllowed(policy, 'duel_1v1'), true);
  for (const ev of CROSS_HOST_ARENA_EVENTS.filter((e) => e !== 'duel_1v1')) {
    assert.equal(isCrossHostEventAllowed(policy, ev), false);
    const denied = issueCharacterPassport({
      state: policy,
      venueId: 'oracle-arm64-vps',
      eventId: ev,
      googleAccountId: 'google-sub-123',
      googleEmailVerified: true,
      snapshot: {
        originHostId: HOST_ID,
        characterName: 'Knight01',
        characterClass: 'BK',
        totalStatPoints: 2000,
        maxItemLevel: 13,
        maxExcellentOptions: 2,
      },
      now: t0,
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.error, 'event_disabled');
  }
});
