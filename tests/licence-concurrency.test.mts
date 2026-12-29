import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign as edSign } from 'node:crypto';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { checkLicence } from '../netlify/lib/license.mts';
import { sydneyDay } from '../netlify/lib/day.mts';
import { CLIENT_KEY_RESET_AUDIT_KEY, useStoreForTests, type ClientKeyResetAuditEntry, type LicenceRecord, type Store } from '../netlify/lib/hub.mts';
import { applyStripeEvent, saveCatalogue, startCheckout, stripeSettings, type Package, type ShopLicenceRecord } from '../netlify/lib/shop.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import {
  BOOT_TTL_MS,
  buildHeartbeatProofMessage,
  claimHeartbeatReplay,
  HEARTBEAT_CLOCK_SKEW_MS,
  LEGACY_CUTOVER_KEY,
  parseEd25519SpkiBase64,
  signHeartbeatLease,
  verifyHeartbeatLease,
  verifyHeartbeatProof,
  type LicenceBootsRecord,
  type SignedHeartbeatLease,
} from '../netlify/lib/licence-concurrency.mts';
import heartbeatFn from '../netlify/functions/licence-heartbeat.mts';
import setupFn from '../netlify/functions/setup.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import consoleFn from '../netlify/functions/console.mts';
import requestFn from '../netlify/functions/report.mts';
import shopFn from '../netlify/functions/licence-packages.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');
process.env.HNMO_ALLOW_TEST_PAYMENTS ??= '1';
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

  const r3 = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-conc', licence: file, machine: M1, bootId: b1, sentAtUtc: new Date(Date.now() + 1000).toISOString() }, clientKey)))).json()) as SignedHeartbeatLease;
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
  const r4 = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-conc', licence: file, machine: M1, bootId: b1, sentAtUtc: new Date(Date.now() + 2000).toISOString() }, clientKey)))).json()) as SignedHeartbeatLease;
  assert.equal(r4.withdrawnExtras, false);
});

