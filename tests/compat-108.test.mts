import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';
import requestFn from '../netlify/functions/report.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import bugsFn from '../netlify/functions/bugs.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import latestFn from '../netlify/functions/latest.mts';
import reachabilityFn from '../netlify/functions/reachability.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HUB_KEY ??= 'h'.repeat(40);
process.env.UPDATE_TOKEN_SECRET ??= 'u'.repeat(40);

const MACHINE = '8e5abdd396d53501';
const LEGACY = '1122334455667788';
const ctx = { ip: '203.0.113.42' };

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://hub.example${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

test('1.0.8 compat: POST /api/weekly (heartbeat) accepts 1.0.8 shape and returns fields 1.0.8 reads', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licenceId = 'L-2026-12-01-108abc';
  const file = signLicence(
    { licensee: 'Server 108', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-12-01T00:00:00Z', id: licenceId },
    privatePem(key),
  );
  await store.setJSON(`licences/${licenceId}`, {
    id: licenceId,
    licensee: 'Server 108',
    maxPlayers: 40,
    expires: '2028-01-01',
    machine: MACHINE,
    issued: '2026-12-01T00:00:00Z',
    requestId: null,
    revoked: null,
    file,
  });

  // Exact shape sent by release/1.0.8 DeveloperHub.SendWeeklyAsync (no 1.0.9 fields).
  const res = await weeklyFn(post('/api/weekly', {
    machine: MACHINE,
    folder: '1234567890abcdef',
    licence: licenceId,
    version: '1.0.8',
    system: { os: 'Linux', cores: 4, ramGb: 8 },
    players: { peak: 12 },
    health: { errors: 0 },
    features: { s6: true, s9: true },
  }), ctx);

  assert.equal(res.status, 200);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(typeof body.revoked, 'boolean');
  assert.equal(body.revoked, false);
  assert.ok(body.reports === undefined || typeof body.reports === 'object');
});

test('1.0.8 compat: POST /api/licence (licence refresh) accepts 1.0.8 AskLicenceAsync shape and returns status/licence/autoErrorKey', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);

  const token = 'tok_' + 'x'.repeat(30);
  const askedRes = await requestFn(post('/api/request', {
    machine: MACHINE,
    name: 'Host 108',
    players: 40,
    token,
    version: '1.0.8',
  }), ctx);
  assert.equal(askedRes.status, 200);
  const asked = await askedRes.json() as { request: string };

  const licenceId = 'L-2026-12-01-108lic';
  const file = signLicence(
    { licensee: 'Host 108', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-12-01T00:00:00Z', id: licenceId },
    privatePem(key),
  );
  await store.setJSON(`licences/${licenceId}`, {
    id: licenceId,
    licensee: 'Host 108',
    maxPlayers: 40,
    expires: '2028-01-01',
    machine: MACHINE,
    issued: '2026-12-01T00:00:00Z',
    requestId: asked.request,
    revoked: null,
    file,
    revision: 2,
  });
  const reqRec = await store.get(`requests/${asked.request}`, { type: 'json' }) as Record<string, unknown>;
  await store.setJSON(`requests/${asked.request}`, { ...reqRec, status: 'issued', licenceId, licence: file });

  // Exact shape sent by release/1.0.8 DeveloperHub.AskLicenceAsync (PostWithDateAsync adds machine).
  const res = await requestFn(post('/api/licence', {
    machine: MACHINE,
    request: asked.request,
    token,
    needAutoErrorKey: true,
  }), ctx);

  assert.equal(res.status, 200);
  const answer = await res.json() as Record<string, unknown>;
  assert.equal(answer.status, 'issued');
  assert.equal(typeof answer.licence, 'string');
  assert.ok((answer.licence as string).length > 20);
  assert.ok(answer.autoErrorKey === undefined || (typeof answer.autoErrorKey === 'string' && answer.autoErrorKey.length >= 32));
});

test('1.0.8 compat: POST /api/update-check and GET /api/latest accept 1.0.8 update question and return manifest + files', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevUpdates = process.env.UPDATES_URL;
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  t.after(() => {
    useStoreForTests(null);
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
  });

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licenceId = 'L-2026-12-01-108upd';
  const file = signLicence(
    { licensee: 'Updater 108', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-12-01T00:00:00Z', id: licenceId },
    privatePem(key),
  );
  await store.setJSON(`licences/${licenceId}`, {
    id: licenceId,
    licensee: 'Updater 108',
    maxPlayers: 40,
    expires: '2028-01-01',
    machine: MACHINE,
    issued: '2026-12-01T00:00:00Z',
    requestId: null,
    revoked: null,
    file,
  });
  await store.setJSON('config/latest', { version: '1.0.9', tag: '1.0.9', url: '', notes: '1.0.9 release', published: '2026-12-28T00:00:00Z' });
  await store.setJSON('releases/1.0.9/manifest', {
    version: '1.0.9',
    files: [{ path: 'server/HNMO.Startup.dll', sha256: 'b'.repeat(64), size: 2048, exec: false }],
  });

  // Exact shape sent by release/1.0.8 DeveloperHub.CheckForUpdateAsync (no tester/platform fields).
  const res = await updateCheckFn(post('/api/update-check', {
    machineId: MACHINE,
    legacyMachineId: LEGACY,
    buildStamp: 'HNMO-108-20261201',
    licenceId,
    licence: Buffer.from(file).toString('base64'),
  }), ctx);

  assert.equal(res.status, 200);
  const body = await res.json() as {
    manifestVersion?: string;
    downloadBase?: string;
    token?: string;
    files?: { path: string; sha256: string; size: number; exec: boolean }[];
  };
  assert.equal(body.manifestVersion, '1.0.9');
  assert.ok(body.downloadBase && body.token);
  assert.ok(Array.isArray(body.files) && body.files.length === 1);
  assert.equal(body.files[0].path, 'server/HNMO.Startup.dll');

  const latestRes = await latestFn(new Request('https://hub.example/api/latest'), ctx);
  assert.equal(latestRes.status, 200);
  const latestBody = await latestRes.json() as { tag_name?: string; published_at?: string; html_url?: string };
  assert.equal(latestBody.tag_name, '1.0.9');
  assert.equal(latestBody.published_at, '2026-12-28T00:00:00Z');
});

test('1.0.8 compat: POST /api/bugs accepts 1.0.8 SendBugsAsync payload and returns accepted count', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const res = await bugsFn(post('/api/bugs', {
    machine: MACHINE,
    folder: '1234567890abcdef',
    version: '1.0.8',
    bugs: [
      { text: '1.0.8 sample bug report', category: 'ui', season: 's6' },
    ],
  }), ctx);

  assert.equal(res.status, 200);
  const body = await res.json() as { bugs?: number };
  assert.equal(body.bugs, 1);
});

test('1.0.8 compat: POST /api/reachability rejects unlinked 1.0.8-style machine cleanly without 500', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const res = await reachabilityFn(post('/api/reachability', {
    machine: MACHINE,
    ports: [44405, 55901],
  }), ctx);

  assert.ok(res.status >= 400 && res.status < 500, `expected 4xx, got ${res.status}`);
  const body = await res.json() as { error?: string };
  assert.equal(typeof body.error, 'string');
});
