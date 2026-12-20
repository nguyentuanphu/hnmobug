import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign as edSign } from 'node:crypto';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { checkLicence } from '../netlify/lib/license.mts';
import { sydneyDay } from '../netlify/lib/day.mts';
import { useStoreForTests, type LicenceRecord } from '../netlify/lib/hub.mts';
import { applyStripeEvent, saveCatalogue, startCheckout, stripeSettings, type Package } from '../netlify/lib/shop.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import {
  BOOT_TTL_MS,
  buildHeartbeatProofMessage,
  LEGACY_CUTOVER_KEY,
  verifyHeartbeatLease,
  type LicenceBootsRecord,
  type SignedHeartbeatLease,
} from '../netlify/lib/licence-concurrency.mts';
import heartbeatFn from '../netlify/functions/licence-heartbeat.mts';
import setupFn from '../netlify/functions/setup.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import consoleFn from '../netlify/functions/console.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');
process.env.LICENCE_STRIPE_TEST_KEY ??= 'sk_test_concurrency12345';
process.env.LICENCE_STRIPE_WEBHOOK_SECRET ??= 'whsec_testconcurrency12345';
process.env.HUB_URL ??= 'https://hnmo.au';

const M1 = '1111222233334444';
const M2 = '5555666677778888';
const M3 = '9999aaaabbbbcccc';
const LEGACY = 'deadbeefcafe0001';
const REAL = 'abcd1234ef567890';
const REAL2 = 'fedcba9876543210';

const makeClientKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    pubKeySpki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey,
  };
};

const signHeartbeatBody = (
  input: {
    licenceId: string;
    licence: string;
    machine: string;
    legacyMachine?: string | null;
    bootId?: string;
    sentAtUtc?: string;
    hasRealMachineId?: boolean;
  },
  clientKey: ReturnType<typeof makeClientKey>,
) => {
  const bootId = input.bootId ?? randomUUID();
  const sentAtUtc = input.sentAtUtc ?? new Date().toISOString();
  const hasRealMachineId = input.hasRealMachineId ?? true;
  const legacyMachine = input.legacyMachine ?? null;
  const msg = buildHeartbeatProofMessage({
    licenceId: input.licenceId,
    machine: input.machine,
    legacyMachine: legacyMachine && legacyMachine !== input.machine ? legacyMachine : null,
    bootId,
    sentAtUtc,
    hasRealMachineId,
  });
  return {
    licenceId: input.licenceId,
    licence: input.licence,
    machine: input.machine,
    ...(legacyMachine ? { legacyMachine } : {}),
    bootId,
    sentAtUtc,
    hasRealMachineId,
    proof: {
      pubKeySpki: clientKey.pubKeySpki,
      signature: edSign(null, msg, clientKey.privateKey).toString('base64'),
    },
  };
};

const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://hnmo.au${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const consoleLogin = async () => {
  const base = `/c/${process.env.CONSOLE_SLUG}`;
  const code = totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000));
  const res = await consoleFn(
    postJson(`${base}/api/login`, { password: 'correct horse battery', code }, { 'X-Console': '1' }),
    { ip: '198.51.100.5' },
  );
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return { base, headers: { 'X-Console': '1', cookie } };
};

const seedLicence = async (
  store: ReturnType<typeof memoryStore>,
  key: ReturnType<typeof makeLicenceKey>,
  opts: {
    id: string;
    machine: string | null;
    issued?: string;
    maxPlayers?: number;
    legacyAllowed?: boolean;
    revision?: number;
    features?: string[];
  },
) => {
  const issued = opts.issued ?? new Date().toISOString();
  const body = {
    licensee: 'Test Host',
    maxPlayers: opts.maxPlayers ?? 40,
    expires: null,
    machine: opts.machine,
    issued,
    id: opts.id,
    revision: opts.revision ?? 1,
    ...(opts.features ? { features: opts.features } : {}),
  };
  const file = signLicence(body, privatePem(key));
  const record: LicenceRecord = {
    id: opts.id,
    licensee: body.licensee,
    maxPlayers: body.maxPlayers,
    expires: null,
    machine: opts.machine,
    issued,
    requestId: null,
    revoked: null,
    revision: body.revision,
    ...(opts.legacyAllowed !== undefined ? { legacyAllowed: opts.legacyAllowed } : {}),
    file,
  };
  await store.setJSON(`licences/${opts.id}`, record);
  if (opts.machine) await store.set(`machine-licences/${opts.machine}`, opts.id);
  return { file, record };
};