test('L6 #21: linked second-machine add-on sets parentLicenceId and allows 2 boots (3rd flags)', async (t) => {
  const store = memoryStore();
  await store.setJSON('config/payment-policy', { schemaVersion: 1, scope: 'hub', stripeEnabled: true, enabled: true, mode: 'test', explicit: true, enforceFeatureGates: false, webhookReplayWindowSeconds: 300, revision: 1, updatedAt: '2026-12-29T00:00:00.000Z', updatedBy: 'test', inFlightWebhookHandling: 'verify-and-record' });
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
  const baseMs = Date.now();
  for (let i = 1; i < 12; i++) {
    const ok = await heartbeatFn(postJson(
      '/api/licence-heartbeat',
      signHeartbeatBody({ licenceId: 'L-hb-pin1', licence: file1, machine: M1, bootId: b1, sentAtUtc: new Date(baseMs + i * 1000).toISOString() }, k1),
      { 'x-nf-client-connection-ip': `198.51.100.${i}` },
    ));
    assert.equal(ok.status, 200);
  }
  const limited = await heartbeatFn(postJson(
    '/api/licence-heartbeat',
    signHeartbeatBody({ licenceId: 'L-hb-pin1', licence: file1, machine: M1, bootId: b1, sentAtUtc: new Date(baseMs + 12_000).toISOString() }, k1),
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
  const followUp = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-leg1', licence: winner.migratedLicence!, machine: winner.machine, bootId: winner.bootId, sentAtUtc: new Date(Date.now() + 2000).toISOString(), hasRealMachineId: true }, winKey)))).json()) as SignedHeartbeatLease;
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

  // Console page renders EN/VI labels, drops cloneIps and stale 'withdrawn by itself' wording (L3), and exposes Reset beat key (L8)
  const html = consolePage(base);
  assert.ok(html.includes('Withdraw paid extras (keep Free 10)'));
  assert.ok(html.includes('Thu hồi gói trả phí (giữ Miễn phí 10)'));
  assert.ok(html.includes('legacyCutoverTitle'));
  assert.equal(html.includes('cloneIps'), false);
  assert.equal(html.includes('withdrawn by itself'), false);
  assert.equal(html.includes('tự thu hồi'), false);
  assert.ok(html.includes("withdrawnMoved:'moved'"));
  assert.ok(html.includes("withdrawnRefunded:'refunded'"));
  assert.ok(html.includes("withdrawnMoved:'đã chuyển máy'"));
  assert.ok(html.includes("withdrawnRefunded:'đã hoàn tiền'"));
  assert.ok(html.includes('Reset beat key'));
  assert.ok(html.includes('Đặt lại khoá heartbeat'));
});

test('H1: idempotent L4 migratedLicence re-delivery on retry reconciles pointers without re-mutating; rejects others', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  await store.setJSON(LEGACY_CUTOVER_KEY, { legacyCutoverUtc: '2026-12-15T00:00:00Z', setAt: '2026-12-15T00:00:00Z', source: 'console' });

  const { file: preSwitchFile } = await seedLicence(store, key, { id: 'L-hb-h1', machine: LEGACY, issued: '2026-12-10T00:00:00Z', revision: 1 });
  const winKey = makeClientKey();
  const wrongKey = makeClientKey();
  const bootId = randomUUID();

  const first = (await (await heartbeatFn(postJson(
    '/api/licence-heartbeat',
    signHeartbeatBody({ licenceId: 'L-hb-h1', licence: preSwitchFile, machine: REAL, legacyMachine: LEGACY, bootId, sentAtUtc: new Date(Date.now() - 5000).toISOString(), hasRealMachineId: true }, winKey),
  ))).json()) as SignedHeartbeatLease;
  assert.equal(first.status, 'active');
  assert.equal(first.legacyMoved, true);
  assert.ok(first.migratedLicence);

  const afterMove = (await store.get('licences/L-hb-h1', { type: 'json' })) as LicenceRecord;
  // Simulate lost pointer state that retry must reconcile.
  await store.delete(`machine-licences/${REAL}`);
  await store.set(`machine-licences/${LEGACY}`, 'L-hb-h1');

  const retryRes = await heartbeatFn(postJson(
    '/api/licence-heartbeat',
    signHeartbeatBody({ licenceId: 'L-hb-h1', licence: preSwitchFile, machine: REAL, legacyMachine: LEGACY, bootId, sentAtUtc: new Date(Date.now() - 1000).toISOString(), hasRealMachineId: true }, winKey),
  ));
  assert.equal(retryRes.status, 200);
  const retryLease = (await retryRes.json()) as SignedHeartbeatLease;
  assert.equal(verifyHeartbeatLease(retryLease, key.publicPem), true);
  assert.equal(retryLease.status, 'active');
  assert.equal(retryLease.legacyMoved, false);
  assert.equal(retryLease.legacyRetired, true);
  assert.equal(retryLease.migratedLicence, afterMove.file);
  assert.equal(await store.get(`machine-licences/${REAL}`, { type: 'text' }), 'L-hb-h1');
  assert.equal(await store.get(`machine-licences/${LEGACY}`, { type: 'text' }), null);

  // Licence record was NOT re-mutated during retry.
  const afterRetry = (await store.get('licences/L-hb-h1', { type: 'json' })) as LicenceRecord;
  assert.equal(afterRetry.revision, afterMove.revision);
  assert.equal(afterRetry.issued, afterMove.issued);
  assert.equal(afterRetry.migratedAt, afterMove.migratedAt);

  // Wrong key on winning machine -> 403.
  const wrongKeyRes = await heartbeatFn(postJson(
    '/api/licence-heartbeat',
    signHeartbeatBody({ licenceId: 'L-hb-h1', licence: preSwitchFile, machine: REAL, legacyMachine: LEGACY, sentAtUtc: new Date(Date.now() + 1000).toISOString(), hasRealMachineId: true }, wrongKey),
  ));
  assert.equal(wrongKeyRes.status, 403);

  // Different machine presenting old pre-switch licence -> signed legacy-rejected.
  const otherRes = (await (await heartbeatFn(postJson(
    '/api/licence-heartbeat',
    signHeartbeatBody({ licenceId: 'L-hb-h1', licence: preSwitchFile, machine: REAL2, legacyMachine: LEGACY, sentAtUtc: new Date(Date.now() + 2000).toISOString(), hasRealMachineId: true }, wrongKey),
  ))).json()) as SignedHeartbeatLease;
  assert.equal(otherRes.status, 'legacy-rejected');
  assert.equal(otherRes.migratedLicence, undefined);
});

test('H2: L4 move syncs shop-ledger/<id>; subsequent shop add-on strictly increases rev and preserves L4 fields', async (t) => {
  const store = memoryStore();
  await store.setJSON('config/payment-policy', { schemaVersion: 1, scope: 'hub', stripeEnabled: true, enabled: true, mode: 'test', explicit: true, enforceFeatureGates: false, webhookReplayWindowSeconds: 300, revision: 1, updatedAt: '2026-12-29T00:00:00.000Z', updatedBy: 'test', inFlightWebhookHandling: 'verify-and-record' });
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  await store.setJSON(LEGACY_CUTOVER_KEY, { legacyCutoverUtc: '2026-12-30T00:00:00Z', setAt: '2026-12-30T00:00:00Z', source: 'console' });

  const catalogue: Package[] = [
    {
      id: 'plan-std',
      kind: 'plan',
      name: { en: 'Standard', vi: 'Standard' },
      description: { en: 'Standard', vi: 'Standard' },
      maxPlayers: 100,
      seasons: ['s6'],
      billing: 'month',
      durationDays: 30,
      prices: { usd: 1500 },
      order: 1,
      active: true,
    },
    {
      id: 'players-100',
      kind: 'addon',
      addon: 'players',
      addPlayers: 100,
      name: { en: '+100 players', vi: '+100 người chơi' },
      description: { en: 'More', vi: 'Thêm' },
      seasons: [],
      billing: 'once',
      durationDays: null,
      prices: { usd: 800 },
      order: 2,
      active: true,
    },
  ];
  await saveCatalogue(store, catalogue);

  const token = 'tok_' + 'b'.repeat(30);
  const reqBody = (await (await requestFn(postJson('/api/request', { machine: LEGACY, name: 'LegacyShop', players: 100, token, version: '1.0.9' }), { ip: '198.51.100.1' })).json()) as { request: string };
  const reqRec = (await store.get(`requests/${reqBody.request}`, { type: 'json' })) as { id: string; at: string; machine: string; version: string; licensee: string | null; name: string; contact: string; players: number; message: string; tokenHash: string; status: 'open' };
  const fakeFetch: typeof fetch = async (_url, init) => {
    const orderId = new URLSearchParams(String(init?.body ?? '')).get('client_reference_id') ?? '0000';
    return new Response(JSON.stringify({ id: `cs_test_${orderId.replaceAll('-', '')}`, url: `https://checkout.stripe.com/pay/cs_test_${orderId}`, livemode: false }), { status: 200 });
  };
  const settings = stripeSettings()!;

  const co1 = await startCheckout(store, { machine: LEGACY, legacyMachine: null, request: reqRec, packageId: 'plan-std', currency: 'usd', provider: 'stripe', toMachine: null }, fakeFetch);
  assert.equal(await applyStripeEvent(store, {
    id: 'evt_h2plan',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: `cs_test_${co1.order.replaceAll('-', '')}`, payment_status: 'paid', currency: 'usd', amount_total: 1500, metadata: { hnmo_order: co1.order } } },
  }, settings), 'applied');

  const licId = (await store.get(`machine-licences/${LEGACY}`, { type: 'text' }))!;
  // Convert fixture to pre-cutover state (as if bought prior to cutover).
  const preIssued = '2026-12-10T00:00:00.000Z';
  const preFile = signLicence({ licensee: 'LegacyShop', maxPlayers: 100, expires: '2027-02-01', machine: LEGACY, issued: preIssued, id: licId, revision: 1, seasons: ['s6'] }, privatePem(key));
  const preRec = { ...(await store.get(`licences/${licId}`, { type: 'json' })) as ShopLicenceRecord, issued: preIssued, file: preFile };
  delete preRec.legacyAllowed;
  await store.setJSON(`licences/${licId}`, preRec);
  const preLedger = (await store.get(`shop-ledger/${licId}`, { type: 'json' })) as { rev: number; projected: number; entitlement: ShopLicenceRecord };
  preLedger.entitlement = preRec;
  await store.setJSON(`shop-ledger/${licId}`, preLedger);

  const clientKey = makeClientKey();
  const moveLease = (await (await heartbeatFn(postJson(
    '/api/licence-heartbeat',
    signHeartbeatBody({ licenceId: licId, licence: preFile, machine: REAL, legacyMachine: LEGACY, hasRealMachineId: true }, clientKey),
  ))).json()) as SignedHeartbeatLease;
  assert.equal(moveLease.legacyMoved, true);
  assert.equal(moveLease.revision, 2);

  const ledgerAfterMove = (await store.get(`shop-ledger/${licId}`, { type: 'json' })) as { rev: number; projected: number; entitlement: ShopLicenceRecord };
  assert.equal(ledgerAfterMove.rev, 2);
  assert.equal(ledgerAfterMove.projected, 2);
  assert.equal(ledgerAfterMove.entitlement.machine, REAL);
  assert.equal(ledgerAfterMove.entitlement.legacyRetired, true);
  assert.equal(ledgerAfterMove.entitlement.legacyAllowed, false);
  assert.equal(ledgerAfterMove.entitlement.migratedToMachine, REAL);
  assert.equal(ledgerAfterMove.entitlement.migratedFromLegacy, LEGACY);
  assert.ok(ledgerAfterMove.entitlement.migratedAt);
  assert.equal(ledgerAfterMove.entitlement.clientPubKeySpki?.[REAL], clientKey.pubKeySpki);
  assert.equal(ledgerAfterMove.entitlement.file, moveLease.migratedLicence);

  // Now run a shop add-on on REAL: rev must strictly increase to 3 and L4 fields must NOT revert.
  const reqRealBody = (await (await requestFn(postJson('/api/request', { machine: REAL, name: 'LegacyShop', players: 200, token: 'tok_' + 'r'.repeat(30), version: '1.0.9' }), { ip: '198.51.100.1' })).json()) as { request: string };
  const reqReal = (await store.get(`requests/${reqRealBody.request}`, { type: 'json' })) as typeof reqRec;
  const co2 = await startCheckout(store, { machine: REAL, legacyMachine: null, request: reqReal, packageId: 'players-100', currency: 'usd', provider: 'stripe', toMachine: null }, fakeFetch);
  assert.equal(await applyStripeEvent(store, {
    id: 'evt_h2addon',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: `cs_test_${co2.order.replaceAll('-', '')}`, payment_status: 'paid', currency: 'usd', amount_total: 800, metadata: { hnmo_order: co2.order } } },
  }, settings), 'applied');

  const ledgerAfterAddon = (await store.get(`shop-ledger/${licId}`, { type: 'json' })) as { rev: number; projected: number; entitlement: ShopLicenceRecord };
  const licAfterAddon = (await store.get(`licences/${licId}`, { type: 'json' })) as ShopLicenceRecord;
  assert.equal(ledgerAfterAddon.rev, 3);
  assert.equal(ledgerAfterAddon.projected, 3);
  assert.equal(licAfterAddon.revision, 3);
  assert.equal(licAfterAddon.maxPlayers, 200);
  assert.equal(licAfterAddon.machine, REAL);
  assert.equal(licAfterAddon.legacyRetired, true);
  assert.equal(licAfterAddon.legacyAllowed, false);
  assert.equal(licAfterAddon.migratedToMachine, REAL);
  assert.equal(licAfterAddon.migratedFromLegacy, LEGACY);
  assert.equal(licAfterAddon.migratedAt, ledgerAfterMove.entitlement.migratedAt);
  assert.equal(licAfterAddon.clientPubKeySpki?.[REAL], clientKey.pubKeySpki);
  const parsedRenewed = checkLicence(licAfterAddon.file, sydneyDay(), key.publicPem);
  assert.equal(parsedRenewed.valid, true);
  if (parsedRenewed.valid) {
    assert.equal(parsedRenewed.revision, 3);
    assert.equal(parsedRenewed.legacyAllowed, false);
  }
});

