import assert from 'node:assert/strict';
import test from 'node:test';
import statisticsHandler from '../netlify/functions/statistics.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { computeHubStats } from '../netlify/lib/stats.mts';
import { recordStatisticsReport, parseStatisticsPayload } from '../netlify/lib/statistics.mts';
import { memoryStore } from './memory-store.mts';

function makeValidPayload(overrides: Record<string, unknown> = {}) {
  const hours = Array.from({ length: 24 }, (_, i) => (i >= 10 && i <= 22 ? i * 2 : 0));
  return {
    machine: 'a1b2c3d4e5f60708',
    season: 's6',
    version: '1.0.9',
    os: 'Windows',
    at: '2026-12-26T00:00:00Z',
    uptimeSeconds: 172800,
    crashes: 1,
    restarts: 2,
    backupOk: true,
    backupAt: '2026-12-25T23:00:00Z',
    days: {
      '2026-12-25': { hours, logins: 45, newCharacters: 7, folderPeak: 44 },
      '2026-12-26': { hours, logins: 52, newCharacters: 9, folderPeak: 48 },
    },
    ...overrides,
  };
}

test('POST /api/statistics accepts valid 48h report and stores totals only', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const req = new Request('https://hnmo.au/api/statistics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeValidPayload()),
    });
    const res = await statisticsHandler(req);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.statsHours, 48);
    assert.deepEqual(body.accepted, ['2026-12-25', '2026-12-26']);
    assert.ok(typeof body.nextUtc === 'string' && body.nextUtc.endsWith('Z'));

    const saved = await store.get('stats-servers/a1b2c3d4e5f60708', { type: 'json' }) as Record<string, unknown>;
    assert.equal(saved.machine, 'a1b2c3d4e5f60708');
    assert.equal(saved.season, 's6');
    const serialized = [...store.data.values()].join('\n');
    assert.equal(serialized.includes('playerName'), false);
    assert.equal(serialized.includes('ip'), false);
  } finally {
    useStoreForTests(null);
  }
});

test('POST /api/statistics rejects unknown fields (400) and >64KB payloads (413)', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const badTop = await statisticsHandler(new Request('https://hnmo.au/api/statistics', {
      method: 'POST',
      body: JSON.stringify(makeValidPayload({ playerName: 'DarkKnight' })),
    }));
    assert.equal(badTop.status, 400);
    const badTopJson = await badTop.json();
    assert.equal(badTopJson.error, 'unknown_field');

    const badDay = await statisticsHandler(new Request('https://hnmo.au/api/statistics', {
      method: 'POST',
      body: JSON.stringify(makeValidPayload({
        days: {
          '2026-12-25': { hours: Array(24).fill(0), logins: 1, newCharacters: 0, folderPeak: 1, ip: '1.2.3.4' },
        },
      })),
    }));
    assert.equal(badDay.status, 400);

    const tooManyDays: Record<string, unknown> = {};
    for (let i = 1; i <= 15; i++) {
      tooManyDays[`2026-12-${String(i).padStart(2, '0')}`] = { hours: Array(24).fill(0), logins: 1, newCharacters: 0, folderPeak: 1 };
    }
    const overDays = await statisticsHandler(new Request('https://hnmo.au/api/statistics', {
      method: 'POST',
      body: JSON.stringify(makeValidPayload({ days: tooManyDays })),
    }));
    assert.equal(overDays.status, 400);

    const huge = 'x'.repeat(66 * 1024);
    const tooBig = await statisticsHandler(new Request('https://hnmo.au/api/statistics', {
      method: 'POST',
      body: huge,
    }));
    assert.equal(tooBig.status, 413);
  } finally {
    useStoreForTests(null);
  }
});

test('12-week per-server pruning keeps permanent system totals and computeHubStats classifies active/silent/abandoned', async () => {
  const store = memoryStore();
  const now = new Date('2026-12-26T00:00:00Z');

  // Seed an old day > 84 days ago and a recent day
  const oldParsed = parseStatisticsPayload(JSON.stringify(makeValidPayload({
    machine: '1111222233334444',
    season: 's9',
    at: '2026-12-25T12:00:00Z',
    days: {
      '2026-09-01': { hours: Array(24).fill(5), logins: 20, newCharacters: 3, folderPeak: 10 },
      '2026-12-25': { hours: Array(24).fill(8), logins: 30, newCharacters: 4, folderPeak: 15 },
    },
  })));
  assert.equal(oldParsed.ok, true);
  if (oldParsed.ok) await recordStatisticsReport(store, oldParsed.report, now);

  const saved = await store.get('stats-servers/1111222233334444', { type: 'json' }) as { days: Record<string, unknown> };
  assert.equal('2026-09-01' in saved.days, false, 'day older than 12 weeks must be pruned');
  assert.equal('2026-12-25' in saved.days, true);

  const totals = await store.get('stats-totals/system', { type: 'json' }) as { totalLogins: number };
  assert.equal(totals.totalLogins, 50, 'system totals keep all logins permanently');

  // Silent (20 days ago) and abandoned (65 days ago)
  const silentParsed = parseStatisticsPayload(JSON.stringify(makeValidPayload({
    machine: 'aaaa1111bbbb2222',
    season: 'arena',
    at: '2026-12-06T00:00:00Z',
    crashes: 4,
    backupOk: false,
    days: {},
  })));
  assert.equal(silentParsed.ok, true);
  if (silentParsed.ok) await recordStatisticsReport(store, silentParsed.report, now);

  const abandonedParsed = parseStatisticsPayload(JSON.stringify(makeValidPayload({
    machine: 'cccc3333dddd4444',
    season: 'classic',
    at: '2026-10-20T00:00:00Z',
    days: {},
  })));
  assert.equal(abandonedParsed.ok, true);
  if (abandonedParsed.ok) await recordStatisticsReport(store, abandonedParsed.report, now);

  const stats = await computeHubStats(store, now);
  assert.equal(stats.activeHosts, 1);
  assert.equal(stats.silentHosts, 1);
  assert.equal(stats.abandonedHosts, 1);
  assert.equal(stats.statsHours, 48);
  assert.equal(stats.series24h.length, 24);
  assert.equal(stats.heatmap7x24.length, 7);
  assert.ok(stats.health.warnings.some((w) => w.kind === 'crashes'));
  assert.ok(stats.health.warnings.some((w) => w.kind === 'backup'));
  assert.ok(stats.health.warnings.some((w) => w.kind === 'silent'));
});

test('consolePage includes statistics UI and never mentions Gia hạn', () => {
  const html = consolePage('/c/demo');
  assert.ok(html.includes('statsViewServers'));
  assert.ok(html.includes('statsPartSummary'));
  assert.equal(html.toLowerCase().includes('gia hạn'), false);
});
