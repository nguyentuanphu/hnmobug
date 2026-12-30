// Buying folders: the 50-folder limit before any payment, one atomic reservation, one effect per payment, money that cannot
// be turned into folders kept for review, and renewals that keep what was bought. Fake providers over a stubbed fetch;
// parallel work is made to overlap with a barrier on the licence ledger, so the races really happen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { checkLicence } from '../netlify/lib/license.mts';
import { licenceKeys, useStoreForTests } from '../netlify/lib/hub.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { machineMark, readHostMark } from '../netlify/lib/host-mark.mts';
import {
  DEFAULT_CATALOGUE, applyPayosWebhook, applyStripeEvent, cancelTransfer, foldersOf, listOrders, markTransferPaid, parseCatalogue,
  payosSignature, saveCatalogue, type Package, type ShopLicenceRecord, type ShopOrder,
} from '../netlify/lib/shop.mts';
import { memoryStore } from './memory-store.mts';
import shopFn from '../netlify/functions/licence-packages.mts';
import webhookFn from '../netlify/functions/licence-stripe.mts';
import requestFn from '../netlify/functions/report.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);

const MACHINE = '8e5abdd396d53501';
const OTHER = '1f2e3d4c5b6a7980';
const ctx = { ip: '203.0.113.9' };
const STRIPE = { apiKey: 'sk_test_fixture', webhookKey: 'whsec_fixture', live: false };
const PAYOS = { PAYOS_CLIENT_ID: 'fixture-client', PAYOS_API_KEY: 'fixture-api-key', PAYOS_CHECKSUM_KEY: 'fixture-checksum-key-0123456789' };
const BANK = { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN FIXTURE', notePrefix: 'HNMO' };
const post = (path: string, body: unknown) => new Request(`https://hub.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date());

const folderPackage = (n: number): Package => ({
  id: `folders-${n}`, kind: 'addon', addon: 'folders', addFolders: n, name: { en: `+${n} folders`, vi: `+${n} folder` }, description: { en: 'x', vi: 'x' },
  seasons: [], billing: 'once', durationDays: null, prices: { vnd: 500_000, aud: 3_000 }, order: 45 + n, active: true,
});
function catalogue(): Package[] {
  return [...DEFAULT_CATALOGUE.filter(p => p.addon !== 'folders').map(p => p.kind === 'trial' ? p : { ...p, prices: { vnd: 500_000, aud: 3_000 } }),
    ...[1, 2, 3, 49].map(folderPackage)];
}

interface Ctx { store: ReturnType<typeof memoryStore>; calls: { url: string; body: string; headers: Record<string, string> }[]; fail: { stripe: number; payos: number } }
function setup(t: { after(fn: () => void): void }): Ctx {
  const store = memoryStore();
  store.data.set('config/payment-policy', JSON.stringify({
    schemaVersion: 1,
    scope: 'hub',
    stripeEnabled: true,
    enabled: true,
    mode: 'test',
    explicit: true,
    enforceFeatureGates: false,
    webhookReplayWindowSeconds: 300,
    revision: 1,
    updatedAt: '2026-12-29T00:00:00.000Z',
    updatedBy: 'test-setup',
    inFlightWebhookHandling: 'verify-and-record',
  }));
  useStoreForTests(store);
  const saved = { ...process.env };
  Object.assign(process.env, { HNMO_ALLOW_TEST_PAYMENTS: '1', LICENCE_STRIPE_TEST_KEY: STRIPE.apiKey, LICENCE_STRIPE_WEBHOOK_SECRET: STRIPE.webhookKey, ...PAYOS });
  usePurgerForTests(async () => undefined);
  const calls: Ctx['calls'] = [];
  const fail = { stripe: 0, payos: 0 };
  const payosLinks = new Map<number, { amount: number }>();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body instanceof URLSearchParams ? init.body.toString() : String(init?.body ?? '');
    calls.push({ url, body, headers: (init?.headers ?? {}) as Record<string, string> });
    if (url === 'https://api.stripe.com/v1/checkout/sessions') {
      const order = new URLSearchParams(body).get('metadata[hnmo_order]')!;
      if (fail.stripe-- > 0) throw new DOMException('timeout', 'TimeoutError');
      return Response.json({ id: 'cs_test_' + order.replaceAll('-', ''), url: 'https://checkout.stripe.com/c/pay/cs_test_fixture', livemode: false });
    }
    if (url === 'https://api-merchant.payos.vn/v2/payment-requests') {
      const sent = JSON.parse(body) as { orderCode: number; amount: number };
      payosLinks.set(sent.orderCode, { amount: sent.amount });
      if (fail.payos-- > 0) throw new DOMException('timeout', 'TimeoutError');
      return Response.json({ code: '00', data: { checkoutUrl: 'https://pay.payos.vn/web/fixture', orderCode: sent.orderCode, amount: sent.amount } });
    }
    const lookup = /payment-requests\/(\d+)$/.exec(url);
    if (lookup) {
      const known = payosLinks.get(Number(lookup[1]));
      return Response.json(known ? { code: '00', data: { id: 'a'.repeat(32), orderCode: Number(lookup[1]), amount: known.amount, status: 'PENDING' } } : { code: '101' });
    }
    return new Response('no network in tests', { status: 599 });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    usePurgerForTests(null);
    useStoreForTests(null);
  });
  return { store, calls, fail };
}

async function prepare(c: Ctx, bonusFolders = 0, extra: Partial<ShopLicenceRecord> = {}) {
  await saveCatalogue(c.store, catalogue());
  await c.store.setJSON('config/bank', BANK);
  const response = await requestFn(post('/api/request', { machine: MACHINE, name: 'Fixture host', contact: '', players: 50, message: '', token: 'tok'.padEnd(32, 'x') }), ctx);
  const auth = { request: ((await response.json()) as { request: string }).request, token: 'tok'.padEnd(32, 'x') };
  const record: ShopLicenceRecord = {
    id: 'L-host', licensee: 'Host', maxPlayers: 50, expires: null, machine: MACHINE, issued: '2026-11-28T00:00:00Z', requestId: auth.request, revoked: null,
    file: 'seed', seasons: ['s6'], package: 'starter-lifetime', ...(bonusFolders ? { bonusFolders, folders: 1 + bonusFolders } : {}), ...extra,
  };
  await c.store.setJSON('licences/L-host', record);
  await c.store.set(`machine-licences/${MACHINE}`, 'L-host');
  return auth;
}
const checkout = (auth: object, packageId: string, provider = 'bank', currency = 'vnd', machine = MACHINE) =>
  shopFn(post('/api/licence-checkout', { machine, ...auth, packageId, currency, provider }));
const licence = async (c: Ctx) => (await c.store.get('licences/L-host', { type: 'json' })) as ShopLicenceRecord;
const folders = async (c: Ctx) => foldersOf(await licence(c));
const orders = (c: Ctx) => listOrders(c.store);
const keysOf = (c: Ctx, prefix: string) => [...c.store.data.keys()].filter(k => k.startsWith(prefix));
const stripeCalls = (c: Ctx) => c.calls.filter(x => x.url.includes('api.stripe.com') || x.url.includes('payos.vn'));

/** Makes the next `n` reads of the licence ledger wait for each other, so that the workers all read the same state. */
function barrier(c: Ctx, n: number) {
  const original = c.store.getWithMetadata.bind(c.store) as (key: string, options?: unknown) => Promise<unknown>;
  const waiting: (() => void)[] = [];
  let armed = true;
  (c.store as unknown as { getWithMetadata: (key: string, options?: unknown) => Promise<unknown> }).getWithMetadata = async (key, options) => {
    const result = await original(key, options);
    if (armed && key.startsWith('shop-ledger/')) {
      await new Promise<void>(resolve => {
        waiting.push(resolve);
        if (waiting.length >= n) { armed = false; for (const w of waiting) w(); }
      });
    }
    return result;
  };
}

function stripeEvent(order: ShopOrder, id: string, type = 'checkout.session.completed', extra: object = {}) {
  return { id, type, livemode: false, data: { object: {
    id: 'cs_test_' + order.id.replaceAll('-', ''), object: 'checkout.session', metadata: { hnmo_order: order.id }, currency: order.currency, amount_total: order.amount,
    payment_status: 'paid', payment_intent: 'pi_' + order.id.slice(0, 8), subscription: null, ...extra,
  } } };
}
const getOrder = async (c: Ctx, id: string) => (await c.store.get(`shop-orders/${id}`, { type: 'json' })) as ShopOrder;

test('49 + 1 folders issues 50; the licence file carries 50 folders and a newer revision', async t => {
  const c = setup(t);
  const auth = await prepare(c, 48);
  const { order } = await (await checkout(auth, 'folders-1')).json() as { order: string };
  const paid = await markTransferPaid(c.store, order);
  assert.equal(paid.status, 'issued');
  assert.equal(await folders(c), 50);
  const record = await licence(c);
  const read = checkLicence(record.file, today(), await licenceKeys(c.store));
  assert.ok(read.valid && read.folders === 50);
  assert.equal(record.id, 'L-host', 'the same licence, not a new one');
  assert.equal(record.revision, 1);
  // The server's poll names its order, the licence and the revision to install.
  const polled = await (await requestFn(post('/api/licence', { machine: MACHINE, ...auth }), ctx)).json() as { status: string; licenceRevision: number; order: { id: string; status: string; licence: string; revision: number } };
  assert.deepEqual(polled.order, { id: order, status: 'issued', licence: 'L-host', revision: 1 });
  assert.equal(polled.licenceRevision, 1);
});

test('a package that does not fit answers 409 folder-capacity before any order, reference, provider call or QR code', async t => {
  const c = setup(t);
  const auth = await prepare(c, 0);
  // +50 from the default licence: the catalogue still reads it (an old package), but it can never be bought; saving one is refused.
  await c.store.setJSON('config/licence-packages', [...catalogue(), folderPackage(50)]);
  assert.equal(parseCatalogue([folderPackage(50)], true), null);
  assert.ok(parseCatalogue([folderPackage(49)], true));
  const cases: [number, string][] = [[0, 'folders-50'], [48, 'folders-2'], [49, 'folders-1']];
  for (const [bonus, packageId] of cases) {
    await c.store.setJSON('licences/L-host', { ...(await licence(c)), bonusFolders: bonus || undefined, folders: bonus ? 1 + bonus : undefined });
    for (const key of keysOf(c, 'limits/')) await c.store.delete(key);
    for (const provider of ['stripe', 'payos', 'bank']) {
      const answer = await checkout(auth, packageId, provider, provider === 'stripe' ? 'aud' : 'vnd');
      const body = await answer.json() as { error: string; remaining: number; max: number; bank?: unknown; url?: unknown };
      assert.equal(answer.status, 409, `${packageId} at ${1 + bonus} by ${provider}`);
      assert.equal(body.error, 'folder-capacity');
      assert.equal(body.max, 50);
      assert.equal(body.bank, undefined);
      assert.equal(body.url, undefined);
    }
  }
  for (const prefix of ['shop-orders/', 'shop-refs/', 'shop-intents/', 'shop-ledger/']) assert.deepEqual(keysOf(c, prefix), [], prefix);
  assert.deepEqual(stripeCalls(c), [], 'no provider was called');
  // A fitting package still works, and PayOS is not offered for add-ons at all.
  await c.store.setJSON('licences/L-host', { ...(await licence(c)), bonusFolders: undefined, folders: undefined });
  assert.equal((await checkout(auth, 'folders-1', 'payos')).status, 400);
  assert.equal((await checkout(auth, 'folders-1', 'bank')).status, 200);
});

test('two checkouts at once at 49 folders: only one +1 gets a place; at 47 two +1 both fit and 49 is reached together', async t => {
  const c = setup(t);
  const auth = await prepare(c, 48);
  barrier(c, 2);
  const [a, b] = await Promise.all([checkout(auth, 'folders-1', 'bank'), checkout(auth, 'folders-1', 'stripe', 'aud')]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal((await orders(c)).length, 1, 'the loser left nothing behind');
  assert.equal(stripeCalls(c).length, b.status === 200 ? 1 : 0, 'and made no provider call');

  const c2 = setup(t);
  const auth2 = await prepare(c2, 46);
  const bank = await checkout(auth2, 'folders-1', 'bank');
  const card = await checkout(auth2, 'folders-1', 'stripe', 'aud');
  assert.equal(bank.status, 200);
  assert.equal(card.status, 200);
  const ids = (await orders(c2)).map(o => o.id);
  assert.equal(ids.length, 2);
  barrier(c2, 2);
  const stripeOrder = (await orders(c2)).find(o => o.provider === 'stripe')!;
  const bankOrder = (await orders(c2)).find(o => o.provider === 'bank')!;
  await Promise.all([markTransferPaid(c2.store, bankOrder.id), applyStripeEvent(c2.store, stripeEvent(stripeOrder, 'evt_two'), STRIPE)]);
  assert.equal(await folders(c2), 49);
  assert.deepEqual((await orders(c2)).map(o => o.status), ['issued', 'issued']);
  assert.equal((await licence(c2)).revision, 2);
});

test('the same intent again gets the same order, hold and link; a provider timeout keeps the hold and finds the page by the old reference', async t => {
  const c = setup(t);
  const auth = await prepare(c, 10);
  c.fail.stripe = 1;
  const first = await checkout(auth, 'folders-1', 'stripe', 'aud');
  assert.equal(first.status, 502, 'the provider did not answer');
  const [held] = await orders(c);
  assert.equal(held.status, 'pending', 'the order and its place stay');
  const second = await checkout(auth, 'folders-1', 'stripe', 'aud');
  assert.equal(second.status, 200);
  const third = await checkout(auth, 'folders-1', 'stripe', 'aud');
  assert.deepEqual(await third.json(), await second.json());
  assert.equal((await orders(c)).length, 1);
  const keys = c.calls.filter(x => x.url.includes('api.stripe.com')).map(x => x.headers['Idempotency-Key']);
  assert.deepEqual(keys, [held.id, held.id], 'the retry used the old key, so Stripe answers with the same page; the third call needed no provider');
  const ledger = JSON.parse(c.store.data.get('shop-ledger/L-host')!) as { holds: Record<string, unknown> };
  assert.deepEqual(Object.keys(ledger.holds), [held.id]);

  // PayOS (plans): the code is saved before the call; after a timeout the payment request is looked up by it.
  c.fail.payos = 1;
  const slow = await checkout(auth, 'pro-lifetime', 'payos');
  assert.equal(slow.status, 502);
  const [pending] = (await orders(c)).filter(o => o.provider === 'payos');
  assert.ok(pending.orderCode);
  assert.equal(await c.store.get(`shop-refs/payos/${pending.orderCode}`), pending.id);
  const again = await checkout(auth, 'pro-lifetime', 'payos');
  assert.equal(again.status, 200);
  assert.match(((await again.json()) as { url: string }).url, /^https:\/\/pay\.payos\.vn\/web\//);
  assert.equal(c.calls.filter(x => x.url === 'https://api-merchant.payos.vn/v2/payment-requests').length, 1, 'the second try looked the request up instead of making another');
});

test('Stripe: completed and async replay, many event ids, one invoice twice: one effect each', async t => {
  const c = setup(t);
  const auth = await prepare(c, 3, { expires: new Date(Date.now() + 100 * 86_400_000).toISOString().slice(0, 10) });
  const { order: id } = await (await checkout(auth, 'folders-2', 'stripe', 'aud')).json() as { order: string };
  const order = await getOrder(c, id);
  const before = (await readHostMark(c.store)).machines;
  assert.equal(await applyStripeEvent(c.store, stripeEvent(order, 'evt_a'), STRIPE), 'applied');
  const bought = (await readHostMark(c.store)).machines;
  assert.ok((bought[machineMark(order.machine)] ?? 0) > (before[machineMark(order.machine)] ?? 0), 'the payment itself tells the server that its package changed');
  assert.equal(await applyStripeEvent(c.store, stripeEvent(order, 'evt_a'), STRIPE), 'applied');
  assert.deepEqual((await readHostMark(c.store)).machines, bought, 'the same payment again tells nothing');
  assert.equal(await applyStripeEvent(c.store, stripeEvent(order, 'evt_b', 'checkout.session.async_payment_succeeded'), STRIPE), 'applied');
  assert.equal(await folders(c), 6, '4 + 2, once');
  assert.equal((await licence(c)).revision, 1);
  assert.equal((await getOrder(c, id)).receipts?.length, 1);

  // A subscription plan, and its renewal invoice delivered under two event ids.
  const plan = await (await checkout(auth, 'standard-year', 'stripe', 'aud')).json() as { order: string };
  const planOrder = await getOrder(c, plan.order);
  await applyStripeEvent(c.store, stripeEvent(planOrder, 'evt_plan', 'checkout.session.completed', { subscription: 'sub_x', payment_intent: null }), STRIPE);
  const afterPlan = await licence(c);
  assert.equal(foldersOf(afterPlan), 6, 'buying a plan on the same licence keeps the bought folders');
  assert.equal(afterPlan.id, 'L-host');
  const invoice = (event: string) => ({ id: event, type: 'invoice.paid', livemode: false, data: { object: { id: 'in_same', object: 'invoice', subscription: 'sub_x', billing_reason: 'subscription_cycle', currency: 'aud', amount_paid: 3000, payment_intent: 'pi_inv' } } });
  assert.equal(await applyStripeEvent(c.store, invoice('evt_i1'), STRIPE), 'applied');
  const once = (await licence(c)).expires;
  assert.equal(await applyStripeEvent(c.store, invoice('evt_i2'), STRIPE), 'applied');
  assert.equal((await licence(c)).expires, once, 'one invoice renews once');
  assert.equal(foldersOf(await licence(c)), 6);
  assert.notEqual(await applyStripeEvent(c.store, { ...invoice('evt_i3'), data: { object: { ...invoice('x').data.object, id: 'in_next' } } }, STRIPE), 'ignored');
  assert.notEqual((await licence(c)).expires, once, 'the next invoice renews again');
  assert.equal(foldersOf(await licence(c)), 6);
});

test('Stripe: a wrong amount, currency, session or order changes nothing; a bad signature is refused', async t => {
  const c = setup(t);
  const auth = await prepare(c, 3);
  const { order: id } = await (await checkout(auth, 'folders-1', 'stripe', 'aud')).json() as { order: string };
  const order = await getOrder(c, id);
  const before = JSON.stringify([...c.store.data.entries()].filter(([k]) => !k.startsWith('shop-intents/')));
  for (const wrong of [{ amount_total: 1 }, { currency: 'usd' }, { id: 'cs_test_other' }, { payment_status: 'unpaid' }, { metadata: { hnmo_order: '00000000-0000-4000-8000-000000000000' } }]) {
    assert.equal(await applyStripeEvent(c.store, stripeEvent(order, 'evt_w', 'checkout.session.completed', wrong), STRIPE), 'ignored');
  }
  assert.equal(await applyStripeEvent(c.store, { ...stripeEvent(order, 'evt_w'), livemode: true }, STRIPE), 'ignored');
  assert.equal(JSON.stringify([...c.store.data.entries()].filter(([k]) => !k.startsWith('shop-intents/'))), before, 'not a byte changed');
  const body = JSON.stringify(stripeEvent(order, 'evt_bad'));
  const bad = await webhookFn(new Request('https://hub.example/api/licence-stripe', { method: 'POST', headers: { 'stripe-signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}` }, body }));
  assert.equal(bad.status, 400);
  const stamp = Math.floor(Date.now() / 1000);
  const good = await webhookFn(new Request('https://hub.example/api/licence-stripe', { method: 'POST', headers: { 'stripe-signature': `t=${stamp},v1=${createHmac('sha256', STRIPE.webhookKey).update(`${stamp}.${body}`).digest('hex')}` }, body }));
  assert.equal(good.status, 200);
  assert.equal(await folders(c), 5);
});

