import assert from 'node:assert/strict';
import test from 'node:test';
import { firstAutoErrorKey } from '../netlify/lib/shop.mts';
import statisticsHandler from '../netlify/functions/statistics.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { computeHubStats } from '../netlify/lib/stats.mts';
import { parseStatisticsPayload, recordStatisticsReport } from '../netlify/lib/statistics.mts';
import { memoryStore } from './memory-store.mts';

const TEST_MACHINE = 'a1b2c3d4e5f60708';

function makeValidPayload(overrides: Record<string, unknown> = {}) {
  const hours = Array.from({ length: 24 }, (_, i) => (i >= 10 && i <= 22 ? i * 2 : 0));
  return {
    machine: TEST_MACHINE,
    version: '1.0.9',
    os: 'Windows',
    at: '2026-12-26T00:00:00Z',
    uptimeSeconds: 172800,
    crashes: 1,
    restarts: 2,
    backupOk: true,
    backupAt: '2026-12-25T23:00:00Z',
    seasons: {
      s6: {
        days: {
          '2026-12-25': { hours, logins: 45, newCharacters: 7, folderPeak: 44 },
          '2026-12-26': { hours, logins: 52, newCharacters: 9, folderPeak: 48 },
        },
      },
      s9: {
        days: {
          '2026-12-25': { hours, logins: 20, newCharacters: 3, folderPeak: 18 },
        },
      },
    },
    ...overrides,
  };
}

test('POST /api/statistics requires server proof (401 without key, 200 with autoErrorKey) and stores seasons separately', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    // Without proof -> 401
    const unauth = await statisticsHandler(new Request('https://hnmo.au/api/statistics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeValidPayload({ at: new Date().toISOString(), seasons: { s6: { days: { [new Date().toISOString().slice(0, 10)]: { hours: Array(24).fill(5), logins: 10, newCharacters: 1, folderPeak: 5 } } } } })),
    }));
    assert.equal(unauth.status, 401);

    const testKey = await firstAutoErrorKey(store, TEST_MACHINE);
    assert.ok(testKey);
    const today = new Date().toISOString().slice(0, 10);
    const validBody = makeValidPayload({
      at: new Date().toISOString(),
      seasons: {
        s6: { days: { [today]: { hours: Array(24).fill(10), logins: 40, newCharacters: 5, folderPeak: 22 } } },
        s9: { days: { [today]: { hours: Array(24).fill(6), logins: 25, newCharacters: 2, folderPeak: 14 } } },
      },
    });
    const res = await statisticsHandler(new Request('https://hnmo.au/api/statistics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HNMO-Auto-Error-Key': testKey },
      body: JSON.stringify(validBody),
    }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.statsHours, 48);
    assert.deepEqual(body.accepted, [`s6:${today}`, `s9:${today}`]);

    const saved = await store.get(`stats-servers/${TEST_MACHINE}`, { type: 'json' }) as { seasonsData: Record<string, { days: Record<string, { logins: number }> }> };
    assert.equal(saved.seasonsData.s6.days[today].logins, 40);
    assert.equal(saved.seasonsData.s9.days[today].logins, 25);
    const serialized = [...store.data.values()].join('\n');
    assert.equal(serialized.includes('playerName'), false);
  } finally {
    useStoreForTests(null);
  }
});

test('POST /api/statistics rejects unknown fields, future/stale days, bad OS/version, and >64KB payloads', async () => {
  const now = new Date('2026-12-26T00:00:00Z');
  const badTop = parseStatisticsPayload(JSON.stringify(makeValidPayload({ playerName: 'DarkKnight' })), now);
  assert.equal(badTop.ok, false);
  if (!badTop.ok) assert.equal(badTop.status, 400);

  const badFuture = parseStatisticsPayload(JSON.stringify(makeValidPayload({
    seasons: { s6: { days: { '2026-12-27': { hours: Array(24).fill(0), logins: 1, newCharacters: 0, folderPeak: 1 } } } },
  })), now);
  assert.equal(badFuture.ok, false);
  if (!badFuture.ok) assert.equal(badFuture.error, 'day_out_of_range');

  const badOld = parseStatisticsPayload(JSON.stringify(makeValidPayload({
    seasons: { s6: { days: { '2026-12-01': { hours: Array(24).fill(0), logins: 1, newCharacters: 0, folderPeak: 1 } } } },
  })), now);
  assert.equal(badOld.ok, false);
  if (!badOld.ok) assert.equal(badOld.error, 'day_out_of_range');

  const badOs = parseStatisticsPayload(JSON.stringify(makeValidPayload({ os: 'HackOS/99' })), now);
  assert.equal(badOs.ok, false);

  const badVer = parseStatisticsPayload(JSON.stringify(makeValidPayload({ version: 'not-a-semver!' })), now);
  assert.equal(badVer.ok, false);

  const tooBig = parseStatisticsPayload('x'.repeat(66 * 1024), now);
  assert.equal(tooBig.ok, false);
  if (!tooBig.ok) assert.equal(tooBig.status, 413);
});

