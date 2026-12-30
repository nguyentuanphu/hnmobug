// HUB-110-09: Inter-server contests (displayOnly, mandatory host disclaimer, 1y archive, ownership guard).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { listContests, upsertContestDefinition } from '../netlify/lib/contests.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import contestsFn from '../netlify/functions/contests.mts';
import directoryFn from '../netlify/functions/directory.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.120' };
const MACHINE_A = '1234567890abcdef';
const MACHINE_B = 'fedcba0987654321';

const post = (path: string, body: unknown) =>
  new Request(`https://hnmo.au${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function makeAuth(machine: string, token: string) {
  const res = await requestFn(post('/api/request', { machine, name: 'Host', players: 50, token }), CTX);
  const body = (await res.json()) as { request: string };
  return { machine, request: body.request, token };
}

test('HUB-110-09 enforces displayOnly, host disclaimer, ownership check, and 1y archive cutoff', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const authA = await makeAuth(MACHINE_A, 'a'.repeat(32));
  const authB = await makeAuth(MACHINE_B, 'b'.repeat(32));
  assert.equal((await directoryFn(post('/api/directory', {
    ...authA, code: 'dragon', name: 'Dragon Realm', connectUrl: 'https://dragon.example.com',
  }), CTX)).status, 200);
  assert.equal((await directoryFn(post('/api/directory', {
    ...authB, code: 'phoenix', name: 'Phoenix Realm', connectUrl: 'https://phoenix.example.com',
  }), CTX)).status, 200);

  const now = new Date();
  const start = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const end = new Date(now.getTime() + 7 * 24 * 3600_000).toISOString();
  await upsertContestDefinition(store, {
    contestId: 'winter_2026',
    title: { en: 'Winter Castle Race', vi: 'Đua Công Thành Mùa Đông' },
    realmScope: 's6',
    startsAtUtc: start,
    endsAtUtc: end,
  });

  // Machine B cannot submit for Machine A's serverCode
  const hijack = await contestsFn(post('/api/contests/submit', {
    ...authB, contestId: 'winter_2026', serverCode: 'dragon', displayScore: 9999,
  }), CTX);
  assert.equal(hijack.status, 403);

  // Machine A submits 100, Machine B submits 250 -> Phoenix ranks #1, Dragon ranks #2
  assert.equal((await contestsFn(post('/api/contests/submit', {
    ...authA, contestId: 'winter_2026', serverCode: 'dragon', displayScore: 100, badgeId: 'top-2',
  }), CTX)).status, 200);
  assert.equal((await contestsFn(post('/api/contests/submit', {
    ...authB, contestId: 'winter_2026', serverCode: 'phoenix', displayScore: 250, badgeId: 'top-1',
  }), CTX)).status, 200);

  const listRes = await contestsFn(new Request('https://hnmo.au/api/contests'), CTX);
  assert.equal(listRes.status, 200);
  const body = (await listRes.json()) as {
    contests: Array<{
      displayOnly: boolean;
      resultsReportedByHostsDisclaimer: boolean;
      standings: Array<{ rank: number; serverCode: string; displayScore: number }>;
    }>;
  };
  assert.equal(body.contests.length, 1);
  assert.equal(body.contests[0].displayOnly, true);
  assert.equal(body.contests[0].resultsReportedByHostsDisclaimer, true);
  assert.equal(body.contests[0].standings[0].serverCode, 'phoenix');
  assert.equal(body.contests[0].standings[0].rank, 1);
  assert.equal(body.contests[0].standings[1].serverCode, 'dragon');
  assert.equal(body.contests[0].standings[1].rank, 2);

  // 1-year archive cutoff hides contests ended > 365 days ago
  const after400d = new Date(Date.parse(end) + 400 * 24 * 3600_000);
  assert.equal((await listContests(store, after400d)).length, 0);
});
