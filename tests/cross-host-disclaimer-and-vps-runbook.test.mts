import test from 'node:test';
import assert from 'node:assert/strict';

import {
  defaultCrossHostArenaPolicy,
  setCrossHostArenaConfig,
} from '../netlify/lib/cross-host-arena-policy.mts';
import {
  HOST_DISCLAIMER_TEXT,
  HOST_DISCLAIMER_VERSION,
  canHostOptInToCrossHostArena,
  recordHostArenaDisclaimerConsent,
  validateVpsVenueOperatorConfig,
} from '../netlify/lib/cross-host-disclaimer-and-vps-runbook.mts';

const HOST_ID = '0123456789abcdef';

test('HUB-110-CROSS-HOST-HOST-DISCLAIMER: requires EN+VI checkbox consent + active Hub gate before Host opt-in', () => {
  const t0 = new Date('2026-12-30T00:40:00.000Z');
  assert.ok(HOST_DISCLAIMER_TEXT.en.includes('1-way read-only'));
  assert.ok(HOST_DISCLAIMER_TEXT.vi.includes('1 chiều chỉ đọc'));

  // Unchecked box rejected
  const unchecked = recordHostArenaDisclaimerConsent({
    rawHostId: HOST_ID,
    acceptedCheckbox: false,
    now: t0,
  });
  assert.equal(unchecked.ok, false);
  if (!unchecked.ok) assert.equal(unchecked.error, 'disclaimer_not_accepted');

  // Valid consent recorded with version + UTC timestamp
  const recorded = recordHostArenaDisclaimerConsent({
    rawHostId: HOST_ID,
    acceptedCheckbox: true,
    now: t0,
  });
  assert.equal(recorded.ok, true);
  if (!recorded.ok) return;
  assert.equal(recorded.consent.consentVersion, HOST_DISCLAIMER_VERSION);
  assert.equal(recorded.consent.acceptedAtUtc, t0.toISOString());

  // Hub default-OFF still blocks opt-in
  const defaultPolicy = defaultCrossHostArenaPolicy();
  const blockedByHub = canHostOptInToCrossHostArena({
    hostId: HOST_ID,
    consent: recorded.consent,
    arenaPolicy: defaultPolicy,
  });
  assert.equal(blockedByHub.ok, false);
  if (!blockedByHub.ok) assert.equal(blockedByHub.error, 'hub_arena_disabled');

  // Enable Hub gate -> missing consent blocked, valid consent allowed
  const enabledRes = setCrossHostArenaConfig({
    state: defaultPolicy,
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    enabled: true,
  });
  assert.equal(enabledRes.ok, true);
  if (!enabledRes.ok) return;

  const noGoogle = canHostOptInToCrossHostArena({
    hostId: HOST_ID,
    consent: recorded.consent,
    arenaPolicy: enabledRes.state,
    googleAccountId: null,
    googleEmailVerified: false,
  });
  assert.equal(noGoogle.ok, false);
  if (!noGoogle.ok) assert.equal(noGoogle.error, 'verified_google_login_required');

  const tooManyServers = canHostOptInToCrossHostArena({
    hostId: HOST_ID,
    consent: recorded.consent,
    arenaPolicy: enabledRes.state,
    googleAccountId: 'google-sub-123',
    googleEmailVerified: true,
    linkedServersForGoogleAccount: 4,
  });
  assert.equal(tooManyServers.ok, false);
  if (!tooManyServers.ok) assert.equal(tooManyServers.error, 'max_servers_per_google_account_exceeded');

  const noConsent = canHostOptInToCrossHostArena({
    hostId: HOST_ID,
    consent: null,
    arenaPolicy: enabledRes.state,
    googleAccountId: 'google-sub-123',
    googleEmailVerified: true,
    linkedServersForGoogleAccount: 1,
  });
  assert.equal(noConsent.ok, false);
  if (!noConsent.ok) assert.equal(noConsent.error, 'disclaimer_consent_required');

  const allowed = canHostOptInToCrossHostArena({
    hostId: HOST_ID,
    consent: recorded.consent,
    arenaPolicy: enabledRes.state,
    googleAccountId: 'google-sub-123',
    googleEmailVerified: true,
    linkedServersForGoogleAccount: 3,
  });
  assert.equal(allowed.ok, true);
});

test('HUB-110-CROSS-HOST-VPS-RUNBOOK: enforces public-key-only, isolated PG16, systemd, and firewall/Cloudflare hardening', () => {
  const privKeyRejected = validateVpsVenueOperatorConfig({
    systemdServiceName: 'hnmo-venue.service',
    isolatedPg16Db: true,
    cloudflareDnsOrTunnelConfigured: true,
    ufwFirewallEnabled: true,
    hubEd25519PublicKeyOnly: true,
    hasPrivateKeyOnVps: true,
  });
  assert.equal(privKeyRejected.ok, false);
  if (!privKeyRejected.ok) assert.equal(privKeyRejected.error, 'private_key_forbidden_on_vps');

  const ok = validateVpsVenueOperatorConfig({
    systemdServiceName: 'hnmo-venue.service',
    isolatedPg16Db: true,
    cloudflareDnsOrTunnelConfigured: true,
    ufwFirewallEnabled: true,
    hubEd25519PublicKeyOnly: true,
    hasPrivateKeyOnVps: false,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.checklist.length, 4);
});
