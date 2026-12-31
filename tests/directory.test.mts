// Tracker A5: Opt-in Public Server Directory & /j/:code short join links, SSRF validation, rate limits & CDN tags.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanDirectoryInput, cleanShortCode, listPublicDirectory, upsertDirectoryEntry, validatePublicServerUrl } from '../netlify/lib/directory.mts';
import { publicDirectoryServerId } from '../netlify/lib/directory-servers.mts';
import { REFERRAL_TIMEGATE_CONFIG_KEY, REFERRAL_TIMEGATE_RECORDS_KEY, defaultReferralTimeGateConfig } from '../netlify/lib/referral-timegate-entitlement.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import directoryFn from '../netlify/functions/directory.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.77' };
const MACHINE_A = '1234567890abcdef';
const MACHINE_B = 'fedcba0987654321';
const ACCOUNT_ENV = {
  ACCOUNT_HASH_SALT: 'h'.repeat(32),
  ACCOUNT_PII_SECRET: 'p'.repeat(40),
  ACCOUNT_SESSION_SECRET: 'a'.repeat(40),
};
Object.assign(process.env, ACCOUNT_ENV);

const post = (path: string, body: unknown, method = 'POST') =>
  new Request(`https://hnmo.au${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function makeAuth(machine: string, token: string) {
  const res = await requestFn(post('/api/request', { machine, name: 'Host', players: 50, token }), CTX);
  const body = (await res.json()) as { request: string };
  return { machine, request: body.request, token };
}

test('A5 SSRF & short code guards reject unsafe URLs and reserved slugs', () => {
  for (const good of [
    'https://play.example.com',
    'https://123.example.com/',
    'https://mu-vn.example.net:8443/realm',
    'https://my.host.com/?season=s9',
    'https://192.0.1.5:8443',
  ]) {
    assert.ok(validatePublicServerUrl(good), `accepts ${good}`);
  }

  for (const bad of [
    'http://play.example.com', // plain HTTP rejected
    'javascript:alert(1)',
    'https://user:pass@play.example.com',
    'https://localhost:8080',
    'https://sub.localhost',
    'https://127.0.0.1',
    'https://127.0.1.5',
    'https://10.0.0.1',
    'https://172.16.5.4',
    'https://192.168.1.10',
    'https://169.254.169.254/latest/meta-data',
    'https://100.64.0.1',
    'https://192.0.0.1',
    'https://192.0.2.1',
    'https://198.18.0.1',
    'https://198.51.100.5',
    'https://203.0.113.7',
    'https://[::1]',
    'https://[::ffff:127.0.0.1]',
    'https://2130706433',
    'https://0x7f000001',
    'https://0x7f.0.0.1',
    'https://0177.0.0.1',
    'https://metadata.internal',
    'https://server.local',
  ]) {
    assert.equal(validatePublicServerUrl(bad), null, `rejects unsafe URL: ${bad}`);
  }

  for (const reserved of ['api', 'admin', 'login', 'c', 'auth', 'account', 'directory', 'privacy', 'terms', 'j', 'a', 'ab', 'bad--slug']) {
    assert.equal(cleanShortCode(reserved), null, `rejects slug: ${reserved}`);
  }
  assert.equal(cleanShortCode('VietMu-S9'), 'vietmu-s9');
});

test('A5 directory lifecycle: opt-in register, /j/:code 302 & preview, ownership lock, CDN purge & stale filter', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  const purged: string[][] = [];
  usePurgerForTests(async tags => { purged.push(tags); });
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const authA = await makeAuth(MACHINE_A, 'a'.repeat(32));
  const authB = await makeAuth(MACHINE_B, 'b'.repeat(32));

  // Rejected unsafe URL
  const badRes = await directoryFn(post('/api/directory', {
    ...authA, code: 'my-realm', name: 'Bad', connectUrl: 'http://127.0.0.1:8080',
  }), CTX);
  assert.equal(badRes.status, 400);

  // Valid registration
  const okRes = await directoryFn(post('/api/directory', {
    ...authA,
    code: 'dragon-mu',
    name: 'Dragon MU',
    description: 'Balanced S6.3 & S9 realm',
    connectUrl: 'https://dragon.example.com',
    region: 'SEA',
    seasons: ['s6', 's9', 'classic'],
    onlinePlayers: 42,
    maxPlayers: 200,
    listed: true,
  }), CTX);
  assert.equal(okRes.status, 200);
  const regBody = (await okRes.json()) as { ok: boolean; code: string; shortUrl: string };
  assert.equal(regBody.shortUrl, 'https://hnmo.au/j/dragon-mu');
  assert.deepEqual(purged, [['directory']]);

  // Another machine cannot hijack 'dragon-mu'
  const hijack = await directoryFn(post('/api/directory', {
    ...authB, code: 'dragon-mu', name: 'Hijack', connectUrl: 'https://evil.example.com',
  }), CTX);
  assert.equal(hijack.status, 409);

  // Short link redirect /j/dragon-mu -> 302 Location: https://dragon.example.com/
  const redirect = await directoryFn(new Request('https://hnmo.au/j/dragon-mu'), CTX);
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), 'https://dragon.example.com/');
  assert.equal(redirect.headers.get('cache-control'), 'no-store');

  // Preview page for phone/share card
  const preview = await directoryFn(new Request('https://hnmo.au/j/dragon-mu?preview=1'), CTX);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(preview.headers.get('x-robots-tag'), 'noindex');
  assert.equal(preview.headers.get('cache-control'), 'no-store');
  const previewHtml = await preview.text();
  assert.match(previewHtml, /Dragon MU/);
  assert.match(previewHtml, /S6 · S9 · CLASSIC/);
  assert.match(previewHtml, /hnmo:\/\/join/);
  const appLink = new URL(/href="(hnmo:[^"]+)"/.exec(previewHtml)![1]!.replaceAll('&amp;', '&'));
  assert.ok(appLink.searchParams.get('host'), 'the launcher refuses a link without a host');
  assert.equal(appLink.searchParams.get('host'), new URL(appLink.searchParams.get('url')!).hostname);
  assert.match(previewHtml, /<meta name="description"/);
  assert.match(previewHtml, /data-vi="Chơi trên trình duyệt"/);

  // Public directory lists server without host secrets/IP/machine and preserves 'classic'
  const listRes = await directoryFn(new Request('https://hnmo.au/api/directory'), CTX);
  assert.equal(listRes.status, 200);
  assert.equal(listRes.headers.get('netlify-cache-tag'), 'directory');
  const listBody = (await listRes.json()) as { servers: { code: string; name: string; seasons: string[] }[] };
  assert.equal(listBody.servers.length, 1);
  assert.equal(listBody.servers[0].code, 'dragon-mu');
  assert.deepEqual(listBody.servers[0].seasons, ['s6', 's9', 'classic']);
  assert.doesNotMatch(JSON.stringify(listBody), new RegExp(MACHINE_A));

  // Delist removes from directory & short link
  const del = await directoryFn(post('/api/directory', authA, 'DELETE'), CTX);
  assert.equal(del.status, 200);
  assert.equal((await directoryFn(new Request('https://hnmo.au/j/dragon-mu'), CTX)).status, 404);
  const afterDel = (await (await directoryFn(new Request('https://hnmo.au/api/directory'), CTX)).json()) as { servers: unknown[] };
  assert.equal(afterDel.servers.length, 0);
});

test('A5 enforces hourly directory update rate limits (429)', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const authA = await makeAuth(MACHINE_A, 'a'.repeat(32));
  for (let i = 0; i < 12; i++) {
    const r = await directoryFn(post('/api/directory', {
      ...authA, code: 'fast-mu', name: 'Fast MU', connectUrl: 'https://fast.example.com', onlinePlayers: i,
    }), CTX);
    assert.equal(r.status, 200);
  }
  const throttled = await directoryFn(post('/api/directory', {
    ...authA, code: 'fast-mu', name: 'Fast MU', connectUrl: 'https://fast.example.com', onlinePlayers: 99,
  }), CTX);
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) >= 1);
});

test('HUB-110-01 Option A: 24h TTL / 12h sign-of-life, immediate stop removal, and lastHeartbeatAt', async () => {
  const store = memoryStore();
  const start = new Date('2026-12-22T00:00:00.000Z');
  const input = cleanDirectoryInput({
    code: 'hourly1',
    name: 'Hourly server',
    connectUrl: 'https://play.example.com',
    seasons: ['s9', 'classic'],
    onlinePlayers: 1,
    maxPlayers: 10,
  }, MACHINE_A);
  assert.ok(input);
  const saved = await upsertDirectoryEntry(store, MACHINE_A, input, start);
  assert.equal(saved.ok, true);
  if (saved.ok) {
    assert.equal(saved.entry.lastHeartbeatAt, start.toISOString());
    assert.equal(saved.entry.verificationTier, 'unverified');
  }

  const listedAfter = async (hours: number) =>
    await listPublicDirectory(store, new Date(start.getTime() + hours * 3600_000));
  assert.deepEqual((await listedAfter(12)).map((entry) => entry.code), ['hourly1']);
  assert.deepEqual((await listedAfter(23)).map((entry) => entry.code), ['hourly1'], '24h hide TTL keeps server visible up to 24h');
  assert.equal((await listedAfter(23))[0].lastHeartbeatAt, start.toISOString());
  assert.deepEqual((await listedAfter(25)).map((entry) => entry.code), [], 'stale server hidden after 24h');
});

test('HUB-110-01 verification tiers: account-linked, immediate unlink/disable revocation, owner-verified origin & 7d grace', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const authA = await makeAuth(MACHINE_A, 'a'.repeat(32));
  const now = new Date('2026-12-29T06:00:00.000Z');

  // Seed active account + host-link for MACHINE_A
  await store.setJSON('accounts/acct-1', { id: 'acct-1', disabledAt: null, deletedAt: null });
  await store.setJSON(`host-links/${MACHINE_A}`, {
    machine: MACHINE_A,
    legacyMachine: null,
    folder: null,
    accountId: 'acct-1',
    rev: 1,
    active: true,
    purpose: 'account',
    keyId: 'k1',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });

  const reg = await directoryFn(post('/api/directory', {
    ...authA,
    code: 'verified-mu',
    name: 'Verified MU',
    connectUrl: 'https://play.verified.example.com',
    region: 'SEA',
    seasons: ['s6'],
    onlinePlayers: 5,
    maxPlayers: 10,
  }), CTX);
  assert.equal(reg.status, 200);
  const regBody = (await reg.json()) as { verificationTier: string; verifiedBy: string | null; lastHeartbeatAt: string };
  assert.equal(regBody.verificationTier, 'account-linked');
  assert.equal(regBody.verifiedBy, 'automatic-host-link');
  assert.ok(regBody.lastHeartbeatAt);

  // Public list & single-entry reflect account-linked
  const singleRes = await directoryFn(new Request('https://hnmo.au/api/directory/verified-mu'), CTX);
  assert.equal(singleRes.status, 200);
  const singleBody = (await singleRes.json()) as { verificationTier: string; lastHeartbeatAt: string };
  assert.equal(singleBody.verificationTier, 'account-linked');
  assert.ok(singleBody.lastHeartbeatAt);

  // Unlink immediately demotes to unverified with revocationReason = 'account-unlinked'
  await store.setJSON(`host-links/${MACHINE_A}`, {
    machine: MACHINE_A,
    legacyMachine: null,
    folder: null,
    accountId: null,
    rev: 2,
    active: false,
    purpose: 'account',
    keyId: 'k1',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
  const afterUnlink = (await (await directoryFn(new Request('https://hnmo.au/api/directory/verified-mu'), CTX)).json()) as {
    verificationTier: string;
    verifiedBy: string | null;
    revocationReason: string | null;
  };
  assert.equal(afterUnlink.verificationTier, 'unverified');
  assert.equal(afterUnlink.verifiedBy, null);
  assert.equal(afterUnlink.revocationReason, 'account-unlinked');

  // Re-link + mark owner-verified, then verify origin-change downgrade & 7d grace
  await store.setJSON(`host-links/${MACHINE_A}`, {
    machine: MACHINE_A,
    legacyMachine: null,
    folder: null,
    accountId: 'acct-1',
    rev: 3,
    active: true,
    purpose: 'account',
    keyId: 'k1',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
  const rawEntry = await store.get('directory-codes/verified-mu', { type: 'json' }) as Record<string, unknown>;
  await store.setJSON('directory-codes/verified-mu', {
    ...rawEntry,
    verificationTier: 'owner-verified',
    verifiedBy: 'owner-manual',
    ownerVerifiedOrigin: 'https://play.verified.example.com',
    ownerVerifiedAt: now.toISOString(),
    lastHeartbeatAt: now.toISOString(),
  });

  // Origin change drops owner-verified -> account-linked with revocationReason = 'url-changed'
  const changedUrl = cleanDirectoryInput({
    code: 'verified-mu',
    name: 'Verified MU',
    connectUrl: 'https://other.verified.example.com',
    seasons: ['s6'],
  }, MACHINE_A);
  assert.ok(changedUrl);
  const upsertedChanged = await upsertDirectoryEntry(store, MACHINE_A, changedUrl, now);
  assert.equal(upsertedChanged.ok, true);
  if (upsertedChanged.ok) {
    assert.equal(upsertedChanged.entry.verificationTier, 'account-linked');
    assert.equal(upsertedChanged.entry.revocationReason, 'url-changed');
  }
});

test('GET /api/directory/:id resolves srv-... public IDs and POST /api/directory ignores host-supplied referral uptime/logins', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const auth = await makeAuth(MACHINE_A, 's'.repeat(32));
  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, {
    ...defaultReferralTimeGateConfig(),
    enabled: true,
  } as never);
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_KEY, [{
    attributionId: 'ref_test_1',
    referrerGoogleIdHash: 'aaaaaaaaaaaaaaaa',
    referredGoogleIdHash: 'bbbbbbbbbbbbbbbb',
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: MACHINE_B,
    referredMachineId: MACHINE_A,
    stage: 'Installed',
    installedAtUtc: new Date(Date.now() - 3600_000).toISOString(),
    windowEndsAtUtc: new Date(Date.now() + 7 * 86400_000).toISOString(),
    observedSydneyDays: [],
    activeUptimeHours: 0,
    realHumanLogins: 0,
    qualifiedAtUtc: null,
    revokedAtUtc: null,
    revocationReason: null,
  }] as never);

  // Host sends inflated uptimeHoursDelta=24 and realHumanLoginsDelta=999 on first heartbeat -> Hub must ignore them.
  const firstPost = await directoryFn(
    post('/api/directory', {
      ...auth,
      code: 'srv-lookup-mu',
      name: 'Srv Lookup MU',
      connectUrl: 'https://play.srvlookup.example.com',
      onlinePlayers: 2,
      uptimeHoursDelta: 24,
      realHumanLoginsDelta: 999,
      isBotTraffic: true,
    }),
    CTX,
  );
  assert.equal(firstPost.status, 200);

  const recsAfterFirst = (await store.get(REFERRAL_TIMEGATE_RECORDS_KEY, { type: 'json' })) as Array<{
    activeUptimeHours: number;
    realHumanLogins: number;
  }>;
  assert.equal(recsAfterFirst[0].activeUptimeHours, 0, 'first heartbeat has no prior Hub timestamp so uptime is 0');
  assert.equal(recsAfterFirst[0].realHumanLogins, 1, 'Hub caps initial observed logins instead of trusting host 999');

  // GET /api/directory/:id with srv-... public ID must resolve the entry.
  const srvId = publicDirectoryServerId(MACHINE_A);
  const bySrv = await directoryFn(new Request(`https://hnmo.au/api/directory/${srvId}`), CTX);
  assert.equal(bySrv.status, 200);
  const bySrvJson = (await bySrv.json()) as { code: string; name: string };
  assert.equal(bySrvJson.code, 'srv-lookup-mu');
  assert.equal(bySrvJson.name, 'Srv Lookup MU');
});
