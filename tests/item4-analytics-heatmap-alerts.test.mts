import assert from 'node:assert/strict';
import test from 'node:test';
import { sign, SESSION_DAYS } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import consoleFn from '../netlify/functions/console.mts';
import latestFn from '../netlify/functions/latest.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.UPDATES_URL ??= 'https://cdn.example';
const SLUG = process.env.CONSOLE_SLUG;
const CTX = { ip: '203.0.113.11' };
const DAY = 86400_000;

test('Item 4: download counter (/download -> console download-analytics) and world-heatmap endpoint work end-to-end', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  await store.setJSON('devices/mine', { id: 'mine', name: 'owner', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });

  await store.setJSON('config/latest', {
    tag: '1.1.0',
    published: '2026-12-31T00:00:00Z',
    notes: '',
    url: 'https://cdn.example/HNMO-windows-x64.zip',
  });
  await store.setJSON('config/download-policy', { server: true, client: true, windows: true });

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 200, headers: { 'content-type': 'application/zip', 'content-length': '1024' } })) as typeof fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  const dlRes = await latestFn(new Request('https://hub.example/download?os=client'));
  assert.equal(dlRes.status, 302);

  const statsRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/download-analytics`, {
      method: 'GET',
      headers: { Cookie: cookie, 'X-Console': '1' },
    }),
    CTX,
  );
  assert.equal(statsRes.status, 200);
  const statsJson = (await statsRes.json()) as { total: { downloads: number; byOs: Record<string, number> } };
  assert.equal(statsJson.total.downloads, 1);

  const nowIso = new Date().toISOString();
  for (let i = 1; i <= 4; i++) {
    const m = `100000000000000${i}`;
    await store.setJSON(`hosts/${m}`, {
      machine: m,
      lastSeen: nowIso,
      latest: { players: { online: 4 } },
    });
    await store.setJSON(`directory-codes/s${i}`, {
      code: `s${i}`,
      machine: m,
      region: 'AU',
      name: `Realm ${i}`,
    });
  }

  const mapRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/world-heatmap?window=48h`, {
      method: 'GET',
      headers: { Cookie: cookie, 'X-Console': '1' },
    }),
    CTX,
  );
  assert.equal(mapRes.status, 200);
  const mapJson = (await mapRes.json()) as { ok: boolean; report: { totalHosts: number; totalPlayers: number; buckets: Array<{ countryCode: string; anonymized: boolean }> } };
  assert.equal(mapJson.ok, true);
  assert.equal(mapJson.report.totalHosts, 4);
  assert.equal(mapJson.report.totalPlayers, 16);
  assert.equal(mapJson.report.buckets[0].countryCode, 'AU');
});