test('PayOS: a signed replay, an early callback, a wrong signature, amount or code: one effect or none', async t => {
  const c = setup(t);
  const auth = await prepare(c, 0);
  // The callback comes while the checkout call is still waiting for PayOS's answer.
  let early: Promise<unknown> | null = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === 'https://api-merchant.payos.vn/v2/payment-requests' && init?.method === 'POST') {
      const sent = JSON.parse(String(init.body)) as { orderCode: number; amount: number };
      const data = { orderCode: sent.orderCode, amount: sent.amount, reference: 'FT-1', currency: 'VND', code: '00', desc: 'ok' };
      early = applyPayosWebhook(c.store, { code: '00', success: true, data, signature: payosSignature(data, PAYOS.PAYOS_CHECKSUM_KEY) }, { clientId: 'x', apiKey: 'y', checksumKey: PAYOS.PAYOS_CHECKSUM_KEY });
      assert.equal(await early, 'applied');
    }
    return realFetch(input, init);
  }) as typeof fetch;
  const answer = await checkout(auth, 'pro-lifetime', 'payos');
  assert.equal(answer.status, 200);
  const [order] = await orders(c);
  assert.equal(order.status, 'issued', 'the payment that came first was not lost');
  assert.equal((await licence(c)).maxPlayers, 1000);
  const revision = (await licence(c)).revision;

  const settings = { clientId: 'x', apiKey: 'y', checksumKey: PAYOS.PAYOS_CHECKSUM_KEY };
  const data = { orderCode: order.orderCode, amount: order.amount, reference: 'FT-1', currency: 'VND', code: '00', desc: 'ok' };
  const hook = (d: Record<string, unknown>, sig = payosSignature(d, settings.checksumKey)) => applyPayosWebhook(c.store, { code: '00', success: true, data: d, signature: sig }, settings);
  assert.equal(await hook(data), 'applied');
  assert.equal(await hook({ ...data, reference: 'FT-2' }), 'applied', 'a replay under another reference');
  assert.equal((await licence(c)).revision, revision, 'no second effect');
  assert.equal(await hook(data, 'f'.repeat(64)), 'invalid');
  assert.equal(await hook({ ...data, amount: 1 }), 'ignored');
  assert.equal(await hook({ ...data, orderCode: 123 }), 'ignored');
  assert.equal(await hook({ ...data, currency: 'USD' }), 'ignored');
  assert.equal(await hook({ ...data, code: '01' }), 'ignored');
  assert.equal((await getOrder(c, order.id)).receipts?.length, 1);
});

