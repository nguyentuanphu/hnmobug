import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { hashPassword, sign, totpCode } from '../netlify/lib/auth.mts';
import {
  cleanBootId,
  CONCURRENCY_PREFIX,
  isMachineExcludedFromLicence,
  listConcurrencyFlags,
  noteLicenceBoot,
  withdrawExtraMachines,
  type LicenceConcurrencyRecord,
} from '../netlify/lib/concurrency.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import {
  buildConsoleHostsEnrichment,
  mergeOwnerMachines,
  normalizeServerNameForHint,
  recordMachineAccountLink,
  unmergeOwnerMachines,
} from '../netlify/lib/host-links.mts';
import { ipHash, netlifyGeoCountry, useStoreForTests, type HostRecord, type LicenceRecord, type SeenRecord, type SetupRecord } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { deleteMachine } from '../netlify/lib/limits.mts';
import { cleanNickname, cleanSetup, cleanWeekly } from '../netlify/lib/report.mts';
import { computeHubStats } from '../netlify/lib/stats.mts';
import { upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import consoleFn from '../netlify/functions/console.mts';
import setupFn from '../netlify/functions/setup.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import { memoryStore } from './memory-store.mts';

const SLUG = 'a1b2c3d4e5f6a7b8';
const PASS = 'correct horse battery';
const TOTP = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

function setupTestEnv(t: { after(fn: () => void): void }) {
  const saved = { ...process.env };
  process.env.SESSION_SECRET = 's'.repeat(40);
  process.env.LICENCE_KEY_SECRET = 'k'.repeat(40);
  process.env.UPDATE_TOKEN_SECRET = 'u'.repeat(40);
  process.env.CONSOLE_SLUG = SLUG;
  process.env.CONSOLE_TOTP_SECRET = TOTP;
  process.env.CONSOLE_PASSWORD_HASH = hashPassword(PASS);
  process.env.ACCOUNT_SESSION_SECRET = 'a'.repeat(40);
  process.env.ACCOUNT_PII_SECRET = 'p'.repeat(40);
  process.env.ACCOUNT_HASH_SALT = 'h'.repeat(32);
  delete process.env.HUB_SALT;

  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => {
    useStoreForTests(null);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });
  return store;
}

