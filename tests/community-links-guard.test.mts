import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_COMMUNITY_URL_LENGTH,
  attachCommunityLinksToLatest,
  buildPublicCommunityLinksPayload,
  communityLinksHttpResponse,
  defaultCommunityLinksConfig,
  updateCommunityLinksConfig,
} from '../netlify/lib/community-links-guard.mts';

test('HUB-110-COMMUNITY-LINKS: disabled by default, enforces Owner SuperAdmin guard, and builds cacheable /api/community-links + /api/latest field', async () => {
  const def = defaultCommunityLinksConfig();
  assert.equal(def.discordEnabled, false);
  assert.equal(def.discordUrl, '');
  assert.equal(def.zaloEnabled, false);
  assert.equal(def.zaloUrl, '');
  assert.deepEqual(buildPublicCommunityLinksPayload(def), {});

  // Non-owner rejected
  const nonOwner = updateCommunityLinksConfig({
    actorRole: 'host',
    isOwnerTrustedDevice: true,
    next: { discordEnabled: true, discordUrl: 'https://discord.gg/hnmo' },
  });
  assert.equal(nonOwner.ok, false);
  if (!nonOwner.ok) {
    assert.equal(nonOwner.status, 403);
    assert.equal(nonOwner.error, 'owner_superadmin_required');
  }

  // Valid Owner SuperAdmin update
  const updated = updateCommunityLinksConfig({
    actorRole: 'owner_superadmin',
    isOwnerTrustedDevice: true,
    next: {
      discordEnabled: true,
      discordUrl: 'https://discord.com/invite/hnmo-official',
      zaloEnabled: true,
      zaloUrl: 'https://zalo.me/g/hnmo123',
    },
  });
  assert.equal(updated.ok, true);
  if (!updated.ok) return;

  const res = communityLinksHttpResponse(updated.config);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=60');
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(await res.json(), {
    discordUrl: 'https://discord.com/invite/hnmo-official',
    zaloUrl: 'https://zalo.me/g/hnmo123',
  });

  // Additive /api/latest helper
  const latest = attachCommunityLinksToLatest({ version: '1.1.0' }, {
    ...updated.config,
    zaloEnabled: false,
  });
  assert.deepEqual(latest.communityLinks, {
    discordUrl: 'https://discord.com/invite/hnmo-official',
  });
});

test('HUB-110-COMMUNITY-LINKS: rejects XSS, http://, open-redirect domains, and oversized URLs', () => {
  for (const badDiscord of [
    'javascript:alert(1)',
    'http://discord.gg/hnmo',
    'https://evil.com/discord.gg/hnmo',
    'https://discord.com/channels/123/456',
    `https://discord.gg/${'a'.repeat(MAX_COMMUNITY_URL_LENGTH)}`,
  ]) {
    const res = updateCommunityLinksConfig({
      actorRole: 'owner_superadmin',
      isOwnerTrustedDevice: true,
      next: { discordEnabled: true, discordUrl: badDiscord },
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 400);
  }

  for (const badZalo of [
    'javascript:alert(1)',
    'http://zalo.me/hnmo',
    'https://zalo.com/hnmo',
    'https://evil.com/?next=https://zalo.me/hnmo',
  ]) {
    const res = updateCommunityLinksConfig({
      actorRole: 'owner_superadmin',
      isOwnerTrustedDevice: true,
      next: { zaloEnabled: true, zaloUrl: badZalo },
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 400);
  }
});