test('M3: signed LicenceBody emits legacyAllowed: false on new console & shop licences and preserves previous on pre-cutover renewals', async (t) => {
  const store = memoryStore();
  await store.setJSON('config/payment-policy', { schemaVersion: 1, scope: 'hub', stripeEnabled: true, enabled: true, mode: 'test', explicit: true, enforceFeatureGates: false, webhookReplayWindowSeconds: 300, revision: 1, updatedAt: '2026-12-29T00:00:00.000Z', updatedBy: 'test', inFlightWebhookHandling: 'verify-and-record' });
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const { base, headers } = await consoleLogin();
  await consoleFn(postJson(`${base}/api/make-key`, {}, headers), { ip: '198.51.100.5' });
  const key = (await store.get('keys/licence', { type: 'json' })) as ReturnType<typeof makeLicenceKey>;

  // Console issue signs legacyAllowed: false in BOTH file and DB record.
  const issueRes = await consoleFn(postJson(`${base}/api/issue`, { licensee: 'ConsoleNew', maxPlayers: 30, machine: M1 }, headers), { ip: '198.51.100.5' });
  assert.equal(issueRes.status, 200);
  const issuedLic = ((await issueRes.json()) as { licence: LicenceRecord }).licence;
  assert.equal(issuedLic.legacyAllowed, false);
  const parsedConsole = checkLicence(issuedLic.file, sydneyDay(), key.publicPem);
  assert.equal(parsedConsole.valid, true);
  if (parsedConsole.valid) assert.equal(parsedConsole.legacyAllowed, false);

  // Shop new plan signs legacyAllowed: false.
  const catalogue: Package[] = [
    { id: 'plan-new', kind: 'plan', name: { en: 'New', vi: 'New' }, description: { en: 'New', vi: 'New' }, maxPlayers: 50, seasons: ['s6'], billing: 'month', durationDays: 30, prices: { usd: 1000 }, order: 1, active: true },
    { id: 'players-50', kind: 'addon', addon: 'players', addPlayers: 50, name: { en: '+50', vi: '+50' }, description: { en: '+50', vi: '+50' }, seasons: [], billing: 'once', durationDays: null, prices: { usd: 500 }, order: 2, active: true },
  ];
  await saveCatalogue(store, catalogue);
  const fakeFetch: typeof fetch = async (_url, init) => {
    const orderId = new URLSearchParams(String(init?.body ?? '')).get('client_reference_id') ?? '0000';
    return new Response(JSON.stringify({ id: `cs_test_${orderId.replaceAll('-', '')}`, url: `https://checkout.stripe.com/pay/cs_test_${orderId}`, livemode: false }), { status: 200 });
  };
  const settings = stripeSettings()!;
  const reqNewBody = (await (await requestFn(postJson('/api/request', { machine: M2, name: 'ShopNew', players: 50, token: 'tok_' + 'n'.repeat(30), version: '1.0.9' }), { ip: '198.51.100.1' })).json()) as { request: string };
  const reqNew = (await store.get(`requests/${reqNewBody.request}`, { type: 'json' })) as { id: string; at: string; machine: string; version: string; licensee: string | null; name: string; contact: string; players: number; message: string; tokenHash: string; status: 'open' };
  const coNew = await startCheckout(store, { machine: M2, legacyMachine: null, request: reqNew, packageId: 'plan-new', currency: 'usd', provider: 'stripe', toMachine: null }, fakeFetch);
  assert.equal(await applyStripeEvent(store, { id: 'evt_m3new', type: 'checkout.session.completed', livemode: false, data: { object: { id: `cs_test_${coNew.order.replaceAll('-', '')}`, payment_status: 'paid', currency: 'usd', amount_total: 1000, metadata: { hnmo_order: coNew.order } } } }, settings), 'applied');
  const shopNewId = (await store.get(`machine-licences/${M2}`, { type: 'text' }))!;
  const shopNewRec = (await store.get(`licences/${shopNewId}`, { type: 'json' })) as LicenceRecord;
  assert.equal(shopNewRec.legacyAllowed, false);
  const parsedShopNew = checkLicence(shopNewRec.file, sydneyDay(), key.publicPem);
  assert.equal(parsedShopNew.valid, true);
  if (parsedShopNew.valid) assert.equal(parsedShopNew.legacyAllowed, false);

  // Pre-cutover renewal preserves previous legacyAllowed (true stays true in signed body and DB).
  const preId = 'L-m3-pre';
  const preFile = signLicence({ licensee: 'Pre', maxPlayers: 50, expires: '2027-02-01', machine: LEGACY, issued: '2026-12-01T00:00:00Z', id: preId, revision: 1, seasons: ['s6'], legacyAllowed: true }, privatePem(key));
  await store.setJSON(`licences/${preId}`, { id: preId, licensee: 'Pre', maxPlayers: 50, expires: '2027-02-01', machine: LEGACY, issued: '2026-12-01T00:00:00Z', requestId: null, revoked: null, revision: 1, seasons: ['s6'], legacyAllowed: true, file: preFile });
  await store.set(`machine-licences/${LEGACY}`, preId);
  const reqPreBody = (await (await requestFn(postJson('/api/request', { machine: LEGACY, name: 'Pre', players: 100, token: 'tok_' + 'p'.repeat(30), version: '1.0.9' }), { ip: '198.51.100.1' })).json()) as { request: string };
  const reqPre = (await store.get(`requests/${reqPreBody.request}`, { type: 'json' })) as typeof reqNew;
  const coPre = await startCheckout(store, { machine: LEGACY, legacyMachine: null, request: reqPre, packageId: 'players-50', currency: 'usd', provider: 'stripe', toMachine: null }, fakeFetch);
  assert.equal(await applyStripeEvent(store, { id: 'evt_m3pre', type: 'checkout.session.completed', livemode: false, data: { object: { id: `cs_test_${coPre.order.replaceAll('-', '')}`, payment_status: 'paid', currency: 'usd', amount_total: 500, metadata: { hnmo_order: coPre.order } } } }, settings), 'applied');
  const preAfter = (await store.get(`licences/${preId}`, { type: 'json' })) as LicenceRecord;
  assert.equal(preAfter.legacyAllowed, true);
  const parsedPreAfter = checkLicence(preAfter.file, sydneyDay(), key.publicPem);
  assert.equal(parsedPreAfter.valid, true);
  if (parsedPreAfter.valid) assert.equal(parsedPreAfter.legacyAllowed, true);
});