async function loginConsole(): Promise<{ bothCookies: string; sessionOnly: string }> {
  const code = totpCode(TOTP, Math.floor(Date.now() / 30_000));
  const res = await consoleFn(
    new Request(`https://hnmo.au/c/${SLUG}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Console': '1' },
      body: JSON.stringify({ password: PASS, code }),
    }),
    { ip: '198.51.100.2' },
  );
  assert.equal(res.status, 200);
  const cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  return {
    bothCookies: cookies.join('; '),
    sessionOnly: cookies.find((c) => c.startsWith('hnmo_session='))!,
  };
}

test('H1: netlifyGeoCountry trusts only Netlify geo/x-nf-geo, weekly records country/lastCountry, stats falls back, and setups/<legacy> moves with hosts/<legacy>', async (t) => {
  const store = setupTestEnv(t);

  // 1. Spoofed x-country header MUST be ignored on both setup and weekly.
  const spoofReq = new Request('https://hnmo.au/api/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-country': 'ZZ · Spoofed' },
    body: JSON.stringify({
      machine: '1111000011110001',
      system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, dotnet: '10.0' },
      game: { name: 'SpoofTest', servers: [0], seasons: ['s6'], publicAddress: '', language: 'en' },
    }),
  });
  assert.equal(netlifyGeoCountry(spoofReq, {}), '');
  assert.equal((await setupFn(spoofReq, { ip: '203.0.113.10' })).status, 200);
  const sSpoof = (await store.get('setups/1111000011110001', { type: 'json' })) as SetupRecord;
  assert.equal(sSpoof.country, '');

  // 2. x-nf-geo base64 header works when context.geo is absent; context.geo works on weekly.
  const nfGeoB64 = Buffer.from(JSON.stringify({ country: { code: 'sg', name: 'Singapore' } }), 'utf8').toString('base64');
  const wkMachine = '2222000022220002';
  const wkRes = await weeklyFn(
    new Request('https://hnmo.au/api/weekly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-nf-geo': nfGeoB64, 'x-country': 'XX' },
      body: JSON.stringify({
        machine: wkMachine,
        version: '1.0.9',
        os: 'Windows 11',
        uptimeHours: 10,
        players: { peak: 8, limit: 10 },
        game: { name: 'SG Realm' },
      }),
    }),
    { ip: '203.0.113.20' },
  );
  assert.equal(wkRes.status, 200);
  const hostSg = (await store.get(`hosts/${wkMachine}`, { type: 'json' })) as HostRecord;
  assert.equal(hostSg.country, 'SG · Singapore');
  assert.equal(hostSg.lastCountry, 'SG · Singapore');

  // Stats falls back to host.country / host.lastCountry even with no setup record.
  const stats = await computeHubStats(store);
  assert.equal(stats.byCountry['SG · Singapore'], 1);
  assert.equal(stats.hosts.find((h) => h.machine === wkMachine)?.country, 'SG · Singapore');

  // Next weekly with context.geo updates lastCountry; without geo preserves prior lastCountry.
  await store.setJSON(`hosts/${wkMachine}`, { ...hostSg, lastSeen: '2020-01-01T00:00:00Z' });
  await weeklyFn(
    new Request('https://hnmo.au/api/weekly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine: wkMachine, version: '1.0.9', players: { peak: 9, limit: 10 } }),
    }),
    { ip: '203.0.113.21', geo: { country: { code: 'VN', name: 'Vietnam' } } },
  );
  const hostVn = (await store.get(`hosts/${wkMachine}`, { type: 'json' })) as HostRecord;
  assert.equal(hostVn.country, 'VN · Vietnam');
  assert.equal(hostVn.lastCountry, 'VN · Vietnam');

  // 3. Move parity: setups/<legacy> moves together with hosts/<legacy> on weekly migration, setup migration, and account link!
  const legA = 'aaaa0000aaaa0001';
  const newA = 'bbbb0000bbbb0001';
  await setupFn(
    new Request('https://hnmo.au/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machine: legA,
        heardFrom: 'fb',
        machineNickname: 'OldBox',
        system: { os: 'Windows', arch: 'x64', cpu: 'i7', cores: 8, ramGb: 16, dotnet: '10.0' },
        game: { name: 'LegacyRealm', servers: [0], seasons: ['s6'], publicAddress: '', language: 'vi' },
      }),
    }),
    { ip: '198.51.100.30', geo: { country: { code: 'VN', name: 'Vietnam' } } },
  );
  await weeklyFn(
    new Request('https://hnmo.au/api/weekly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine: legA, version: '1.0.8', game: { name: 'LegacyRealm' } }),
    }),
    { ip: '198.51.100.30', geo: { country: { code: 'VN', name: 'Vietnam' } } },
  );
  const oldHost = (await store.get(`hosts/${legA}`, { type: 'json' })) as HostRecord;
  await store.setJSON(`hosts/${legA}`, { ...oldHost, lastSeen: '2020-01-01T00:00:00Z' });

  const migWk = await weeklyFn(
    new Request('https://hnmo.au/api/weekly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine: newA, legacyMachine: legA, version: '1.0.9', game: { name: 'LegacyRealm' } }),
    }),
    { ip: '198.51.100.31', geo: { country: { code: 'VN', name: 'Vietnam' } } },
  );
  assert.equal(migWk.status, 200);
  assert.equal(store.data.has(`hosts/${legA}`), false, 'hosts/<legacy> deleted');
  assert.equal(store.data.has(`setups/${legA}`), false, 'setups/<legacy> moved & deleted alongside hosts/<legacy>');
  const movedSetup = (await store.get(`setups/${newA}`, { type: 'json' })) as SetupRecord;
  assert.equal(movedSetup.machine, newA);
  assert.equal(movedSetup.legacyMachine, legA);
  assert.equal(movedSetup.heardFrom, 'fb');
  assert.equal(movedSetup.machineNickname, 'OldBox');

  // Also test setup migration directly + recordMachineAccountLink migration + deleteMachine verified legacy cleanup.
  const legB = 'cccc0000cccc0002';
  const newB = 'dddd0000dddd0002';
  await store.setJSON(`setups/${legB}`, {
    machine: legB,
    legacyMachine: null,
    at: '2026-12-01T00:00:00Z',
    firstAt: '2026-11-20T00:00:00Z',
    times: 1,
    version: '1.0.7',
    licensee: null,
    ip: ipHash('198.51.100.40'),
    country: 'AU',
    system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, freeDiskGb: 20, dotnet: '10.0' },
    game: { name: 'MoveSetup', servers: [0], seasons: ['s6'], publicAddress: '', language: 'en' },
    host: { name: 'Alice', contact: '' },
    heardFrom: 'yt',
  } satisfies SetupRecord);
  await store.setJSON(`hosts/${legB}`, {
    machine: legB,
    firstSeen: '2026-11-20T00:00:00Z',
    lastSeen: '2026-12-01T00:00:00Z',
    licensee: null,
    licenceId: null,
    licenceExpires: null,
    licenceProblem: null,
    bugsSent: 0,
    weeks: [],
    latest: {
      version: '1.0.7', os: 'Linux', uptimeHours: 5,
      players: { peak: 2, limit: 10, accounts: 1, characters: 1, online: 1, graceStarted: null },
      health: { crashes: 0, errors: 0, integrity: 'ok' },
      features: { season9: false, arena: false, expRate: 1, dropRate: 1, plugins: [] },
      game: { name: 'MoveSetup' }, host: { name: 'Alice', contact: '' }, test: false,
    },
  } satisfies HostRecord);

  const acc = await upsertVerifiedAccount(store, { email: 'mig@example.com', method: 'google', googleSub: 'sub-mig', ip: '198.51.100.40' });
  const linked = await recordMachineAccountLink(store, {
    machine: newB,
    legacyMachine: legB,
    accountId: acc.id,
    method: 'google',
    purpose: 'account',
  });
  assert.equal(linked.allowed, true);
  assert.equal(store.data.has(`hosts/${legB}`), false);
  assert.equal(store.data.has(`setups/${legB}`), false);
  assert.equal(((await store.get(`hosts/${newB}`, { type: 'json' })) as HostRecord).accountId, acc.id);
  assert.equal(((await store.get(`setups/${newB}`, { type: 'json' })) as SetupRecord).accountId, acc.id);

  assert.equal(await deleteMachine(store, newB), true);
  assert.equal(store.data.has(`hosts/${newB}`), false);
  assert.equal(store.data.has(`setups/${newB}`), false);
});

test('H3: accountId grouping, "có thể cùng chủ" heuristic (hashed IP, /24 subnet, normalized name), owner-merge/unmerge, machineNickname & offline visibility', async (t) => {
  const store = setupTestEnv(t);
  const { bothCookies, sessionOnly } = await loginConsole();

  // 1. machineNickname sanitization: strips control chars, max 60, NEVER uses computerName/hostname.
  assert.equal(cleanNickname('  My\x00\x07\x1f VPS  \x7f Node  '), 'My VPS   Node');
  assert.equal(cleanNickname('x'.repeat(80))!.length, 60);
  assert.equal(cleanNickname('   \u0000\u0007  '), null);
  const wkClean = cleanWeekly({ computerName: 'DESKTOP-SECRET', hostname: 'WIN-BOX', machineNickname: '  SG\nNode-01  ' })!;
  assert.equal(wkClean.machineNickname, 'SGNode-01');
  const wkNoNick = cleanWeekly({ computerName: 'DESKTOP-SECRET', hostname: 'WIN-BOX' })!;
  assert.equal(wkNoNick.machineNickname, undefined);
  const stNoNick = cleanSetup({
    computerName: 'DESKTOP-SECRET',
    system: { os: 'Win', arch: 'x64', cpu: 'i7', cores: 4, ramGb: 8, dotnet: '10.0', computerName: 'WIN-BOX' },
  })!;
  assert.equal(stNoNick.machineNickname, undefined);

  assert.equal(normalizeServerNameForHint('MU Rồng Vàng!!'), 'murongvang');
  assert.equal(normalizeServerNameForHint('mu rong vang'), 'murongvang');
  assert.equal(normalizeServerNameForHint('(unnamed)'), '');

  // 2. Seed:
  // - g1, g2 linked to same Google account accG -> automatically grouped together.
  // - u1 (unlinked, IP 203.0.113.10, name "MU Rồng Vàng", nickname "VPS Hà Nội")
  // - u2 (unlinked, IP 203.0.113.99 — same /24 subnet as u1!, name "Other", offline 90 days ago!)
  // - u3 (unlinked, different IP 198.51.100.55, name "mu rong vang" — same normalized name as u1!)
  // - u4 (unlinked, different IP 192.0.2.5, name "Unique Realm", setup-only no weekly report)
  const accG = await upsertVerifiedAccount(store, { email: 'google-owner@example.com', method: 'google', googleSub: 'g-sub-1', ip: '198.51.100.1' });
  const mG1 = '1000000000000001';
  const mG2 = '1000000000000002';
  const mU1 = '2000000000000001';
  const mU2 = '2000000000000002';
  const mU3 = '2000000000000003';
  const mU4 = '2000000000000004';

  await recordMachineAccountLink(store, { machine: mG1, accountId: accG.id, method: 'google', purpose: 'admin' });
  await recordMachineAccountLink(store, { machine: mG2, accountId: accG.id, method: 'google', purpose: 'account' });

  await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: mG1, version: '1.0.9', machineNickname: 'Main-G1', game: { name: 'Alpha' } }),
  }), { ip: '198.51.100.1' });
  await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: mG2, version: '1.0.9', machineNickname: 'Sub-G2', game: { name: 'Beta' } }),
  }), { ip: '198.51.100.1' });

  await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: mU1, version: '1.0.9', machineNickname: 'VPS Hà Nội', game: { name: 'MU Rồng Vàng' } }),
  }), { ip: '203.0.113.10' });

  // Offline 90 days ago on same /24 subnet as u1 -> MUST still appear in Console and match /24 subnet!
  await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: mU2, version: '1.0.8', game: { name: 'Side Realm' } }),
  }), { ip: '203.0.113.99' });
  const hU2 = (await store.get(`hosts/${mU2}`, { type: 'json' })) as HostRecord;
  await store.setJSON(`hosts/${mU2}`, { ...hU2, lastSeen: '2026-08-01T00:00:00Z' });

  await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: mU3, version: '1.0.9', game: { name: 'mu rong vang' } }),
  }), { ip: '198.51.100.55' });

  // Setup-only machine (no weekly report yet)
  await setupFn(new Request('https://hnmo.au/api/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      machine: mU4,
      machineNickname: 'Setup-Only-Node',
      system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, dotnet: '10.0' },
      game: { name: 'Unique Realm', servers: [0], seasons: ['s6'], publicAddress: '', language: 'en' },
    }),
  }), { ip: '192.0.2.5' });

  // 3. Check GET /c/<slug>/api/hosts enrichment.
  const hostsRes = await consoleFn(
    new Request(`https://hnmo.au/c/${SLUG}/api/hosts`, { headers: { Cookie: bothCookies, 'X-Console': '1' } }),
    { ip: '198.51.100.2' },
  );
  assert.equal(hostsRes.status, 200);
  const hostsData = (await hostsRes.json()) as {
    summary: { total: number };
    byMachine: Record<string, {
      ownerGroupKey: string;
      mergedManually: boolean;
      machineNickname: string | null;
      lastReportAt: string;
      possibleSameOwner: { machine: string; reasons: string[] }[];
    }>;
    ownerGroups: { groupKey: string; accountId: string | null; machines: string[]; manual: boolean }[];
  };

  assert.equal(hostsData.summary.total, 6, 'all 6 hosts incl. 90-day-old & setup-only are visible');
  assert.ok(hostsData.byMachine[mU2].lastReportAt, 'offline host keeps lastReportAt');
  assert.ok(hostsData.byMachine[mU4].lastReportAt, 'setup-only host keeps lastReportAt');
  assert.equal(hostsData.byMachine[mU1].machineNickname, 'VPS Hà Nội');
  assert.equal(hostsData.byMachine[mU4].machineNickname, 'Setup-Only-Node');

  // mG1 & mG2 are in the same accountId group and do NOT hint each other.
  assert.equal(hostsData.byMachine[mG1].ownerGroupKey, hostsData.byMachine[mG2].ownerGroupKey);
  assert.equal(hostsData.byMachine[mG1].possibleSameOwner.some((x) => x.machine === mG2), false);
  const gGroup = hostsData.ownerGroups.find((g) => g.accountId === accG.id)!;
  assert.deepEqual([...gGroup.machines].sort(), [mG1, mG2]);

  // mU1 hints mU2 (same-subnet) and mU3 (same-name), NOT mU4.
  const u1Hints = hostsData.byMachine[mU1].possibleSameOwner;
  assert.deepEqual(u1Hints.find((x) => x.machine === mU2)?.reasons, ['same-subnet']);
  assert.deepEqual(u1Hints.find((x) => x.machine === mU3)?.reasons, ['same-name']);
  assert.equal(u1Hints.some((x) => x.machine === mU4), false);

  // 4. POST /c/<slug>/api/owner-merge security guards & persistence + unmerge.
  assert.equal(
    (await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/owner-merge`, {
      method: 'POST',
      headers: { Cookie: bothCookies, 'Content-Type': 'application/json' },
      body: JSON.stringify({ machines: [mU1, mU2] }),
    }), { ip: '198.51.100.2' })).status,
    403,
    'missing X-Console rejected',
  );
  assert.equal(
    (await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/owner-merge`, {
      method: 'POST',
      headers: { Cookie: sessionOnly, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ machines: [mU1, mU2] }),
    }), { ip: '198.51.100.2' })).status,
    403,
    'missing trustedDevice rejected',
  );

  const mergeRes = await consoleFn(
    new Request(`https://hnmo.au/c/${SLUG}/api/owner-merge`, {
      method: 'POST',
      headers: { Cookie: bothCookies, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ machines: [mU1, mU2] }),
    }),
    { ip: '198.51.100.2' },
  );
  assert.equal(mergeRes.status, 200);

  const afterMerge = await buildConsoleHostsEnrichment(store, '2026-12-20');
  assert.equal(afterMerge.byMachine[mU1].ownerGroupKey, afterMerge.byMachine[mU2].ownerGroupKey);
  assert.equal(afterMerge.byMachine[mU1].mergedManually, true);
  assert.equal(afterMerge.byMachine[mU1].possibleSameOwner.some((x) => x.machine === mU2), false, 'merged machines no longer hint each other');

  const unmergeRes = await consoleFn(
    new Request(`https://hnmo.au/c/${SLUG}/api/owner-merge`, {
      method: 'POST',
      headers: { Cookie: bothCookies, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'unmerge', machine: mU2 }),
    }),
    { ip: '198.51.100.2' },
  );
  assert.equal(unmergeRes.status, 200);
  const afterUnmerge = await buildConsoleHostsEnrichment(store, '2026-12-20');
  assert.notEqual(afterUnmerge.byMachine[mU1].ownerGroupKey, afterUnmerge.byMachine[mU2].ownerGroupKey);
  assert.equal(afterUnmerge.byMachine[mU1].mergedManually, false);
  assert.equal((await mergeOwnerMachines(store, [mU1])).ok, false);
  assert.equal((await unmergeOwnerMachines(store, 'bad')).ok, false);
});

