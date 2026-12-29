// STRIPE-HUB-01 + STRIPE-CONFORMANCE-01: Hub Stripe live/test keys, config/payment-policy toggle (fail-closed false in both modes),
// CAS revision, mode-switch guard, mixed-mode rejection, replay <= 300s, atomic event.id ledger, and in-flight webhook audit.
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { readFeaturePolicy } from '../netlify/lib/features.mts';
import { useStoreForTests, type RequestRecord } from '../netlify/lib/hub.mts';
import {
  isStripeCheckoutEnabled,
  PaymentPolicyError,
  readPaymentPolicy,
  readPaymentPolicyAudit,
  savePaymentPolicyWithAudit,
} from '../netlify/lib/payment-policy.mts';
import {
  applyStripeEvent,
  authenticStripeEvent,
  DEFAULT_CATALOGUE,
  detectStripeKeyMismatch,
  paymentStatus,
  providers,
  readCatalogue,
  saveCatalogue,
  startCheckout,
  stripeSettings,
} from '../netlify/lib/shop.mts';
import licenceStripeFn from '../netlify/functions/licence-stripe.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.150' };
const MACHINE = '1234567890abcdef';

function signStripeWebhook(raw: string, secret: string, tsSec: number): string {
  const sig = createHmac('sha256', secret).update(`${tsSec}.${raw}`).digest('hex');
  return `t=${tsSec},v1=${sig}`;
}

test('STRIPE-CONFORMANCE-01 STR-01/08: fail-closed false in BOTH test and live modes, stripe_disabled checkout, CAS revision, and enforceFeatureGates=false', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const testEnv: NodeJS.ProcessEnv = {
    HNMO_ALLOW_TEST_PAYMENTS: '1',
    LICENCE_STRIPE_TEST_KEY: 'sk_test_abc123',
    LICENCE_STRIPE_WEBHOOK_SECRET: 'whsec_test123',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_pub123',
  };
  const liveEnv: NodeJS.ProcessEnv = {
    STRIPE_SECRET_KEY: 'sk_live_abc123',
    STRIPE_WEBHOOK_SECRET: 'whsec_live123',
    STRIPE_PUBLISHABLE_KEY: 'pk_live_pub123',
  };

  const sTest = stripeSettings(testEnv);
  const sLive = stripeSettings(liveEnv);
  assert.ok(sTest && !sTest.live);
  assert.ok(sLive && sLive.live);

  // Default config/payment-policy is fail-closed false in BOTH test and live modes
  const initial = await readPaymentPolicy(store);
  assert.equal(initial.schemaVersion, 1);
  assert.equal(initial.scope, 'hub');
  assert.equal(initial.enabled, false);
  assert.equal(initial.stripeEnabled, false);
  assert.equal(initial.explicit, false);
  assert.equal(initial.enforceFeatureGates, false);
  assert.equal(initial.webhookReplayWindowSeconds, 300);
  assert.equal(initial.inFlightWebhookHandling, 'verify-and-record');
  assert.equal(await isStripeCheckoutEnabled(store, sTest), false);
  assert.equal(await isStripeCheckoutEnabled(store, sLive), false);
  assert.equal((await providers(store, testEnv)).stripe, false);
  assert.equal((await providers(store, liveEnv)).stripe, false);
  assert.equal((await paymentStatus(store, liveEnv)).stripePublishableKeyPresent, true);

  // Checkout refuses with 503 stripe_disabled when OFF
  await saveCatalogue(store, DEFAULT_CATALOGUE.map(p => p.id === 'pro-month' || p.kind === 'plan' ? { ...p, active: true, prices: { ...p.prices, usd: p.prices.usd ?? 1500 } } : p));
  const pkg = (await readCatalogue(store)).find(p => p.kind === 'plan' && p.active && p.prices.usd);
  assert.ok(pkg);

  const reqRes = await requestFn(new Request('https://hnmo.au/api/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE, name: 'Host', players: 10, token: 't'.repeat(32) }),
  }), CTX);
  const { request: requestId } = (await reqRes.json()) as { request: string };
  const requestRecord = (await store.get(`requests/${requestId}`, { type: 'json' })) as RequestRecord;
  assert.ok(requestRecord);

  await assert.rejects(
    () => startCheckout(store, {
      packageId: pkg.id,
      machine: MACHINE,
      legacyMachine: null,
      toMachine: null,
      request: requestRecord,
      currency: 'usd',
      provider: 'stripe',
    }, fetch, liveEnv, new Date()),
    (err: { status?: number; message?: string }) => err.status === 503 && err.message === 'stripe_disabled',
  );

  // Enable with CAS expectedRevision = 0 -> revision becomes 1
  const saved = await savePaymentPolicyWithAudit(store, true, 'device-owner-1', new Date(), { expectedRevision: 0 });
  assert.equal(saved.policy.enabled, true);
  assert.equal(saved.policy.revision, 1);
  assert.equal(saved.audit[0].before, false);
  assert.equal(saved.audit[0].after, true);
  assert.equal((await providers(store, liveEnv)).stripe, true);

  // Stale expectedRevision = 0 -> 409 revision_conflict
  await assert.rejects(
    () => savePaymentPolicyWithAudit(store, false, 'device-owner-1', new Date(), { expectedRevision: 0 }),
    (err: unknown) => err instanceof PaymentPolicyError && err.status === 409 && err.code === 'revision_conflict',
  );

  // Replay window > 300s rejected
  await assert.rejects(
    () => savePaymentPolicyWithAudit(store, false, 'device-owner-1', new Date(), { expectedRevision: 1, webhookReplayWindowSeconds: 301 }),
    (err: unknown) => err instanceof PaymentPolicyError && err.status === 400 && err.code === 'invalid_replay_window',
  );

  // Strictly keep enforceFeatureGates = false
  assert.equal((await readFeaturePolicy(store)).enforceFeatureGates, false);
});