test('M4: sentAtUtc ±15 min freshness window and exact (licenceId, machine, bootId, sentAtUtc) replay protection', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const fixedNow = Date.parse('2026-12-20T12:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: fixedNow });
  t.after(() => t.mock.timers.reset());

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const { file } = await seedLicence(store, key, { id: 'L-hb-m4', machine: M1 });
  const clientKey = makeClientKey();
  const bootId = randomUUID();

  // Stale (-16 min) and future (+16 min) rejected 403.
  const stale = await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-m4', licence: file, machine: M1, bootId, sentAtUtc: new Date(fixedNow - HEARTBEAT_CLOCK_SKEW_MS - 60_000).toISOString() }, clientKey)));
  assert.equal(stale.status, 403);
  assert.equal(((await stale.json()) as { error: string }).error, 'stale-timestamp');

  const future = await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-m4', licence: file, machine: M1, bootId, sentAtUtc: new Date(fixedNow + HEARTBEAT_CLOCK_SKEW_MS + 60_000).toISOString() }, clientKey)));
  assert.equal(future.status, 403);
  assert.equal(((await future.json()) as { error: string }).error, 'stale-timestamp');

  // Inside window (-14 min) accepted once, exact replay (including formatting variant without .000) rejected.
  const validTs = '2026-12-20T11:46:00.000Z';
  const body = signHeartbeatBody({ licenceId: 'L-hb-m4', licence: file, machine: M1, bootId, sentAtUtc: validTs }, clientKey);
  assert.equal((await heartbeatFn(postJson('/api/licence-heartbeat', body))).status, 200);
  const replay1 = await heartbeatFn(postJson('/api/licence-heartbeat', body));
  assert.equal(replay1.status, 403);
  assert.equal(((await replay1.json()) as { error: string }).error, 'replay-detected');

  const altFormat = signHeartbeatBody({ licenceId: 'L-hb-m4', licence: file, machine: M1, bootId, sentAtUtc: '2026-12-20T11:46:00Z' }, clientKey);
  assert.equal((await heartbeatFn(postJson('/api/licence-heartbeat', altFormat))).status, 403);

  // Fresh timestamp with same bootId succeeds.
  assert.equal((await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: 'L-hb-m4', licence: file, machine: M1, bootId, sentAtUtc: new Date(fixedNow).toISOString() }, clientKey)))).status, 200);

  // Pruning removes expired replay entries.
  const expiredNow = new Date(fixedNow + HEARTBEAT_CLOCK_SKEW_MS + 5_000);
  assert.equal(await claimHeartbeatReplay(store, { licenceId: 'L-hb-m4', machine: M1, bootId, sentAtUtc: expiredNow.toISOString(), now: expiredNow }), true);
  const storedReplays = (await store.get('licence-hb-replays/L-hb-m4', { type: 'json' })) as Array<{ t: string; exp: number }>;
  assert.equal(storedReplays.length, 1);
});