test('H4: L2 bootId concurrency tracking, console flags, and withdraw-extras drops extra machines to free 10 while keeping primary active', async (t) => {
  const store = setupTestEnv(t);
  const { bothCookies, sessionOnly } = await loginConsole();

  assert.equal(cleanBootId('boot-abc-1234'), 'boot-abc-1234');
  assert.equal(cleanBootId('bad\x00id!'), '');

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licId = 'L-CONCURRENCY-1';
  const primary = 'aaaa111100001111';
  const extra = 'bbbb222200002222';
  const file = signLicence(
    { licensee: 'ConcHost', maxPlayers: 50, expires: '2028-01-01', machine: null, issued: '2026-12-01T00:00:00Z', id: licId, features: ['payments-vip'] },
    privatePem(key),
  );
  await store.setJSON(`licences/${licId}`, {
    id: licId, licensee: 'ConcHost', maxPlayers: 50, expires: '2028-01-01', machine: null,
    issued: '2026-12-01T00:00:00Z', requestId: null, revoked: null, file, features: ['payments-vip'],
  } satisfies LicenceRecord & { features: string[] });
  await store.setJSON('config/features', { enforceFeatureGates: true, globalDisable: [], hostOverrides: {}, revision: 1, updatedAt: '2026-12-01T00:00:00Z' });
  await store.setJSON('config/latest', { tag: '1.0.9', url: '', notes: '', published: '2026-12-01T00:00:00Z' });
  await store.setJSON('releases/1.0.9/manifest', { version: '1.0.9', files: [{ path: 'server/HNMO.dll', sha256: 'a'.repeat(64) }] });

  // Sequential restart on primary machine alone MUST NOT flag concurrency.
  const t0 = new Date('2026-12-20T01:00:00Z');
  await noteLicenceBoot(store, { licenceId: licId, machine: primary, bootId: 'boot-p-1', ip: '203.0.113.10', now: t0 });
  await noteLicenceBoot(store, { licenceId: licId, machine: primary, bootId: 'boot-p-2', ip: '203.0.113.10', now: new Date(t0.getTime() + 60_000) });
  assert.equal((await listConcurrencyFlags(store, undefined, new Date(t0.getTime() + 120_000))).length, 0, 'sequential reboot must not false-flag');

  // Extra machine reports via update-check with its own bootId -> flags multi-machine-boots!
  const ucExtra = await updateCheckFn(
    new Request('https://hnmo.au/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machineId: extra,
        licenceId: licId,
        licence: Buffer.from(file, 'utf8').toString('base64'),
        buildStamp: 'B1',
        bootId: 'boot-extra-99',
      }),
    }),
    { ip: '198.51.100.77' },
  );
  assert.equal(ucExtra.status, 200);

  // Also test weekly with bootId on primary (should succeed, not revoked yet before extra weekly).
  const wkPrimary = await weeklyFn(
    new Request('https://hnmo.au/api/weekly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine: primary, version: '1.0.9', licence: file, bootId: 'boot-p-2', game: { name: 'PrimarySrv' } }),
    }),
    { ip: '203.0.113.10' },
  );
  assert.equal(wkPrimary.status, 200);
  assert.equal(((await wkPrimary.json()) as { revoked: boolean }).revoked, false);

  // Console GET /hosts and GET /state both surface concurrencyFlags.
  const hostsRes = await consoleFn(
    new Request(`https://hnmo.au/c/${SLUG}/api/hosts`, { headers: { Cookie: bothCookies, 'X-Console': '1' } }),
    { ip: '198.51.100.2' },
  );
  assert.equal(hostsRes.status, 200);
  const hostsFlags = ((await hostsRes.json()) as { concurrencyFlags: { licenceId: string; activeMachines: string[]; activeBootIds: string[] }[] }).concurrencyFlags;
  assert.equal(hostsFlags.length, 1);
  assert.equal(hostsFlags[0].licenceId, licId);
  assert.ok(hostsFlags[0].activeMachines.includes(primary));
  assert.ok(hostsFlags[0].activeMachines.includes(extra));
  assert.ok(hostsFlags[0].activeBootIds.includes('boot-extra-99'));

  const stateRes = await consoleFn(
    new Request(`https://hnmo.au/c/${SLUG}/api/state`, { headers: { Cookie: bothCookies, 'X-Console': '1' } }),
    { ip: '198.51.100.2' },
  );
  assert.equal(stateRes.status, 200);
  const stateFlags = ((await stateRes.json()) as { concurrencyFlags: { licenceId: string }[] }).concurrencyFlags;
  assert.equal(stateFlags.length, 1);

  // Security guards on POST /c/<slug>/api/withdraw-extras
  assert.equal(
    (await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/withdraw-extras`, {
      method: 'POST',
      headers: { Cookie: bothCookies, 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenceId: licId }),
    }), { ip: '198.51.100.2' })).status,
    403,
  );
  assert.equal(
    (await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/withdraw-extras`, {
      method: 'POST',
      headers: { Cookie: sessionOnly, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenceId: licId }),
    }), { ip: '198.51.100.2' })).status,
    403,
  );

  // Also seed an extra issued licence (same licensee scope) to verify extraLicenceIds revocation works too.
  const extraLicId = 'L-EXTRA-2';
  await store.setJSON(`licences/${extraLicId}`, {
    id: extraLicId, licensee: 'ConcHost', maxPlayers: 30, expires: '2028-01-01', machine: extra,
    issued: '2026-12-01T00:00:00Z', requestId: null, revoked: null, file,
  } satisfies LicenceRecord);

  // Execute owner action: withdraw extras to free 10!
  const withdrawRes = await consoleFn(
    new Request(`https://hnmo.au/c/${SLUG}/api/withdraw-extras`, {
      method: 'POST',
      headers: { Cookie: bothCookies, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenceId: licId, primaryMachine: primary, extraLicenceIds: [extraLicId] }),
    }),
    { ip: '198.51.100.2' },
  );
  assert.equal(withdrawRes.status, 200);
  const wBody = (await withdrawRes.json()) as { ok: boolean; primaryMachine: string; excludedMachines: string[]; revokedExtraLicences: string[] };
  assert.equal(wBody.ok, true);
  assert.equal(wBody.primaryMachine, primary);
  assert.deepEqual(wBody.excludedMachines, [extra]);
  assert.deepEqual(wBody.revokedExtraLicences, [extraLicId]);

  assert.equal(await isMachineExcludedFromLicence(store, licId, extra), true);
  assert.equal(await isMachineExcludedFromLicence(store, licId, primary), false);
  assert.ok(((await store.get(`licences/${extraLicId}`, { type: 'json' })) as LicenceRecord).revoked);
  assert.equal(((await store.get(`licences/${licId}`, { type: 'json' })) as LicenceRecord).revoked, null, 'primary licence stays unrevoked');
  assert.equal((await listConcurrencyFlags(store)).length, 0, 'flag clears once extras are excluded');

  // Extra machine gets 403 withdrawn on update-check AND revoked: true (with [] features) on weekly!
  const ucBlocked = await updateCheckFn(
    new Request('https://hnmo.au/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machineId: extra,
        licenceId: licId,
        licence: Buffer.from(file, 'utf8').toString('base64'),
        buildStamp: 'B1',
        bootId: 'boot-extra-99',
      }),
    }),
    { ip: '198.51.100.77' },
  );
  assert.equal(ucBlocked.status, 403);
  assert.equal(((await ucBlocked.json()) as { reason: string }).reason, 'withdrawn');

  const wkBlocked = await weeklyFn(
    new Request('https://hnmo.au/api/weekly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine: extra, version: '1.0.9', licence: file, bootId: 'boot-extra-99', game: { name: 'ExtraSrv' } }),
    }),
    { ip: '198.51.100.77' },
  );
  assert.equal(wkBlocked.status, 200);
  const wkBlockedJson = (await wkBlocked.json()) as { revoked: boolean; featurePolicy: { enabledFeatures: string[] } };
  assert.equal(wkBlockedJson.revoked, true);
  assert.deepEqual(wkBlockedJson.featurePolicy.enabledFeatures, []);

  // Primary machine continues working normally!
  const ucPrimaryOk = await updateCheckFn(
    new Request('https://hnmo.au/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machineId: primary,
        licenceId: licId,
        licence: Buffer.from(file, 'utf8').toString('base64'),
        buildStamp: 'B1',
        bootId: 'boot-p-2',
      }),
    }),
    { ip: '203.0.113.10' },
  );
  assert.equal(ucPrimaryOk.status, 200);

  const pHost = (await store.get(`hosts/${primary}`, { type: 'json' })) as HostRecord;
  await store.setJSON(`hosts/${primary}`, { ...pHost, lastSeen: '2020-01-01T00:00:00Z' });
  const wkPrimaryOk = await weeklyFn(
    new Request('https://hnmo.au/api/weekly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine: primary, version: '1.0.9', licence: file, bootId: 'boot-p-2', game: { name: 'PrimarySrv' } }),
    }),
    { ip: '203.0.113.10' },
  );
  assert.equal(wkPrimaryOk.status, 200);
  const wkPrimaryJson = (await wkPrimaryOk.json()) as { revoked: boolean; featurePolicy: { enabledFeatures: string[] } };
  assert.equal(wkPrimaryJson.revoked, false);
  assert.deepEqual(wkPrimaryJson.featurePolicy.enabledFeatures, ['payments-vip']);
});

