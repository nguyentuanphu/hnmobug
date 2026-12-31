import assert from 'node:assert/strict';
import test from 'node:test';
import { sign, SESSION_DAYS } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import communityLinksFn from '../netlify/functions/community-links.mts';
import consoleFn from '../netlify/functions/console.mts';
import latestFn from '../netlify/functions/latest.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
const SLUG = process.env.CONSOLE_SLUG;
const CTX = { ip: '203.0.113.10' };
const DAY = 86400_000;

test('Item 2: /api/community-links defaults OFF, console updates Discord/Zalo links, and /api/latest mirrors communityLinks', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  // Default OFF -> empty JSON {}
  const offRes = await communityLinksFn(new Request('https://hub.example/api/community-links'));
  assert.equal(offRes.status, 200);
  assert.deepEqual(await offRes.json(), {});

  await store.setJSON('devices/mine', { id: 'mine', name: 'owner', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });

  // Invalid URL rejected
  const badRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/community-links`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ discordEnabled: true, discordUrl: 'https://evil.example/invite' }),
    }),
    CTX,
  );
  assert.equal(badRes.status, 400);

  // Valid Discord + Zalo URLs saved
  const saveRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/community-links`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        discordEnabled: true,
        discordUrl: 'https://discord.gg/hnmotest',
        zaloEnabled: true,
        zaloUrl: 'https://zalo.me/g/hnmotest',
      }),
    }),
    CTX,
  );
  assert.equal(saveRes.status, 200);

  const onRes = await communityLinksFn(new Request('https://hub.example/api/community-links'));
  assert.equal(onRes.status, 200);
  assert.deepEqual(await onRes.json(), {
    discordUrl: 'https://discord.gg/hnmotest',
    zaloUrl: 'https://zalo.me/g/hnmotest',
  });

  await store.setJSON('config/latest', { tag: '1.1.0', published: '2026-12-31T00:00:00Z', notes: '' });
  const latestRes = await latestFn(new Request('https://hub.example/api/latest'));
  assert.equal(latestRes.status, 200);
  const latestJson = (await latestRes.json()) as { communityLinks?: { discordUrl?: string; zaloUrl?: string } };
  assert.deepEqual(latestJson.communityLinks, {
    discordUrl: 'https://discord.gg/hnmotest',
    zaloUrl: 'https://zalo.me/g/hnmotest',
  });
});