test('L6 #18: free hosts on shared IP are never flagged, and IP changes never trigger licence flags', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const sharedIp = { ip: '203.0.113.42' };
  for (const m of [M1, M2, M3]) {
    const s = await setupFn(postJson('/api/setup', {
      machine: m,
      version: '1.0.9',
      system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, dotnet: '10.0' },
      game: { name: `Free-${m}`, servers: [0], seasons: ['s6'], publicAddress: '', language: 'en' },
    }), sharedIp);
    assert.equal(s.status, 200);
    const w = await weeklyFn(postJson('/api/weekly', { machine: m, version: '1.0.9', players: { peak: 10, limit: 10 } }), sharedIp);
    assert.equal(w.status, 200);
    assert.equal(((await w.json()) as { revoked: boolean }).revoked, false);
  }
  assert.equal([...store.data.keys()].filter((k) => k.startsWith('clones/') || k.startsWith('licence-boots/')).length, 0);
});

test('L6 #19: valid paid heartbeat returns Ed25519-signed lease with no-store, rejects invalid inputs/tampering', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const { file } = await seedLicence(store, key, { id: 'L-hb-valid', machine: M1 });
  const clientKey = makeClientKey();

  const res = await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-valid', licence: file, machine: M1 }, clientKey)));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const lease = (await res.json()) as SignedHeartbeatLease;
  assert.equal(verifyHeartbeatLease(lease, key.publicPem), true);
  assert.equal(lease.status, 'active');
  assert.equal(lease.withdrawnExtras, false);
  assert.equal(lease.allowedConcurrentBoots, 1);
  assert.equal(lease.observedConcurrentBoots, 1);
  assert.equal(lease.concurrentFlag, false);
  assert.equal(lease.legacyMoved, false);
  assert.equal(lease.legacyRetired, false);
  assert.ok(Date.parse(lease.graceExpiresUtc) - Date.parse(lease.hubUtc) === 7 * 24 * 3600_000);

  // Tampered claim fails signature verification
  assert.equal(verifyHeartbeatLease({ ...lease, allowedConcurrentBoots: 9 }, key.publicPem), false);

  // Negative validation checks
  assert.equal((await heartbeatFn(new Request('https://hnmo.au/api/licence-heartbeat'))).status, 405);
  assert.equal((await heartbeatFn(postJson('/api/licence-heartbeat', { pad: 'x'.repeat(33_000) }))).status, 413);
  assert.equal((await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-valid', licence: file, machine: M1, bootId: 'not-a-uuid-v4' }, clientKey)))).status, 400);
  const badProof = signHeartbeatBody({ licenceId: 'L-hb-valid', licence: file, machine: M1 }, clientKey);
  badProof.bootId = randomUUID(); // invalidates proof signature
  assert.equal((await heartbeatFn(postJson('/api/licence-heartbeat', badProof))).status, 403);
});

test('L6 #20 & #23: 2 concurrent bootIds flag without auto-withdraw; owner withdraw extras + undo work', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const { file } = await seedLicence(store, key, { id: 'L-hb-conc', machine: M1 });
  const clientKey = makeClientKey();
  const b1 = randomUUID();
  const b2 = randomUUID();

  const r1 = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-conc', licence: file, machine: M1, bootId: b1 }, clientKey)))).json()) as SignedHeartbeatLease;
  assert.equal(r1.status, 'active');
  assert.equal(r1.observedConcurrentBoots, 1);

  const r2 = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-conc', licence: file, machine: M1, bootId: b2 }, clientKey)))).json()) as SignedHeartbeatLease;
  assert.equal(verifyHeartbeatLease(r2, key.publicPem), true);
  assert.equal(r2.status, 'concurrent-flagged');
  assert.equal(r2.concurrentFlag, true);
  assert.equal(r2.withdrawnExtras, false);
  assert.equal(r2.observedConcurrentBoots, 2);
  assert.equal(r2.allowedConcurrentBoots, 1);
  assert.ok(r2.noticeEn.length > 0 && r2.noticeVi.length > 0);

  // Never auto-revoked!
  const stored = (await store.get('licences/L-hb-conc', { type: 'json' })) as LicenceRecord;
  assert.equal(stored.revoked, null);

  // Console state shows concurrentFlag and active boots without IP or clientPubKeySpki
  const { base, headers } = await consoleLogin();
  const stateRes = await consoleFn(new Request(`https://hnmo.au${base}/api/state`, { headers }), { ip: '198.51.100.5' });
  const state = (await stateRes.json()) as {
    legacyCutoverUtc: string | null;
    licences: Array<{
      id: string;
      concurrentFlag: boolean;
      allowedConcurrentBoots: number;
      observedConcurrentBoots: number;
      boots: Array<{ bootId: string; bootIdShort: string; machine: string; lastSeenUtc: string }>;
      clientPubKeySpki?: unknown;
    }>;
  };
  const lic = state.licences.find((x) => x.id === 'L-hb-conc')!;
  assert.equal(lic.concurrentFlag, true);
  assert.equal(lic.allowedConcurrentBoots, 1);
  assert.equal(lic.observedConcurrentBoots, 2);
  assert.equal(lic.boots.length, 2);
  assert.equal(lic.boots[0].bootIdShort, lic.boots[0].bootId.slice(0, 8));
  assert.equal(lic.clientPubKeySpki, undefined);
  assert.equal(state.legacyCutoverUtc !== null, true);

  // Owner withdraws paid extras (keeps Free 10 + all features)
  const revokeRes = await consoleFn(
    postJson(`${base}/api/revoke`, { licence: 'L-hb-conc', scope: 'extras' }, headers),
    { ip: '198.51.100.5' },
  );
  assert.equal(revokeRes.status, 200);
  const afterRevoke = (await store.get('licences/L-hb-conc', { type: 'json' })) as LicenceRecord;
  assert.ok(afterRevoke.revoked);
  assert.equal(afterRevoke.revokedScope, 'extras');
  assert.equal(afterRevoke.revokedReason, 'concurrent-boot-ids');

  const r3 = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-conc', licence: file, machine: M1, bootId: b1 }, clientKey)))).json()) as SignedHeartbeatLease;
  assert.equal(verifyHeartbeatLease(r3, key.publicPem), true);
  assert.equal(r3.status, 'withdrawn-extras');
  assert.equal(r3.withdrawnExtras, true);
  assert.match(r3.noticeEn, /Free 10/);
  assert.match(r3.noticeVi, /Miễn phí 10/);

  // Undo restores paid extras
  const undoRes = await consoleFn(
    postJson(`${base}/api/revoke`, { licence: 'L-hb-conc', undo: true }, headers),
    { ip: '198.51.100.5' },
  );
  assert.equal(undoRes.status, 200);
  const r4 = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-conc', licence: file, machine: M1, bootId: b1 }, clientKey)))).json()) as SignedHeartbeatLease;
  assert.equal(r4.withdrawnExtras, false);
});