test('H3+H4 Console UI renders Vietnamese labels ("có thể cùng chủ", "Gộp vào một chủ"), nickname, offline last-seen, and withdraw-extras', async () => {
  const html = consolePage(`/c/${SLUG}`);
  assert.match(html, /có thể cùng chủ/);
  assert.match(html, /Gộp vào một chủ/);
  assert.match(html, /Withdraw extras to free 10/);
  assert.match(html, /Thu hồi máy phụ về bản miễn phí 10 người/);

  const scriptMatch = html.match(/<script[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch);
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));

  class FakeEl {
    tagName: string;
    attrs: Record<string, string> = {};
    children: Array<FakeEl | string> = [];
    listeners: Record<string, Array<(e: unknown) => unknown>> = {};
    value = '';
    textContent = '';
    hidden = false;
    checked = false;
    style = '';
    parentElement: FakeEl | null = null;
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    setAttribute(k: string, v: string) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k: string) { return this.attrs[k] ?? null; }
    addEventListener(ev: string, fn: (e: unknown) => unknown) { (this.listeners[ev] ??= []).push(fn); }
    append(...kids: Array<FakeEl | string>) {
      for (const kid of kids) {
        if (kid && typeof kid === 'object') kid.parentElement = this;
        this.children.push(kid);
      }
    }
    replaceChildren(...kids: Array<FakeEl | string>) { this.children = []; this.append(...kids); }
    querySelectorAll() { return []; }
    textTree(): string {
      return [this.textContent, ...this.children.map((c) => (typeof c === 'string' ? c : c.textTree()))].filter(Boolean).join(' ');
    }
    findAll(pred: (el: FakeEl) => boolean): FakeEl[] {
      const out: FakeEl[] = [];
      if (pred(this)) out.push(this);
      for (const c of this.children) if (c instanceof FakeEl) out.push(...c.findAll(pred));
      return out;
    }
  }

  const byId = new Map<string, FakeEl>();
  for (const id of ['lang', 'logout', 'login', 'setup', 'setup-done', 'menu', 'tabs', 'view-title', 'view', 'queue-actions', 'reload', 'app', 'password', 'code', 'code-row', 'footer-keys-link', 'console-footer']) {
    byId.set(id, new FakeEl('div'));
  }
  const calls: Array<{ action: string; body: unknown }> = [];
  const ctx: Record<string, unknown> = {
    document: {
      documentElement: { lang: 'vi' },
      visibilityState: 'hidden',
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: (id: string) => byId.get(id) ?? new FakeEl('div'),
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    window: { scrollY: 0, scrollTo: () => {}, addEventListener: () => {} },
    navigator: { clipboard: { writeText: async () => {} } },
    localStorage: { getItem: () => 'vi', setItem: () => {} },
    location: { hash: '', origin: 'https://hnmo.au' },
    fetch: async (url: string, init?: { body?: string }) => {
      const action = String(url).split('/api/')[1];
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ action, body });
      if (action === 'status') return { ok: true, status: 200, json: async () => ({ configured: true }) };
      if (action === 'state') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            today: '2026-12-20',
            hosts: [
              { machine: '1111222233334444', firstSeen: '2026-12-01T00:00:00Z', lastSeen: '2026-12-10T00:00:00Z', lastCountry: 'SG · Singapore', licensee: null, licenceId: 'L-CONC-UI', licenceExpires: null, licenceProblem: null, bugsSent: 0, test: false, latest: { version: '1.0.9', os: 'Linux', uptimeHours: 10, machineNickname: 'VPS-SG-01', players: { peak: 5, limit: 10, accounts: 5, characters: 5 }, health: { crashes: 0, errors: 0, integrity: 'ok' }, features: { season9: false, classic: false, arena: false, expRate: 1, dropRate: 1, plugins: [] }, game: { name: 'RealmOne', seasons: ['s6'] }, host: { name: 'An', contact: '' } } },
            ],
            setups: [
              { machine: '5555666677778888', legacyMachine: null, at: '2026-10-01T00:00:00Z', firstAt: '2026-10-01T00:00:00Z', times: 1, version: '1.0.8', licensee: null, ip: 'abcdef0123456789', country: 'VN · Vietnam', system: { os: 'Windows', arch: 'x64', cpu: 'i7', cores: 4, ramGb: 8, freeDiskGb: 50, dotnet: '10.0' }, game: { name: 'RealmTwo', servers: [0], seasons: ['s6'], publicAddress: '', language: 'vi' }, host: { name: 'Binh', contact: '' }, test: false },
            ],
            requests: [],
            licences: [
              { id: 'L-CONC-UI', licensee: 'ConcUI', maxPlayers: 50, expires: null, machine: null, revoked: null, file: 'f', computers: [], clone: null },
            ],
            devices: [],
            pendingBugs: 0,
            concurrencyFlags: [{
              licenceId: 'L-CONC-UI',
              licensee: 'ConcUI',
              boundMachine: null,
              primaryMachine: '1111222233334444',
              excludedMachines: [],
              activeBootIds: ['boot-1', 'boot-2'],
              activeMachines: ['1111222233334444', '5555666677778888'],
              reason: 'multi-machine-boots',
              lastSeen: '2026-12-20T00:00:00Z',
              boots: [],
            }],
          }),
        };
      }
      if (action === 'hosts') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            summary: { total: 2, google: 0, email: 0, offline: 2, test: 0 },
            byMachine: {
              '1111222233334444': {
                machine: '1111222233334444',
                ownerGroupKey: 'machine:1111222233334444',
                mergedManually: false,
                machineNickname: 'VPS-SG-01',
                lastReportAt: '2026-12-10T00:00:00Z',
                possibleSameOwner: [{ machine: '5555666677778888', serverName: 'RealmTwo', machineNickname: null, groupKey: 'machine:5555666677778888', reasons: ['same-subnet'] }],
                owner: { kind: 'offline', accountId: null, email: null, displayName: null, authMethods: [], createdAt: null, lastLoginAt: null, disabledAt: null, signInHistory: [], otherServers: [], linkActive: false },
                plan: { kind: 'free-1-season' },
              },
              '5555666677778888': {
                machine: '5555666677778888',
                ownerGroupKey: 'machine:5555666677778888',
                mergedManually: false,
                machineNickname: null,
                lastReportAt: '2026-10-01T00:00:00Z',
                possibleSameOwner: [],
                owner: { kind: 'offline', accountId: null, email: null, displayName: null, authMethods: [], createdAt: null, lastLoginAt: null, disabledAt: null, signInHistory: [], otherServers: [], linkActive: false },
                plan: { kind: 'free-1-season' },
              },
            },
            ownerGroups: [],
            concurrencyFlags: [{
              licenceId: 'L-CONC-UI',
              licensee: 'ConcUI',
              boundMachine: null,
              primaryMachine: '1111222233334444',
              excludedMachines: [],
              activeBootIds: ['boot-1', 'boot-2'],
              activeMachines: ['1111222233334444', '5555666677778888'],
              reason: 'multi-machine-boots',
              lastSeen: '2026-12-20T00:00:00Z',
              boots: [],
            }],
            audit: [],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    Intl,
    URLSearchParams,
    confirm: () => true,
    setTimeout: () => 0,
    CSS: { escape: (x: string) => x },
    Date,
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(scriptMatch[1], ctx);
  vm.runInContext(`
    lang = 'vi';
    hostFilter = 'all';
    state = {
      today: '2026-12-20',
      hosts: [
        { machine: '1111222233334444', firstSeen: '2026-12-01T00:00:00Z', lastSeen: '2026-12-10T00:00:00Z', lastCountry: 'SG · Singapore', licensee: null, licenceId: 'L-CONC-UI', licenceExpires: null, licenceProblem: null, bugsSent: 0, test: false, latest: { version: '1.0.9', os: 'Linux', uptimeHours: 10, machineNickname: 'VPS-SG-01', players: { peak: 5, limit: 10, accounts: 5, characters: 5 }, health: { crashes: 0, errors: 0, integrity: 'ok' }, features: { season9: false, classic: false, arena: false, expRate: 1, dropRate: 1, plugins: [] }, game: { name: 'RealmOne', seasons: ['s6'] }, host: { name: 'An', contact: '' } } },
      ],
      setups: [
        { machine: '5555666677778888', legacyMachine: null, at: '2026-10-01T00:00:00Z', firstAt: '2026-10-01T00:00:00Z', times: 1, version: '1.0.8', licensee: null, ip: 'abcdef0123456789', country: 'VN · Vietnam', system: { os: 'Windows', arch: 'x64', cpu: 'i7', cores: 4, ramGb: 8, freeDiskGb: 50, dotnet: '10.0' }, game: { name: 'RealmTwo', servers: [0], seasons: ['s6'], publicAddress: '', language: 'vi' }, host: { name: 'Binh', contact: '' }, test: false },
      ],
      requests: [],
      licences: [
        { id: 'L-CONC-UI', licensee: 'ConcUI', maxPlayers: 50, expires: null, machine: null, revoked: null, file: 'f', computers: [], clone: null },
      ],
      devices: [],
      pendingBugs: 0,
      concurrencyFlags: [{
        licenceId: 'L-CONC-UI',
        licensee: 'ConcUI',
        boundMachine: null,
        primaryMachine: '1111222233334444',
        excludedMachines: [],
        activeBootIds: ['boot-1', 'boot-2'],
        activeMachines: ['1111222233334444', '5555666677778888'],
        reason: 'multi-machine-boots',
        lastSeen: '2026-12-20T00:00:00Z',
        boots: [],
      }],
    };
  `, ctx);

  const hostsView = vm.runInContext(`VIEWS.hosts()`, ctx) as FakeEl;
  await new Promise((r) => setImmediate(r));
  const hostsText = hostsView.textTree();
  assert.match(hostsText, /VPS-SG-01/);
  assert.match(hostsText, /SG · Singapore/);
  assert.match(hostsText, /có thể cùng chủ/);
  assert.match(hostsText, /Gộp vào một chủ/);
  assert.match(hostsText, /Báo cáo gần nhất/);

  const mergeBtn = hostsView.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Gộp vào một chủ')[0];
  assert.ok(mergeBtn);
  await Promise.resolve((mergeBtn.listeners.click ?? [])[0]?.({ preventDefault: () => {} }));
  assert.ok(calls.some((c) => c.action === 'owner-merge'));

  const licView = vm.runInContext(`VIEWS.licences()`, ctx) as FakeEl;
  const licText = licView.textTree();
  assert.match(licText, /Thu hồi máy phụ về bản miễn phí 10 người/);
  const withdrawBtn = licView.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Thu hồi máy phụ về bản miễn phí 10 người')[0];
  assert.ok(withdrawBtn);
  await Promise.resolve((withdrawBtn.listeners.click ?? [])[0]?.({ preventDefault: () => {} }));
  assert.ok(calls.some((c) => c.action === 'withdraw-extras' && (c.body as { licenceId?: string })?.licenceId === 'L-CONC-UI'));
});

