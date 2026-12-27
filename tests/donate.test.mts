// Contract and unit tests for Hub host donations (i308): console settings, /api/licence-packages donate object,
// POST /api/donate-checkout (PayOS, Bank VietQR, Stripe without payment_method_types), webhooks issuing NO licence,
// and the Console Donations list beside Orders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import {
  DEFAULT_DONATE_SETTINGS,
  DONATE_IP_CHECKOUTS_PER_DAY,
  MAX_DONATE_VND,
  MAX_RECENT_DONATIONS,
  STRIPE_MIN_DONATION_VND,
  applyDonationStripeEvent,
  listDonations,
  parseDonateSettings,
  readDonation,
  rememberDonationEarlyRefund,
  startDonationCheckout,
} from '../netlify/lib/donate.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import { CHECKOUTS_PER_DAY, payosSignature, ShopError } from '../netlify/lib/shop.mts';
import { memoryStore } from './memory-store.mts';
import shopFn from '../netlify/functions/licence-packages.mts';
import webhookFn from '../netlify/functions/licence-stripe.mts';
import requestFn from '../netlify/functions/report.mts';
import consoleFn from '../netlify/functions/console.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const MACHINE = '8e5abdd396d53501';
const ctx = { ip: '203.0.113.19' };
const STRIPE_KEY = 'sk_test_donatefixture';
const STRIPE_HOOK = 'whsec_donatefixture';
const PAYOS = { PAYOS_CLIENT_ID: 'donate-client', PAYOS_API_KEY: 'donate-api-key', PAYOS_CHECKSUM_KEY: 'donate-checksum-key-0123456789' };

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://hub.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

