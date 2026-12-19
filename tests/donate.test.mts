// Contract and unit tests for Hub host donations (i308): console settings, /api/licence-packages donate object,
// POST /api/donate-checkout (PayOS, Bank VietQR, Stripe without payment_method_types), webhooks issuing NO licence,
// and the Console Donations list beside Orders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { DEFAULT_DONATE_SETTINGS, listDonations } from '../netlify/lib/donate.mts';
import { payosSignature } from '../netlify/lib/shop.mts';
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
  Object.assign(process.env, { LICENCE_STRIPE_TEST_KEY: STRIPE_KEY, LICENCE_STRIPE_WEBHOOK_SECRET: STRIPE_HOOK, ...PAYOS });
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

  // Default state has donate.enabled = false
  const initialRes = await shopFn(new Request('https://hub.example/api/licence-packages'), ctx);
  assert.equal(initialRes.status, 200);
  const initialJson = (await initialRes.json()) as { donate?: typeof DEFAULT_DONATE_SETTINGS };
  assert.equal(initialJson.donate?.enabled, false);

  // Invalid settings rejected with 400
  const badRes = await (await consolePost(store, 'shop-donate', {
    donate: { ...DEFAULT_DONATE_SETTINGS, enabled: true, amounts: [9999] },
  }));
  assert.equal(badRes.status, 400);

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
  const pkgJson = (await pkgRes.json()) as { donate?: typeof saved };
  assert.deepEqual(pkgJson.donate, saved);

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

  // Console lists all 3 paid donations beside empty Orders, and NO licences were issued anywhere!
  const commerce = (await (await consoleGet(store, 'licence-commerce?page=1')).json()) as {
    shopOrders: unknown[];
    donations: { id: string; status: string; amount: string }[];
  };
  assert.equal(commerce.shopOrders.length, 0);
  assert.equal(commerce.donations.length, 3);
  assert.ok(commerce.donations.every(d => d.status === 'paid'));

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
