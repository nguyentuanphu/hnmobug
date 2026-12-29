import assert from 'node:assert/strict';
import test from 'node:test';
import testBotsHandler from '../netlify/functions/test-bots.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import { saveFeaturePolicy } from '../netlify/lib/features.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { firstAutoErrorKey } from '../netlify/lib/shop.mts';
import { computeHubStats } from '../netlify/lib/stats.mts';
import { memoryStore } from './memory-store.mts';

const MACHINE = 'b1c2d3e4f5061728';

function makeBotRun(overrides: Record<string, unknown> = {}) {
  return {
    machine: MACHINE,
    runId: 'run-2026-12-26-01',
    season: 's6',
    mode: 'levelling',
    characterClass: 'Dark Knight',
    levelReached: 47,
    durationSeconds: 3600,
    at: '2026-12-26T00:00:00Z',
    findings: [
      {
        message: 'Merchant did not open',
        count: 3,
        firstAt: '2026-12-25T23:15:00Z',
        lastAt: '2026-12-25T23:55:00Z',
      },
    ],
    ...overrides,
  };
}

test('POST /api/test-bots requires proof, deduplicates by runId, and feeds computeHubStats', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const unauth = await testBotsHandler(new Request('https://hnmo.au/api/test-bots', {
      method: 'POST',
      body: JSON.stringify(makeBotRun()),
    }));
    assert.equal(unauth.status, 401);

    const key = await firstAutoErrorKey(store, MACHINE);
    assert.ok(key);

    const disabledRes = await testBotsHandler(new Request('https://hnmo.au/api/test-bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HNMO-Auto-Error-Key': key },
      body: JSON.stringify(makeBotRun()),
    }));
    assert.equal(disabledRes.status, 403);
    assert.equal((await disabledRes.json()).error, 'test_bots_disabled');

    await saveFeaturePolicy(store, {
      hostRules: {
        host: { machine: MACHINE, switches: { features: { 'test-bots': true }, players: null, bots: null } },
      },
    });

    const okRes = await testBotsHandler(new Request('https://hnmo.au/api/test-bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HNMO-Auto-Error-Key': key },
      body: JSON.stringify(makeBotRun({ version: '1.0.9', test: true })),
    }));
    assert.equal(okRes.status, 200);
    assert.equal((await okRes.json()).duplicate, false);

    const dupRes = await testBotsHandler(new Request('https://hnmo.au/api/test-bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HNMO-Auto-Error-Key': key },
      body: JSON.stringify(makeBotRun()),
    }));
    assert.equal(dupRes.status, 200);
    assert.equal((await dupRes.json()).duplicate, true);

    const badRes = await testBotsHandler(new Request('https://hnmo.au/api/test-bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HNMO-Auto-Error-Key': key },
      body: JSON.stringify(makeBotRun({ playerName: 'NoNames' })),
    }));
    assert.equal(badRes.status, 400);

    const stats = await computeHubStats(store, new Date('2026-12-26T00:05:00Z'));
    assert.equal(stats.testBots.length, 1);
    assert.equal(stats.testBots[0].characterClass, 'Dark Knight');
    assert.equal(stats.testBots[0].levelReached, 47);
    assert.equal(stats.testBots[0].findings[0].count, 3);
  } finally {
    useStoreForTests(null);
  }
});

test('consolePage includes Test bots box', () => {
  const html = consolePage('/c/demo');
  assert.ok(html.includes('statsPartTestBots'));
  assert.ok(html.includes('Bot thử'));
});