function setup(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  const saved = { ...process.env };
  Object.assign(process.env, { HNMO_ALLOW_TEST_PAYMENTS: '1', LICENCE_STRIPE_TEST_KEY: STRIPE_KEY, LICENCE_STRIPE_WEBHOOK_SECRET: STRIPE_HOOK, ...PAYOS });
  const purged: string[][] = [];
  usePurgerForTests(async tags => { purged.push(tags); });
  const calls: { url: string; body: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body instanceof URLSearchParams ? init.body.toString() : String(init?.body ?? '');
    calls.push({ url, body });
    if (url === 'https://api.stripe.com/v1/checkout/sessions') {
      const id = new URLSearchParams(body).get('metadata[hnmo_donation]') ?? 'missing';
      return Response.json({ id: 'cs_test_' + id.replaceAll('-', ''), url: 'https://checkout.stripe.com/c/pay/cs_test_donate', livemode: false });
    }
    if (url === 'https://api-merchant.payos.vn/v2/payment-requests') {
      const sent = JSON.parse(body) as { orderCode: number; amount: number };
      return Response.json({
        code: '00',
        desc: 'success',
        data: {
          checkoutUrl: 'https://pay.payos.vn/web/donatefixture',
          orderCode: sent.orderCode,
          amount: sent.amount,
          qrCode: '00020101021238570010A00000072701270006970436011301234567890208QRIBFTTA530370454061000005802VN6304ABCD',
        },
      });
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
  return { store, purged, calls };
}

async function consoleHeaders(store: ReturnType<typeof memoryStore>) {
  await store.setJSON('devices/dev-donate', { id: 'dev-donate', at: new Date().toISOString() });
  const cookie = `hnmo_session=${signSession({ exp: Date.now() + 86_400_000, d: 'dev-donate' })}; hnmo_device=${signSession({ exp: Date.now() + 86_400_000, d: 'dev-donate' })}`;
  return { cookie, 'x-console': '1' };
}

const consolePost = (store: ReturnType<typeof memoryStore>, action: string, body: unknown) =>
  consoleHeaders(store).then(h => consoleFn(post(`/c/${process.env.CONSOLE_SLUG}/api/${action}`, body, h), ctx));

const consoleGet = (store: ReturnType<typeof memoryStore>, action: string) =>
  consoleHeaders(store).then(h => consoleFn(new Request(`https://hub.example/c/${process.env.CONSOLE_SLUG}/api/${action}`, { headers: h }), ctx));

async function ask(machine = MACHINE, token = 'tok'.padEnd(32, 'x')) {
  const res = await requestFn(post('/api/request', { machine, name: 'Donate Host', contact: '', players: 20, message: '', token }), ctx);
  assert.equal(res.status, 200);
  return { request: ((await res.json()) as { request: string }).request, token };
}

test('i308: Hub donation settings, /api/licence-packages contract, and all-methods-off hiding', async (t) => {
  const { store, purged } = setup(t);

  // Default state has donate.enabled = false and exposes minCardVnd
  const initialRes = await shopFn(new Request('https://hub.example/api/licence-packages'), ctx);
  assert.equal(initialRes.status, 200);
  const initialJson = (await initialRes.json()) as { donate?: typeof DEFAULT_DONATE_SETTINGS & { minCardVnd: number } };
  assert.equal(initialJson.donate?.enabled, false);
  assert.equal(initialJson.donate?.minCardVnd, STRIPE_MIN_DONATION_VND);
  assert.deepEqual(parseDonateSettings(DEFAULT_DONATE_SETTINGS), DEFAULT_DONATE_SETTINGS);

  // Invalid settings rejected with 400
  const badRes = await (await consolePost(store, 'shop-donate', {
    donate: { ...DEFAULT_DONATE_SETTINGS, enabled: true, amounts: [9999] },
  }));
  assert.equal(badRes.status, 400);

  // Thank-you wording claiming money was already received is rejected (EN + VI + NFD)
  for (const badThankYou of [
    { en: 'We received your payment!', vi: 'Cảm ơn bạn!' },
    { en: 'PAYMENT RECEIVED', vi: 'Cảm ơn bạn!' },
    { en: 'Thank you!', vi: 'Chúng tôi đã nhận tiền.' },
    { en: 'Thank you!', vi: 'Cảm ơn bạn đã nhận được.' },
    { en: 'Thank you!', vi: 'Chung toi da nhan tien.' },
    { en: 'Thank you!', vi: 'Cam on ban nhan duoc.' },
    { en: 'Thank you!', vi: 'Chung toi đa\u0303 nha\u0302\u0323n tien.' },
  ]) {
    assert.equal(parseDonateSettings({ ...DEFAULT_DONATE_SETTINGS, thankYou: badThankYou }), null);
    const rejected = await consolePost(store, 'shop-donate', {
      donate: { ...DEFAULT_DONATE_SETTINGS, enabled: true, thankYou: badThankYou },
    });
    assert.equal(rejected.status, 400);
  }

  // Save valid donation settings with EN+VI strings
  const saved = {
    enabled: true,
    methods: { qr: true, transfer: true, other: true },
    amounts: [50_000, 100_000, 250_000],
    stripTitle: { en: 'Back HNMO', vi: 'Ủng hộ HNMO' },
    stripMessage: { en: 'Support development', vi: 'Đồng hành cùng phát triển' },
    buttonLabel: { en: 'Donate now', vi: 'Ủng hộ ngay' },
    thankYou: { en: 'Thanks for your support!', vi: 'Cảm ơn sự ủng hộ của bạn!' },
  };
  const okRes = await consolePost(store, 'shop-donate', { donate: saved });
  assert.equal(okRes.status, 200);
  assert.ok(purged.some(tags => tags.includes('licence-packages')));

  const pkgRes = await shopFn(new Request(`https://hub.example/api/licence-packages?machine=${MACHINE}`), ctx);
  const pkgJson = (await pkgRes.json()) as { donate?: typeof saved & { minCardVnd: number } };
  assert.deepEqual(pkgJson.donate, { ...saved, minCardVnd: STRIPE_MIN_DONATION_VND });

  // Master ON but all methods OFF => public donate.enabled hides strip
  await consolePost(store, 'shop-donate', {
    donate: { ...saved, enabled: true, methods: { qr: false, transfer: false, other: false } },
  });
  const hiddenJson = (await (await shopFn(new Request('https://hub.example/api/licence-packages'), ctx)).json()) as { donate?: { enabled: boolean } };
  assert.equal(hiddenJson.donate?.enabled, false);
});

test('i308: POST /api/donate-checkout (PayOS, Bank, Stripe without payment_method_types) issues zero licences and populates Console Donations list', async (t) => {
  const { store, calls } = setup(t);
  await consolePost(store, 'shop-bank', { bank: { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN DONATE', notePrefix: 'HNMO' } });
  await consolePost(store, 'shop-donate', {
    donate: { ...DEFAULT_DONATE_SETTINGS, enabled: true, methods: { qr: true, transfer: true, other: true }, amounts: [50_000, 100_000] },
  });
  const auth = await ask();

  // Negative controls: below min 10,000 VND, bad currency, disabled method
  assert.equal((await shopFn(post('/api/donate-checkout', { machine: MACHINE, ...auth, amount: 9999, currency: 'vnd', provider: 'bank' }), ctx)).status, 400);
  assert.equal((await shopFn(post('/api/donate-checkout', { machine: MACHINE, ...auth, amount: 10_000, currency: 'usd', provider: 'stripe' }), ctx)).status, 400);

  // 1. Bank transfer donation
  const bankRes = await shopFn(post('/api/donate-checkout', { machine: MACHINE, ...auth, amount: 100_000, currency: 'vnd', provider: 'bank' }), ctx);
  assert.equal(bankRes.status, 200);
  const bankAns = (await bankRes.json()) as { order: string; bank: { bin: string; account: string; accountName: string }; amount: number; note: string };
  assert.equal(bankAns.bank.account, '0123456789');
  assert.equal(bankAns.amount, 100_000);
  assert.match(bankAns.note, /^HNMODN[A-Z2-9]+$/);

  // 2. PayOS Bank QR donation
  const payosRes = await shopFn(post('/api/donate-checkout', { machine: MACHINE, ...auth, amount: 50_000, currency: 'vnd', provider: 'payos' }), ctx);
  assert.equal(payosRes.status, 200);
  const payosAns = (await payosRes.json()) as { order: string; url: string; qrCode?: string };
  assert.equal(payosAns.url, 'https://pay.payos.vn/web/donatefixture');
  assert.ok(payosAns.qrCode?.startsWith('000201'));
  const payosCall = calls.find(c => c.url === 'https://api-merchant.payos.vn/v2/payment-requests');
  assert.ok(payosCall);
  const payosBody = JSON.parse(payosCall.body) as { description: string; orderCode: number };
  assert.ok(payosBody.description.length <= 9, `PayOS description must be <= 9 chars, got ${payosBody.description}`);
  assert.match(payosBody.description, /^HNDN\d{5}$/);
  assert.ok(Number.isSafeInteger(payosBody.orderCode) && payosBody.orderCode > 0);

  // 3. Stripe "Other" donation — MUST NOT include payment_method_types
  const stripeRes = await shopFn(post('/api/donate-checkout', { machine: MACHINE, ...auth, amount: 250_000, currency: 'vnd', provider: 'stripe' }), ctx);
  assert.equal(stripeRes.status, 200);
  const stripeAns = (await stripeRes.json()) as { order: string; url: string };
  assert.match(stripeAns.url, /^https:\/\/checkout\.stripe\.com\//);
  const stripeCall = calls.find(c => c.url === 'https://api.stripe.com/v1/checkout/sessions');
  assert.ok(stripeCall);
  assert.equal(stripeCall.body.includes('payment_method_types'), false, 'Stripe donation session must not pass payment_method_types');
  const stripeParams = new URLSearchParams(stripeCall.body);
  assert.equal(stripeParams.get('mode'), 'payment');
  assert.equal(stripeParams.get('line_items[0][price_data][currency]'), 'vnd');
  assert.equal(stripeParams.get('line_items[0][price_data][unit_amount]'), '250000');

  // Complete Stripe webhook + PayOS webhook + manual bank confirm
  const stripeEvt = {
    id: 'evt_donate1',
    type: 'checkout.session.completed',
    livemode: false,
    data: {
      object: {
        id: 'cs_test_' + stripeAns.order.replaceAll('-', ''),
        metadata: { hnmo_donation: stripeAns.order },
        client_reference_id: stripeAns.order,
        currency: 'vnd',
        amount_total: 250_000,
        payment_status: 'paid',
        payment_intent: 'pi_donate1',
      },
    },
  };
  const rawEvt = JSON.stringify(stripeEvt);
  const stamp = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', STRIPE_HOOK).update(`${stamp}.${rawEvt}`).digest('hex');
  assert.equal((await webhookFn(new Request('https://hub.example/api/licence-stripe', { method: 'POST', headers: { 'stripe-signature': `t=${stamp},v1=${sig}` }, body: rawEvt }))).status, 200);

  const payosRecord = (await listDonations(store)).find(d => d.id === payosAns.order)!;
  const hookData = { code: '00', orderCode: payosRecord.orderCode!, amount: 50_000, currency: 'VND' };
  const payosHookRes = await webhookFn(new Request('https://hub.example/api/licence-payos', {
    method: 'POST',
    body: JSON.stringify({ code: '00', success: true, data: hookData, signature: payosSignature(hookData, PAYOS.PAYOS_CHECKSUM_KEY) }),
  }));
  assert.equal(payosHookRes.status, 200);

  const markPaidRes = await consolePost(store, 'shop-donation-paid', { donation: bankAns.order });
  assert.equal(markPaidRes.status, 200);

  // Console lists all 3 paid donations beside empty Orders, drops hostName, and issues NO licences anywhere!
  const commerce = (await (await consoleGet(store, 'licence-commerce?page=1')).json()) as {
    shopOrders: unknown[];
    donations: { id: string; status: string; amount: string; request: string | null }[];
  };
  assert.equal(commerce.shopOrders.length, 0);
  assert.equal(commerce.donations.length, 3);
  assert.ok(commerce.donations.every(d => d.status === 'paid'));
  assert.ok(commerce.donations.every(d => !('hostName' in d) && d.request === auth.request));
  const storedDonations = await listDonations(store);
  assert.ok(storedDonations.every(d => !('hostName' in d)));
  assert.ok(storedDonations.every(d => d.receipts?.length === 1 && typeof d.receipts[0].at === 'string' && !Number.isNaN(Date.parse(d.receipts[0].at))));

  assert.equal((await store.list({ prefix: 'licences/' })).blobs.length, 0);
  assert.equal((await store.list({ prefix: 'shop-orders/' })).blobs.length, 0);
  assert.equal((await store.list({ prefix: 'machine-licences/' })).blobs.length, 0);
  assert.equal((await store.list({ prefix: 'shop-ledger/' })).blobs.length, 0);

  // Paid donations cannot be deleted via forget
  assert.equal((await consolePost(store, 'forget', { kind: 'donation', id: bankAns.order })).status, 409);

  // Polling /api/licence confirms host received NO licence
  const pollRes = await requestFn(post('/api/licence', { machine: MACHINE, ...auth }), ctx);
  const pollJson = (await pollRes.json()) as { status: string; licence: string | null };
  assert.equal(pollJson.status, 'open');
  assert.equal(pollJson.licence, null);
});

test('i308 audit fixes: consolePage checkbox/amounts/status copy, malformed provider URLs, and Stripe early-refund/session guards', async (t) => {
  const { store } = setup(t);
  await consolePost(store, 'shop-donate', {
    donate: { ...DEFAULT_DONATE_SETTINGS, enabled: true, methods: { qr: true, transfer: false, other: true } },
  });
  const auth = await ask();
  const request = (await store.get(`requests/${auth.request}`, { type: 'json' })) as Parameters<typeof startDonationCheckout>[1]['request'];

  // Console HTML regressions: checkbox property assignment, escaped /^\d+$/ validation, donation-specific failed/refunded labels
  const html = consolePage(`/c/${process.env.CONSOLE_SLUG}`);
  assert.equal(html.includes('checked:!!checked'), false);
  assert.ok(html.includes('input.checked = !!checked;'));
  assert.ok(html.includes('!/^\\d+$/.test(s)'));
  assert.ok(html.includes("donateStFailed:'Checkout failed'"));
  assert.ok(html.includes("donateStFailed:'Tạo thanh toán lỗi'"));
  assert.ok(html.includes("donateStRefunded:'Refunded'"));
  assert.ok(html.includes("donateStRefunded:'Đã hoàn tiền'"));
  assert.ok(html.includes("donateStandalone:'standalone'"));
  assert.ok(html.includes("donateStandalone:'độc lập'"));
  assert.equal(html.includes('d.hostName'), false);

  // Malformed provider URLs throw ShopError('checkout', 502) instead of raw TypeError
  const badStripeFetch = (async () => Response.json({ id: 'cs_test_badurl1', url: 'not a valid url', livemode: false })) as typeof fetch;
  await assert.rejects(
    () => startDonationCheckout(store, { machine: MACHINE, request, amount: 50_000, currency: 'vnd', provider: 'stripe' }, badStripeFetch),
    (err: unknown) => err instanceof ShopError && err.code === 'checkout' && err.status === 502,
  );
  const badPayosFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body ?? '{}')) as { orderCode: number; amount: number };
    return Response.json({ code: '00', data: { checkoutUrl: ':::bad:::', orderCode: sent.orderCode, amount: sent.amount } });
  }) as typeof fetch;
  await assert.rejects(
    () => startDonationCheckout(store, { machine: MACHINE, request, amount: 50_000, currency: 'vnd', provider: 'payos' }, badPayosFetch),
    (err: unknown) => err instanceof ShopError && err.code === 'checkout' && err.status === 502,
  );

  // Stripe session conflict & early refund idempotency (preserve original refundedAt)
  const donationId = '11111111-1111-4111-8111-111111111111';
  const t1 = new Date('2026-12-20T01:00:00.000Z');
  const t2 = new Date('2026-12-20T02:00:00.000Z');
  await store.setJSON(`donations/${donationId}`, {
    id: donationId,
    at: t1.toISOString(),
    machine: MACHINE,
    request: auth.request,
    currency: 'vnd',
    amount: 50_000,
    provider: 'stripe',
    status: 'pending',
  });
  await rememberDonationEarlyRefund(store, 'pi_early1', t1);
  const stripeCfg = { apiKey: STRIPE_KEY, webhookKey: STRIPE_HOOK, live: false };
  const evtObj = {
    id: 'cs_test_winner1',
    metadata: { hnmo_donation: donationId },
    currency: 'vnd',
    amount_total: 50_000,
    payment_status: 'paid',
    payment_intent: 'pi_early1',
  };
  assert.equal(await applyDonationStripeEvent(store, 'checkout.session.completed', evtObj, stripeCfg, t1), 'applied');
  assert.equal(await applyDonationStripeEvent(store, 'checkout.session.completed', evtObj, stripeCfg, t2), 'applied');
  assert.equal(
    await applyDonationStripeEvent(store, 'checkout.session.completed', { ...evtObj, id: 'cs_test_other2' }, stripeCfg, t2),
    'ignored',
  );
  const after = (await readDonation(store, donationId))!;
  assert.equal(after.status, 'refunded');
  assert.equal(after.refundedAt, t1.toISOString());
  assert.equal(after.sessionId, 'cs_test_winner1');
  assert.equal(await store.get('donate-refs/session/cs_test_other2'), null);
});

test('i308: standalone donation leaves requests/ untouched; invalid auth, missing machine, and shop routes fail closed', async (t) => {
  const { store } = setup(t);
  await consolePost(store, 'shop-bank', { bank: { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN DONATE', notePrefix: 'HNMO' } });
  await consolePost(store, 'shop-donate', {
    donate: { ...DEFAULT_DONATE_SETTINGS, enabled: true, methods: { qr: true, transfer: true, other: true } },
  });

  // Missing, empty, and malformed machine IDs rejected with 400
  for (const badBody of [
    { amount: 50_000, currency: 'vnd', provider: 'bank' },
    { machine: '', amount: 50_000, currency: 'vnd', provider: 'bank' },
    { machine: 'not-hex!', amount: 50_000, currency: 'vnd', provider: 'bank' },
    { machine: '1234', amount: 50_000, currency: 'vnd', provider: 'bank' },
  ]) {
    assert.equal((await shopFn(post('/api/donate-checkout', badBody), ctx)).status, 400);
  }

  // Standalone donation without request/token succeeds and never touches requests/
  const standaloneRes = await shopFn(post('/api/donate-checkout', {
    machine: MACHINE,
    amount: 50_000,
    currency: 'vnd',
    provider: 'bank',
  }), ctx);
  assert.equal(standaloneRes.status, 200);
  const standaloneAns = (await standaloneRes.json()) as { order: string };
  const record = (await readDonation(store, standaloneAns.order))!;
  assert.equal(record.request, undefined);
  assert.equal('hostName' in record, false);
  assert.equal((await store.list({ prefix: 'requests/' })).blobs.length, 0);

  const commerce = (await (await consoleGet(store, 'licence-commerce?page=1')).json()) as {
    donations: { id: string; request: string | null }[];
  };
  const listed = commerce.donations.find(d => d.id === standaloneAns.order)!;
  assert.equal(listed.request, null);
  assert.equal('hostName' in listed, false);

  // Supplying request or token enforces strict authenticRequest validation
  const auth = await ask();
  assert.equal((await shopFn(post('/api/donate-checkout', { machine: MACHINE, request: auth.request, token: 'wrong-token'.padEnd(32, 'z'), amount: 50_000, currency: 'vnd', provider: 'bank' }), ctx)).status, 404);
  assert.equal((await shopFn(post('/api/donate-checkout', { machine: MACHINE, request: auth.request, amount: 50_000, currency: 'vnd', provider: 'bank' }), ctx)).status, 404);
  assert.equal((await shopFn(post('/api/donate-checkout', { machine: MACHINE, token: auth.token, amount: 50_000, currency: 'vnd', provider: 'bank' }), ctx)).status, 404);
  assert.equal((await shopFn(post('/api/donate-checkout', { machine: 'aaaaaaaaaaaaaaaa', request: auth.request, token: auth.token, amount: 50_000, currency: 'vnd', provider: 'bank' }), ctx)).status, 404);

  // Shop checkout and trial still require authentic request/token
  assert.equal((await shopFn(post('/api/licence-checkout', { machine: MACHINE, packageId: 'starter-month', currency: 'vnd', provider: 'bank' }), ctx)).status, 404);
  assert.equal((await shopFn(post('/api/licence-trial', { machine: MACHINE, folder: 'abcd1234abcd1234' }), ctx)).status, 404);
});

test('i308: rejects non-integer amounts, amounts above max, and Stripe below 20,000 VND while allowing 20k Stripe and 10k PayOS/bank', async (t) => {
  const { store } = setup(t);
  await consolePost(store, 'shop-bank', { bank: { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN DONATE', notePrefix: 'HNMO' } });
  await consolePost(store, 'shop-donate', {
    donate: { ...DEFAULT_DONATE_SETTINGS, enabled: true, methods: { qr: true, transfer: true, other: true } },
  });

  // Non-integer and over-max amounts rejected via HTTP
  for (const badAmount of [50_000.5, '50000abc', '50000', Number.NaN, Number.POSITIVE_INFINITY, MAX_DONATE_VND + 1]) {
    const res = await shopFn(post('/api/donate-checkout', { machine: MACHINE, amount: badAmount, currency: 'vnd', provider: 'bank' }), { ip: `203.0.113.${Math.floor(Math.random() * 200) + 1}` });
    assert.equal(res.status, 400, `expected 400 for amount ${String(badAmount)}`);
  }
  // Direct call catches real NaN / Infinity before JSON serialization
  for (const badAmount of [Number.NaN, Number.POSITIVE_INFINITY, 50_000.5, '50000abc', MAX_DONATE_VND + 1]) {
    await assert.rejects(
      () => startDonationCheckout(store, { machine: MACHINE, amount: badAmount, currency: 'vnd', provider: 'bank' }),
      (err: unknown) => err instanceof ShopError && err.code === 'amount' && err.status === 400,
    );
  }

  // Stripe card minimum is 20,000 VND
  for (const low of [10_000, 19_999]) {
    const res = await shopFn(post('/api/donate-checkout', { machine: 'bbbbbbbbbbbbbbbb', amount: low, currency: 'vnd', provider: 'stripe' }), { ip: '198.51.100.1' });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: string; minCardVnd?: number };
    assert.equal(body.error, 'card-minimum');
    assert.equal(body.minCardVnd, STRIPE_MIN_DONATION_VND);
  }

  // Stripe 20,000 VND accepted; PayOS & Bank 10,000 VND accepted
  assert.equal((await shopFn(post('/api/donate-checkout', { machine: 'cccccccccccccccc', amount: 20_000, currency: 'vnd', provider: 'stripe' }), { ip: '198.51.100.2' })).status, 200);
  assert.equal((await shopFn(post('/api/donate-checkout', { machine: 'dddddddddddddddd', amount: 10_000, currency: 'vnd', provider: 'payos' }), { ip: '198.51.100.3' })).status, 200);
  assert.equal((await shopFn(post('/api/donate-checkout', { machine: 'eeeeeeeeeeeeeeee', amount: 10_000, currency: 'vnd', provider: 'bank' }), { ip: '198.51.100.4' })).status, 200);
});

test('i308: per-machine and hashed per-IP daily rate limits cap donate-checkout with Retry-After', async (t) => {
  const { store } = setup(t);
  await consolePost(store, 'shop-bank', { bank: { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN DONATE', notePrefix: 'HNMO' } });
  await consolePost(store, 'shop-donate', {
    donate: { ...DEFAULT_DONATE_SETTINGS, enabled: true, methods: { qr: true, transfer: true, other: true } },
  });

  // Per-machine limit (distinct IPs so IP cap is never hit)
  for (let i = 0; i < CHECKOUTS_PER_DAY; i++) {
    const res = await shopFn(post('/api/donate-checkout', { machine: MACHINE, amount: 10_000, currency: 'vnd', provider: 'bank' }), { ip: `192.0.2.${i + 1}` });
    assert.equal(res.status, 200);
  }
  const machineCapRes = await shopFn(post('/api/donate-checkout', { machine: MACHINE, amount: 10_000, currency: 'vnd', provider: 'bank' }), { ip: '192.0.2.250' });
  assert.equal(machineCapRes.status, 429);
  assert.ok(Number(machineCapRes.headers.get('retry-after')) >= 1);

  // Per-IP daily cap (rotating valid machine IDs from one IP)
  const sharedIp = '198.51.100.77';
  for (let i = 0; i < DONATE_IP_CHECKOUTS_PER_DAY; i++) {
    const rotatingMachine = (i + 1).toString(16).padStart(16, '0');
    const res = await shopFn(post('/api/donate-checkout', { machine: rotatingMachine, amount: 10_000, currency: 'vnd', provider: 'bank' }), { ip: sharedIp });
    assert.equal(res.status, 200);
  }
  const ipCapRes = await shopFn(post('/api/donate-checkout', { machine: 'ffffffffffffffff', amount: 10_000, currency: 'vnd', provider: 'bank' }), { ip: sharedIp });
  assert.equal(ipCapRes.status, 429);
  assert.ok(Number(ipCapRes.headers.get('retry-after')) >= 1);

  // Raw IP must never be stored in limit bucket keys or values
  const limitBlobs = (await store.list({ prefix: 'limits/' })).blobs;
  assert.ok(limitBlobs.length > 0);
  for (const blob of limitBlobs) {
    assert.equal(blob.key.includes(sharedIp), false);
    const val = String((await store.get(blob.key)) ?? '');
    assert.equal(val.includes(sharedIp), false);
  }
});

test('i308: listDonations uses bounded index without scanning donations/ and forget removes index entries', async (t) => {
  const { store } = setup(t);
  await consolePost(store, 'shop-bank', { bank: { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN DONATE', notePrefix: 'HNMO' } });
  await consolePost(store, 'shop-donate', {
    donate: { ...DEFAULT_DONATE_SETTINGS, enabled: true, methods: { qr: true, transfer: true, other: true } },
  });

  const baseMs = Date.parse('2026-12-19T00:00:00.000Z');
  const index: { id: string; at: string }[] = [];
  for (let i = 0; i < MAX_RECENT_DONATIONS; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const at = new Date(baseMs + i * 1000).toISOString();
    await store.setJSON(`donations/${id}`, {
      id,
      at,
      machine: MACHINE,
      currency: 'vnd',
      amount: 10_000,
      provider: 'bank',
      status: 'awaiting-transfer',
    });
    index.unshift({ id, at });
  }
  await store.setJSON('donate-index/recent', index);
  // Seed an extra older unindexed donation blob
  const olderId = '00000000-0000-4000-8000-999999999999';
  await store.setJSON(`donations/${olderId}`, {
    id: olderId,
    at: new Date(baseMs - 60_000).toISOString(),
    machine: MACHINE,
    currency: 'vnd',
    amount: 10_000,
    provider: 'bank',
    status: 'awaiting-transfer',
  });

  // Adding a new donation via checkout keeps index capped at MAX_RECENT_DONATIONS and newest first
  const newestTime = new Date(baseMs + MAX_RECENT_DONATIONS * 2000);
  const newestAns = await startDonationCheckout(store, { machine: MACHINE, amount: 25_000, currency: 'vnd', provider: 'bank' }, fetch, process.env, newestTime);
  const updatedIndex = (await store.get('donate-index/recent', { type: 'json' })) as { id: string; at: string }[];
  assert.equal(updatedIndex.length, MAX_RECENT_DONATIONS);
  assert.equal(updatedIndex[0].id, newestAns.order);

  // listDonations must NOT invoke store.list when the index exists
  let listCalls = 0;
  const origList = store.list.bind(store);
  store.list = ((opts?: Parameters<typeof store.list>[0]) => {
    listCalls++;
    return origList(opts);
  }) as typeof store.list;

  const rows = await listDonations(store, newestTime);
  assert.equal(listCalls, 0);
  assert.equal(rows.length, MAX_RECENT_DONATIONS);
  assert.equal(rows[0].id, newestAns.order);

  // Deleting an unpaid donation via console forget removes it from both storage and index
  const delRes = await consolePost(store, 'forget', { kind: 'donation', id: newestAns.order });
  assert.equal(delRes.status, 200);
  assert.equal(await readDonation(store, newestAns.order), null);
  const afterDelIndex = (await store.get('donate-index/recent', { type: 'json' })) as { id: string; at: string }[];
  assert.equal(afterDelIndex.some(e => e.id === newestAns.order), false);
});

test('i308: /?donation=... return page renders EN/VI thank-you without claiming receipt and ignores bad order refs', () => {
  const indexHtml = readFileSync(join(import.meta.dirname, '..', 'public', 'index.html'), 'utf8');
  const showcaseJs = readFileSync(join(import.meta.dirname, '..', 'public', 'showcase.js'), 'utf8');
  assert.match(indexHtml, /data-donation-banner[^>]*hidden/);
  assert.match(indexHtml, /data-donation-text/);

  const runReturn = (search: string, navLang = 'en-US') => {
    const listeners: Record<string, Array<() => void>> = {};
    const textEl = { textContent: '' };
    const bannerEl = {
      hidden: true,
      querySelector: (sel: string) => (sel === '[data-donation-text]' ? textEl : null),
    };
    const langBtn = {
      hidden: true,
      lang: 'vi',
      textContent: 'Tiếng Việt',
      addEventListener: (ev: string, fn: () => void) => { (listeners[ev] ??= []).push(fn); },
      click: () => { for (const fn of listeners.click ?? []) fn(); },
    };
    const sandbox = {
      document: {
        documentElement: { lang: 'en' },
        querySelector: (sel: string) => {
          if (sel === '[data-language]') return langBtn;
          if (sel === '[data-donation-banner]') return bannerEl;
          return null;
        },
        querySelectorAll: () => [],
        getElementById: () => null,
      },
      navigator: { language: navLang },
      location: { origin: 'https://hnmo.au', search },
      URL,
      URLSearchParams,
      localStorage: { getItem: () => null, setItem: () => {} },
      fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    };
    vm.runInContext(showcaseJs, vm.createContext(sandbox));
    return { bannerEl, textEl, langBtn };
  };

  const receiptClaim = /\breceived\b|đã\s+nhận|nhận\s+được|\bda\s+nhan\b|\bnhan\s+duoc\b/i;
  const orderId = '11111111-2222-4333-8444-555555555555';

  // Absent ?donation keeps banner hidden
  assert.equal(runReturn('').bannerEl.hidden, true);

  // ?donation=paid renders EN and switches to VI without receipt claims
  const paid = runReturn(`?donation=paid&order=${orderId}`);
  assert.equal(paid.bannerEl.hidden, false);
  assert.match(paid.textEl.textContent, /Thank you for starting a donation/i);
  assert.ok(paid.textEl.textContent.includes(orderId));
  assert.doesNotMatch(paid.textEl.textContent, receiptClaim);
  paid.langBtn.click();
  assert.match(paid.textEl.textContent, /Cảm ơn bạn đã bắt đầu lượt ủng hộ/i);
  assert.ok(paid.textEl.textContent.includes(orderId));
  assert.doesNotMatch(paid.textEl.textContent, receiptClaim);

  // ?donation=cancelled renders EN/VI without receipt claims
  const cancelled = runReturn(`?donation=cancelled&order=${orderId}`);
  assert.equal(cancelled.bannerEl.hidden, false);
  assert.match(cancelled.textEl.textContent, /cancelled/i);
  assert.doesNotMatch(cancelled.textEl.textContent, receiptClaim);
  cancelled.langBtn.click();
  assert.match(cancelled.textEl.textContent, /huỷ/i);
  assert.doesNotMatch(cancelled.textEl.textContent, receiptClaim);

  // Malformed order param is ignored
  const badOrder = runReturn('?donation=paid&order=<script>alert(1)</script>');
  assert.equal(badOrder.bannerEl.hidden, false);
  assert.equal(badOrder.textEl.textContent.includes('<script>'), false);
});

test('i308: POST /api/donate-checkout honors idempotencyKey, refuses mismatched amount/provider, and preserves keyless 1.0.8 calls', async (t) => {
  const { store, calls } = setup(t);
  await consolePost(store, 'shop-bank', { bank: { bin: '970436', account: '0123456789', accountName: 'NGUYEN VAN DONATE', notePrefix: 'HNMO' } });
  await consolePost(store, 'shop-donate', {
    donate: { ...DEFAULT_DONATE_SETTINGS, enabled: true, methods: { qr: true, transfer: true, other: true }, amounts: [50_000, 100_000] },
  });

  // 1. Repeated Bank request with the same idempotencyKey returns the first pending donation.
  const bankKey = 'idem_bank_0001';
  const bankFirstRes = await shopFn(post('/api/donate-checkout', {
    machine: MACHINE,
    amount: 50_000,
    currency: 'vnd',
    provider: 'bank',
    idempotencyKey: bankKey,
  }), { ip: '198.51.100.10' });
  assert.equal(bankFirstRes.status, 200);
  const bankFirst = (await bankFirstRes.json()) as { order: string; note: string; amount: number };

  const bankRetryRes = await shopFn(post('/api/donate-checkout', {
    machine: MACHINE,
    amount: 50_000,
    currency: 'vnd',
    provider: 'bank',
    idempotencyKey: bankKey,
  }), { ip: '198.51.100.10' });
  assert.equal(bankRetryRes.status, 200);
  const bankRetry = (await bankRetryRes.json()) as { order: string; note: string; amount: number };
  assert.deepEqual(bankRetry, bankFirst);

  // 2. Repeated PayOS and Stripe requests with the same key return the original checkout without calling the provider again.
  const payosKey = 'idem_payos_0001';
  const payosFirst = (await (await shopFn(post('/api/donate-checkout', {
    machine: MACHINE,
    amount: 100_000,
    currency: 'vnd',
    provider: 'payos',
    idempotencyKey: payosKey,
  }), { ip: '198.51.100.11' })).json()) as { order: string; url: string; qrCode?: string };
  const payosCallsAfterFirst = calls.filter(c => c.url.includes('payos.vn')).length;
  const payosRetry = (await (await shopFn(post('/api/donate-checkout', {
    machine: MACHINE,
    amount: 100_000,
    currency: 'vnd',
    provider: 'payos',
    idempotencyKey: payosKey,
  }), { ip: '198.51.100.11' })).json()) as { order: string; url: string; qrCode?: string };
  assert.deepEqual(payosRetry, payosFirst);
  assert.equal(calls.filter(c => c.url.includes('payos.vn')).length, payosCallsAfterFirst);

  const stripeKey = 'idem_stripe_0001';
  const stripeFirst = (await (await shopFn(post('/api/donate-checkout', {
    machine: MACHINE,
    amount: 250_000,
    currency: 'vnd',
    provider: 'stripe',
    idempotencyKey: stripeKey,
  }), { ip: '198.51.100.12' })).json()) as { order: string; url: string };
  const stripeCallsAfterFirst = calls.filter(c => c.url.includes('stripe.com')).length;
  const stripeRetry = (await (await shopFn(post('/api/donate-checkout', {
    machine: MACHINE,
    amount: 250_000,
    currency: 'vnd',
    provider: 'stripe',
    idempotencyKey: stripeKey,
  }), { ip: '198.51.100.12' })).json()) as { order: string; url: string };
  assert.deepEqual(stripeRetry, stripeFirst);
  assert.equal(calls.filter(c => c.url.includes('stripe.com')).length, stripeCallsAfterFirst);

  // Only 3 donations were created despite 6 calls.
  assert.equal((await listDonations(store)).length, 3);

  // 3. Same key with another amount OR another provider is refused (409) without creating a donation or calling providers.
  const wrongAmountRes = await shopFn(post('/api/donate-checkout', {
    machine: MACHINE,
    amount: 75_000,
    currency: 'vnd',
    provider: 'bank',
    idempotencyKey: bankKey,
  }), { ip: '198.51.100.13' });
  assert.equal(wrongAmountRes.status, 409);
  assert.equal(((await wrongAmountRes.json()) as { error: string }).error, 'idempotency-conflict');

  const wrongProviderRes = await shopFn(post('/api/donate-checkout', {
    machine: MACHINE,
    amount: 100_000,
    currency: 'vnd',
    provider: 'stripe',
    idempotencyKey: payosKey,
  }), { ip: '198.51.100.14' });
  assert.equal(wrongProviderRes.status, 409);
  assert.equal(calls.filter(c => c.url.includes('stripe.com')).length, stripeCallsAfterFirst);
  assert.equal((await listDonations(store)).length, 3);

  // Same key is also refused once the donation is no longer pending (e.g. paid).
  assert.equal((await consolePost(store, 'shop-donation-paid', { donation: bankFirst.order })).status, 200);
  const afterPaidRes = await shopFn(post('/api/donate-checkout', {
    machine: MACHINE,
    amount: 50_000,
    currency: 'vnd',
    provider: 'bank',
    idempotencyKey: bankKey,
  }), { ip: '198.51.100.15' });
  assert.equal(afterPaidRes.status, 409);

  // 4. Malformed idempotencyKey returns 400; another machine can reuse the same key string independently.
  const otherMachineA = 'fedcba9876543210';
  const otherMachineB = '0011223344556677';
  assert.equal((await shopFn(post('/api/donate-checkout', {
    machine: otherMachineA,
    amount: 50_000,
    currency: 'vnd',
    provider: 'bank',
    idempotencyKey: 'short',
  }), { ip: '198.51.100.16' })).status, 400);
  assert.equal((await shopFn(post('/api/donate-checkout', {
    machine: otherMachineA,
    amount: 50_000,
    currency: 'vnd',
    provider: 'bank',
    idempotencyKey: '../escape',
  }), { ip: '198.51.100.17' })).status, 400);

  const otherMachineRes = await shopFn(post('/api/donate-checkout', {
    machine: otherMachineA,
    amount: 75_000,
    currency: 'vnd',
    provider: 'bank',
    idempotencyKey: bankKey,
  }), { ip: '198.51.100.18' });
  assert.equal(otherMachineRes.status, 200);
  const otherMachine = (await otherMachineRes.json()) as { order: string };
  assert.notEqual(otherMachine.order, bankFirst.order);

  // 5. Requests without idempotencyKey (1.0.8 clients) continue creating distinct pending donations.
  const noKeyOne = (await (await shopFn(post('/api/donate-checkout', {
    machine: otherMachineB,
    amount: 50_000,
    currency: 'vnd',
    provider: 'bank',
  }), { ip: '198.51.100.19' })).json()) as { order: string };
  const noKeyTwo = (await (await shopFn(post('/api/donate-checkout', {
    machine: otherMachineB,
    amount: 50_000,
    currency: 'vnd',
    provider: 'bank',
  }), { ip: '198.51.100.20' })).json()) as { order: string };
  assert.notEqual(noKeyOne.order, noKeyTwo.order);
  assert.equal((await listDonations(store)).length, 6);
});