test('STRIPE-CONFORMANCE-01 STR-03: rejects test/live key mixing and enforces confirmModeSwitch when enabled', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const mixedEnv: NodeJS.ProcessEnv = {
    STRIPE_SECRET_KEY: 'sk_live_abc123',
    STRIPE_WEBHOOK_SECRET: 'whsec_live123',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_wrong123',
  };
  assert.equal(detectStripeKeyMismatch(mixedEnv), 'mode_mismatch');
  assert.equal(stripeSettings(mixedEnv), null);

  const testSecretInLiveVar: NodeJS.ProcessEnv = {
    STRIPE_SECRET_KEY: 'sk_test_wrong123',
    STRIPE_WEBHOOK_SECRET: 'whsec_live123',
  };
  assert.equal(detectStripeKeyMismatch(testSecretInLiveVar), 'mode_mismatch');
  assert.equal(stripeSettings(testSecretInLiveVar), null);

  // Switching mode while enabled=true requires confirmModeSwitch
  await assert.rejects(
    () => savePaymentPolicyWithAudit(store, true, 'device-owner-1', new Date(), { mode: 'live', expectedRevision: 0 }),
    (err: unknown) => err instanceof PaymentPolicyError && err.status === 400 && err.code === 'confirm_mode_switch_required',
  );

  const switched = await savePaymentPolicyWithAudit(store, true, 'device-owner-1', new Date(), {
    mode: 'live',
    expectedRevision: 0,
    confirmModeSwitch: 'SWITCH TO LIVE',
  });
  assert.equal(switched.policy.mode, 'live');
  assert.equal(switched.audit[0].action, 'mode-switched');
});

test('STRIPE-CONFORMANCE-01 STR-05/06/08: replay <= 300s, atomic stripe-events/<event.id>, and in-flight webhook audit while disabled', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const prevSec = process.env.STRIPE_SECRET_KEY;
  const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
  const prevPub = process.env.STRIPE_PUBLISHABLE_KEY;
  process.env.STRIPE_SECRET_KEY = 'sk_live_abc123';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_live123';
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_live_pub123';
  t.after(() => {
    if (prevSec === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = prevSec;
    if (prevWh === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = prevWh;
    if (prevPub === undefined) delete process.env.STRIPE_PUBLISHABLE_KEY; else process.env.STRIPE_PUBLISHABLE_KEY = prevPub;
  });

  const nowMs = Date.now();
  const staleRaw = JSON.stringify({ id: 'evt_stale_1', type: 'checkout.session.completed', livemode: true, data: { object: {} } });
  const staleSig = signStripeWebhook(staleRaw, 'whsec_live123', Math.floor(nowMs / 1000) - 301);
  assert.equal(authenticStripeEvent(staleRaw, staleSig, 'whsec_live123', nowMs, 300), false);

  const settings = stripeSettings()!;
  const donationId = '11111111-1111-4111-8111-111111111111';
  await store.setJSON(`donations/${donationId}`, {
    id: donationId,
    at: new Date(nowMs).toISOString(),
    machine: MACHINE,
    amount: 500,
    currency: 'usd',
    provider: 'stripe',
    status: 'pending',
    sessionId: 'cs_live_123456',
  });
  const eventPayload = {
    id: 'evt_idemp_001',
    type: 'checkout.session.completed',
    livemode: true,
    data: {
      object: {
        id: 'cs_live_123456',
        payment_status: 'paid',
        currency: 'usd',
        amount_total: 500,
        metadata: { hnmo_donation: donationId },
      },
    },
  };
  // Disabled policy (enabled: false) still verifies and processes in-flight webhooks with receivedWhileDisabled audit
  const raw = JSON.stringify(eventPayload);
  const sig = signStripeWebhook(raw, 'whsec_live123', Math.floor(Date.now() / 1000));
  const res1 = await licenceStripeFn(new Request('https://hnmo.au/api/licence-stripe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': sig },
    body: raw,
  }));
  assert.equal(res1.status, 200);
  const json1 = (await res1.json()) as { ok: boolean; receivedWhileDisabled?: boolean };
  assert.equal(json1.ok, true);
  assert.equal(json1.receivedWhileDisabled, true);

  // Atomic event.id marker exists and duplicate delivery is idempotent
  const marker = (await store.get('stripe-events/evt_idemp_001', { type: 'json' })) as { status?: string } | null;
  assert.equal(marker?.status, 'applied');
  assert.equal(await applyStripeEvent(store, eventPayload, settings), 'applied');

  const audit = await readPaymentPolicyAudit(store);
  assert.equal(audit[0]?.action, 'webhook-in-flight-while-disabled');
  assert.equal(audit[0]?.receivedWhileDisabled, true);
  assert.equal(audit[0]?.eventId, 'evt_idemp_001');
});
