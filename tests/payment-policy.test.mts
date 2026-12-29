// STRIPE-HUB-01: Hub Stripe live keys & config/payment-policy toggle (default false/safe, CAS + audit).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { readFeaturePolicy } from '../netlify/lib/features.mts';
import { useStoreForTests, type RequestRecord } from '../netlify/lib/hub.mts';
import {
  isStripeCheckoutEnabled,
  readPaymentPolicy,
  savePaymentPolicyWithAudit,
} from '../netlify/lib/payment-policy.mts';
import { DEFAULT_CATALOGUE, paymentStatus, providers, readCatalogue, saveCatalogue, startCheckout, stripeSettings } from '../netlify/lib/shop.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.150' };
const MACHINE = '1234567890abcdef';

test('STRIPE-HUB-01 live keys default Stripe OFF until config/payment-policy enables it via CAS + audit, keeping enforceFeatureGates=false', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const liveEnv: NodeJS.ProcessEnv = {
    STRIPE_SECRET_KEY: 'sk_live_abc123',
    STRIPE_WEBHOOK_SECRET: 'whsec_live123',
    STRIPE_PUBLISHABLE_KEY: 'pk_live_pub123',
  };

  const s = stripeSettings(liveEnv);
  assert.ok(s);
  assert.equal(s.live, true);
  assert.equal(s.publishableKey, 'pk_live_pub123');

  // Default config/payment-policy is false/safe -> providers.stripe = false
  assert.equal((await readPaymentPolicy(store)).stripeEnabled, false);
  assert.equal(await isStripeCheckoutEnabled(store, s), false);
  assert.equal((await providers(store, liveEnv)).stripe, false);
  assert.equal((await paymentStatus(store, liveEnv)).stripePublishableKeyPresent, true);

  // Refuses Stripe checkout cleanly when OFF (503 offline)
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
    (err: { status?: number; message?: string }) => err.status === 503 && err.message === 'offline',
  );

  // Enable via Console toggle (CAS + audit) -> now allowed
  const saved = await savePaymentPolicyWithAudit(store, true, 'device-owner-1');
  assert.equal(saved.policy.stripeEnabled, true);
  assert.equal(saved.audit[0].before, false);
  assert.equal(saved.audit[0].after, true);
  assert.equal((await providers(store, liveEnv)).stripe, true);

  // Strictly keep enforceFeatureGates = false
  assert.equal((await readFeaturePolicy(store)).enforceFeatureGates, false);
});
