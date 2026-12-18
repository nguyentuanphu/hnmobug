// HNMO 1.0.6 makes a folder's id from its install id alone (owner, 13 Dec 2026); up to 1.0.5 the id also hashed the
// folder's path. A 1.0.6 server sends its old id as legacyFolder, so an upgraded folder takes its old entry over: it never
// counts as a second folder of the computer, and its report gaps go on. Older servers keep working unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { listLimitFlags, noteFolder, type FolderRecord } from '../netlify/lib/limits.mts';
import { memoryStore } from './memory-store.mts';
import bugsFn from '../netlify/functions/bugs.mts';
import setupFn from '../netlify/functions/setup.mts';
import weeklyFn from '../netlify/functions/weekly.mts';

process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);

const post = (path: string, body: unknown) =>
  new Request(`https://hub.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const MACHINE = '1234567890abcdef';
const OLD_ID = '0123456789abcdef'; // the folder's id up to 1.0.5 (install id and path)
const NEW_ID = 'fedcba9876543210'; // the same folder's id from 1.0.6 (install id only)
const OTHER = 'aaaaaaaaaaaaaaaa';
const DAY = 24 * 3600 * 1000;
const at = (days: number) => new Date(Date.UTC(2026, 11, 1) + days * DAY);
const report = (folder: string, legacyFolder?: string) =>
  ({ machine: MACHINE, folder, ...(legacyFolder ? { legacyFolder } : {}), ip: '', licenceId: null, allowed: 1 });
const setup = (folder: string, legacyFolder?: string) => ({
  machine: MACHINE, folder, ...(legacyFolder ? { legacyFolder } : {}), fingerprint: 'fp',
  system: { os: 'Windows 11', arch: 'X64', cpu: 'Ryzen', cores: 8, ramGb: 16, dotnet: '10.0' },
  game: { name: 'S', servers: [0], seasons: ['s6'], publicAddress: '', language: 'vi-VN' },
});
const folders = async (store: ReturnType<typeof memoryStore>) =>
  Object.keys(((await store.get(`limit-folders/${MACHINE}`, { type: 'json' })) as FolderRecord).folders).sort();

test('an upgraded folder takes its old entry over and is not flagged as a second folder', async () => {
  const store = memoryStore();
  await noteFolder(store, report(OLD_ID), at(0)); // 1.0.5
  await noteFolder(store, report(NEW_ID, OLD_ID), at(1)); // the same folder after the upgrade
  assert.deepEqual(await folders(store), [NEW_ID]);
  assert.deepEqual(await listLimitFlags(store, at(1)), [], 'one folder, one allowed');

  // The new id alone on later reports: nothing changes.
  await noteFolder(store, report(NEW_ID, OLD_ID), at(2));
  assert.deepEqual(await folders(store), [NEW_ID]);
});

test('negative control: without legacyFolder the upgraded folder counts twice for 14 days', async () => {
  const store = memoryStore();
  await noteFolder(store, report(OLD_ID), at(0));
  await noteFolder(store, report(NEW_ID), at(1));
  assert.deepEqual(await folders(store), [OLD_ID, NEW_ID].sort());
  assert.equal((await listLimitFlags(store, at(1)))[0]?.count, 2);
});

test('legacyFolder takes over only the folder it names; another folder of the computer still counts', async () => {
  const store = memoryStore();
  await noteFolder(store, report(OLD_ID), at(0));
  await noteFolder(store, report(OTHER), at(0));
  await noteFolder(store, report(NEW_ID, OLD_ID), at(1));
  assert.deepEqual(await folders(store), [NEW_ID, OTHER].sort());
  assert.equal((await listLimitFlags(store, at(1)))[0]?.count, 2, 'two real folders, one allowed');
});

test('an older server (no legacyFolder) is noted as before, and a legacyFolder nobody had changes nothing', async () => {
  const store = memoryStore();
  await noteFolder(store, report(OLD_ID), at(0));
  await noteFolder(store, report(OLD_ID), at(1));
  assert.deepEqual(await folders(store), [OLD_ID]);
  await noteFolder(store, report(NEW_ID, 'bbbbbbbbbbbbbbbb'), at(2));
  assert.deepEqual(await folders(store), [NEW_ID, OLD_ID].sort());
});

test('setup, weekly and bug reports: the old entry is taken over and the gaps go on under the new id', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const ctx = { ip: '203.0.113.20' };

  // 1.0.5: setup, weekly and a bug report under the old id.
  assert.equal((await setupFn(post('/api/setup', setup(OLD_ID)), ctx)).status, 200);
  const weekly = (folder: string, legacyFolder?: string) =>
    ({ machine: MACHINE, folder, ...(legacyFolder ? { legacyFolder } : {}), version: '1.0.6', players: { peak: 3, limit: 10 } });
  assert.equal((await weeklyFn(post('/api/weekly', weekly(OLD_ID)), ctx)).status, 200);
  const bug = { text: 'Bug number 1 shows the wrong item', category: 'item' };
  assert.equal((await bugsFn(post('/api/bugs', { machine: MACHINE, folder: OLD_ID, bugs: [bug] }), ctx)).status, 200);

  // 1.0.6, minutes later: the same folder under its new id.
  assert.equal((await setupFn(post('/api/setup', setup(NEW_ID, OLD_ID)), ctx)).status, 200);
  assert.deepEqual(await folders(store), [NEW_ID], 'one folder');
  assert.equal((await weeklyFn(post('/api/weekly', weekly(NEW_ID, OLD_ID)), ctx)).status, 429, 'the weekly gap goes on');
  assert.equal((await bugsFn(post('/api/bugs', { machine: MACHINE, folder: NEW_ID, legacyFolder: OLD_ID, bugs: [bug] }), ctx)).status, 429, 'the bug gap goes on');

  // Negative control: a new id without legacyFolder is a new folder with its own gap.
  assert.equal((await weeklyFn(post('/api/weekly', weekly(OTHER)), ctx)).status, 200);
});
