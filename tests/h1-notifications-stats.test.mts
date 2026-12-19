import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { memoryStore } from './memory-store.mts';
import { useStoreForTests, type HostRecord, type SetupRecord } from '../netlify/lib/hub.mts';
import { createSession, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { cleanSource, readDownloadStats, recordDownloadSource } from '../netlify/lib/source.mts';
import { deletePushSubscription, listPushSubscriptions, resolveVapid, savePushSubscription, sendPushToAll, vapidConfig } from '../netlify/lib/push.mts';
import { notifyCrashSpike, notifyIntegrityModified, notifyNewHost, notifySharedLicence, saveNotifySettings, sendDailyDigest } from '../netlify/lib/notify.mts';
import { computeHubStats } from '../netlify/lib/stats.mts';
import consoleFn from '../netlify/functions/console.mts';
import latestFn from '../netlify/functions/latest.mts';
import weeklyFn from '../netlify/functions/weekly.mts';

function makeVapidEnv() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  const pubRaw = Buffer.concat([Buffer.from([0x04]), Buffer.from(pubJwk.x!, 'base64url'), Buffer.from(pubJwk.y!, 'base64url')]);
  const privRaw = Buffer.from(privJwk.d!, 'base64url');
  return {
    VAPID_PUBLIC_KEY: pubRaw.toString('base64url'),
    VAPID_PRIVATE_KEY: privRaw.toString('base64url'),
    VAPID_SUBJECT: 'mailto:owner@hnmo.au',
    CONSOLE_SLUG: 'test-console-slug-1234',
  };
}

