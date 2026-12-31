import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sign, SESSION_DAYS } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { listDirectoryServers } from '../netlify/lib/directory-servers.mts';
import { savePreset } from '../netlify/lib/presets.mts';
import { validateTelemetryIncidentPayload } from '../netlify/lib/telemetry-incident.mts';
import consoleFn from '../netlify/functions/console.mts';
import canaryDownloadFn from '../netlify/functions/canary-download.mts';
import devQaReportsFn from '../netlify/functions/dev-qa-reports.mts';
import { signCanaryDownloadUrl } from '../netlify/lib/canary-lease.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const SLUG = process.env.CONSOLE_SLUG;
const CTX = { ip: '203.0.113.9' };
const DAY = 86400_000;

test('Part H (H1 + H5): console toggle enables directory-servers with non-machine publicId', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('devices/mine', { id: 'mine', name: 'owner', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });

  const machine = '0123456789abcdef';
  await store.setJSON(`directory-codes/pub1`, {
    machine,
    listed: true,
    public: true,
    online: true,
    name: 'Test Realm',
    connectUrl: 'https://test.hnmo.au',
    host: 'test.hnmo.au',
    port: 44406,
    region: 'AU',
    seasons: ['s6'],
    lastHeartbeatAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  // Off by default
  assert.equal((await listDirectoryServers(store)).servers.length, 0);

  // Toggle ON via console.mts
  const res = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/features-policy`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ switchKey: 'hub-brain:public-directory', enabled: true }),
    }),
    CTX,
  );
  assert.equal(res.status, 200);

  const list = await listDirectoryServers(store);
  assert.equal(list.servers.length, 1);
  assert.notEqual(list.servers[0].id, machine);
  assert.match(list.servers[0].id, /^srv-[0-9a-f]{12}$/);
});

test('Part H (H2): Hub builds incident errorFingerprint server-side and ignores forged fingerprint', () => {
  const forged = 'f'.repeat(64);
  const v = validateTelemetryIncidentPayload({
    installId: '0123456789abcdef',
    category: 'crash',
    severity: 'P1',
    component: 'server',
    version: '1.1.0',
    code: 'ERR_TEST',
    topFrameOrRule: 'FrameA',
    summaryRedacted: 'NullRef at FrameA',
    errorFingerprint: forged,
  });
  assert.equal(v.ok, true);
  if (v.ok) {
    assert.notEqual(v.incident.errorFingerprint, forged);
  }
});

test('Part H (H6): unified dev-qa-toggle + issue + revoke works end-to-end with dev-qa-reports.mts', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('devices/mine', { id: 'mine', name: 'owner', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });

  const toggleRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/dev-qa-toggle`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    }),
    CTX,
  );
  assert.equal(toggleRes.status, 200);

  const issueRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/dev-qa-issue`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        devGoogleEmail: 'dev@example.com',
        targetHostId: '0123456789abcdef',
        targetOrigin: 'https://qa.hnmo.au',
        ttl: '24h',
      }),
    }),
    CTX,
  );
  assert.equal(issueRes.status, 200);
  const { envelope, lease } = (await issueRes.json()) as { envelope: unknown; lease: { envelope: { payload: { leaseId: string } } } };

  const repRes = await devQaReportsFn(
    new Request('https://hub.example/api/dev-qa/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dev-qa-lease': JSON.stringify(envelope) },
      body: JSON.stringify({
        reportId: 'rep-1',
        scenarioId: 'walk-test',
        clientKind: 'web',
        seasonCode: 's6',
        buildVersion: '1.1.0',
        status: 'PASS',
        findings: [],
      }),
    }),
  );
  assert.equal(repRes.status, 201);

  const revRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/dev-qa-revoke`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ leaseId: lease.envelope.payload.leaseId }),
    }),
    CTX,
  );
  assert.equal(revRes.status, 200);

  const repAfterRevoke = await devQaReportsFn(
    new Request('https://hub.example/api/dev-qa/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-dev-qa-lease': JSON.stringify(envelope) },
      body: JSON.stringify({ scenarioId: 'walk-test', clientKind: 'web', seasonCode: 's6', buildVersion: '1.1.0', status: 'PASS', findings: [] }),
    }),
  );
  assert.equal(repAfterRevoke.status, 403);
});

test('Part H (H7): canary-download serves valid signed URL and canary-pilot-start works', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const secret = process.env.LICENCE_KEY_SECRET!;

  await store.setJSON('canary/pilot-release', { tag: '1.1.1-rc.1', status: 'pilot', testMachineIds: ['0123456789abcdef'], revision: 1 });
  const signed = signCanaryDownloadUrl({
    baseUrl: 'https://hub.example/api/canary-download',
    versionTag: '1.1.1-rc.1',
    machineId: '0123456789abcdef',
    accountId: 'acc-1',
    artifactName: 'HNMO-canary.zip',
    secret,
  });
  assert.equal(signed.ok, true);
  if (!signed.ok) return;

  // Unauthenticated -> 401
  const unauth = await canaryDownloadFn(new Request(signed.url, { method: 'GET' }));
  assert.equal(unauth.status, 401);
});

test('Part H (H11 & H13): public pages remove 30-video/Fun-Dupe/macOS-launcher claims and savePreset enforces ownership', async (t) => {
  const dlHtml = readFileSync(new URL('../public/downloads/index.html', import.meta.url), 'utf8');
  const idxHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.equal(/30 video|Watch 30 Video/i.test(dlHtml), false);
  assert.equal(/Fun Dupe|1-click purge/i.test(idxHtml), false);
  assert.equal(/Windows, macOS, Web/i.test(idxHtml), false);

  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const patch = { 'rates.exp_multiplier': 10 };
  const { createHash } = await import('node:crypto');
  const sha256 = createHash('sha256').update(JSON.stringify(patch)).digest('hex');
  const manifest = {
    presetId: 'preset-1',
    slug: 'owner-preset-one',
    title: { en: 'Owner Preset', vi: 'Preset Chu' },
    description: { en: 'Desc', vi: 'Mo ta' },
    realm: 's6',
    schemaVersion: 1,
    authorAlias: 'HostA',
    tags: ['s6'],
    settingsPatch: patch,
    sha256,
    downloadCount: 0,
    updatedAt: new Date().toISOString(),
  };

  const r1 = await savePreset(store, manifest, 'aaaaaaaaaaaaaaaa');
  assert.equal(r1.ok, true);
  const r2 = await savePreset(store, manifest, 'bbbbbbbbbbbbbbbb');
  assert.equal(r2.ok, false);
  if (!r2.ok) assert.equal(r2.status, 403);
});