test('M7 & M9: atomic pointer conflict preserves active licence, 503 on TransientError, avoids list(licences/), revoked legacy race never TOFU-pins', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  await store.setJSON(LEGACY_CUTOVER_KEY, { legacyCutoverUtc: '2026-12-15T00:00:00Z', setAt: '2026-12-15T00:00:00Z', source: 'console' });

  // M7: machine-licences/REAL points to another active licence -> preserve it & flag migrated licence.
  await seedLicence(store, key, { id: 'L-other-active', machine: REAL, issued: '2026-12-18T00:00:00Z' });
  const { file: legFile } = await seedLicence(store, key, { id: 'L-m7-leg', machine: LEGACY, issued: '2026-12-10T00:00:00Z', revision: 1 });
  const legKey = makeClientKey();
  const moveRes = (await (await heartbeatFn(postJson(
    '/api/licence-heartbeat',
    signHeartbeatBody({ licenceId: 'L-m7-leg', licence: legFile, machine: REAL, legacyMachine: LEGACY, hasRealMachineId: true }, legKey),
  ))).json()) as SignedHeartbeatLease;
  assert.equal(moveRes.legacyMoved, true);
  assert.equal(await store.get(`machine-licences/${REAL}`, { type: 'text' }), 'L-other-active');
  assert.equal(await store.get(`machine-licences/${LEGACY}`, { type: 'text' }), null);
  const flagged = (await store.get('licences/L-m7-leg', { type: 'json' })) as LicenceRecord;
  assert.ok(flagged.sharedFlaggedAt);
  assert.match(flagged.sharedFlagReason ?? '', /machine-pointer-conflict: active licence L-other-active/);

  // M9a: cached allowedConcurrentBoots skips list('licences/') on heartbeat.
  const cachedLicId = 'L-m9-fast';
  const fastKey = makeClientKey();
  const { file: cachedFile } = await seedLicence(store, key, { id: cachedLicId, machine: M1 });
  await store.setJSON(`licences/${cachedLicId}`, { ...(await store.get(`licences/${cachedLicId}`, { type: 'json' })) as LicenceRecord, allowedConcurrentBoots: 2 });
  let listLicencesCalls = 0;
  const origList = store.list.bind(store);
  const wrappedStore = Object.create(store) as typeof store;
  wrappedStore.list = (async (opts?: { prefix?: string }) => {
    if (opts?.prefix === 'licences/') listLicencesCalls++;
    return origList(opts);
  }) as unknown as Store['list'];
  useStoreForTests(wrappedStore);
  const fastLease = (await (await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: cachedLicId, licence: cachedFile, machine: M1, sentAtUtc: new Date(Date.now() - 1000).toISOString() }, fastKey)))).json()) as SignedHeartbeatLease;
  assert.equal(fastLease.allowedConcurrentBoots, 2);
  assert.equal(listLicencesCalls, 0);

  // M9b: TransientError returns HTTP 503 with retryAfterSeconds (never unhandled 500).
  const busyStore = Object.create(store) as typeof store;
  const origSetJson = store.setJSON.bind(store);
  busyStore.setJSON = (async (k: string, v: unknown, opts?: Parameters<Store['setJSON']>[2]) => {
    if (k.startsWith('licence-boots/')) return { modified: false };
    return origSetJson(k, v, opts);
  }) as unknown as Store['setJSON'];
  useStoreForTests(busyStore);
  const busyRes = await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: cachedLicId, licence: cachedFile, machine: M1, sentAtUtc: new Date(Date.now() + 1000).toISOString() }, fastKey)));
  assert.equal(busyRes.status, 503);
  assert.equal(busyRes.headers.get('retry-after'), '30');
  assert.equal(((await busyRes.json()) as { retryAfterSeconds?: number }).retryAfterSeconds, 30);

  // M9c: legacy licence concurrently revoked before mutate runs returns legacy-rejected and does NOT TOFU-pin.
  const raceRevokeId = 'L-m9-revrace';
  const { file: revFile } = await seedLicence(store, key, { id: raceRevokeId, machine: LEGACY, issued: '2026-12-10T00:00:00Z', revision: 1 });
  let injectedRevoke = false;
  const revRaceStore = Object.create(store) as typeof store;
  const origGetWithMeta = store.getWithMetadata.bind(store);
  revRaceStore.getWithMetadata = (async (k: string, opts?: Parameters<Store['getWithMetadata']>[1]) => {
    if (k === `licences/${raceRevokeId}` && !injectedRevoke) {
      injectedRevoke = true;
      const cur = (await store.get(k, { type: 'json' })) as LicenceRecord;
      await store.setJSON(k, { ...cur, revoked: new Date().toISOString(), revokedReason: 'refunded' });
    }
    return origGetWithMeta(k, opts as never);
  }) as unknown as Store['getWithMetadata'];
  useStoreForTests(revRaceStore);
  const revRaceLease = (await (await heartbeatFn(postJson(
    '/api/licence-heartbeat',
    signHeartbeatBody({ licenceId: raceRevokeId, licence: revFile, machine: REAL, legacyMachine: LEGACY, hasRealMachineId: true }, makeClientKey()),
  ))).json()) as SignedHeartbeatLease;
  assert.equal(revRaceLease.status, 'legacy-rejected');
  assert.equal(revRaceLease.legacyMoved, false);
  const revRaceRec = (await store.get(`licences/${raceRevokeId}`, { type: 'json' })) as LicenceRecord;
  assert.equal(revRaceRec.clientPubKeySpki, undefined);
});

