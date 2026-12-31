// The licence shop, without Netlify and without any payment provider: the catalogue, checkout for a server's own request
// (Stripe, PayOS and a bank transfer), the signed webhooks issuing, renewing and withdrawing a licence, the trial, add-ons,
// the automatic error key and the CDN caching of public answers. Fake providers answer over a stubbed fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { checkLicence } from '../netlify/lib/license.mts';
import { licenceKeys, useStoreForTests } from '../netlify/lib/hub.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { issueAccountClaimToken, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import {
  DEFAULT_CATALOGUE, authenticPayos, forSale, listOrders, stripeSettings, markTransferPaid, parseCatalogue, payosSignature, readCatalogue,
  payosFor, paymentStatus, providers, savePayos, saveCatalogue, TRANSFER_DAYS, type Package, type ShopOrder,
  licenceForLinkedHost,
} from '../netlify/lib/shop.mts';
import { memoryStore } from './memory-store.mts';
import shopFn from '../netlify/functions/licence-packages.mts';
import webhookFn from '../netlify/functions/licence-stripe.mts';
import requestFn from '../netlify/functions/report.mts';
import setupFn from '../netlify/functions/setup.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import latestFn from '../netlify/functions/latest.mts';
import consoleFn from '../netlify/functions/console.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.ACCOUNT_SESSION_SECRET ??= 'a'.repeat(40);
process.env.ACCOUNT_PII_SECRET ??= 'p'.repeat(40);
process.env.ACCOUNT_HASH_SALT ??= 'h'.repeat(32);
process.env.REQUIRE_TRIAL_ACCOUNT ??= '1';