test('L6 #21: linked second-machine add-on sets parentLicenceId and allows 2 boots (3rd flags)', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);

  const catalogue: Package[] = [
    {
      id: 'plan-pro',
      kind: 'plan',
      name: { en: 'Pro', vi: 'Pro' },
      description: { en: 'Pro', vi: 'Pro' },
      maxPlayers: 50,
      seasons: ['s6'],
      billing: 'month',
      durationDays: 30,
      prices: { usd: 1900 },
      order: 1,
      active: true,
    },
    {
      id: 'second-machine',
      kind: 'addon',
      addon: 'second-machine',
      name: { en: 'Second computer', vi: 'Máy thứ hai' },
      description: { en: 'Second', vi: 'Thứ hai' },
      maxPlayers: 20,
      seasons: ['s6'],
      billing: 'once',
      durationDays: null,
      prices: { usd: 900 },
      order: 2,
      active: true,
    },
  ];
  await saveCatalogue(store, catalogue);

  const token = 'tok_' + 'a'.repeat(30);
  const reqBody = (await (await requestFn(postJson('/api/request', { machine: M1, name: 'ShopHost', players: 50, token, version: '1.0.9' }), { ip: '198.51.100.1' })).json()) as { request: string };
  const reqRec = (await store.get(`requests/${reqBody.request}`, { type: 'json' })) as { id: string; at: string; machine: string; version: string; licensee: string | null; name: string; contact: string; players: number; message: string; tokenHash: string; status: 'open' };

  const fakeFetch: typeof fetch = async (url, init) => {
    const bodyText = String(init?.body ?? '');
    const orderId = new URLSearchParams(bodyText).get('client_reference_id') ?? '0000';
    return new Response(JSON.stringify({ id: `cs_test_${orderId.replaceAll('-', '')}`, url: `https://checkout.stripe.com/pay/cs_test_${orderId}`, livemode: false }), { status: 200 });
  };

  // Buy base plan for M1
  const co1 = await startCheckout(store, { machine: M1, legacyMachine: null, request: reqRec, packageId: 'plan-pro', currency: 'usd', provider: 'stripe', toMachine: null }, fakeFetch);
  const settings = stripeSettings()!;
  await applyStripeEvent(store, {
    id: 'evt_plan1',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: `cs_test_${co1.order.replaceAll('-', '')}`, payment_status: 'paid', currency: 'usd', amount_total: 1900, metadata: { hnmo_order: co1.order } } },
  }, settings);
  const parentId = (await store.get(`machine-licences/${M1}`, { type: 'text' }))!;
  const parentRec = (await store.get(`licences/${parentId}`, { type: 'json' })) as LicenceRecord;
  assert.ok(parentRec?.file);

  // Buy second-machine add-on targeting M2
  const co2 = await startCheckout(store, { machine: M1, legacyMachine: null, request: reqRec, packageId: 'second-machine', currency: 'usd', provider: 'stripe', toMachine: M2 }, fakeFetch);
  await applyStripeEvent(store, {
    id: 'evt_second1',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: `cs_test_${co2.order.replaceAll('-', '')}`, payment_status: 'paid', currency: 'usd', amount_total: 900, metadata: { hnmo_order: co2.order } } },
  }, settings);

  const childId = (await store.get(`machine-licences/${M2}`, { type: 'text' }))!;
  const childRec = (await store.get(`licences/${childId}`, { type: 'json' })) as LicenceRecord;
  assert.equal(childRec.parentLicenceId, parentId);

  const parentAfter = (await store.get(`licences/${parentId}`, { type: 'json' })) as LicenceRecord;
  assert.equal(parentAfter.allowedConcurrentBoots, 2);

  // 2 boots allowed, 3rd flags
  const clientKey = makeClientKey();
  for (let i = 1; i <= 2; i++) {
    const r = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: parentId, licence: parentAfter.file, machine: M1 }, clientKey)))).json()) as SignedHeartbeatLease;
    assert.equal(r.status, 'active');
    assert.equal(r.allowedConcurrentBoots, 2);
    assert.equal(r.observedConcurrentBoots, i);
  }
  const r3 = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: parentId, licence: parentAfter.file, machine: M1 }, clientKey)))).json()) as SignedHeartbeatLease;
  assert.equal(r3.status, 'concurrent-flagged');
  assert.equal(r3.allowedConcurrentBoots, 2);
  assert.equal(r3.observedConcurrentBoots, 3);

  // Revoking child lowers parent allowedConcurrentBoots back to 1
  const { base, headers } = await consoleLogin();
  await consoleFn(postJson(`${base}/api/revoke`, { licence: childId, scope: 'extras' }, headers), { ip: '198.51.100.5' });
  const parentAfterChildRevoked = (await store.get(`licences/${parentId}`, { type: 'json' })) as LicenceRecord;
  assert.equal(parentAfterChildRevoked.allowedConcurrentBoots, 1);
});

