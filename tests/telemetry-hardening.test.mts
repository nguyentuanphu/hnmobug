import assert from 'node:assert/strict';
import test from 'node:test';
import statisticsHandler from '../netlify/functions/statistics.mts';
import weeklyHandler from '../netlify/functions/weekly.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { cleanBug, cleanRequest, cleanSetup, cleanWeekly } from '../netlify/lib/report.mts';
import { parseStatisticsPayload } from '../netlify/lib/statistics.mts';
import { memoryStore } from './memory-store.mts';

test('cleanWeekly / cleanSetup / cleanBug / cleanRequest reject arrays and clamp NaN/Infinity/negative/spike values', () => {
  assert.equal(cleanWeekly([]), null);
  assert.equal(cleanSetup([]), null);
  assert.equal(cleanBug([]), null);
  assert.equal(cleanRequest([]), null);

  const longPlugins = Array.from({ length: 400 }, (_, i) => `plugin-${i}-${'x'.repeat(100)}`);
  const manyBugs = Array.from({ length: 80 }, (_, i) => ({ id: `${i}`, text: 'Valid bug text length >= 10' }));
  const cleaned = cleanWeekly({
    version: '1.0.9-' + 'v'.repeat(80),
    os: 'Windows',
    uptimeHours: Number.POSITIVE_INFINITY,
    players: { peak: 999_999_999, limit: -10, accounts: Number.NaN, characters: 1e15, online: -1 },
    health: { crashes: 1e9, errors: -5, integrity: 'bogus' },
    features: { expRate: 1e12, dropRate: -3, plugins: longPlugins },
    bugs: manyBugs,
  });
  assert.ok(cleaned);
  assert.equal(cleaned.version.length, 40);
  assert.equal(cleaned.uptimeHours, 0);
  assert.equal(cleaned.players.peak, 100_000);
  assert.equal(cleaned.players.limit, 0);
  assert.equal(cleaned.players.accounts, 0);
  assert.equal(cleaned.players.characters, 1e9);
  assert.equal(cleaned.players.online, 0);
  assert.equal(cleaned.health.crashes, 100_000);
  assert.equal(cleaned.health.errors, 0);
  assert.equal(cleaned.health.integrity, 'unknown');
  assert.equal(cleaned.features.expRate, 1e6);
  assert.equal(cleaned.features.dropRate, 0);
  assert.equal(cleaned.features.plugins.length, 300);
  assert.equal(cleaned.features.plugins[0].length, 60);
  assert.equal(cleaned.bugs.length, 50);
});

test('parseStatisticsPayload rejects spikes, negatives, >14 days, unknown fields, and non-object roots cleanly', () => {
  const now = new Date('2026-12-29T00:00:00Z');
  const base = {
    machine: 'a1b2c3d4e5f60708',
    version: '1.1.0',
    os: 'Windows',
    at: '2026-12-29T00:00:00Z',
    uptimeSeconds: 100,
    crashes: 0,
    restarts: 0,
    backupOk: true,
    backupAt: null,
    seasons: {
      s6: {
        days: {
          '2026-12-29': { hours: Array(24).fill(1), logins: 1, newCharacters: 0, folderPeak: 1 },
        },
      },
    },
  };

  assert.equal(parseStatisticsPayload('[]', now).ok, false);
  assert.equal(parseStatisticsPayload(JSON.stringify({ ...base, extraTop: 1 }), now).ok, false);
  assert.equal(parseStatisticsPayload(JSON.stringify({
    ...base,
    seasons: { s6: { days: { '2026-12-29': { hours: Array(24).fill(1), logins: -1, newCharacters: 0, folderPeak: 1 } } } },
  }), now).ok, false);
  assert.equal(parseStatisticsPayload(JSON.stringify({
    ...base,
    seasons: { s6: { days: { '2026-12-29': { hours: Array(24).fill(1), logins: 1, newCharacters: 0, folderPeak: 500_000 } } } },
  }), now).ok, false);
  assert.equal(parseStatisticsPayload(JSON.stringify({
    ...base,
    seasons: { s6: { days: { '2026-12-29': { hours: Array(23).fill(1), logins: 1, newCharacters: 0, folderPeak: 1 } } } },
  }), now).ok, false);

  const days15: Record<string, unknown> = {};
  for (let i = 0; i < 15; i++) {
    const d = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    days15[d] = { hours: Array(24).fill(0), logins: 0, newCharacters: 0, folderPeak: 0 };
  }
  const tooManyDays = parseStatisticsPayload(JSON.stringify({ ...base, seasons: { s6: { days: days15 } } }), now);
  assert.equal(tooManyDays.ok, false);
  if (!tooManyDays.ok) assert.equal(tooManyDays.error, 'too_many_days');
});

test('weekly.mts rejects >300KB UTF-8 payload (413) and statistics.mts enforces 429 rate limit', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    // 110_000 3-byte UTF-8 chars => 110_000 JS length (<300k), but 330_000 UTF-8 bytes (>300k) -> 413
    const bigUtf8 = await weeklyHandler(new Request('https://hnmo.au/api/weekly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: '€'.repeat(110_000) }),
    }), { ip: '203.0.113.55' });
    assert.equal(bigUtf8.status, 413);

    // 60 statistics requests allowed, 61st rate-limited with 429 + Retry-After
    const ctx = { ip: '203.0.113.56' };
    for (let i = 0; i < 60; i++) {
      const r = await statisticsHandler(new Request('https://hnmo.au/api/statistics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }), ctx);
      assert.equal(r.status, 400);
    }
    const throttled = await statisticsHandler(new Request('https://hnmo.au/api/statistics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }), ctx);
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.headers.get('retry-after')) >= 1);
  } finally {
    useStoreForTests(null);
  }
});