const MACHINE = '8e5abdd396d53501';
const OTHER = '1f2e3d4c5b6a7980';
const ctx = { ip: '203.0.113.9' };
const STRIPE_KEY = 'sk_test_' + 'fixture';
const STRIPE_HOOK = 'whsec_' + 'fixture';
const PAYOS = { PAYOS_CLIENT_ID: 'fixture-client', PAYOS_API_KEY: 'fixture-api-key', PAYOS_CHECKSUM_KEY: 'fixture-checksum-key-0123456789' };
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://hub.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date());
const plus = (days: number) => new Date(Date.parse(today() + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

function priced(): Package[] {
  return DEFAULT_CATALOGUE.map(p => p.kind === 'trial' ? p : { ...p, prices: { vnd: 500_000, aud: 3_000 } });
}

/** A fresh store, the env for the providers, a stubbed fetch, and the purges recorded. */
function setup(t: { after(fn: () => void): void }, env: Record<string, string> = {}) {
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
  Object.assign(process.env, { HNMO_ALLOW_TEST_PAYMENTS: '1', LICENCE_STRIPE_TEST_KEY: STRIPE_KEY, LICENCE_STRIPE_WEBHOOK_SECRET: STRIPE_HOOK, ...PAYOS, ...env });
  const purged: string[][] = [];
  usePurgerForTests(async tags => { purged.push(tags); });
  const calls: { url: string; body: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body instanceof URLSearchParams ? init.body.toString() : String(init?.body ?? '');
    calls.push({ url, body });
    if (url === 'https://api.stripe.com/v1/checkout/sessions') {
      const order = new URLSearchParams(body).get('metadata[hnmo_order]');
      return Response.json({ id: 'cs_test_' + order!.replaceAll('-', ''), url: 'https://checkout.stripe.com/c/pay/cs_test_fixture', livemode: false });
    }
    if (url === 'https://api-merchant.payos.vn/v2/payment-requests') {
      const sent = JSON.parse(body) as { orderCode: number; amount: number };
      return Response.json({ code: '00', desc: 'success', data: { checkoutUrl: 'https://pay.payos.vn/web/fixture', orderCode: sent.orderCode, amount: sent.amount } });
    }
    if (url.startsWith('https://api.stripe.com/v1/subscriptions/') && init?.method === 'DELETE') return Response.json({ status: 'canceled' });
    return new Response('no network in tests', { status: 599 });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    usePurgerForTests(null);
    useStoreForTests(null);
  });
  return { store, purged, calls };
}

async function ask(machine = MACHINE, token = 'tok'.padEnd(32, 'x')): Promise<{ request: string; token: string }> {
  const response = await requestFn(post('/api/request', { machine, name: 'Fixture host', contact: '', players: 50, message: '', token }), ctx);
  assert.equal(response.status, 200);
  return { request: ((await response.json()) as { request: string }).request, token };
}

const poll = async (machine: string, auth: { request: string; token: string }, extra: object = {}) =>
  (await requestFn(post('/api/licence', { machine, ...auth, ...extra }), ctx)).json() as Promise<{ status: string; licence: string | null; retryAfterSeconds?: number; autoErrorKey?: string }>;

function stripeHook(event: object) {
  const body = JSON.stringify(event);
  const stamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', STRIPE_HOOK).update(`${stamp}.${body}`).digest('hex');
  return webhookFn(new Request('https://hub.example/api/licence-stripe', { method: 'POST', headers: { 'stripe-signature': `t=${stamp},v1=${signature}` }, body }));
}

async function onlyOrder(store: ReturnType<typeof memoryStore>): Promise<ShopOrder> {
  const orders = await listOrders(store);
  assert.equal(orders.length >= 1, true);
  return orders[0];
}

test('the catalogue starts with every package and no price; only priced ones (and the trial) are for sale', async () => {
  const store = memoryStore();
  const catalogue = await readCatalogue(store);
  assert.equal(catalogue, DEFAULT_CATALOGUE);
  assert.ok(catalogue.every(p => Object.keys(p.prices).length === 0));
  assert.deepEqual(forSale(catalogue).map(p => p.id), ['trial-14']);
  assert.equal(parseCatalogue(DEFAULT_CATALOGUE)?.length, DEFAULT_CATALOGUE.length);
  // The first catalogue (name, description, currency, unitAmount) is still read, as a lifetime plan.
  const old = parseCatalogue([{ id: 'old', name: 'Old', description: 'Old one', currency: 'vnd', unitAmount: 150000 }]);
  assert.deepEqual(old?.[0].prices, { vnd: 150000 });
  assert.equal(old?.[0].billing, 'lifetime');
  // Wrong packages are refused: a monthly plan without days, an upgrade to no plan, a strange currency, two trials.
  const monthly = DEFAULT_CATALOGUE.find(p => p.id === 'starter-month')!;
  assert.equal(parseCatalogue([{ ...monthly, durationDays: null }]), null);
  assert.equal(parseCatalogue([DEFAULT_CATALOGUE.find(p => p.addon === 'upgrade')!]), null);
  assert.equal(parseCatalogue([{ ...monthly, prices: { eur: 5 } }]), null);
  assert.equal(parseCatalogue([DEFAULT_CATALOGUE[0], { ...DEFAULT_CATALOGUE[0], id: 'trial-2' }]), null);
  assert.equal(await saveCatalogue(store, priced()), true);
  assert.equal(forSale(await readCatalogue(store)).length, DEFAULT_CATALOGUE.length);
});

test('GET /api/licence-packages is the same for everyone and stays on the CDN; saving the packages purges it', async t => {
  const { store, purged } = setup(t, { UPDATES_URL: 'https://files.example.test' });
  await saveCatalogue(store, priced());
  const response = await shopFn(new Request('https://hub.example/api/licence-packages'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Netlify-CDN-Cache-Control') ?? '', /public, durable, max-age=86400, stale-while-revalidate=604800/);
  assert.equal(response.headers.get('Netlify-Cache-Tag'), 'licence-packages');
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
  const body = await response.json() as { packages: Package[]; providers: Record<string, boolean> };
  assert.deepEqual(body.providers, { stripe: true, payos: true, bank: false });
  assert.equal(body.packages[0].id, 'trial-14');
  assert.doesNotMatch(JSON.stringify(body), new RegExp(MACHINE));
  assert.equal((await shopFn(post('/api/licence-packages', { packageId: 'starter-year' }))).status, 410);

  await store.setJSON('devices/fixture', { id: 'fixture' });
  const cookie = 'hnmo_session=' + signSession({ d: 'fixture', exp: Date.now() + 60_000 });
  const consolePost = (action: string, body: unknown) => consoleFn(post(`/c/${process.env.CONSOLE_SLUG}/api/${action}`, body, { Cookie: cookie, 'X-Console': '1' }), ctx);
  assert.equal((await consolePost('licence-commerce', { packages: priced() })).status, 200);
  assert.equal((await consolePost('shop-bank', { bank: { bin: '970436', account: '0123456789', accountName: 'Nguyen Van Fixture' } })).status, 200);
  assert.equal((await consolePost('shop-bank', { bank: { bin: '97043', account: '1', accountName: '' } })).status, 400);
  const prevUpdates = process.env.UPDATES_URL;
  delete process.env.UPDATES_URL;
  assert.equal((await consolePost('latest', { tag: '1.0.1', url: '', notes: '' })).status, 200);
  if (prevUpdates !== undefined) process.env.UPDATES_URL = prevUpdates;
  assert.deepEqual(purged, [['licence-packages'], ['licence-packages'], ['latest']]);

  const latest = await latestFn(new Request('https://hub.example/api/latest'));
  assert.equal(latest.headers.get('Netlify-Cache-Tag'), 'latest');
  const download = await latestFn(new Request('https://hub.example/download?os=macos'));
  // Downloads are never cached at the edge (14 Dec 2026): the redirect depends on ?os and on the release's files.
  assert.equal(download.headers.get('Cache-Control'), 'no-store');
  assert.equal(download.headers.get('Netlify-CDN-Cache-Control'), null);
});

test('checkout is only for the server that made the request; a paid Stripe checkout signs the licence by itself', async t => {
  const { store, calls } = setup(t);
  await saveCatalogue(store, priced());
  const auth = await ask();
  const checkout = (body: object) => shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId: 'standard-year', currency: 'aud', provider: 'stripe', ...body }));
  assert.equal((await checkout({ token: 'wrong'.padEnd(32, 'x') })).status, 404);
  assert.equal((await checkout({ machine: OTHER })).status, 404);
  assert.equal((await checkout({ packageId: 'nothing' })).status, 404);
  assert.equal((await checkout({ currency: 'usd' })).status, 400, 'no USD price');
  assert.equal((await checkout({ provider: 'payos' })).status, 400, 'PayOS is VND only');
  assert.equal((await checkout({ packageId: 'players-100' })).status, 409, 'an add-on needs a licence first');

  const answer = await checkout({});
  assert.equal(answer.status, 200);
  const { url, order } = await answer.json() as { url: string; order: string };
  assert.equal(url, 'https://checkout.stripe.com/c/pay/cs_test_fixture');
  const sent = new URLSearchParams(calls.at(-1)!.body);
  assert.equal(sent.get('mode'), 'subscription');
  assert.equal(sent.get('line_items[0][price_data][recurring][interval]'), 'year');
  assert.equal(sent.get('line_items[0][price_data][unit_amount]'), '3000');
  assert.equal((await poll(MACHINE, auth)).retryAfterSeconds, 30, 'while paying: ask again soon');

  const session = { id: 'cs_test_' + order.replaceAll('-', ''), object: 'checkout.session', metadata: { hnmo_order: order }, currency: 'aud', amount_total: 3000, payment_status: 'paid', payment_intent: null, subscription: 'sub_fixture' };
  const paid = { id: 'evt_paid', type: 'checkout.session.completed', livemode: false, data: { object: session } };
  assert.equal((await stripeHook({ ...paid, data: { object: { ...session, amount_total: 1 } } })).status, 200);
  assert.equal((await poll(MACHINE, auth)).status, 'open', 'a wrong amount issues nothing');
  assert.equal((await stripeHook({ ...paid, livemode: true })).status, 200);
  assert.equal((await poll(MACHINE, auth)).status, 'open', 'a live event on test keys issues nothing');
  const bad = await webhookFn(new Request('https://hub.example/api/licence-stripe', { method: 'POST', headers: { 'stripe-signature': 't=1,v1=' + '0'.repeat(64) }, body: JSON.stringify(paid) }));
  assert.equal(bad.status, 400);

  assert.equal((await stripeHook(paid)).status, 200);
  assert.equal((await stripeHook(paid)).status, 200, 'the same event twice is fine');
  const issued = await poll(MACHINE, auth);
  assert.equal(issued.status, 'issued');
  assert.equal(issued.retryAfterSeconds, undefined);
  const licence = checkLicence(issued.licence, today(), await licenceKeys(store));
  assert.equal(licence.valid, true);
  assert.ok(licence.valid && licence.maxPlayers === 200 && licence.machine === MACHINE && licence.expires === plus(366));
  assert.equal((await listOrders(store)).filter(o => o.status === 'issued').length, 1);

  // A renewal invoice extends from the current end; the first invoice of the subscription doesn't count twice.
  const invoice = (id: string, reason: string) => ({ id, type: 'invoice.paid', livemode: false, data: { object: { id: 'in_' + id, object: 'invoice', subscription: 'sub_fixture', billing_reason: reason, payment_intent: 'pi_' + id, currency: 'aud', amount_paid: 3000 } } });
  await stripeHook(invoice('evt_first', 'subscription_create'));
  await stripeHook(invoice('evt_renew', 'subscription_cycle'));
  await stripeHook(invoice('evt_renew', 'subscription_cycle'));
  const renewed = checkLicence((await poll(MACHINE, auth)).licence, today(), await licenceKeys(store));
  assert.ok(renewed.valid && renewed.expires === plus(366 * 2) && renewed.id === (licence.valid ? licence.id : ''));

  // A refund of a renewal withdraws the licence (the weekly report then answers revoked).
  await stripeHook({ id: 'evt_refund', type: 'charge.refunded', livemode: false, data: { object: { id: 'ch_x', payment_intent: 'pi_evt_renew' } } });
  const record = await store.get(`licences/${renewed.valid ? renewed.id : ''}`, { type: 'json' }) as { revoked: string | null };
  assert.ok(record.revoked);
  assert.equal((await onlyOrder(store)).status, 'refunded');
});