test('a bank double click (at once, or twice) gives one effect; a statement that does not match changes nothing', async t => {
  const c = setup(t);
  const auth = await prepare(c, 5);
  const { order: id } = await (await checkout(auth, 'folders-3', 'bank')).json() as { order: string };
  const order = await getOrder(c, id);
  await assert.rejects(markTransferPaid(c.store, id, new Date(), { amount: 1 }), /statement mismatch/);
  await assert.rejects(markTransferPaid(c.store, id, new Date(), { note: 'HNMOWRONG1' }), /statement mismatch/);
  assert.equal((await getOrder(c, id)).status, 'awaiting-transfer');
  barrier(c, 2);
  const results = await Promise.allSettled([markTransferPaid(c.store, id, new Date(), { amount: order.amount, note: order.transferCode }), markTransferPaid(c.store, id)]);
  assert.ok(results.some(r => r.status === 'fulfilled'));
  assert.equal(await folders(c), 9, '6 + 3, once');
  assert.equal((await licence(c)).revision, 1);
  await assert.rejects(markTransferPaid(c.store, id), /not waiting/);
  assert.equal(await folders(c), 9);
});

test('a write that fails after the entitlement grew and before the order is updated: another worker finishes it, without a second issue', async t => {
  const c = setup(t);
  const auth = await prepare(c, 5);
  const { order: id } = await (await checkout(auth, 'folders-1', 'bank')).json() as { order: string };
  const setJSON = c.store.setJSON.bind(c.store) as (key: string, value: unknown, options?: object) => Promise<unknown>;
  let broken = true;
  (c.store as unknown as { setJSON: typeof setJSON }).setJSON = async (key, value, options) => {
    if (broken && key === `shop-orders/${id}` && (value as ShopOrder).status === 'issued') { broken = false; throw new Error('storage down'); }
    return setJSON(key, value, options);
  };
  await assert.rejects(markTransferPaid(c.store, id), /storage down/);
  assert.equal(await folders(c), 7, 'the licence already has it');
  assert.equal((await getOrder(c, id)).status, 'paid', 'the order knows the money came');
  // The provider's repeat (or the owner's click) finds the marker and only finishes the order.
  const finished = await markTransferPaid(c.store, id);
  assert.equal(finished.status, 'issued');
  assert.equal(await folders(c), 7);
  assert.equal((await licence(c)).revision, 1);

  // A storage failure before the receipt is written is not acknowledged: the webhook answers retry.
  const { order: sid } = await (await checkout(auth, 'folders-1', 'stripe', 'aud')).json() as { order: string };
  const stripeOrder = await getOrder(c, sid);
  let down = true;
  (c.store as unknown as { setJSON: typeof setJSON }).setJSON = async (key, value, options) => {
    if (down && key === `shop-orders/${sid}`) throw new Error('storage down');
    return setJSON(key, value, options);
  };
  assert.equal(await applyStripeEvent(c.store, stripeEvent(stripeOrder, 'evt_s'), STRIPE), 'retry');
  assert.equal((await getOrder(c, sid)).receipts, undefined);
  down = false;
  assert.equal(await applyStripeEvent(c.store, stripeEvent(stripeOrder, 'evt_s'), STRIPE), 'applied');
  assert.equal(await folders(c), 8);
});

