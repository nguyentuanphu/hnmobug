import test from 'node:test';
import assert from 'node:assert/strict';

import { defaultCommunityLinksConfig } from '../netlify/lib/community-links-guard.mts';
import { defaultCrossHostArenaPolicy } from '../netlify/lib/cross-host-arena-policy.mts';
import {
  buildHubW2AdminViewModel,
  handleArenaPolicyFormSubmit,
  handleCommunityLinksFormSubmit,
  renderHubW2AdminControlsHtml,
} from '../netlify/lib/hub-w2-admin-controls.mts';

const KEY_ID = '0123456789abcdef';

test('HUB-110-W2-ADMIN-CONTROLS: defaults OFF, handles Discord/Zalo Community Links form, and rejects HTTP/GitHub URLs', () => {
  const vm = buildHubW2AdminViewModel();
  assert.equal(vm.communityLinks.discordEnabled, false);
  assert.equal(vm.communityLinks.zaloEnabled, false);
  assert.equal(vm.arenaPolicy.enabled, false);
  assert.equal(vm.arenaActive, false);

  const htmlDefault = renderHubW2AdminControlsHtml(vm);
  assert.equal(htmlDefault.includes('name="arenaEnabled" checked'), false);
  assert.ok(htmlDefault.includes('data-hub-w2-admin="true"'));

  // Reject HTTP & GitHub/GitLab URLs
  for (const badUrl of ['http://discord.gg/hnmo', 'https://github.com/nguyentuanphu/HNMO']) {
    const bad = handleCommunityLinksFormSubmit({
      actorRole: 'owner_superadmin',
      isOwnerTrustedDevice: true,
      currentCommunityLinks: vm.communityLinks,
      currentArenaPolicy: vm.arenaPolicy,
      form: { discordEnabled: true, discordUrl: badUrl, zaloEnabled: false, zaloUrl: '' },
    });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.status, 400);
  }

  // Non-owner refused
  const nonOwner = handleCommunityLinksFormSubmit({
    actorRole: 'host',
    isOwnerTrustedDevice: true,
    currentCommunityLinks: vm.communityLinks,
    currentArenaPolicy: vm.arenaPolicy,
    form: {
      discordEnabled: true,
      discordUrl: 'https://discord.gg/hnmo',
      zaloEnabled: true,
      zaloUrl: 'https://zalo.me/g/hnmo123',
    },
  });
  assert.equal(nonOwner.ok, false);
  if (!nonOwner.ok) assert.equal(nonOwner.status, 403);

  // Valid owner update
  const ok = handleCommunityLinksFormSubmit({
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    currentCommunityLinks: vm.communityLinks,
    currentArenaPolicy: vm.arenaPolicy,
    form: {
      discordEnabled: true,
      discordUrl: 'https://discord.gg/hnmo',
      zaloEnabled: true,
      zaloUrl: 'https://zalo.me/g/hnmo123',
    },
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.state.discordEnabled, true);
    assert.equal(ok.state.zaloUrl, 'https://zalo.me/g/hnmo123');
  }
});

test('HUB-110-W2-ADMIN-CONTROLS: handles Arena toggle, Dedicated Linux VPS venue config, and equalized vs capped_open selector', () => {
  const communityLinks = defaultCommunityLinksConfig();
  const arenaPolicy = defaultCrossHostArenaPolicy();

  // capped_open without signed caps rejected
  const unsignedCap = handleArenaPolicyFormSubmit({
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    currentCommunityLinks: communityLinks,
    currentArenaPolicy: arenaPolicy,
    form: {
      enabled: true,
      balanceMode: 'capped_open',
      signedCaps: null,
    },
  });
  assert.equal(unsignedCap.ok, false);
  if (!unsignedCap.ok) assert.equal(unsignedCap.status, 400);

  // Valid VPS venue + capped_open with signed caps
  const ok = handleArenaPolicyFormSubmit({
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    currentCommunityLinks: communityLinks,
    currentArenaPolicy: arenaPolicy,
    form: {
      enabled: true,
      balanceMode: 'capped_open',
      signedCaps: {
        maxTotalStatPoints: 4000,
        maxItemLevel: 13,
        maxExcellentOptions: 2,
        signatureVerified: true,
        signatureKeyId: KEY_ID,
      },
      vpsVenue: {
        venueId: 'vps-au-1',
        region: 'au-sydney',
        endpointHost: 'arena-au.hnmo.au',
        verified: true,
        ownerApproved: true,
      },
    },
  });
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.viewModel.arenaActive, true);
  assert.equal(ok.viewModel.primaryVpsVenue?.endpointHost, 'arena-au.hnmo.au');
  const html = renderHubW2AdminControlsHtml(ok.viewModel);
  assert.ok(html.includes('name="arenaEnabled" checked'));
  assert.ok(html.includes('<option value="capped_open" selected>'));
});