test('a linked server gets its paid licence and each renewal by itself; one sold before gets its account at the next renewal', async t => {
  const { store } = setup(t);
  await saveCatalogue(store, priced());
  const auth = await ask();
  await store.setJSON(`requests/${auth.request}`, { ...await store.get(`requests/${auth.request}`, { type: 'json' }) as object, accountId: 'acc-buyer' });
  const { order } = await (await shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId: 'standard-year', currency: 'aud', provider: 'stripe' }))).json() as { order: string };
  const session = { id: 'cs_test_' + order.replaceAll('-', ''), object: 'checkout.session', metadata: { hnmo_order: order }, currency: 'aud', amount_total: 3000, payment_status: 'paid', payment_intent: null, subscription: 'sub_fixture' };
  await stripeHook({ id: 'evt_paid', type: 'checkout.session.completed', livemode: false, data: { object: session } });
  const renew = (id: string) => stripeHook({ id, type: 'invoice.paid', livemode: false, data: { object: { id: 'in_' + id, object: 'invoice', subscription: 'sub_fixture', billing_reason: 'subscription_cycle', payment_intent: 'pi_' + id, currency: 'aud', amount_paid: 3000 } } });
  const fetchFor = (accountId: string, have: { id: string; revision: number } | null) => licenceForLinkedHost(store, { machine: MACHINE, accountId }, have);

  const first = await fetchFor('acc-buyer', null);
  assert.ok(first.state === 'new');
  assert.equal((await fetchFor('acc-other', null)).state, 'other-account');
  await renew('evt_one');
  const second = await fetchFor('acc-buyer', first);
  assert.ok(second.state === 'new' && second.id === first.id && second.revision === first.revision + 1);

  // As it was sold before: no account in the licence, neither in its record nor in the shop's own one.
  const strip = async (key: string, change: (value: Record<string, unknown>) => void) => {
    const value = await store.get(key, { type: 'json' }) as Record<string, unknown>;
    change(value);
    await store.setJSON(key, value);
  };
  await strip(`licences/${first.id}`, value => { delete value.accountId; });
  for (const { key } of (await store.list({ prefix: '' })).blobs.filter(b => b.key.endsWith(first.id) && !b.key.startsWith('licences/')))
    await strip(key, value => { if (value.entitlement) delete (value.entitlement as Record<string, unknown>).accountId; }).catch(() => {});
  assert.equal((await fetchFor('acc-buyer', second)).state, 'other-account');
  await renew('evt_two');
  assert.equal((await fetchFor('acc-buyer', second)).state, 'new');
});

test('an upgrade counts for the time already paid: the next renewal gives what its plan has, bought players stay', async t => {
  const { store } = setup(t);
  await saveCatalogue(store, priced());
  await store.setJSON('config/bank', { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN FIXTURE', notePrefix: 'HNMO' });
  const auth = await ask();
  const { order } = await (await shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId: 'starter-year', currency: 'aud', provider: 'stripe' }))).json() as { order: string };
  const session = { id: 'cs_test_' + order.replaceAll('-', ''), object: 'checkout.session', metadata: { hnmo_order: order }, currency: 'aud', amount_total: 3000, payment_status: 'paid', payment_intent: null, subscription: 'sub_fixture' };
  await stripeHook({ id: 'evt_paid', type: 'checkout.session.completed', livemode: false, data: { object: session } });
  const renew = (id: string) => stripeHook({ id, type: 'invoice.paid', livemode: false, data: { object: { id: 'in_' + id, object: 'invoice', subscription: 'sub_fixture', billing_reason: 'subscription_cycle', payment_intent: 'pi_' + id, currency: 'aud', amount_paid: 3000 } } });
  const buy = async (packageId: string) => {
    const bought = await (await shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId, currency: 'vnd', provider: 'bank' }))).json() as { order: string };
    await markTransferPaid(store, bought.order);
  };
  const licence = async () => {
    const checked = checkLicence((await poll(MACHINE, auth)).licence, today(), await licenceKeys(store));
    assert.ok(checked.valid);
    return checked;
  };
  const starter = await licence();
  await buy('players-100');
  await buy('upgrade-to-pro');
  const pro = await licence();
  assert.ok(pro.maxPlayers > starter.maxPlayers + 100 && pro.expires === starter.expires);
  // An add-on in between doesn't make the upgrade a plan.
  await buy('folders-1');
  assert.equal((await licence()).maxPlayers, pro.maxPlayers);

  await renew('evt_one');
  const renewed = await licence();
  assert.equal(renewed.maxPlayers, starter.maxPlayers + 100);
  assert.deepEqual(renewed.seasons, starter.seasons);
  assert.equal(renewed.expires, plus(366 * 2));
  await renew('evt_two');
  assert.equal((await licence()).maxPlayers, starter.maxPlayers + 100);
});