function makeSub() {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const p256dh = Buffer.concat([Buffer.from([0x04]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const auth = Buffer.alloc(16, 7).toString('base64url');
  return { endpoint: 'https://push.example.test/send/device-1', keys: { p256dh, auth } };
}

test('subscription store saves, deduplicates by endpoint, rejects invalid, and deletes', async () => {
  const store = memoryStore();
  const now = new Date('2026-12-13T10:00:00Z');
  assert.equal(await savePushSubscription(store, { endpoint: 'http://insecure.test', keys: {} }, 'bad', now), null);
  const sub = makeSub();
  const s1 = await savePushSubscription(store, sub, 'iPhone Safari', now);
  assert.ok(s1);
  const s2 = await savePushSubscription(store, sub, 'iPhone Safari 2', now);
  assert.equal(s2?.id, s1.id);
  assert.equal((await listPushSubscriptions(store)).length, 1);
  assert.equal(await deletePushSubscription(store, s1.id), true);
  assert.equal((await listPushSubscriptions(store)).length, 0);
});

test('without VAPID env vars the hub creates one key pair, keeps it, and still sends', async () => {
  const store = memoryStore();
  await savePushSubscription(store, makeSub(), 'Desktop', new Date());
  assert.equal(vapidConfig({}), null);
  const first = await resolveVapid(store, {});
  assert.ok(vapidConfig({ VAPID_PUBLIC_KEY: first.publicKey, VAPID_PRIVATE_KEY: first.privateKey, VAPID_SUBJECT: first.subject }));
  assert.equal(first.subject, 'https://hnmo.au');
  const again = await resolveVapid(store, { URL: 'https://hnmo.au' });
  assert.equal(again.publicKey, first.publicKey);
  assert.equal(again.privateKey, first.privateKey);
  const seen: string[] = [];
  const res = await sendPushToAll(store, { title: 'Test', body: 'Body', url: '/c/slug/' }, async (_u, init) => {
    seen.push(String((init.headers as Record<string, string>).Authorization));
    return { status: 201, ok: true };
  }, {});
  assert.deepEqual(res, { configured: true, sent: 1, removed: 0, failed: 0 });
  assert.ok(seen[0].endsWith(', k=' + first.publicKey));
});

test('valid VAPID env vars win over the stored pair; a broken stored pair is replaced', async () => {
  const store = memoryStore();
  const env = makeVapidEnv();
  assert.equal((await resolveVapid(store, env)).publicKey, env.VAPID_PUBLIC_KEY);
  assert.equal(await store.get('vapid/keys'), null);
  await store.setJSON('vapid/keys', { publicKey: 'bad', privateKey: 'bad' });
  const made = await resolveVapid(store, {});
  assert.notEqual(made.publicKey, 'bad');
  assert.equal((await resolveVapid(store, {})).publicKey, made.publicKey);
});

test('sendPushToAll encrypts payload, sends VAPID headers, and removes 404/410 subscriptions', async () => {
  const store = memoryStore();
  const env = makeVapidEnv();
  const sub1 = makeSub();
  const sub2 = { ...makeSub(), endpoint: 'https://push.example.test/send/device-gone' };
  await savePushSubscription(store, sub1, 'Active', new Date());
  await savePushSubscription(store, sub2, 'Gone', new Date());

  const seenAuth: string[] = [];
  const res = await sendPushToAll(
    store,
    { title: 'Hi', body: 'World', url: '/c/test-console-slug-1234/#stats' },
    async (url, init) => {
      const headers = init.headers as Record<string, string>;
      seenAuth.push(headers.Authorization);
      assert.equal(headers['Content-Encoding'], 'aes128gcm');
      return url.endsWith('device-gone') ? { status: 410, ok: false } : { status: 201, ok: true };
    },
    env,
  );
  assert.deepEqual(res, { configured: true, sent: 1, removed: 1, failed: 0 });
  assert.equal(seenAuth.length, 2);
  assert.match(seenAuth[0], /^vapid t=[^,]+, k=/);
  const remaining = await listPushSubscriptions(store);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].label, 'Active');
});

test('immediate triggers fire once, respect negative controls, and never leak IP/contact/licence', async () => {
  const store = memoryStore();
  const env = makeVapidEnv();
  await savePushSubscription(store, makeSub(), 'Owner', new Date());
  const sentUrls: string[] = [];
  const okFetch = async (_u: string, init: RequestInit) => {
    sentUrls.push(String((init.headers as Record<string, string>).Authorization));
    return { status: 201, ok: true };
  };

  const setup: SetupRecord = {
    machine: 'aabbccdd11223344',
    legacyMachine: null,
    at: '2026-12-13T10:00:00Z',
    firstAt: '2026-12-13T10:00:00Z',
    times: 1,
    version: '1.0.6',
    licensee: 'SECRET-LICENCE-KEY',
    ip: '203.0.113.42',
    country: 'AU · Australia',
    system: { os: 'Ubuntu 26.04', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 16, freeDiskGb: 80, dotnet: '10.0' },
    game: { name: 'MU Oz', servers: [1], seasons: ['s6'], publicAddress: 'play.muoz.example', language: 'en' },
    host: { name: 'Alice', contact: 'alice@secret.example' },
    heardFrom: 'fb',
    test: false,
  };

  // Negative control: not first setup
  assert.equal((await notifyNewHost(store, setup, false, okFetch, env)).skipped, true);
  // First setup fires once, second call skipped
  assert.equal((await notifyNewHost(store, setup, true, okFetch, env)).skipped, false);
  assert.equal((await notifyNewHost(store, setup, true, okFetch, env)).skipped, true);

  const host: HostRecord = {
    machine: setup.machine,
    firstSeen: '2026-12-01T00:00:00Z',
    lastSeen: '2026-12-13T10:00:00Z',
    licensee: 'SECRET-LICENCE-KEY',
    licenceId: 'L-2026-12-01-secret',
    licenceExpires: null,
    licenceProblem: null,
    bugsSent: 0,
    totalUptimeHours: 120,
    weeks: [],
    latest: {
      version: '1.0.6',
      os: 'Ubuntu 26.04',
      uptimeHours: 120,
      players: { peak: 25, limit: 50, accounts: 100, characters: 150, online: 12, graceStarted: null },
      health: { crashes: 0, errors: 0, integrity: 'ok' },
      features: { season9: true, arena: false, expRate: 100, dropRate: 30, plugins: [] },
      game: { name: 'MU Oz' },
      host: { name: 'Alice', contact: 'alice@secret.example' },
      test: false,
    },
  };

  // Integrity negative control ('ok') then 'modified'
  assert.equal((await notifyIntegrityModified(store, host, okFetch, env)).skipped, true);
  host.latest.health.integrity = 'modified';
  assert.equal((await notifyIntegrityModified(store, host, okFetch, env)).skipped, false);
  assert.equal((await notifyIntegrityModified(store, host, okFetch, env)).skipped, true);

  // Shared licence negative control (not newly withdrawn) then newly withdrawn
  assert.equal((await notifySharedLicence(store, host.machine, 'MU Oz', 2, false, okFetch, env)).skipped, true);
  assert.equal((await notifySharedLicence(store, host.machine, 'MU Oz', 2, true, okFetch, env)).skipped, false);
  assert.equal((await notifySharedLicence(store, host.machine, 'MU Oz', 2, true, okFetch, env)).skipped, true);

  // Crash spike negative control (< threshold) then >= threshold
  await saveNotifySettings(store, { crashThreshold: 5 });
  host.latest.health.crashes = 4;
  assert.equal((await notifyCrashSpike(store, host, 0, okFetch, env)).skipped, true);
  host.latest.health.crashes = 6;
  assert.equal((await notifyCrashSpike(store, host, 4, okFetch, env)).skipped, false);
  assert.equal((await notifyCrashSpike(store, host, 4, okFetch, env)).skipped, true);

  assert.equal(sentUrls.length, 4);
});

test('daily digest includes stats, skips when unchanged, and never leaks IP/contact/licence', async () => {
  const store = memoryStore();
  const env = makeVapidEnv();
  await savePushSubscription(store, makeSub(), 'Owner', new Date());
  const now = new Date('2026-12-13T09:00:00Z');

  await store.setJSON('setups/1122334455667788', {
    machine: '1122334455667788', legacyMachine: null, at: '2026-12-13T01:00:00Z', firstAt: '2026-12-13T01:00:00Z',
    times: 1, version: '1.0.6', licensee: 'KEY-1', ip: '198.51.100.9', country: 'VN · Vietnam',
    system: { os: 'Windows 11', arch: 'x64', cpu: 'i7', cores: 8, ramGb: 32, freeDiskGb: 200, dotnet: '10.0' },
    game: { name: 'MU VN', servers: [1], seasons: ['s6'], publicAddress: '', language: 'vi' },
    host: { name: 'Bob', contact: 'bob@private.example' }, heardFrom: 'yt',
  } satisfies SetupRecord);
  await store.setJSON('hosts/1122334455667788', {
    machine: '1122334455667788', firstSeen: '2026-11-01T00:00:00Z', lastSeen: '2026-11-20T00:00:00Z', // 23 days -> silent
    licensee: 'KEY-1', licenceId: 'L-SECRET', licenceExpires: null, licenceProblem: null, bugsSent: 0, totalUptimeHours: 300, weeks: [],
    latest: {
      version: '1.0.5', os: 'Windows 11', uptimeHours: 300,
      players: { peak: 42, limit: 50, accounts: 200, characters: 300, online: 0, graceStarted: null },
      health: { crashes: 0, errors: 0, integrity: 'ok' },
      features: { season9: false, arena: false, expRate: 100, dropRate: 30, plugins: [] },
      game: { name: 'MU VN' }, host: { name: 'Bob', contact: 'bob@private.example' }, test: false,
    },
  } satisfies HostRecord);
  await recordDownloadSource(store, '2026-12-13', 'fb');

  const okFetch = async () => ({ status: 201, ok: true });
  const d1 = await sendDailyDigest(store, now, okFetch, env);
  assert.equal(d1.skipped, false);
  assert.match(d1.payload!.title, /0 active, 1 silent/);
  assert.match(d1.payload!.body, /Peak: 42/);
  assert.match(d1.payload!.body, /Up: 300h/);
  assert.match(d1.payload!.body, /fb:1/);
  const fullText = JSON.stringify(d1.payload);
  assert.ok(!fullText.includes('198.51.100.9'));
  assert.ok(!fullText.includes('bob@private.example'));
  assert.ok(!fullText.includes('L-SECRET'));

  // Unchanged -> skipped
  const d2 = await sendDailyDigest(store, now, okFetch, env);
  assert.equal(d2.skipped, true);
  assert.equal(d2.reason, 'unchanged');

  // New download -> sends again
  await recordDownloadSource(store, '2026-12-13', 'google');
  const d3 = await sendDailyDigest(store, now, okFetch, env);
  assert.equal(d3.skipped, false);
});

test('source allow-list normalizes tags and /download records daily counters without IPs', async () => {
  assert.equal(cleanSource('FB'), 'fb');
  assert.equal(cleanSource('yt'), 'yt');
  assert.equal(cleanSource('unknown-blog'), 'other');
  assert.equal(cleanSource('   '), null);

  const store = memoryStore();
  useStoreForTests(store);
  const prevSecret = process.env.LICENCE_KEY_SECRET;
  const prevUpdates = process.env.UPDATES_URL;
  process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
  process.env.UPDATES_URL = 'https://updates.example';
  await store.setJSON('config/latest', { tag: '1.0.8', url: '', notes: '', published: '2026-12-19T00:00:00Z' });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 200, headers: { 'content-length': '2048' } })) as typeof fetch;
  try {
    const acc = await upsertVerifiedAccount(store, { email: 'stats@example.com', method: 'email' });
    const { cookieValue } = await createSession(store, acc.id, 'web', '203.0.113.10');
    const cookie = `hnmo_account=${encodeURIComponent(cookieValue)}`;
    await latestFn(new Request('https://hnmo.au/download?from=fb', { headers: { Cookie: cookie } }));
    await latestFn(new Request('https://hnmo.au/download?from=tiktok', { headers: { Cookie: cookie } }));
    const dl = await readDownloadStats(store);
    assert.deepEqual(dl.total, { fb: 1, yt: 0, google: 0, friend: 0, other: 1 });
    const stats = await computeHubStats(store);
    assert.equal(stats.downloads.total.fb, 1);
    assert.equal(stats.downloads.total.other, 1);
    assert.equal(stats.gatedDownloads.total, 2);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
    if (prevSecret === undefined) delete process.env.LICENCE_KEY_SECRET;
    else process.env.LICENCE_KEY_SECRET = prevSecret;
    useStoreForTests(null);
  }
});

