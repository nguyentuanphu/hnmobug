import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { sign, SESSION_DAYS } from '../netlify/lib/auth.mts';
import { memoryStore } from './memory-store.mts';
import consoleFn from '../netlify/functions/console.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const SLUG = process.env.CONSOLE_SLUG;
const CTX = { ip: '203.0.113.9' };
const DAY = 86400_000;

async function setupAuthedStore(t: test.TestContext) {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('devices/mine', { id: 'mine', name: 'owner-browser', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });
  const req = (action: string, method: 'GET' | 'POST' = 'GET', body?: unknown) =>
    consoleFn(
      new Request(`https://hub.example/c/${SLUG}${action ? `/api/${action}` : '/'}`, {
        method,
        headers: {
          Cookie: cookie,
          'X-Console': '1',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      CTX,
    );
  return { store, req };
}

test('ITL-AD-01: Console HTML injects /console/incidents.js, groups 4 categories, scrubs forbidden fields, and resolves/mutes', async (t) => {
  const { store, req } = await setupAuthedStore(t);

  const pageRes = await req('', 'GET');
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.match(pageHtml, /<script src="\/console\/incidents\.js" defer><\/script>/);

  const fp1 = 'a'.repeat(64);
  const fp2 = 'b'.repeat(64);
  await store.setJSON(`telemetry/incidents/${fp1}`, {
    errorFingerprint: fp1,
    category: 'crash',
    severity: 'P0',
    component: 'desktop-client',
    version: '1.1.0-canary.1',
    channel: 'canary',
    season: 's6',
    platform: 'windows-x64',
    gpu: 'RTX-4070',
    code: 'EXIT_0xC0000409',
    occurrenceCount: 4,
    firstSeenUtc: '2026-12-30T21:00:00Z',
    lastSeenUtc: '2026-12-30T21:30:00Z',
    status: 'open',
    summaryRedacted: 'Crash at https://github.com/org/repo for user@example.com from 203.0.113.5',
    contextRedacted: { mapId: 0, gpu: 'RTX-4070', giftcodeBatch: 'SECRET', cashShopRevenue: 999 },
  });
  await store.setJSON(`telemetry/incidents/${fp2}`, {
    errorFingerprint: fp2,
    category: 'network_protocol',
    severity: 'P1',
    component: 'server',
    version: '1.1.0',
    channel: 'ga',
    season: 'classic',
    platform: 'linux-x64',
    gpu: 'headless',
    code: 'F3_03_DESYNC',
    occurrenceCount: 2,
    firstSeenUtc: '2026-12-30T20:00:00Z',
    lastSeenUtc: '2026-12-30T20:10:00Z',
    status: 'open',
    summaryRedacted: 'Packet desync on map 2',
    contextRedacted: { mapId: 2 },
  });

  const listRes = await req('incidents', 'GET');
  assert.equal(listRes.status, 200);
  const data = await listRes.json() as {
    ok: boolean;
    categoryCounts: Record<string, number>;
    facets: { versions: string[]; platforms: string[]; gpus: string[] };
    incidents: Array<{ errorFingerprint: string; summaryRedacted: string; contextRedacted: Record<string, unknown>; status: string }>;
  };
  assert.equal(data.ok, true);
  assert.equal(data.categoryCounts.crash, 4);
  assert.equal(data.categoryCounts.network_protocol, 2);
  assert.deepEqual(data.facets.versions, ['1.1.0', '1.1.0-canary.1']);
  assert.deepEqual(data.facets.platforms, ['linux-x64', 'windows-x64']);
  assert.deepEqual(data.facets.gpus, ['RTX-4070', 'headless']);

  const first = data.incidents.find((i) => i.errorFingerprint === fp1)!;
  assert.equal(first.summaryRedacted.includes('github.com'), false);
  assert.equal(first.summaryRedacted.includes('user@example.com'), false);
  assert.equal(first.summaryRedacted.includes('203.0.113.5'), false);
  assert.equal('giftcodeBatch' in first.contextRedacted, false);
  assert.equal('cashShopRevenue' in first.contextRedacted, false);

  // Resolve and mute
  const resAct = await req('incidents-action', 'POST', { errorFingerprint: fp1, op: 'resolve' });
  assert.equal(resAct.status, 200);
  const muteAct = await req('incidents-action', 'POST', { errorFingerprint: fp2, op: 'mute' });
  assert.equal(muteAct.status, 200);

  // Verify public/console/incidents.js EN/VI, 375px grid, role="alert", and 0 GitHub links
  const jsSource = readFileSync(new URL('../public/console/incidents.js', import.meta.url), 'utf8');
  assert.equal(/github\.com/i.test(jsSource), false);
  assert.match(jsSource, /minmax\(min\(180px,100%\),1fr\)/);
  assert.match(jsSource, /role:\s*'alert'/);

  const sandbox: { HnmoIncidentsConsole?: {
    INCIDENT_STRINGS: { en: Record<string, string>; vi: Record<string, string> };
    filterIncidents: (incs: unknown[], f: Record<string, string>) => unknown[];
  } } = {};
  runInNewContext(jsSource, sandbox);
  const ui = sandbox.HnmoIncidentsConsole!;
  assert.ok(ui.INCIDENT_STRINGS.en.cat_security_anomaly);
  assert.ok(ui.INCIDENT_STRINGS.vi.cat_security_anomaly);
  assert.equal(ui.filterIncidents(data.incidents, { category: 'crash', version: '1.1.0-canary.1', platform: 'windows-x64', gpu: 'RTX-4070' }).length, 1);
  assert.equal(ui.filterIncidents(data.incidents, { category: 'gameplay_bug' }).length, 0);
});