test('PayOS: the payment link for a VND order; only a webhook with the right signature and amount issues', async t => {
  const { store, calls } = setup(t);
  // The documentation's own sample is verified as the documentation says.
  const sample = { orderCode: 123, amount: 3000, description: 'VQRIO123', accountNumber: '12345678', reference: 'TF230204212323', transactionDateTime: '2023-02-04 18:25:00', currency: 'VND', paymentLinkId: '124c33293c43417ab7879e14c8d9eb18', code: '00', desc: 'Thành công', counterAccountBankId: '', counterAccountBankName: '', counterAccountName: '', counterAccountNumber: '', virtualAccountName: '', virtualAccountNumber: '' };
  assert.equal(authenticPayos(sample, '412e915d2871504ed31be63c8f62a149a4410d34c4c42affc9006ef9917eaa03', '1a54716c8f0efb2744fb28b6e38b25da7f67a925d98bc1c18bd8faaecadd7675'), true);

  await saveCatalogue(store, priced());
  const auth = await ask();
  const answer = await shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId: 'pro-lifetime', currency: 'vnd', provider: 'payos' }));
  assert.equal(answer.status, 200);
  assert.equal(((await answer.json()) as { url: string }).url, 'https://pay.payos.vn/web/fixture');
  const sent = JSON.parse(calls.at(-1)!.body) as { orderCode: number; amount: number; description: string; signature: string; cancelUrl: string; returnUrl: string };
  assert.equal(sent.amount, 500_000);
  assert.ok(sent.description.length <= 9);
  const { signature, ...rest } = sent;
  assert.equal(signature, payosSignature({ amount: rest.amount, cancelUrl: rest.cancelUrl, description: rest.description, orderCode: rest.orderCode, returnUrl: rest.returnUrl }, PAYOS.PAYOS_CHECKSUM_KEY));

  const data = { ...sample, orderCode: sent.orderCode, amount: sent.amount, reference: 'FT-FIXTURE' };
  const hook = (body: object) => webhookFn(post('/api/licence-payos', body));
  assert.equal((await hook({ code: '00', success: true, data, signature: 'f'.repeat(64) })).status, 400);
  assert.equal((await poll(MACHINE, auth)).status, 'open');
  const short = { ...data, amount: 1 };
  assert.equal((await hook({ code: '00', success: true, data: short, signature: payosSignature(short, PAYOS.PAYOS_CHECKSUM_KEY) })).status, 200);
  assert.equal((await poll(MACHINE, auth)).status, 'open', 'a wrong amount issues nothing');
  const good = { code: '00', success: true, data, signature: payosSignature(data, PAYOS.PAYOS_CHECKSUM_KEY) };
  assert.equal((await hook(good)).status, 200);
  assert.equal((await hook(good)).status, 200);
  const licence = checkLicence((await poll(MACHINE, auth)).licence, today(), await licenceKeys(store));
  assert.ok(licence.valid && licence.maxPlayers === 1000 && licence.expires === null);
  assert.equal((await listOrders(store)).length, 1);
});