test('money that cannot be turned into folders is kept with its receipt for a person; nothing is issued or moved', async t => {
  const reviewOf = async (prepareLicence: (c: Ctx, id: string, order: ShopOrder) => Promise<void>, reason: string) => {
    const c = setup(t);
    const auth = await prepare(c, 5);
    const { order: id } = await (await checkout(auth, 'folders-1', 'bank')).json() as { order: string };
    await prepareLicence(c, id, await getOrder(c, id));
    const before = await licence(c);
    const result = await markTransferPaid(c.store, id);
    assert.equal(result.status, 'paid-needs-review', reason);
    assert.equal(result.reviews?.at(-1)?.reason, reason);
    assert.equal(result.issuedAt, undefined, 'no issuedAt');
    assert.equal(result.licenceId, undefined);
    assert.ok(result.paidAt);
    assert.equal(result.receipts?.length, 1, 'the receipt is kept');
    assert.equal(result.targetLicence, 'L-host');
    assert.equal(result.package.addFolders, 1, 'and what was asked for');
    assert.equal((await licence(c)).file, before.file, 'the licence is not touched');
    assert.equal((await licence(c)).bonusFolders, before.bonusFolders);
    assert.equal(await c.store.get(`shop-refs/transfer/${result.transferCode}`), id, 'the reference is kept');
    const polled = await (await requestFn(post('/api/licence', { machine: MACHINE, ...auth }), ctx)).json() as { order: { status: string } };
    assert.equal(polled.order.status, 'needs-review', 'the buyer sees a neutral status');
    await assert.rejects(markTransferPaid(c.store, id), /needs review/, 'a second click does not decide for the owner');
  };
  const patch = async (c: Ctx, fields: object) => c.store.setJSON('licences/L-host', { ...(await licence(c)), ...fields });
  await reviewOf(async c => { await patch(c, { expires: '2020-01-01' }); }, 'licence-expired');
  await reviewOf(async c => { await patch(c, { revoked: new Date().toISOString() }); }, 'licence-revoked');
  await reviewOf(async c => { await patch(c, { machine: OTHER }); }, 'machine-moved');
  await reviewOf(async c => { await c.store.set(`machine-licences/${MACHINE}`, 'L-other'); }, 'licence-changed');
  await reviewOf(async c => { await patch(c, { bonusFolders: 49, folders: 50 }); }, 'no-capacity');
  await reviewOf(async (c, id) => { await cancelTransfer(c.store, id); }, 'late-after-cancelled');
  await reviewOf(async (c, id, order) => { await c.store.setJSON(`shop-orders/${id}`, { ...order, at: new Date(Date.now() - 2 * 86_400_000).toISOString() }); }, 'late-after-expired');
});