test('console serves scoped PWA manifest and service worker and gates push/stats APIs', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevSlug = process.env.CONSOLE_SLUG;
  process.env.CONSOLE_SLUG = 'test-console-slug-1234';
  try {
    const manRes = await consoleFn(new Request('https://hnmo.au/c/test-console-slug-1234/manifest.webmanifest'), {});
    assert.equal(manRes.status, 200);
    const man = await manRes.json();
    assert.equal(man.display, 'standalone');
    assert.equal(man.scope, '/c/test-console-slug-1234/');

    const swRes = await consoleFn(new Request('https://hnmo.au/c/test-console-slug-1234/sw.js'), {});
    assert.equal(swRes.status, 200);
    assert.equal(swRes.headers.get('Service-Worker-Allowed'), '/c/test-console-slug-1234/');

    const unauthStats = await consoleFn(new Request('https://hnmo.au/c/test-console-slug-1234/api/stats'), {});
    assert.equal(unauthStats.status, 401);

    const unauthPush = await consoleFn(new Request('https://hnmo.au/c/test-console-slug-1234/api/push-status'), {});
    assert.equal(unauthPush.status, 401);
  } finally {
    process.env.CONSOLE_SLUG = prevSlug;
    useStoreForTests(null);
  }
});

test('weekly totalUptimeHours uses delta without restart and adds full uptime on restart', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const postWeekly = (uptimeHours: number) => weeklyFn(new Request('https://hnmo.au/api/weekly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machine: 'cafebabe12345678',
        version: '1.0.6',
        os: 'Ubuntu 26.04',
        uptimeHours,
        players: { peak: 5, limit: 10, accounts: 10, characters: 10, online: 2 },
        health: { crashes: 0, errors: 0, integrity: 'ok' },
        features: { season9: false, arena: false, expRate: 100, dropRate: 30, plugins: [] },
        game: { name: 'MU Uptime' },
        host: { name: 'Tester', contact: '' },
        bugs: [],
      }),
    }), {});

    // First report: 100h
    assert.equal((await postWeekly(100)).status, 200);
    assert.equal(((await store.get('hosts/cafebabe12345678', { type: 'json' })) as HostRecord).totalUptimeHours, 100);

    // Simulate 7 days passing so weekly rate limit allows next report; continuous uptime 100 -> 250 (+150)
    const h1 = (await store.get('hosts/cafebabe12345678', { type: 'json' })) as HostRecord;
    await store.setJSON('hosts/cafebabe12345678', { ...h1, lastSeen: '2020-01-01T00:00:00Z' });
    assert.equal((await postWeekly(250)).status, 200);
    assert.equal(((await store.get('hosts/cafebabe12345678', { type: 'json' })) as HostRecord).totalUptimeHours, 250);

    // Simulate restart: uptime resets from 250 -> 10 (+10 => 260)
    const h2 = (await store.get('hosts/cafebabe12345678', { type: 'json' })) as HostRecord;
    await store.setJSON('hosts/cafebabe12345678', { ...h2, lastSeen: '2020-01-01T00:00:00Z' });
    assert.equal((await postWeekly(10)).status, 200);
    assert.equal(((await store.get('hosts/cafebabe12345678', { type: 'json' })) as HostRecord).totalUptimeHours, 260);
  } finally {
    useStoreForTests(null);
  }
});