test('a bank transfer: the server gets the account, amount and note; the owner marks it paid; unpaid ones end', async t => {
  const { store } = setup(t);
  await saveCatalogue(store, priced());
  const auth = await ask();
  const checkout = () => shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId: 'starter-month', currency: 'vnd', provider: 'bank' }));
  assert.equal((await checkout()).status, 503, 'no bank set yet');
  await store.setJSON('config/bank', { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN FIXTURE', notePrefix: 'HNMO' });
  const answer = await checkout();
  assert.equal(answer.status, 200);
  const body = await answer.json() as { order: string; bank: { bin: string; account: string; accountName: string }; amount: number; note: string; url?: string };
  assert.deepEqual(body.bank, { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN FIXTURE' });
  assert.equal(body.amount, 500_000);
  assert.match(body.note, /^HNMO[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$/);
  assert.equal(body.url, undefined, 'no QR image or page from the hub');
  assert.equal((await poll(MACHINE, auth)).retryAfterSeconds, 3600);

  await store.setJSON('devices/fixture', { id: 'fixture' });
  const cookie = 'hnmo_session=' + signSession({ d: 'fixture', exp: Date.now() + 60_000 });
  const paid = await consoleFn(post(`/c/${process.env.CONSOLE_SLUG}/api/shop-order-paid`, { order: body.order }, { Cookie: cookie, 'X-Console': '1' }), ctx);
  assert.equal(paid.status, 200);
  const licence = checkLicence((await poll(MACHINE, auth)).licence, today(), await licenceKeys(store));
  assert.ok(licence.valid && licence.maxPlayers === 50 && licence.expires === plus(31));
  assert.equal((await consoleFn(post(`/c/${process.env.CONSOLE_SLUG}/api/shop-order-paid`, { order: body.order }, { Cookie: cookie, 'X-Console': '1' }), ctx)).status, 409, 'not twice');

  // An order left unpaid for 7 days ends and can't be marked paid any more.
  const second = await (await checkout()).json() as { order: string };
  const order = await store.get(`shop-orders/${second.order}`, { type: 'json' }) as ShopOrder;
  await store.setJSON(`shop-orders/${second.order}`, { ...order, at: new Date(Date.now() - (TRANSFER_DAYS + 1) * 86_400_000).toISOString() });
  // Money seen for it anyway is kept with its order and goes to review; nothing is issued.
  const late = await markTransferPaid(store, second.order);
  assert.equal(late.status, 'paid-needs-review');
  assert.equal(late.reviews?.[0].reason, 'late-after-expired');
  assert.equal(late.issuedAt, undefined);
});

test('the trial comes at once, once per computer, folder, and account, and never after a paid licence', async t => {
  const { store } = setup(t);
  const auth = await ask();
  const folderA = 'aaaaaaaaaaaaaaaa';
  const folderB = 'bbbbbbbbbbbbbbbb';
  const acct1 = await upsertVerifiedAccount(store, { email: 'host1@example.com', method: 'email' });
  const acct2 = await upsertVerifiedAccount(store, { email: 'host2@example.com', method: 'email' });
  const claim1 = await issueAccountClaimToken(store, acct1, MACHINE, folderA, auth.request);
  const claim2 = await issueAccountClaimToken(store, acct2, OTHER, folderB);

  const trial = (machine: string, a: object) => shopFn(post('/api/licence-trial', { machine, ...a }));
  assert.equal((await trial(MACHINE, { ...auth, folder: folderA })).status, 401, 'account claim required');
  assert.equal((await trial(MACHINE, { ...auth, token: 'x'.repeat(32), folder: folderA, accountClaim: claim1 })).status, 404);
  const first = await trial(MACHINE, { ...auth, folder: folderA, accountClaim: claim1 });
  assert.equal(first.status, 200);
  const licence = checkLicence(((await first.json()) as { licence: string }).licence, today(), await licenceKeys(store));
  assert.ok(licence.valid && licence.maxPlayers === 100 && licence.expires === plus(14) && licence.machine === MACHINE);

  // Even a new account cannot claim a second trial on the same machine.
  const claimReuseMachine = await issueAccountClaimToken(store, acct2, MACHINE, 'cccccccccccccccc');
  assert.equal((await trial(MACHINE, { ...auth, folder: 'cccccccccccccccc', accountClaim: claimReuseMachine })).status, 409);
  const again = await ask(MACHINE, 'two'.padEnd(32, 'y'));
  const claimSameAcct = await issueAccountClaimToken(store, acct1, MACHINE, 'dddddddddddddddd', again.request);
  assert.equal((await trial(MACHINE, { ...again, folder: 'dddddddddddddddd', accountClaim: claimSameAcct })).status, 409, 'a new request of the same computer gets no second trial');

  const other = await ask(OTHER, 'oth'.padEnd(32, 'z'));
  await store.set(`machine-licences/${OTHER}`, 'L-paid');
  assert.equal((await trial(OTHER, { ...other, folder: folderB, accountClaim: claim2 })).status, 409, 'a computer with a paid licence gets no trial');
});

test('add-ons: more players on the same licence; a move to another computer comes with that computer\'s request', async t => {
  const { store } = setup(t);
  await saveCatalogue(store, priced());
  await store.setJSON('config/bank', { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN FIXTURE', notePrefix: 'HNMO' });
  const auth = await ask();
  const buy = async (packageId: string, extra: object = {}) => {
    const { order } = await (await shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId, currency: 'vnd', provider: 'bank', ...extra }))).json() as { order: string };
    await markTransferPaid(store, order);
  };
  await buy('starter-year');
  await buy('players-100');
  let licence = checkLicence((await poll(MACHINE, auth)).licence, today(), await licenceKeys(store));
  assert.ok(licence.valid && licence.maxPlayers === 150);
  await buy('upgrade-to-pro');
  licence = checkLicence((await poll(MACHINE, auth)).licence, today(), await licenceKeys(store));
  assert.ok(licence.valid && licence.maxPlayers === 1100 && licence.expires === plus(366), 'the upgrade keeps the bought players and the end date');
  const firstId = licence.valid ? licence.id : '';

  await buy('move', { toMachine: OTHER });
  assert.ok((await store.get(`licences/${firstId}`, { type: 'json' }) as { revoked: string | null }).revoked, 'the old computer\'s licence is withdrawn');
  const newComputer = await ask(OTHER, 'new'.padEnd(32, 'n'));
  const moved = checkLicence((await poll(OTHER, newComputer)).licence, today(), await licenceKeys(store));
  assert.ok(moved.valid && moved.machine === OTHER && moved.maxPlayers === 1100 && moved.expires === plus(366));
});

test('the automatic error key: given with the first setup answer, checked by the weekly report, renewed on request', async t => {
  const { store } = setup(t);
  delete process.env.AUTO_ERROR_FORWARD_KEYS;
  const report = { machine: MACHINE, system: { os: 'Linux', arch: 'x64', cpu: 'Fixture', cores: 4, ramGb: 8, diskFreeGb: 50, hnmo: '1.0.1', dotnet: '10' }, game: { name: 'Fixture', servers: 1, seasons: ['s6'], address: '', language: 'vi' }, host: { name: '', contact: '' } };
  const first = await (await setupFn(post('/api/setup', report), ctx)).json() as { autoErrorKey?: string };
  assert.ok(first.autoErrorKey && first.autoErrorKey.length >= 32);
  const second = await (await setupFn(post('/api/setup', report), ctx)).json() as { autoErrorKey?: string };
  assert.equal(second.autoErrorKey, undefined, 'only the first time');
  assert.doesNotMatch([...store.data.values()].join(' '), new RegExp(first.autoErrorKey!), 'only its hash is kept');

  const auto = { kind: 'auto-error', approval: 'a'.repeat(32), season: 's6', errorKind: 'error', fingerprint: 'error|main.js|12', count: 2 };
  const weekly = (key: string) => weeklyFn(post('/api/weekly', { machine: MACHINE, version: '1.0.1', os: 'Linux', players: {}, health: {}, features: {}, bugs: [], autoErrors: [auto] }, { 'X-Hnmo-Auto-Error-Key': key }), ctx);
  assert.equal((await weekly('b'.repeat(43))).status, 403);
  const accepted = await weekly(first.autoErrorKey!);
  assert.equal(accepted.status, 200);
  assert.deepEqual(((await accepted.json()) as { autoAccepted: string[] }).autoAccepted, [auto.approval]);

  const auth = await ask();
  const renewed = await poll(MACHINE, auth, { needAutoErrorKey: true });
  assert.ok(renewed.autoErrorKey && renewed.autoErrorKey !== first.autoErrorKey);
  await store.delete(`hosts/${MACHINE}`);
  assert.equal((await weekly(first.autoErrorKey!)).status, 403, 'the old key stops working');
});

test('a paid order whose licence failed to issue gets it on the next try, once', async t => {
  const { store } = setup(t);
  await saveCatalogue(store, priced());
  await store.setJSON('config/bank', { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN FIXTURE', notePrefix: 'HNMO' });
  const auth = await ask();
  const answer = await (await shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId: 'starter-month', currency: 'vnd', provider: 'bank' }))).json() as { order: string };
  // The order was saved as paid, then the issue broke off (the store or the function stopped).
  const order = await store.get(`shop-orders/${answer.order}`, { type: 'json' }) as ShopOrder;
  await store.setJSON(`shop-orders/${answer.order}`, { ...order, status: 'paid', paidAt: new Date().toISOString() });
  assert.equal((await poll(MACHINE, auth)).licence ?? null, null);

  const again = await markTransferPaid(store, answer.order);
  assert.ok(again.issuedAt && again.licenceId, 'issued on the second click');
  const licence = checkLicence((await poll(MACHINE, auth)).licence, today(), await licenceKeys(store));
  assert.ok(licence.valid && licence.maxPlayers === 50);
  await assert.rejects(markTransferPaid(store, answer.order), /not waiting/, 'and not a second time');
});

test('PayOS keys typed in the console are kept encrypted, read back for checkout, and never shown', async () => {
  const store = memoryStore();
  const none = {} as NodeJS.ProcessEnv;
  assert.equal(await payosFor(store, none), null);
  assert.equal((await providers(store, none)).payos, false);

  assert.equal(await savePayos(store, { clientId: 'short', apiKey: 'apikey-12345678', checksumKey: 'checksum-1234567890abcdef' }), false, 'too short');
  assert.equal(await savePayos(store, { clientId: 'client-12345678', apiKey: 'api key 12345678', checksumKey: 'checksum-1234567890abcdef' }), false, 'spaces');
  const keys = { clientId: 'client-12345678', apiKey: 'apikey-12345678', checksumKey: 'checksum-1234567890abcdef' };
  assert.equal(await savePayos(store, keys), true);

  const stored = JSON.stringify(await store.get('config/payos', { type: 'json' }));
  for (const secret of Object.values(keys)) assert.ok(!stored.includes(secret), 'the store holds no plain key');
  assert.deepEqual(await payosFor(store, none), keys);
  assert.equal((await providers(store, none)).payos, true);
  const status = await paymentStatus(store, none);
  assert.deepEqual([status.payos, status.payosClientTail], ['console', '5678']);
  assert.ok(!JSON.stringify(status).includes('apikey'), 'the console never gets the keys back');

  const site = { PAYOS_CLIENT_ID: 'site-client-0001', PAYOS_API_KEY: 'site-apikey-0001', PAYOS_CHECKSUM_KEY: 'site-checksum-0123456789' } as NodeJS.ProcessEnv;
  assert.equal((await payosFor(store, site))?.clientId, 'site-client-0001', 'the site settings win');
  assert.equal((await paymentStatus(store, site)).payos, 'site');

  assert.equal(await savePayos(store, null), true);
  assert.equal(await payosFor(store, none), null, 'removed');
});

test('i086 policy: trial once per hub account, renewal near expiry stacks, PayOS add-ons default OFF and work in sandbox', async t => {
  const { store } = setup(t);
  await saveCatalogue(store, priced());
  await savePayos(store, { clientId: 'client-12345678', apiKey: 'apikey-12345678', checksumKey: 'checksum-1234567890abcdef' });
  await store.setJSON('config/bank', { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN FIXTURE', notePrefix: 'HNMO' });

  // 1. Trial is refused on a second computer or second folder with the same verified Hub account.
  const acct = await upsertVerifiedAccount(store, { email: 'Owner+1@gmail.com', method: 'google', googleSub: 'sub-i086' });
  const firstReq = await ask(MACHINE, 'a'.repeat(32));
  const claimFirst = await issueAccountClaimToken(store, acct, MACHINE, '1111111111111111', firstReq.request);
  assert.equal((await shopFn(post('/api/licence-trial', { machine: MACHINE, ...firstReq, folder: '1111111111111111', accountClaim: claimFirst }))).status, 200);

  // Even a new Gmail dot-alias account cannot get a second trial if canonical email matches.
  const acctAlias = await upsertVerifiedAccount(store, { email: 'o.wner@gmail.com', method: 'email' });
  const secondReq = await ask(OTHER, 'b'.repeat(32));
  const claimSecond = await issueAccountClaimToken(store, acctAlias, OTHER, '2222222222222222', secondReq.request);
  assert.equal((await shopFn(post('/api/licence-trial', { machine: OTHER, ...secondReq, folder: '2222222222222222', accountClaim: claimSecond }))).status, 409, 'same hub account cannot take a second trial');

  // 2. Renewal near expiry stacks onto current end date.
  const thirdMachine = 'c'.repeat(16);
  const thirdReq = await ask(thirdMachine, 'c'.repeat(32));
  const buyBank = async (packageId: string) => {
    const res = await shopFn(post('/api/licence-checkout', { machine: thirdMachine, ...thirdReq, packageId, currency: 'vnd', provider: 'bank' }));
    const body = await res.json() as { order: string };
    await markTransferPaid(store, body.order);
  };
  await buyBank('starter-month');
  await buyBank('pro-month');
  const stacked = checkLicence((await poll(thirdMachine, thirdReq)).licence, today(), await licenceKeys(store));
  assert.ok(stacked.valid && stacked.expires === plus(62) && stacked.maxPlayers === 1000, 'buying higher plan stacks 31 + 31 days');

  // 3. PayOS add-ons are OFF by default, and work when explicitly enabled in sandbox.
  const payosOff = await shopFn(post('/api/licence-checkout', { machine: thirdMachine, ...thirdReq, packageId: 'players-100', currency: 'vnd', provider: 'payos' }));
  assert.equal(payosOff.status, 400);
  await store.setJSON('config/payos-addons', { enabled: true });
  const payosOn = await shopFn(post('/api/licence-checkout', { machine: thirdMachine, ...thirdReq, packageId: 'players-100', currency: 'vnd', provider: 'payos' }));
  assert.equal(payosOn.status, 200);
});

test('a plan for a time never joins one for life: refused before payment, and money that came anyway waits for the owner', async t => {
  const { store } = setup(t);
  await saveCatalogue(store, priced());
  await store.setJSON('config/bank', { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN FIXTURE', notePrefix: 'HNMO' });
  const auth = await ask();
  const buy = (packageId: string) => shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId, currency: 'vnd', provider: 'bank' }));
  // Ordered while there was no licence yet, paid after the plan for life.
  const { order: late } = await (await buy('pro-month')).json() as { order: string };
  const { order: forLife } = await (await buy('starter-lifetime')).json() as { order: string };
  await markTransferPaid(store, forLife);
  const before = checkLicence((await poll(MACHINE, auth)).licence, today(), await licenceKeys(store));
  assert.ok(before.valid && before.expires === null && before.maxPlayers === 50);
  assert.equal((await buy('pro-month')).status, 409);
  await markTransferPaid(store, late).catch(() => undefined);
  const after = checkLicence((await poll(MACHINE, auth)).licence, today(), await licenceKeys(store));
  assert.ok(after.valid && after.expires === null && after.maxPlayers === 50, 'the plan for life stays as it was');
  assert.notEqual((await listOrders(store)).find(o => o.id === late)?.status, 'issued');
  assert.equal((await buy('pro-lifetime')).status, 200, 'another plan for life can be bought');
});

for (const early of [false, true]) {
  test(`a refund of a subscription's first payment withdraws the licence and ends the subscription (refund ${early ? 'before' : 'after'} its invoice)`, async t => {
    const { store, calls } = setup(t);
    await saveCatalogue(store, priced());
    const auth = await ask();
    const { order } = await (await shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId: 'starter-month', currency: 'aud', provider: 'stripe' }))).json() as { order: string };
    const invoice = { id: 'evt_first', type: 'invoice.paid', livemode: false, data: { object: { id: 'in_first', object: 'invoice', subscription: 'sub_fixture', billing_reason: 'subscription_create', payment_intent: 'pi_first', currency: 'aud', amount_paid: 3000 } } };
    const refund = { id: 'evt_back', type: 'charge.refunded', livemode: false, data: { object: { id: 'ch_first', payment_intent: 'pi_first' } } };
    // Stripe sends its events in any order: before the checkout is known, the invoice has to come again.
    assert.notEqual((await stripeHook(invoice)).status, 200);
    await stripeHook({ id: 'evt_done', type: 'checkout.session.completed', livemode: false, data: { object: { id: 'cs_test_' + order.replaceAll('-', ''), object: 'checkout.session', metadata: { hnmo_order: order }, currency: 'aud', amount_total: 3000, payment_status: 'paid', payment_intent: null, subscription: 'sub_fixture' } } });
    assert.ok(checkLicence((await poll(MACHINE, auth)).licence, today(), await licenceKeys(store)).valid);
    for (const event of early ? [refund, invoice] : [invoice, refund]) assert.equal((await stripeHook(event)).status, 200);
    const saved = (await listOrders(store)).find(o => o.id === order)!;
    assert.equal(saved.status, 'refunded');
    assert.ok((await store.get(`licences/${saved.licenceId}`, { type: 'json' }) as { revoked: string | null }).revoked);
    assert.equal(calls.filter(c => c.url === 'https://api.stripe.com/v1/subscriptions/sub_fixture').length, 1);
  });
}

