import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { memoryStore } from './memory-store.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { authenticStripeEvent, stripeSettings } from '../netlify/lib/shop.mts';
import stripeHandler from '../netlify/functions/licence-stripe.mts';

const signStripe = (body: string, secret: string, tsSec: number) => {
  const v1 = createHmac('sha256', secret).update(`${tsSec}.${body}`).digest('hex');
  return `t=${tsSec},v1=${v1}`;
};

test('authenticStripeEvent supports dual-secret rotation (current + previous) and rejects forged/stale signatures', () => {
  const current = 'whsec_current_1234567890abcdef';
  const previous = 'whsec_previous_0987654321fedcba';
  const forged = 'whsec_forged_aaaaaaaaaaaaaaaaaa';
  const body = '{"id":"evt_rot_1","type":"checkout.session.completed"}';
  const nowMs = 1_798_545_600_000;
  const nowSec = Math.floor(nowMs / 1000);

  assert.equal(authenticStripeEvent(body, signStripe(body, current, nowSec), [current, previous], nowMs), true);
  assert.equal(authenticStripeEvent(body, signStripe(body, previous, nowSec), [current, previous], nowMs), true);
  assert.equal(authenticStripeEvent(body, signStripe(body, forged, nowSec), [current, previous], nowMs), false);
  assert.equal(authenticStripeEvent(body, signStripe(body, current, nowSec - 301), [current, previous], nowMs), false);
  assert.equal(authenticStripeEvent(body, signStripe(body, previous, nowSec + 301), [current, previous], nowMs), false);
});

test('POST /api/licence-stripe accepts webhook signed with previous secret during rotation and rejects forged signature', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevEnv = { ...process.env };
  process.env.HNMO_ALLOW_TEST_PAYMENTS = '1';
  process.env.LICENCE_STRIPE_TEST_KEY = 'sk_test_rotation123456';
  process.env.LICENCE_STRIPE_WEBHOOK_SECRET = 'whsec_newrotation123456';
  process.env.LICENCE_STRIPE_WEBHOOK_SECRET_PREVIOUS = 'whsec_oldrotation654321';
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;

  try {
    const parsed = stripeSettings();
    assert.equal(parsed?.previousWebhookKey, 'whsec_oldrotation654321');

    const nowSec = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ id: 'evt_test_rotation', type: 'ping', data: { object: {} } });

    const prevReq = new Request('https://hub.example/api/licence-stripe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': signStripe(body, 'whsec_oldrotation654321', nowSec),
      },
      body,
    });
    const prevRes = await stripeHandler(prevReq);
    assert.equal(prevRes.status, 200);

    const forgedReq = new Request('https://hub.example/api/licence-stripe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': signStripe(body, 'whsec_wrongsecret000000', nowSec),
      },
      body,
    });
    const forgedRes = await stripeHandler(forgedReq);
    assert.equal(forgedRes.status, 400);
    assert.deepEqual(await forgedRes.json(), { error: 'signature' });
  } finally {
    process.env = prevEnv;
    useStoreForTests(null);
  }
});
