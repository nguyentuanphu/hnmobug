import assert from 'node:assert/strict';
import test from 'node:test';
import { sign, SESSION_DAYS } from '../netlify/lib/auth.mts';
import { buildSignedFeaturePolicy } from '../netlify/lib/features.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import consoleFn from '../netlify/functions/console.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
const SLUG = process.env.CONSOLE_SLUG;
const CTX = { ip: '203.0.113.12' };
const DAY = 86400_000;

test('Item 5: global Hub switch turns a default-off function ON for ALL hosts at once, and OFF for all', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  await store.setJSON('devices/mine', { id: 'mine', name: 'owner', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });

  const HOSTS = ['1111111111111111', '2222222222222222', '3333333333333333'];
  for (const h of HOSTS) {
    assert.equal((await buildSignedFeaturePolicy(store, h, [])).enabledFeatures.includes('inspect_equipment'), false);
  }

  const onRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/features-policy`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ switchKey: 'inspect_equipment', enabled: true }),
    }),
    CTX,
  );
  assert.equal(onRes.status, 200);

  for (const h of HOSTS) {
    assert.equal((await buildSignedFeaturePolicy(store, h, [])).enabledFeatures.includes('inspect_equipment'), true);
  }

  const offRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/features-policy`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ switchKey: 'inspect_equipment', enabled: false }),
    }),
    CTX,
  );
  assert.equal(offRes.status, 200);

  for (const h of HOSTS) {
    assert.equal((await buildSignedFeaturePolicy(store, h, [])).enabledFeatures.includes('inspect_equipment'), false);
  }
});