test('card money after the 30-minute place was given up goes to review; a refund before the payment keeps it from issuing', async t => {
  const c = setup(t);
  const auth = await prepare(c, 5);
  const { order: id } = await (await checkout(auth, 'folders-1', 'stripe', 'aud')).json() as { order: string };
  const order = await getOrder(c, id);
  const late = new Date(Date.parse(order.at) + 31 * 60_000);
  assert.equal(await applyStripeEvent(c.store, stripeEvent(order, 'evt_late'), STRIPE, late), 'applied');
  const kept = await getOrder(c, id);
  assert.equal(kept.status, 'paid-needs-review');
  assert.equal(kept.reviews?.at(-1)?.reason, 'hold-lost');
  assert.equal(await folders(c), 6);

  // Someone else can buy the place meanwhile: the hold is gone after its time.
  const second = await (await checkout(auth, 'folders-1', 'bank')).json() as { order: string };
  assert.ok(second.order);

  const { order: rid } = await (await checkout(auth, 'folders-2', 'stripe', 'aud')).json() as { order: string };
  const refunded = await getOrder(c, rid);
  assert.equal(await applyStripeEvent(c.store, { id: 'evt_ref', type: 'charge.refunded', livemode: false, data: { object: { id: 'ch', payment_intent: 'pi_early' } } }, STRIPE), 'ignored');
  assert.equal(await applyStripeEvent(c.store, stripeEvent(refunded, 'evt_after', 'checkout.session.completed', { payment_intent: 'pi_early' }), STRIPE), 'applied');
  const after = await getOrder(c, rid);
  assert.equal(after.status, 'paid-needs-review');
  assert.equal(after.reviews?.at(-1)?.reason, 'refunded-before-paid');
  assert.equal(await folders(c), 6);
});

