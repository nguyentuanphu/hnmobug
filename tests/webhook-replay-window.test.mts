import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { memoryStore } from './memory-store.mts';
import { authenticStripeEvent, applyStripeEvent, type StripeSettings } from '../netlify/lib/shop.mts';
import {
  WEBHOOK_REPLAY_TOLERANCE_SEC,
  acceptOrderedWebhookEvent,
  claimWebhookEventId,
  verifySignedWebhookTimestamp,
} from '../netlify/lib/webhook-replay.mts';

test('verifySignedWebhookTimestamp and authenticStripeEvent reject stale (>300s) and future (>300s) timestamps', () => {
  const nowMs = 1_800_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);
  const secret = 'whsec_replay_test_1234567890';
  const body = '{"id":"evt_1","type":"ping"}';
  const signAt = (t: number) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

  assert.equal(verifySignedWebhookTimestamp(nowSec - WEBHOOK_REPLAY_TOLERANCE_SEC, nowMs), true);
  assert.equal(verifySignedWebhookTimestamp(nowSec + WEBHOOK_REPLAY_TOLERANCE_SEC, nowMs), true);
  assert.equal(verifySignedWebhookTimestamp(nowSec - WEBHOOK_REPLAY_TOLERANCE_SEC - 1, nowMs), false);
  assert.equal(verifySignedWebhookTimestamp(nowSec + WEBHOOK_REPLAY_TOLERANCE_SEC + 1, nowMs), false);

  assert.equal(authenticStripeEvent(body, signAt(nowSec), secret, nowMs), true);
  assert.equal(authenticStripeEvent(body, signAt(nowSec - 301), secret, nowMs), false);
  assert.equal(authenticStripeEvent(body, signAt(nowSec + 301), secret, nowMs), false);
});

test('claimWebhookEventId deduplicates event.id and acceptOrderedWebhookEvent blocks out-of-order downgrades', async () => {
  const store = memoryStore();
  assert.equal(await claimWebhookEventId(store, 'evt_unique_1'), 'claimed');
  assert.equal(await claimWebhookEventId(store, 'evt_unique_1'), 'duplicate');

  assert.equal(await acceptOrderedWebhookEvent(store, 'sub_plan_1', 1000), true);
  assert.equal(await acceptOrderedWebhookEvent(store, 'sub_plan_1', 1050), true);
  assert.equal(await acceptOrderedWebhookEvent(store, 'sub_plan_1', 1020), false);

  const settings: StripeSettings = { apiKey: 'sk_test_123456', webhookKey: 'whsec_123456', live: false };
  const newer = {
    id: 'evt_new1',
    type: 'customer.subscription.updated',
    created: 2000,
    livemode: false,
    data: { object: { id: 'sub_abc', payment_intent: 'pi_abc' } },
  };
  const olderRefund = {
    id: 'evt_old1',
    type: 'charge.refunded',
    created: 1900,
    livemode: false,
    data: { object: { id: 'ch_abc', payment_intent: 'pi_abc' } },
  };
  await applyStripeEvent(store, newer, settings);
  assert.equal(await applyStripeEvent(store, olderRefund, settings), 'ignored');
});