test('Idempotent duplicate report, permanent weekly system lines, prepared summary, and active/silent/abandoned', async () => {
  const store = memoryStore();
  const now = new Date('2026-12-26T00:00:00Z');

  const p1 = parseStatisticsPayload(JSON.stringify(makeValidPayload({
    machine: '1111222233334444',
    at: '2026-12-25T12:00:00Z',
    crashes: 2,
    restarts: 1,
    seasons: {
      s6: { days: { '2026-12-25': { hours: Array(24).fill(8), logins: 30, newCharacters: 4, folderPeak: 15 } } },
    },
  })), now);
  assert.equal(p1.ok, true);
  if (p1.ok) {
    await recordStatisticsReport(store, p1.report, now);
    // Duplicate same `at` -> must not double count crashes or logins
    const dup = await recordStatisticsReport(store, p1.report, now);
    assert.equal(dup.duplicate, true);
  }

  const totals = await store.get('stats-totals/system', { type: 'json' }) as { totalCrashes: number; totalLogins: number; weekly: Record<string, { logins: number; peak: number }> };
  assert.equal(totals.totalCrashes, 2);
  assert.equal(totals.totalLogins, 30);
  assert.equal(totals.weekly['2026-12-21'].logins, 30);
  assert.equal(totals.weekly['2026-12-21'].peak, 15);

  // Two folders of one machine reporting the same Sydney day: both stay and totals add up
  const f1 = parseStatisticsPayload(JSON.stringify(makeValidPayload({
    machine: '5555666677778888',
    folder: 'aaaa1111bbbb2222',
    at: '2026-12-25T10:00:00Z',
    seasons: { s6: { days: { '2026-12-25': { hours: Array(24).fill(5), logins: 12, newCharacters: 2, folderPeak: 8 } } } },
  })), now);
  const f2 = parseStatisticsPayload(JSON.stringify(makeValidPayload({
    machine: '5555666677778888',
    folder: 'cccc3333dddd4444',
    at: '2026-12-25T11:00:00Z',
    seasons: { s6: { days: { '2026-12-25': { hours: Array(24).fill(7), logins: 18, newCharacters: 3, folderPeak: 11 } } } },
  })), now);
  assert.equal(f1.ok && f2.ok, true);
  if (f1.ok && f2.ok) {
    await recordStatisticsReport(store, f1.report, now);
    await recordStatisticsReport(store, f2.report, now);
  }
  const totalsAfterFolders = await store.get('stats-totals/system', { type: 'json' }) as { totalLogins: number };
  assert.equal(totalsAfterFolders.totalLogins, 60);

  // Silent (20d ago) & Abandoned (65d ago)
  const pSilent = parseStatisticsPayload(JSON.stringify(makeValidPayload({
    machine: 'aaaa1111bbbb2222',
    at: '2026-12-06T00:00:00Z',
    crashes: 4,
    backupOk: false,
    seasons: { arena: { days: {} } },
  })), now);
  assert.equal(pSilent.ok, true);
  if (pSilent.ok) await recordStatisticsReport(store, pSilent.report, now);

  const pAb = parseStatisticsPayload(JSON.stringify(makeValidPayload({
    machine: 'cccc3333dddd4444',
    at: '2026-10-20T00:00:00Z',
    seasons: { classic: { days: {} } },
  })), now);
  assert.equal(pAb.ok, true);
  if (pAb.ok) await recordStatisticsReport(store, pAb.report, now);

  // Prepared summary exists so computeHubStats doesn't scan stats-servers/
  const prepared = await store.get('stats-prepared/summary', { type: 'json' });
  assert.ok(prepared);

  const stats = await computeHubStats(store, now);
  assert.equal(stats.activeHosts, 2);
  assert.equal(stats.silentHosts, 1);
  assert.equal(stats.abandonedHosts, 1);
  assert.ok(stats.health.warnings.some((w) => w.kind === 'crashes'));
  assert.ok(stats.health.warnings.some((w) => w.kind === 'backup'));
  assert.ok(stats.health.warnings.some((w) => w.kind === 'silent'));
});

test('consolePage includes statistics UI and never mentions Gia hạn', () => {
  const html = consolePage('/c/demo');
  assert.ok(html.includes('statsViewServers'));
  assert.ok(html.includes('statsViewData'));
  assert.ok(html.includes('statsTzNote'));
  assert.equal(html.toLowerCase().includes('gia hạn'), false);
});