test('L6 #22: expired bootId frees its slot after 2.5h TTL', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T10:00:00Z') });
  t.after(() => t.mock.timers.reset());

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const { file } = await seedLicence(store, key, { id: 'L-hb-ttl', machine: M1 });
  const clientKey = makeClientKey();
  const b1 = randomUUID();
  const b2 = randomUUID();

  await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-ttl', licence: file, machine: M1, bootId: b1 }, clientKey)));
  t.mock.timers.tick(60 * 60_000); // +1h
  const flagged = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-ttl', licence: file, machine: M1, bootId: b2 }, clientKey)))).json()) as SignedHeartbeatLease;
  assert.equal(flagged.status, 'concurrent-flagged');
  assert.equal(flagged.observedConcurrentBoots, 2);

  // Advance so b1 is exactly 2.5h old (expired), while b2 is only 1.5h old
  t.mock.timers.tick(BOOT_TTL_MS - 60 * 60_000);
  const freed = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-ttl', licence: file, machine: M1, bootId: b2 }, clientKey)))).json()) as SignedHeartbeatLease;
  assert.equal(freed.status, 'active');
  assert.equal(freed.concurrentFlag, false);
  assert.equal(freed.observedConcurrentBoots, 1);

  const bootsRec = (await store.get('licence-boots/L-hb-ttl', { type: 'json' })) as LicenceBootsRecord;
  assert.equal(bootsRec.boots.length, 1);
  assert.equal(bootsRec.boots[0].bootId, b2);
});