for (const written of [true, false]) {
  test(`a refund follows a licence which moved to another computer (${written ? 'new' : 'older'} records)`, async t => {
    const { store } = setup(t);
    await saveCatalogue(store, priced());
    await store.setJSON('config/bank', { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN FIXTURE', notePrefix: 'HNMO' });
    const auth = await ask();
    const { order } = await (await shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId: 'starter-lifetime', currency: 'aud', provider: 'stripe' }))).json() as { order: string };
    await stripeHook({ id: 'evt_done', type: 'checkout.session.completed', livemode: false, data: { object: { id: 'cs_test_' + order.replaceAll('-', ''), object: 'checkout.session', metadata: { hnmo_order: order }, currency: 'aud', amount_total: 3000, payment_status: 'paid', payment_intent: 'pi_moved', subscription: null } } });
    const { order: move } = await (await shopFn(post('/api/licence-checkout', { machine: MACHINE, ...auth, packageId: 'move', toMachine: OTHER, currency: 'vnd', provider: 'bank' }))).json() as { order: string };
    await markTransferPaid(store, move);
    const orders = await listOrders(store);
    const [oldId, newId] = [orders.find(o => o.id === order)!.licenceId!, orders.find(o => o.id === move)!.newLicence!];
    const revoked = async (id: string) => (await store.get(`licences/${id}`, { type: 'json' }) as { revoked: string | null }).revoked;
    assert.equal(await revoked(newId), null);
    if (!written) {
      const { movedTo: _gone, ...older } = await store.get(`licences/${oldId}`, { type: 'json' }) as Record<string, unknown>;
      await store.setJSON(`licences/${oldId}`, older);
    }
    assert.equal((await stripeHook({ id: 'evt_back', type: 'charge.refunded', livemode: false, data: { object: { id: 'ch_moved', payment_intent: 'pi_moved' } } })).status, 200);
    assert.ok(await revoked(newId), 'the licence on the new computer is withdrawn, too');
  });
}

