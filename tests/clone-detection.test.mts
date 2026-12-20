import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { ipHash, noteCloneSighting, useStoreForTests, type CloneRecord } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';
import setupFn from '../netlify/functions/setup.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import consoleFn from '../netlify/functions/console.mts';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://hub.example${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

test('Layer 4 stores first-run fingerprint per licence and stays unflagged on matching host + IP', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licenceId = 'L-2026-11-27-clean';
  const file = signLicence({ licensee: 'SingleHost', maxPlayers: 30, expires: null, machine: null, issued: '2026-11-27T00:00:00Z', id: licenceId }, privatePem(key));
  await store.setJSON(`licences/${licenceId}`, { id: licenceId, licensee: 'SingleHost', maxPlayers: 30, expires: null, machine: null, issued: '2026-11-27T00:00:00Z', requestId: null, revoked: null, file });

  const machine = '1111222233334444';
  const r1 = await setupFn(post('/api/setup', {
    machine,
    licence: file,
    fingerprint: 'fp_host_one_abc123',
    system: { os: 'Windows 11', arch: 'X64', cpu: 'Ryzen 9', cores: 16, ramGb: 32, dotnet: '10.0' },
    game: { name: 'Server One', servers: [0], seasons: ['s6'], publicAddress: '', language: 'vi-VN' },
  }), { ip: '203.0.113.10' });
  assert.equal(r1.status, 200);

  const r2 = await weeklyFn(post('/api/weekly', {
    machine,
    licence: file,
    fingerprint: 'fp_host_one_abc123',
    os: 'Windows 11',
    version: '1.0.0',
    players: { peak: 5, limit: 30 },
  }), { ip: '203.0.113.11' }); // same /24 subnet and same fingerprint
  assert.equal(r2.status, 200);
  const weeklyBody = await r2.json() as { ok: boolean; revoked: boolean };
  assert.equal(weeklyBody.ok, true);
  assert.equal(weeklyBody.revoked, false);

  const clone = JSON.parse(store.data.get(`clones/${licenceId}`)!) as CloneRecord;
  assert.equal(clone.flagged, false);
  assert.equal(clone.firstRun.fingerprint, 'fp_host_one_abc123');
  assert.equal(clone.sightings.length, 1);
});

test('Layer 4 passively flags two unrelated fingerprints/IPs in the hub with no action on host and no player data', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licenceId = 'L-2026-11-27-clone';
  const file = signLicence({ licensee: 'ClonedHost', maxPlayers: 50, expires: null, machine: null, issued: '2026-11-27T00:00:00Z', id: licenceId }, privatePem(key));
  await store.setJSON(`licences/${licenceId}`, { id: licenceId, licensee: 'ClonedHost', maxPlayers: 50, expires: null, machine: null, issued: '2026-11-27T00:00:00Z', requestId: null, revoked: null, file });

  // First run from host A
  await setupFn(post('/api/setup', {
    machine: 'aaaa1111bbbb2222',
    licence: file,
    fingerprint: 'fp_original_server',
    system: { os: 'Linux', arch: 'X64', cpu: 'EPYC', cores: 8, ramGb: 16, dotnet: '10.0' },
    game: { name: 'Origin', servers: [0], seasons: ['s6'], publicAddress: '', language: 'en-US' },
  }), { ip: '203.0.113.20' });

  // Second sighting from unrelated fingerprint & IP
  const weeklyRes = await weeklyFn(post('/api/weekly', {
    machine: 'cccc3333dddd4444',
    licence: file,
    fingerprint: 'fp_unrelated_clone',
    os: 'Windows',
    version: '1.0.0',
    players: { peak: 12, limit: 50 },
    bugs: [{ text: 'Player Alice@test reported crash' }],
  }), { ip: '198.51.100.77' });
  assert.equal(weeklyRes.status, 200);
  const body = await weeklyRes.json() as { ok: boolean; revoked: boolean };
  assert.equal(body.ok, true);
  assert.equal(body.revoked, false, 'passive: weekly never tells the host or withdraws here');

  const rawClone = store.data.get(`clones/${licenceId}`)!;
  assert.equal(rawClone.includes('198.51.100.77'), false, 'never stores raw IP in clone record');
  assert.equal(rawClone.includes(ipHash('198.51.100.77')), true, 'stores salted hashed IP in clone record');
  assert.equal(rawClone.includes('Alice'), false, 'never stores player data in clone record');
  const clone = JSON.parse(rawClone) as CloneRecord;
  assert.equal(clone.flagged, true);
  assert.equal(clone.sightings.length, 2);
  assert.match(clone.reason ?? '', /unrelated/);

  // Console state exposes clone flag passively; licence itself stays unrevoked
  const base = `/c/${process.env.CONSOLE_SLUG}`;
  const code = totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000));
  const loginRes = await consoleFn(post(`${base}/api/login`, { password: 'correct horse battery', code }, { 'X-Console': '1' }), { ip: '203.0.113.20' });
  const jar = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const state = await (await consoleFn(new Request(`https://hub.example${base}/api/state`, { headers: { cookie: jar, 'X-Console': '1' } }), { ip: '203.0.113.20' })).json() as {
    clones: CloneRecord[];
    licences: { id: string; revoked: string | null; clone: CloneRecord | null }[];
  };
  assert.equal(state.clones.length, 1);
  assert.equal(state.clones[0].licenceId, licenceId);
  assert.equal(state.licences[0].revoked, null);
  assert.equal(state.licences[0].clone?.flagged, true);
});