test('L6 #24: TOFU proof key pinning blocks spoofed bootId; rate limiting never keys on IP', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const { file: file1 } = await seedLicence(store, key, { id: 'L-hb-pin1', machine: M1 });
  const { file: file2 } = await seedLicence(store, key, { id: 'L-hb-pin2', machine: M2 });
  const k1 = makeClientKey();
  const kAttacker = makeClientKey();
  const k2 = makeClientKey();
  const b1 = randomUUID();

  // First heartbeat pins k1
  assert.equal((await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-pin1', licence: file1, machine: M1, bootId: b1 }, k1)))).status, 200);

  // Spoofed bootId signed by attacker key kAttacker is rejected 403 and does not add a boot
  const spoof = await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-pin1', licence: file1, machine: M1 }, kAttacker)));
  assert.equal(spoof.status, 403);
  const boots = (await store.get('licence-boots/L-hb-pin1', { type: 'json' })) as LicenceBootsRecord;
  assert.equal(boots.boots.length, 1);

  // Rate limit is per (licenceId, bootId), NOT IP (varying x-nf-client-connection-ip still hits 429 on 13th call)
  for (let i = 1; i < 12; i++) {
    const ok = await heartbeatFn(postJson(
      '/api/licence-heartbeat',
      signHeartbeatBody({ licenceId: 'L-hb-pin1', licence: file1, machine: M1, bootId: b1 }, k1),
      { 'x-nf-client-connection-ip': `198.51.100.${i}` },
    ));
    assert.equal(ok.status, 200);
  }
  const limited = await heartbeatFn(postJson(
    '/api/licence-heartbeat',
    signHeartbeatBody({ licenceId: 'L-hb-pin1', licence: file1, machine: M1, bootId: b1 }, k1),
    { 'x-nf-client-connection-ip': '203.0.113.200' },
  ));
  assert.equal(limited.status, 429);

  // Another licence on the exact same IP succeeds cleanly
  const other = await heartbeatFn(postJson(
    '/api/licence-heartbeat',
    signHeartbeatBody({ licenceId: 'L-hb-pin2', licence: file2, machine: M2 }, k2),
    { 'x-nf-client-connection-ip': '203.0.113.200' },
  ));
  assert.equal(other.status, 200);
});

test('L6 #25: L4 atomic one-time move retires legacyMachine, rejects replay & post-cutover legacy claims, and handles races', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  await store.setJSON(LEGACY_CUTOVER_KEY, { legacyCutoverUtc: '2026-12-15T00:00:00Z', setAt: '2026-12-15T00:00:00Z', source: 'console' });

  const { file: preSwitchFile } = await seedLicence(store, key, { id: 'L-hb-leg1', machine: LEGACY, issued: '2026-12-10T00:00:00Z', revision: 1 });
  const realKey = makeClientKey();
  const racerKey = makeClientKey();

  // Race two real machines trying to claim the same pre-switch legacy licence: exactly ONE wins!
  const [raceA, raceB] = await Promise.all([
    heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-leg1', licence: preSwitchFile, machine: REAL, legacyMachine: LEGACY, hasRealMachineId: true }, realKey))),
    heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-leg1', licence: preSwitchFile, machine: REAL2, legacyMachine: LEGACY, hasRealMachineId: true }, racerKey))),
  ]);
  const leases = [(await raceA.json()) as SignedHeartbeatLease, (await raceB.json()) as SignedHeartbeatLease];
  const winner = leases.find((l) => l.legacyMoved)!;
  const loser = leases.find((l) => !l.legacyMoved)!;
  assert.ok(winner, 'exactly one concurrent move must win');
  assert.equal(verifyHeartbeatLease(winner, key.publicPem), true);
  assert.equal(winner.legacyRetired, true);
  assert.equal(winner.status, 'active');
  assert.ok(winner.migratedLicence);
  const migratedParsed = checkLicence(winner.migratedLicence!, sydneyDay(), key.publicPem);
  assert.equal(migratedParsed.valid, true);
  if (migratedParsed.valid) {
    assert.equal(migratedParsed.machine, winner.machine);
    assert.equal(migratedParsed.revision, 2);
  }
  assert.equal(verifyHeartbeatLease(loser, key.publicPem), true);
  assert.equal(loser.status, 'legacy-rejected');
  assert.equal(loser.legacyRetired, true);

  // Store pointers updated
  const storedAfter = (await store.get('licences/L-hb-leg1', { type: 'json' })) as LicenceRecord;
  assert.equal(storedAfter.legacyRetired, true);
  assert.equal(storedAfter.legacyAllowed, false);
  assert.equal(storedAfter.migratedToMachine, winner.machine);
  assert.equal(storedAfter.migratedFromLegacy, LEGACY);
  assert.ok(storedAfter.migratedAt);
  assert.equal(await store.get(`machine-licences/${winner.machine}`, { type: 'text' }), 'L-hb-leg1');
  assert.equal(await store.get(`machine-licences/${LEGACY}`, { type: 'text' }), null);

  // Subsequent request presenting retired legacyMachine returns signed legacy-rejected
  const replay = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-leg1', licence: preSwitchFile, machine: LEGACY, hasRealMachineId: false }, makeClientKey())))).json()) as SignedHeartbeatLease;
  assert.equal(verifyHeartbeatLease(replay, key.publicPem), true);
  assert.equal(replay.status, 'legacy-rejected');
  assert.equal(replay.legacyRetired, true);
  assert.equal(replay.legacyMoved, false);

  // Winning machine using its migratedLicence proceeds normally (same bootId keeps 1/1 active)
  const winKey = winner.machine === REAL ? realKey : racerKey;
  const followUp = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-leg1', licence: winner.migratedLicence!, machine: winner.machine, bootId: winner.bootId, hasRealMachineId: true }, winKey)))).json()) as SignedHeartbeatLease;
  assert.equal(followUp.status, 'active');
  assert.equal(followUp.legacyRetired, true);
  assert.equal(followUp.legacyMoved, false);

  // Post-cutover licence cannot use legacyMachine
  const { file: postFile } = await seedLicence(store, key, { id: 'L-hb-post', machine: LEGACY, issued: '2026-12-16T00:00:00Z' });
  const postRejected = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-post', licence: postFile, machine: REAL, legacyMachine: LEGACY, hasRealMachineId: true }, realKey)))).json()) as SignedHeartbeatLease;
  assert.equal(verifyHeartbeatLease(postRejected, key.publicPem), true);
  assert.equal(postRejected.status, 'legacy-rejected');
  assert.equal(postRejected.legacyMoved, false);
});