test('a plan renewed or upgraded at the same time as a folders add-on keeps every purchased folder', async t => {
  const c = setup(t);
  const auth = await prepare(c, 4, { expires: '2099-01-01', package: 'starter-year' });
  const renew = await (await checkout(auth, 'starter-year', 'bank')).json() as { order: string };
  const more = await (await checkout(auth, 'folders-2', 'bank')).json() as { order: string };
  const upgrade = await (await checkout(auth, 'upgrade-to-pro', 'bank')).json() as { order: string };
  barrier(c, 3);
  await Promise.all([markTransferPaid(c.store, renew.order), markTransferPaid(c.store, more.order), markTransferPaid(c.store, upgrade.order)]);
  const record = await licence(c);
  assert.equal(foldersOf(record), 7, '5 + 2, whatever the order they landed in');
  assert.equal(record.id, 'L-host');
  assert.equal(record.revision, 3);
  assert.ok(record.maxPlayers >= 1000);
  assert.ok((await listOrders(c.store)).every(o => o.status === 'issued'));
  const read = checkLicence(record.file, today(), await licenceKeys(c.store));
  assert.ok(read.valid && read.folders === 7);
});

test('a move keeps the bought folders on the licence of the new computer, withdraws the old one, and repeating it changes nothing', async t => {
  const c = setup(t);
  const auth = await prepare(c, 4);
  const move = await (await shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId: 'move', currency: 'vnd', provider: 'bank', toMachine: OTHER }))).json() as { order: string };
  const done = await markTransferPaid(c.store, move.order);
  assert.equal(done.status, 'issued');
  assert.ok((await licence(c)).revoked);
  const moved = (await c.store.get(`licences/${done.licenceId}`, { type: 'json' })) as ShopLicenceRecord;
  assert.equal(foldersOf(moved), 5);
  assert.equal(moved.machine, OTHER);
  assert.equal(await c.store.get(`machine-licences/${MACHINE}`), null);
  // Repeating the order changes nothing.
  assert.equal((await markTransferPaid(c.store, move.order).catch(() => null)), null);
  assert.equal(keysOf(c, 'licences/').length, 2);
});

test('a checkout for the same licence is refused when held places would pass 50, even before anything is paid', async t => {
  const c = setup(t);
  const auth = await prepare(c, 45);
  const big = await checkout(auth, 'folders-3', 'bank');
  assert.equal(big.status, 200);
  const next = await checkout(auth, 'folders-3', 'stripe', 'aud');
  assert.equal(next.status, 409);
  assert.equal(((await next.json()) as { remaining: number }).remaining, 1);
  // Cancelling gives the place back.
  const [mine] = await orders(c);
  await cancelTransfer(c.store, mine.id);
  assert.equal((await checkout(auth, 'folders-3', 'stripe', 'aud')).status, 200);
});