test('Layer 4 does not flag an IP change alone or A->B->A over days, and flags different machines or real two-place concurrency', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licId = 'L-2026-12-18-roam';
  const file = signLicence({ licensee: 'RoamHost', maxPlayers: 30, expires: null, machine: null, issued: '2026-12-01T00:00:00Z', id: licId }, privatePem(key));
  await store.setJSON(`licences/${licId}`, { id: licId, licensee: 'RoamHost', maxPlayers: 30, expires: null, machine: null, issued: '2026-12-01T00:00:00Z', requestId: null, revoked: null, file });

  const machine = '5555666677778888';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T10:00:00Z') });
  t.after(() => t.mock.timers.reset());

  // Same machine moves across completely different networks (ISP / IPv6 / VPN fallback over days: A -> B -> A)
  await setupFn(post('/api/setup', {
    machine,
    licence: file,
    fingerprint: 'fp_single_server_box',
    system: { os: 'Linux', arch: 'X64', cpu: 'EPYC', cores: 8, ramGb: 16, dotnet: '10.0' },
    game: { name: 'RoamServer', servers: [0], seasons: ['s6'], publicAddress: '', language: 'en-US' },
  }), { ip: '203.0.113.10' });

  t.mock.timers.tick(3 * 86400_000); // day +3: IP B
  await weeklyFn(post('/api/weekly', {
    machine,
    licence: file,
    fingerprint: 'fp_single_server_box',
    os: 'Linux',
    version: '1.0.8',
    players: { peak: 10, limit: 30 },
  }), { ip: '198.51.100.77' });

  let clone = JSON.parse(store.data.get(`clones/${licId}`)!) as CloneRecord;
  assert.equal(clone.flagged, false, 'IP network change alone on same machine must never flag');

  // Move back to IP A on day +9 (A -> B -> A over days): MUST NOT flag!
  t.mock.timers.tick(6 * 86400_000);
  await weeklyFn(post('/api/weekly', {
    machine,
    licence: file,
    fingerprint: 'fp_single_server_box',
    os: 'Linux',
    version: '1.0.8',
    players: { peak: 12, limit: 30 },
  }), { ip: '203.0.113.10' });

  clone = JSON.parse(store.data.get(`clones/${licId}`)!) as CloneRecord;
  assert.equal(clone.flagged, false, 'A -> B -> A over days must NOT trigger a clone flag');

  // Real concurrency #1: >= 2 alternations between unrelated networks within 24-48h (A, B, A, B) flags
  const licAlt = 'L-2026-12-18-alt48';
  const tStart = Date.parse('2026-12-10T00:00:00Z');
  for (const [offsetHours, ip] of [[0, '203.0.113.10'], [6, '198.51.100.77'], [12, '203.0.113.10'], [18, '198.51.100.77']] as const) {
    await noteCloneSighting(store, licAlt, { machine, fingerprint: 'fp_alt', ip }, new Date(tStart + offsetHours * 3600_000));
  }
  const altClone = JSON.parse(store.data.get(`clones/${licAlt}`)!) as CloneRecord;
  assert.equal(altClone.flagged, true, 'alternating A, B, A, B within 48h must flag');
  assert.match(altClone.reason ?? '', /two places at once/);

  // Real concurrency #2: 2 pings from unrelated networks within minutes (<= 15m) flags
  const licRapid = 'L-2026-12-18-rapid';
  await noteCloneSighting(store, licRapid, { machine, fingerprint: 'fp_rapid', ip: '203.0.113.10' }, new Date(tStart));
  await noteCloneSighting(store, licRapid, { machine, fingerprint: 'fp_rapid', ip: '198.51.100.77' }, new Date(tStart + 5 * 60_000));
  const rapidClone = JSON.parse(store.data.get(`clones/${licRapid}`)!) as CloneRecord;
  assert.equal(rapidClone.flagged, true, 'pings from unrelated networks within 5 minutes must flag');
  assert.match(rapidClone.reason ?? '', /two places at once/);
});