test('test payments give no licence unless the site allows them', () => {
  const env = { LICENCE_STRIPE_TEST_KEY: 'sk_test_abc123', LICENCE_STRIPE_WEBHOOK_SECRET: 'whsec_abc123' } as NodeJS.ProcessEnv;
  assert.equal(stripeSettings(env), null);
  assert.equal(stripeSettings({ ...env, HNMO_ALLOW_TEST_PAYMENTS: '1' })?.live, false);
  assert.equal(stripeSettings({ ...env, STRIPE_SECRET_KEY: 'sk_live_abc123', STRIPE_WEBHOOK_SECRET: 'whsec_abc123' })?.live, true);
});

test('trial without folder uses this computer latest setup folder and refuses missing or bad folders cleanly', async t => {
  const { store } = setup(t);
  process.env.REQUIRE_TRIAL_ACCOUNT = '0';
  await saveCatalogue(store, priced());
  const folderA = 'aaaaaaaaaaaaaaaa';
  const folderB = 'bbbbbbbbbbbbbbbb';
  const folderC = 'cccccccccccccccc';
  const folderD = 'dddddddddddddddd';
  const setupBody = (machine: string, folder: string) => ({
    machine,
    folder,
    version: '1.0.8',
    system: { os: 'Linux', arch: 'x64', cpu: 'Fixture', cores: 4, ramGb: 8, diskFreeGb: 50, hnmo: '1.0.8', dotnet: '10' },
    game: { name: 'Fixture', servers: 1, seasons: ['s6'], address: '', language: 'en' },
    host: { name: '', contact: '' },
  });

  // Another computer has a setup folder; this computer has none (even with legacyMachine naming the other computer).
  assert.equal((await setupFn(post('/api/setup', setupBody(OTHER, folderA)), { ip: '203.0.113.11' })).status, 200);
  const authNoSetup = await ask(MACHINE, 'nosetup'.padEnd(32, 'x'));
  const missing = await shopFn(post('/api/licence-trial', { machine: MACHINE, ...authNoSetup }), { ip: '203.0.113.12' });
  assert.equal(missing.status, 400);
  const missingBody = await missing.json() as { error: string; message?: string };
  assert.equal(missingBody.error, 'setup-required');
  assert.ok(missingBody.message && missingBody.message.length > 0);
  const borrowed = await shopFn(post('/api/licence-trial', { machine: MACHINE, legacyMachine: OTHER, ...authNoSetup }), { ip: '203.0.113.13' });
  assert.equal(borrowed.status, 400);
  assert.equal(((await borrowed.json()) as { error: string }).error, 'setup-required', 'never borrows another computer setup folder');

  // Record two setups for MACHINE: the latest setup folder wins; malformed explicit folder never falls back.
  assert.equal((await setupFn(post('/api/setup', setupBody(MACHINE, folderA)), ctx)).status, 200);
  assert.equal((await setupFn(post('/api/setup', setupBody(MACHINE, folderB)), ctx)).status, 200);
  const badFolder = await shopFn(post('/api/licence-trial', { machine: MACHINE, ...authNoSetup, folder: 'not-hex' }), { ip: '203.0.113.14' });
  assert.equal(badFolder.status, 400);
  assert.equal(((await badFolder.json()) as { error: string }).error, 'folder');

  const okNoFolder = await shopFn(post('/api/licence-trial', { machine: MACHINE, ...authNoSetup }), { ip: '203.0.113.15' });
  assert.equal(okNoFolder.status, 200);
  const parsed = checkLicence(((await okNoFolder.json()) as { licence: string }).licence, today(), await licenceKeys(store));
  assert.ok(parsed.valid && parsed.maxPlayers === 100 && parsed.expires === plus(14) && parsed.machine === MACHINE);
  assert.ok(await store.get(`trials/f-${folderB}`), 'latest setup folder is marked used');
  assert.equal(await store.get(`trials/f-${folderA}`), null, 'earlier setup folder was not picked');

  // Older records (only limit-folders/<machine> timestamps, no folder on setups/<machine>) also pick the newest timestamp.
  const third = '3333333333333333';
  await store.setJSON(`limit-folders/${third}`, {
    machine: third,
    licenceId: null,
    allowed: 1,
    folders: {
      [folderC]: '2026-12-20T00:00:00.000Z',
      [folderD]: '2026-12-25T00:00:00.000Z',
    },
  });
  const authThird = await ask(third, 'third'.padEnd(32, 'x'));
  const okThird = await shopFn(post('/api/licence-trial', { machine: third, ...authThird }), { ip: '203.0.113.16' });
  assert.equal(okThird.status, 200);
  assert.ok(await store.get(`trials/f-${folderD}`), 'newest timestamped folder wins when SetupRecord lacks folder');
  assert.equal(await store.get(`trials/f-${folderC}`), null);
});