test('L6 #26: console issue requires exact 16-hex machine, sets legacyAllowed: false, and console exposes cutover + EN/VI extras button without cloneIps', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const { base, headers } = await consoleLogin();
  await consoleFn(postJson(`${base}/api/make-key`, {}, headers), { ip: '198.51.100.5' });

  for (const badMachine of [undefined, '', 'abcd1234', '111122223333444', '11112222333344445', '11112222333344445555666677778888', 'zzzzzzzzzzzzzzzz']) {
    const res = await consoleFn(
      postJson(`${base}/api/issue`, { licensee: 'Bad', maxPlayers: 30, machine: badMachine }, headers),
      { ip: '198.51.100.5' },
    );
    assert.equal(res.status, 400, `expected 400 for machine=${String(badMachine)}`);
  }

  const okRes = await consoleFn(
    postJson(`${base}/api/issue`, { licensee: 'Good', maxPlayers: 30, machine: M1 }, headers),
    { ip: '198.51.100.5' },
  );
  assert.equal(okRes.status, 200);
  const okBody = (await okRes.json()) as { licence: LicenceRecord };
  assert.equal(okBody.licence.legacyAllowed, false);
  assert.equal(okBody.licence.machine, M1);

  // Set cutover via console endpoint and confirm state exposes it
  const cutoverBad = await consoleFn(postJson(`${base}/api/legacy-cutover`, { legacyCutoverUtc: 'not-a-date' }, headers), { ip: '198.51.100.5' });
  assert.equal(cutoverBad.status, 400);
  const cutoverOk = await consoleFn(postJson(`${base}/api/legacy-cutover`, { legacyCutoverUtc: '2026-12-20T05:00:00Z' }, headers), { ip: '198.51.100.5' });
  assert.equal(cutoverOk.status, 200);
  const state = (await (await consoleFn(new Request(`https://hnmo.au${base}/api/state`, { headers }), { ip: '198.51.100.5' })).json()) as { legacyCutoverUtc: string; legacyCutoverSource: string };
  assert.equal(state.legacyCutoverUtc, '2026-12-20T05:00:00.000Z');
  assert.equal(state.legacyCutoverSource, 'blob');

  // Console page renders EN/VI labels and drops cloneIps
  const html = consolePage(base);
  assert.ok(html.includes('Withdraw paid extras (keep Free 10)'));
  assert.ok(html.includes('Thu hồi gói trả phí (giữ Miễn phí 10)'));
  assert.ok(html.includes('legacyCutoverTitle'));
  assert.equal(html.includes('cloneIps'), false);
});