test('L5, L7, L8: strict lowercase 16-hex machine validation, strict base64 checks, and owner-only reset-client-key with audit', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const { base, headers } = await consoleLogin();
  await consoleFn(postJson(`${base}/api/make-key`, {}, headers), { ip: '198.51.100.5' });
  const key = (await store.get('keys/licence', { type: 'json' })) as ReturnType<typeof makeLicenceKey>;

  // L5: console issue rejects uppercase 16-hex BEFORE lowercasing.
  const upperIssue = await consoleFn(postJson(`${base}/api/issue`, { licensee: 'Upper', maxPlayers: 20, machine: 'ABCD1234EF567890' }, headers), { ip: '198.51.100.5' });
  assert.equal(upperIssue.status, 400);

  // L5: checkout validates strict lowercase 16-hex for new-licence and move/second-machine toMachine.
  await saveCatalogue(store, [
    { id: 'plan-l5', kind: 'plan', name: { en: 'P', vi: 'P' }, description: { en: 'P', vi: 'P' }, maxPlayers: 30, seasons: ['s6'], billing: 'month', durationDays: 30, prices: { usd: 900 }, order: 1, active: true },
    { id: 'move', kind: 'addon', addon: 'move', name: { en: 'Move', vi: 'Move' }, description: { en: 'Move', vi: 'Move' }, seasons: [], billing: 'once', durationDays: null, prices: { usd: 500 }, order: 2, active: true },
  ]);
  const shortReq = (await (await requestFn(postJson('/api/request', { machine: 'abcd1234', name: 'Short', players: 30, token: 'tok_' + 's'.repeat(30), version: '1.0.9' }), { ip: '198.51.100.1' })).json()) as { request: string };
  const badNewCheckout = await shopFn(postJson('/api/licence-checkout', { machine: 'abcd1234', request: shortReq.request, token: 'tok_' + 's'.repeat(30), packageId: 'plan-l5', currency: 'usd', provider: 'stripe' }));
  assert.equal(badNewCheckout.status, 400);

  const upperMachineLower = '111122223333aaaa';
  const upperReq = (await (await requestFn(postJson('/api/request', { machine: upperMachineLower, name: 'Valid', players: 30, token: 'tok_' + 'u'.repeat(30), version: '1.0.9' }), { ip: '198.51.100.1' })).json()) as { request: string };
  const badUpperCheckout = await shopFn(postJson('/api/licence-checkout', { machine: '111122223333AAAA', request: upperReq.request, token: 'tok_' + 'u'.repeat(30), packageId: 'plan-l5', currency: 'usd', provider: 'stripe' }));
  assert.equal(badUpperCheckout.status, 400);

  const m1Req = (await (await requestFn(postJson('/api/request', { machine: M1, name: 'MoveSrc', players: 30, token: 'tok_' + 'm'.repeat(30), version: '1.0.9' }), { ip: '198.51.100.1' })).json()) as { request: string };
  const { file: activeFile } = await seedLicence(store, key, { id: 'L-l5-move', machine: M1 });
  assert.ok(activeFile);
  const badMoveCheckout = await shopFn(postJson('/api/licence-checkout', { machine: M1, request: m1Req.request, token: 'tok_' + 'm'.repeat(30), packageId: 'move', currency: 'usd', provider: 'stripe', toMachine: 'abcd1234' }));
  assert.equal(badMoveCheckout.status, 400);
  const badUpperMoveCheckout = await shopFn(postJson('/api/licence-checkout', { machine: M1, request: m1Req.request, token: 'tok_' + 'm'.repeat(30), packageId: 'move', currency: 'usd', provider: 'stripe', toMachine: 'FEDCB09876543210' }));
  assert.equal(badUpperMoveCheckout.status, 400);

  // L7: strict base64 validation rejects whitespace, base64url, unpadded, and non-canonical padding bits.
  // Only a key with + or / differs in base64url.
  let ck = makeClientKey();
  while (!/[+/]/.test(ck.pubKeySpki)) ck = makeClientKey();
  assert.equal(parseEd25519SpkiBase64(` ${ck.pubKeySpki} `), null);
  assert.equal(parseEd25519SpkiBase64(ck.pubKeySpki.replaceAll('=', '')), null);
  assert.equal(parseEd25519SpkiBase64(ck.pubKeySpki.replaceAll('+', '-').replaceAll('/', '_')), null);
  const validMsg = Buffer.from('test-msg');
  const validSig = edSign(null, validMsg, ck.privateKey).toString('base64');
  assert.equal(verifyHeartbeatProof(validMsg, { pubKeySpki: ck.pubKeySpki, signature: ` ${validSig}` }).ok, false);
  const lease = signHeartbeatLease({
    version: 1, licenceId: 'L-l7', machine: M1, bootId: randomUUID(), hubUtc: new Date().toISOString(),
    graceExpiresUtc: new Date(Date.now() + 3600_000).toISOString(), status: 'active', withdrawnExtras: false,
    allowedConcurrentBoots: 1, observedConcurrentBoots: 1, concurrentFlag: false, legacyMoved: false,
    legacyRetired: false, noticeEn: '', noticeVi: '', revision: 1,
  }, key);
  assert.equal(verifyHeartbeatLease({ ...lease, payload: ` ${lease.payload}` }, key.publicPem), false);
  assert.equal(verifyHeartbeatLease({ ...lease, signature: lease.signature.replaceAll('=', '') }, key.publicPem), false);

  // L8: pin a key, verify auth guards on reset-client-key, reset clears licence + shop-ledger + writes audit, new key pins.
  const l8Id = 'L-l8-reset';
  const { file: l8File, record: l8Rec } = await seedLicence(store, key, { id: l8Id, machine: M1 });
  const kOld = makeClientKey();
  const kNew = makeClientKey();
  await store.setJSON(`shop-ledger/${l8Id}`, { id: l8Id, rev: 1, projected: 1, entitlement: { ...l8Rec, clientPubKeySpki: { [M1]: kOld.pubKeySpki } }, holds: {}, effects: {} });
  assert.equal((await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: l8Id, licence: l8File, machine: M1, sentAtUtc: new Date(Date.now() - 2000).toISOString() }, kOld)))).status, 200);
  assert.equal((await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: l8Id, licence: l8File, machine: M1, sentAtUtc: new Date(Date.now() - 1000).toISOString() }, kNew)))).status, 403);

  // Unauth / missing header / untrusted device rejected.
  assert.equal((await consoleFn(postJson(`${base}/api/reset-client-key`, { licence: l8Id, machine: M1 }, { 'X-Console': '1' }), { ip: '198.51.100.5' })).status, 401);
  assert.equal((await consoleFn(postJson(`${base}/api/reset-client-key`, { licence: l8Id, machine: M1 }, { cookie: headers.cookie }), { ip: '198.51.100.5' })).status, 403);
  const sessionOnly = headers.cookie.split('; ').find((c) => c.startsWith('hnmo_session='))!;
  assert.equal((await consoleFn(postJson(`${base}/api/reset-client-key`, { licence: l8Id, machine: M1 }, { 'X-Console': '1', cookie: sessionOnly }), { ip: '198.51.100.5' })).status, 403);

  // State exposes pinnedKeyMachines (never raw public key bytes).
  const stateJson = (await (await consoleFn(new Request(`https://hnmo.au${base}/api/state`, { headers }), { ip: '198.51.100.5' })).json()) as { licences: Array<{ id: string; pinnedKeyMachines: string[]; clientPubKeySpki?: unknown }> };
  const l8State = stateJson.licences.find((x) => x.id === l8Id)!;
  assert.deepEqual(l8State.pinnedKeyMachines, [M1]);
  assert.equal(l8State.clientPubKeySpki, undefined);

  const resetRes = await consoleFn(postJson(`${base}/api/reset-client-key`, { licence: l8Id, machine: M1 }, headers), { ip: '198.51.100.5' });
  assert.equal(resetRes.status, 200);
  assert.equal(((await resetRes.json()) as { removed: boolean }).removed, true);

  const afterResetLic = (await store.get(`licences/${l8Id}`, { type: 'json' })) as LicenceRecord;
  assert.equal(afterResetLic.clientPubKeySpki, undefined);
  const afterResetLedger = (await store.get(`shop-ledger/${l8Id}`, { type: 'json' })) as { entitlement: LicenceRecord };
  assert.equal(afterResetLedger.entitlement.clientPubKeySpki, undefined);
  const audit = (await store.get(CLIENT_KEY_RESET_AUDIT_KEY, { type: 'json' })) as ClientKeyResetAuditEntry[];
  assert.equal(audit[0].licenceId, l8Id);
  assert.equal(audit[0].machine, M1);
  assert.equal(audit[0].removed, true);

  // New beat key can now TOFU-pin cleanly.
  assert.equal((await heartbeatFn(postJson('/api/licence-heartbeat', signHeartbeatBody({ licenceId: l8Id, licence: l8File, machine: M1, sentAtUtc: new Date(Date.now() + 1000).toISOString() }, kNew)))).status, 200);
});