test('H4 regression: withdrawExtraMachines prunes seen/ so primary stays active on next weekly, while new third machine still withdraws', async (t) => {
  const store = setupTestEnv(t);
  const { bothCookies } = await loginConsole();

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licId = 'L-REWITHDRAW-1';
  const primary = 'aaaa333300003331';
  const extra = 'bbbb333300003332';
  const third = 'cccc333300003333';
  const file = signLicence(
    { licensee: 'ReWithdrawHost', maxPlayers: 50, expires: '2028-01-01', machine: null, issued: '2026-12-01T00:00:00Z', id: licId, features: ['payments-vip'] },
    privatePem(key),
  );
  await store.setJSON(`licences/${licId}`, {
    id: licId, licensee: 'ReWithdrawHost', maxPlayers: 50, expires: '2028-01-01', machine: null,
    issued: '2026-12-01T00:00:00Z', requestId: null, revoked: null, file, features: ['payments-vip'],
  } satisfies LicenceRecord & { features: string[] });
  await store.setJSON('config/features', { enforceFeatureGates: true, globalDisable: [], hostOverrides: {}, revision: 1, updatedAt: '2026-12-01T00:00:00Z' });

  // Primary reports weekly (active), then extra reports weekly (auto-withdraws with `seen on 2 computers: ...`).
  const wkP1 = await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: primary, version: '1.0.9', licence: file, bootId: 'boot-p-1', game: { name: 'Primary' } }),
  }), { ip: '203.0.113.11' });
  assert.equal(wkP1.status, 200);
  assert.equal(((await wkP1.json()) as { revoked: boolean }).revoked, false);

  const wkE1 = await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: extra, version: '1.0.9', licence: file, bootId: 'boot-e-1', game: { name: 'Extra' } }),
  }), { ip: '198.51.100.81' });
  assert.equal(wkE1.status, 200);
  assert.equal(((await wkE1.json()) as { revoked: boolean }).revoked, true);
  const withdrawnLic = (await store.get(`licences/${licId}`, { type: 'json' })) as LicenceRecord;
  assert.match(withdrawnLic.revokedReason ?? '', /^seen on 2 computers:/);

  // Owner withdraws extras -> restores primary AND prunes excluded machine from seen/<licenceId>.
  const wRes = await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/withdraw-extras`, {
    method: 'POST',
    headers: { Cookie: bothCookies, 'X-Console': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ licenceId: licId, primaryMachine: primary }),
  }), { ip: '198.51.100.2' });
  assert.equal(wRes.status, 200);
  const wJson = (await wRes.json()) as { ok: boolean; restoredPrimary: boolean; excludedMachines: string[] };
  assert.equal(wJson.ok, true);
  assert.equal(wJson.restoredPrimary, true);
  assert.deepEqual(wJson.excludedMachines, [extra]);
  assert.equal(((await store.get(`licences/${licId}`, { type: 'json' })) as LicenceRecord).revoked, null);
  const seenAfter = (await store.get(`seen/${licId}`, { type: 'json' })) as SeenRecord;
  assert.deepEqual(seenAfter.computers.map((c) => c.machine), [primary]);

  // Subsequent POST /api/weekly from primary keeps the licence active (no immediate re-withdrawal).
  const pHost = (await store.get(`hosts/${primary}`, { type: 'json' })) as HostRecord;
  await store.setJSON(`hosts/${primary}`, { ...pHost, lastSeen: '2020-01-01T00:00:00Z' });
  const wkP2 = await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: primary, version: '1.0.9', licence: file, bootId: 'boot-p-1', game: { name: 'Primary' } }),
  }), { ip: '203.0.113.11' });
  assert.equal(wkP2.status, 200);
  const wkP2Json = (await wkP2.json()) as { revoked: boolean; featurePolicy: { enabledFeatures: string[] } };
  assert.equal(wkP2Json.revoked, false);
  assert.deepEqual(wkP2Json.featurePolicy.enabledFeatures, ['payments-vip']);
  assert.equal(((await store.get(`licences/${licId}`, { type: 'json' })) as LicenceRecord).revoked, null);

  // Even if an excluded machine lingered in seen/<licenceId> from pre-fix state, primary weekly still stays active.
  await store.setJSON(`seen/${licId}`, {
    licenceId: licId,
    computers: [
      { machine: primary, legacy: null, first: new Date().toISOString(), last: new Date().toISOString() },
      { machine: extra, legacy: null, first: new Date().toISOString(), last: new Date().toISOString() },
    ],
  } satisfies SeenRecord);
  const pHost2 = (await store.get(`hosts/${primary}`, { type: 'json' })) as HostRecord;
  await store.setJSON(`hosts/${primary}`, { ...pHost2, lastSeen: '2020-01-01T00:00:00Z' });
  const wkP3 = await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: primary, version: '1.0.9', licence: file, bootId: 'boot-p-1', game: { name: 'Primary' } }),
  }), { ip: '203.0.113.11' });
  assert.equal(wkP3.status, 200);
  assert.equal(((await wkP3.json()) as { revoked: boolean }).revoked, false);
  assert.equal(((await store.get(`licences/${licId}`, { type: 'json' })) as LicenceRecord).revoked, null);

  // Excluded machine still gets revoked: true without touching the primary licence.
  const eHost = (await store.get(`hosts/${extra}`, { type: 'json' })) as HostRecord;
  await store.setJSON(`hosts/${extra}`, { ...eHost, lastSeen: '2020-01-01T00:00:00Z' });
  const wkE2 = await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: extra, version: '1.0.9', licence: file, bootId: 'boot-e-2', game: { name: 'Extra' } }),
  }), { ip: '198.51.100.81' });
  assert.equal(wkE2.status, 200);
  assert.equal(((await wkE2.json()) as { revoked: boolean }).revoked, true);
  assert.equal(((await store.get(`licences/${licId}`, { type: 'json' })) as LicenceRecord).revoked, null);

  // Brand-new third machine STILL triggers detection and auto-withdraws the licence.
  const wkT = await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: third, version: '1.0.9', licence: file, bootId: 'boot-t-1', game: { name: 'Third' } }),
  }), { ip: '192.0.2.91' });
  assert.equal(wkT.status, 200);
  assert.equal(((await wkT.json()) as { revoked: boolean }).revoked, true);
  const reWithdrawn = (await store.get(`licences/${licId}`, { type: 'json' })) as LicenceRecord;
  assert.ok(reWithdrawn.revoked);
  assert.match(reWithdrawn.revokedReason ?? '', new RegExp(`^seen on 2 computers: ${primary}, ${third}$`));
});

test('H4 regression: excluded machines cannot evict primary bootId sightings (MAX_BOOT_SIGHTINGS = 32)', async (t) => {
  const store = setupTestEnv(t);

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licId = 'L-BOOT-EVICT-1';
  const primary = 'aaaa444400004441';
  const extra = 'bbbb444400004442';
  const file = signLicence(
    { licensee: 'BootHost', maxPlayers: 50, expires: '2028-01-01', machine: null, issued: '2026-12-01T00:00:00Z', id: licId },
    privatePem(key),
  );
  await store.setJSON(`licences/${licId}`, {
    id: licId, licensee: 'BootHost', maxPlayers: 50, expires: '2028-01-01', machine: null,
    issued: '2026-12-01T00:00:00Z', requestId: null, revoked: null, file,
  } satisfies LicenceRecord);
  await store.setJSON('config/latest', { tag: '1.0.9', url: '', notes: '', published: '2026-12-01T00:00:00Z' });
  await store.setJSON('releases/1.0.9/manifest', { version: '1.0.9', files: [{ path: 'server/HNMO.dll', sha256: 'a'.repeat(64) }] });

  // Seed 31 primary boots + 1 pre-exclusion extra boot = 32 (cap).
  const baseMs = Date.parse('2026-12-20T00:00:00Z');
  for (let i = 0; i < 31; i++) {
    await noteLicenceBoot(store, {
      licenceId: licId,
      machine: primary,
      bootId: `p-boot-${String(i).padStart(2, '0')}`,
      ip: '203.0.113.40',
      now: new Date(baseMs + i * 1000),
    });
  }
  await noteLicenceBoot(store, {
    licenceId: licId,
    machine: extra,
    bootId: 'e-stale-boot',
    ip: '198.51.100.40',
    now: new Date(baseMs + 50_000),
  });

  // Exclude extra machine.
  const out = await withdrawExtraMachines(store, { licenceId: licId, primaryMachine: primary, extraMachines: [extra] });
  assert.equal(out.ok, true);

  // Attempt flood from excluded machine via weekly, update-check, and direct noteLicenceBoot.
  const wkEx = await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: extra, version: '1.0.9', licence: file, bootId: 'e-weekly-flood', game: { name: 'Extra' } }),
  }), { ip: '198.51.100.40' });
  assert.equal(wkEx.status, 200);
  assert.equal(((await wkEx.json()) as { revoked: boolean }).revoked, true);

  const ucEx = await updateCheckFn(new Request('https://hnmo.au/api/update-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      machineId: extra,
      licenceId: licId,
      licence: Buffer.from(file, 'utf8').toString('base64'),
      buildStamp: 'B1',
      bootId: 'e-uc-flood',
    }),
  }), { ip: '198.51.100.40' });
  assert.equal(ucEx.status, 403);

  for (let i = 0; i < 40; i++) {
    await noteLicenceBoot(store, {
      licenceId: licId,
      machine: extra,
      bootId: `e-direct-${String(i).padStart(2, '0')}`,
      ip: '198.51.100.40',
      now: new Date(baseMs + 100_000 + i * 1000),
    });
  }

  const afterFlood = (await store.get(`${CONCURRENCY_PREFIX}${licId}`, { type: 'json' })) as LicenceConcurrencyRecord;
  assert.equal(afterFlood.boots.filter((b) => b.machine === primary).length, 31, 'all 31 primary boots remain intact');
  assert.equal(afterFlood.boots.some((b) => b.bootId.startsWith('e-weekly-') || b.bootId.startsWith('e-uc-') || b.bootId.startsWith('e-direct-')), false);

  // Adding a 32nd primary boot evicts the stale excluded sighting rather than any primary sighting.
  await noteLicenceBoot(store, {
    licenceId: licId,
    machine: primary,
    bootId: 'p-boot-31',
    ip: '203.0.113.40',
    now: new Date(baseMs + 200_000),
  });
  const afterPrimary = (await store.get(`${CONCURRENCY_PREFIX}${licId}`, { type: 'json' })) as LicenceConcurrencyRecord;
  assert.equal(afterPrimary.boots.length, 32);
  assert.equal(afterPrimary.boots.filter((b) => b.machine === primary).length, 32, 'stale excluded boot evicted before primary');
  assert.equal(afterPrimary.boots.some((b) => b.bootId === 'e-stale-boot'), false);
});

test('H4 regression: withdrawExtraMachines enforces same-licensee/account scope on extraLicenceIds unless owner overrides', async (t) => {
  const store = setupTestEnv(t);
  const { bothCookies } = await loginConsole();

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const file = signLicence(
    { licensee: 'OwnerA', maxPlayers: 50, expires: '2028-01-01', machine: null, issued: '2026-12-01T00:00:00Z', id: 'L-SCOPE-MAIN' },
    privatePem(key),
  );
  const primary = 'aaaa555500005551';
  const extra = 'bbbb555500005552';

  await store.setJSON('licences/L-SCOPE-MAIN', {
    id: 'L-SCOPE-MAIN', licensee: 'OwnerA', accountId: undefined, maxPlayers: 50, expires: '2028-01-01', machine: primary,
    issued: '2026-12-01T00:00:00Z', requestId: null, revoked: '2026-12-10T00:00:00Z',
    revokedReason: `seen on 2 computers: ${primary}, ${extra}`, file,
  } satisfies LicenceRecord);
  await store.setJSON('seen/L-SCOPE-MAIN', {
    licenceId: 'L-SCOPE-MAIN',
    computers: [
      { machine: primary, legacy: null, first: '2026-12-01T00:00:00Z', last: '2026-12-10T00:00:00Z' },
      { machine: extra, legacy: null, first: '2026-12-02T00:00:00Z', last: '2026-12-10T00:00:00Z' },
    ],
  } satisfies SeenRecord);
  await store.setJSON('licences/L-OTHER-LIC', {
    id: 'L-OTHER-LIC', licensee: 'OwnerB', maxPlayers: 30, expires: '2028-01-01', machine: extra,
    issued: '2026-12-01T00:00:00Z', requestId: null, revoked: null, file,
  } satisfies LicenceRecord);

  // 1. Mismatched licensee (no accountId) rejected atomically without mutating primary, seen/, or extra licence.
  const mismatchRes = await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/withdraw-extras`, {
    method: 'POST',
    headers: { Cookie: bothCookies, 'X-Console': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ licenceId: 'L-SCOPE-MAIN', primaryMachine: primary, extraLicenceIds: ['L-OTHER-LIC'] }),
  }), { ip: '198.51.100.2' });
  assert.equal(mismatchRes.status, 400);
  assert.equal(((await mismatchRes.json()) as { error: string }).error, 'extra-licence-scope-mismatch');
  assert.equal(((await store.get('licences/L-OTHER-LIC', { type: 'json' })) as LicenceRecord).revoked, null);
  assert.ok(((await store.get('licences/L-SCOPE-MAIN', { type: 'json' })) as LicenceRecord).revoked, 'primary unchanged on reject');
  assert.equal(((await store.get('seen/L-SCOPE-MAIN', { type: 'json' })) as SeenRecord).computers.length, 2, 'seen unchanged on reject');
  assert.equal(store.data.has(`${CONCURRENCY_PREFIX}L-SCOPE-MAIN`), false, 'concurrency unchanged on reject');

  // 2. Mismatched accountId rejected even when licensee matches.
  await store.setJSON('licences/L-ACC-MAIN', {
    id: 'L-ACC-MAIN', licensee: 'SameName', accountId: 'acc-1', maxPlayers: 50, expires: '2028-01-01', machine: primary,
    issued: '2026-12-01T00:00:00Z', requestId: null, revoked: null, file,
  } satisfies LicenceRecord);
  await store.setJSON('licences/L-ACC-DIFF', {
    id: 'L-ACC-DIFF', licensee: 'SameName', accountId: 'acc-2', maxPlayers: 30, expires: '2028-01-01', machine: extra,
    issued: '2026-12-01T00:00:00Z', requestId: null, revoked: null, file,
  } satisfies LicenceRecord);
  await store.setJSON('licences/L-ACC-SAME', {
    id: 'L-ACC-SAME', licensee: 'DifferentDisplayName', accountId: 'acc-1', maxPlayers: 30, expires: '2028-01-01', machine: extra,
    issued: '2026-12-01T00:00:00Z', requestId: null, revoked: null, file,
  } satisfies LicenceRecord);

  const accMismatch = await withdrawExtraMachines(store, {
    licenceId: 'L-ACC-MAIN',
    primaryMachine: primary,
    extraLicenceIds: ['L-ACC-DIFF'],
  });
  assert.deepEqual(accMismatch, { ok: false, status: 400, error: 'extra-licence-scope-mismatch' });
  assert.equal(((await store.get('licences/L-ACC-DIFF', { type: 'json' })) as LicenceRecord).revoked, null);

  // 3. Same accountId succeeds even if display licensee differs.
  const accMatch = await withdrawExtraMachines(store, {
    licenceId: 'L-ACC-MAIN',
    primaryMachine: primary,
    extraLicenceIds: ['L-ACC-SAME'],
  });
  assert.equal(accMatch.ok, true);
  if (accMatch.ok) assert.deepEqual(accMatch.revokedExtraLicences, ['L-ACC-SAME']);
  assert.ok(((await store.get('licences/L-ACC-SAME', { type: 'json' })) as LicenceRecord).revoked);

  // 4. Explicit owner override allows cross-scope revocation.
  const overrideRes = await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/withdraw-extras`, {
    method: 'POST',
    headers: { Cookie: bothCookies, 'X-Console': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      licenceId: 'L-SCOPE-MAIN',
      primaryMachine: primary,
      extraLicenceIds: ['L-OTHER-LIC'],
      allowMismatchedExtraLicences: true,
    }),
  }), { ip: '198.51.100.2' });
  assert.equal(overrideRes.status, 200);
  const overrideJson = (await overrideRes.json()) as { ok: boolean; revokedExtraLicences: string[]; restoredPrimary: boolean };
  assert.equal(overrideJson.ok, true);
  assert.equal(overrideJson.restoredPrimary, true);
  assert.deepEqual(overrideJson.revokedExtraLicences, ['L-OTHER-LIC']);
  assert.ok(((await store.get('licences/L-OTHER-LIC', { type: 'json' })) as LicenceRecord).revoked);
});