test('trial stays once per computer, folder, account, and legacy machine id when resolved from setup', async t => {
  const { store } = setup(t);
  await saveCatalogue(store, priced());
  const folder1 = '1111111111111111';
  const folder2 = '2222222222222222';
  const folder3 = '3333333333333333';
  const folder4 = '4444444444444444';
  const setupMachine = async (machine: string, folder: string) => {
    const res = await setupFn(post('/api/setup', {
      machine,
      folder,
      version: '1.0.9',
      system: { os: 'Linux', arch: 'x64', cpu: 'Fixture', cores: 4, ramGb: 8, diskFreeGb: 50, hnmo: '1.0.9', dotnet: '10' },
      game: { name: 'Fixture', servers: 1, seasons: ['s6'], address: '', language: 'en' },
      host: { name: '', contact: '' },
    }), ctx);
    assert.equal(res.status, 200);
  };

  const acct1 = await upsertVerifiedAccount(store, { email: 'trialhost1@example.com', method: 'email' });
  const acct2 = await upsertVerifiedAccount(store, { email: 'trialhost2@example.com', method: 'email' });
  const acct3 = await upsertVerifiedAccount(store, { email: 'trialhost3@example.com', method: 'email' });

  await setupMachine(MACHINE, folder1);
  const auth1 = await ask(MACHINE, 'one'.padEnd(32, 'x'));
  const claim1 = await issueAccountClaimToken(store, acct1, MACHINE, folder1, auth1.request);
  assert.equal((await shopFn(post('/api/licence-trial', { machine: MACHINE, ...auth1, accountClaim: claim1 }), { ip: '203.0.113.21' })).status, 200);

  // 1. Second trial on the same computer (even after setup in a new folder and with a different account).
  await setupMachine(MACHINE, folder2);
  const auth1b = await ask(MACHINE, 'two'.padEnd(32, 'x'));
  const claim1b = await issueAccountClaimToken(store, acct2, MACHINE, folder2, auth1b.request);
  assert.equal((await shopFn(post('/api/licence-trial', { machine: MACHINE, ...auth1b, accountClaim: claim1b }), { ip: '203.0.113.22' })).status, 409);

  // 2. Other folder check: a second computer running the already-used folder1 is refused.
  await setupMachine(OTHER, folder1);
  const auth2 = await ask(OTHER, 'thr'.padEnd(32, 'x'));
  const claim2 = await issueAccountClaimToken(store, acct2, OTHER, folder1, auth2.request);
  assert.equal((await shopFn(post('/api/licence-trial', { machine: OTHER, ...auth2, accountClaim: claim2 }), { ip: '203.0.113.23' })).status, 409);

  // 3. Account check: same account on a different computer and fresh setup folder is refused.
  await setupMachine(OTHER, folder3);
  const claim3 = await issueAccountClaimToken(store, acct1, OTHER, folder3, auth2.request);
  assert.equal((await shopFn(post('/api/licence-trial', { machine: OTHER, ...auth2, accountClaim: claim3 }), { ip: '203.0.113.24' })).status, 409);

  // 4. Legacy machine id check: a computer whose prior legacy machine id already had a trial is refused.
  const fourth = '4444444444444444';
  const legacyId = '5555555555555555';
  await store.setJSON(`trials/m-${legacyId}`, { at: new Date().toISOString(), machine: legacyId });
  await setupMachine(fourth, folder4);
  const req4Res = await requestFn(post('/api/request', { machine: fourth, name: 'Fixture host', contact: '', players: 50, message: '', token: 'fou'.padEnd(32, 'x') }), { ip: '203.0.113.25' });
  assert.equal(req4Res.status, 200);
  const auth4 = { request: ((await req4Res.json()) as { request: string }).request, token: 'fou'.padEnd(32, 'x') };
  const claim4 = await issueAccountClaimToken(store, acct3, fourth, folder4, auth4.request);
  assert.equal((await shopFn(post('/api/licence-trial', { machine: fourth, legacyMachine: legacyId, ...auth4, accountClaim: claim4 }), { ip: '203.0.113.25' })).status, 409);
});

test('every paid sample plan and legacy plan fallback covers all four seasons while saved plans keep their stored seasons', async (t) => {
  const { store } = setup(t);
  const paidPlans = DEFAULT_CATALOGUE.filter((p) => p.kind === 'plan');
  assert.equal(paidPlans.length, 9);
  for (const p of paidPlans) {
    assert.deepEqual(p.seasons, ['s6', 's9', 'arena', 'classic'], `${p.id} must cover all 4 seasons`);
    assert.match(p.description.en, /Season 6\.3, Season 9, Classic 0\.97d and the Arena/);
    assert.match(p.description.vi, /Season 6\.3, Season 9, Classic 0\.97d và Arena/);
    assert.deepEqual(p.prices, {}, `${p.id} must stay unpriced by default`);
  }

  const legacyParsed = parseCatalogue([
    {
      id: 'legacy-paid',
      name: { en: 'Legacy', vi: 'Cũ' },
      description: { en: 'Legacy plan', vi: 'Gói cũ' },
      currency: 'usd',
      unitAmount: 500,
    },
  ]);
  assert.ok(legacyParsed);
  assert.equal(legacyParsed.length, 1);
  assert.deepEqual(legacyParsed[0].seasons, ['s6', 's9', 'arena', 'classic']);

  // Existing owner-saved plan keeps its stored seasons untouched.
  const customPlan: Package = {
    id: 'owner-custom',
    kind: 'plan',
    name: { en: 'Custom', vi: 'Riêng' },
    description: { en: 'Saved', vi: 'Đã lưu' },
    maxPlayers: 50,
    seasons: ['s6'],
    billing: 'month',
    durationDays: 31,
    prices: { usd: 1000 },
    order: 1,
    active: true,
  };
  await saveCatalogue(store, [customPlan]);
  const loaded = await readCatalogue(store);
  assert.deepEqual(loaded.find((p) => p.id === 'owner-custom')?.seasons, ['s6']);
});

