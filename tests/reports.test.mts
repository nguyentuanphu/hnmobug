// What servers send and when (owner, 10 Dec 2026): bug reports on their own with a gap per folder and a cap a day per
// computer, the weekly gap per server folder, and the numbers the developer sets in the console.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { readReportSettings, REPORT_DEFAULTS, saveReportSettings } from '../netlify/lib/report-settings.mts';
import { memoryStore } from './memory-store.mts';
import bugsFn from '../netlify/functions/bugs.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import setupFn from '../netlify/functions/setup.mts';

process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);

const post = (path: string, body: unknown) =>
  new Request(`https://hub.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const MACHINE = 'abcdef0123456789';
const FOLDER_A = 'aaaaaaaaaaaaaaaa';
const FOLDER_B = 'bbbbbbbbbbbbbbbb';
const bug = (n: number) => ({ text: `Bug number ${n} shows the wrong item`, category: 'item' });
const pending = (store: ReturnType<typeof memoryStore>) => [...store.data.keys()].filter((k) => k.startsWith('pending/')).length;

test('defaults until the developer saves; out-of-range numbers are refused', async () => {
  const store = memoryStore();
  assert.deepEqual(await readReportSettings(store), REPORT_DEFAULTS);
  assert.deepEqual(REPORT_DEFAULTS, { bugHours: 24, bugsPerDay: 20, weeklyMinDays: 6 });
  assert.equal(await saveReportSettings(store, { bugHours: 0, bugsPerDay: 20, weeklyMinDays: 6 }), null);
  assert.equal(await saveReportSettings(store, { bugHours: 2.5, bugsPerDay: 20, weeklyMinDays: 6 }), null);
  assert.equal(await saveReportSettings(store, { bugHours: 2 }), null);
  assert.deepEqual(await saveReportSettings(store, { bugHours: 2, bugsPerDay: 5, weeklyMinDays: 1 }), { bugHours: 2, bugsPerDay: 5, weeklyMinDays: 1 });
  assert.deepEqual(await readReportSettings(store), { bugHours: 2, bugsPerDay: 5, weeklyMinDays: 1 });
});

test('bugs go on their own: a gap per folder, a cap a day per computer, the rest waits', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await saveReportSettings(store, { bugHours: 24, bugsPerDay: 3, weeklyMinDays: 6 });
  const ctx = { ip: '203.0.113.9' };

  const first = await bugsFn(post('/api/bugs', { machine: MACHINE, folder: FOLDER_A, version: '1.0.6', bugs: [bug(1), bug(2), { text: 'short' }] }), ctx);
  const a = await first.json() as { ok: boolean; bugs: number; left: number; reports: { bugsPerDay: number } };
  assert.deepEqual([first.status, a.bugs, a.left, a.reports.bugsPerDay], [200, 2, 1, 3]);
  assert.equal(pending(store), 2);

  const again = await bugsFn(post('/api/bugs', { machine: MACHINE, folder: FOLDER_A, bugs: [bug(3)] }), ctx);
  assert.equal(again.status, 429, 'the same folder waits the gap');
  assert.ok(((await again.json()) as { next: string }).next);

  // Another folder on the same computer may send, but the computer has 1 left today.
  const other = await (await bugsFn(post('/api/bugs', { machine: MACHINE, folder: FOLDER_B, bugs: [bug(4), bug(5)] }), ctx)).json() as { bugs: number; left: number };
  assert.deepEqual([other.bugs, other.left], [1, 0]);
  assert.equal(pending(store), 3);

  assert.equal((await bugsFn(post('/api/bugs', { machine: 'nope', bugs: [] }), ctx)).status, 400);
});

test('the weekly gap counts per server folder; an older server without a folder per computer', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const ctx = { ip: '203.0.113.10' };
  const weekly = (folder?: string) => ({ machine: MACHINE, ...(folder ? { folder } : {}), version: '1.0.6', players: { peak: 3, limit: 10 } });

  assert.equal((await weeklyFn(post('/api/weekly', weekly(FOLDER_A)), ctx)).status, 200);
  assert.equal((await weeklyFn(post('/api/weekly', weekly(FOLDER_A)), ctx)).status, 429, 'same folder: too soon');
  const fresh = await weeklyFn(post('/api/weekly', weekly(FOLDER_B)), ctx);
  assert.equal(fresh.status, 200, 'a new install on the same computer is welcome');
  assert.equal(((await fresh.json()) as { reports: { weeklyMinDays: number } }).reports.weeklyMinDays, 6);
  assert.equal((await weeklyFn(post('/api/weekly', weekly()), ctx)).status, 429, 'no folder: the computer just sent');
});

test('the setup answer tells the server the numbers', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const body = { machine: MACHINE, folder: FOLDER_A, system: { os: 'Windows 11', arch: 'X64', cpu: 'Ryzen', cores: 8, ramGb: 16, dotnet: '10.0' }, game: { name: 'S', servers: [0], seasons: ['s6'], publicAddress: '', language: 'vi-VN' } };
  const answer = await (await setupFn(post('/api/setup', body), { ip: '203.0.113.11' })).json() as { reports: unknown };
  assert.deepEqual(answer.reports, REPORT_DEFAULTS);
});
