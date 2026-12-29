import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore } from './memory-store.mts';
import {
  extractIdempotencyKey,
  parseIdempotencyKey,
  runWithIdempotency,
} from '../netlify/lib/idempotency.mts';

test('parseIdempotencyKey and extractIdempotencyKey validate format (1..128 safe ASCII chars)', () => {
  assert.deepEqual(parseIdempotencyKey(undefined), { ok: true, key: null });
  assert.deepEqual(parseIdempotencyKey('order-123_abc:v1'), { ok: true, key: 'order-123_abc:v1' });
  assert.deepEqual(parseIdempotencyKey(''), { ok: false, error: 'invalid_idempotency_key' });
  assert.deepEqual(parseIdempotencyKey('x'.repeat(129)), { ok: false, error: 'invalid_idempotency_key' });
  assert.deepEqual(parseIdempotencyKey('bad key with spaces'), { ok: false, error: 'invalid_idempotency_key' });
  assert.deepEqual(parseIdempotencyKey('../traversal'), { ok: false, error: 'invalid_idempotency_key' });

  const badReq = new Request('https://hub.example/api/x', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'bad/key' },
  });
  const extracted = extractIdempotencyKey(badReq);
  assert.equal(extracted.ok, false);
  if (!extracted.ok) assert.equal(extracted.response.status, 400);
});

test('runWithIdempotency replays identical payload within TTL and rejects mismatched payload with 409', async () => {
  const store = memoryStore();
  let calls = 0;
  const t0 = new Date('2026-12-29T12:00:00.000Z');
  const payloadA = JSON.stringify({ amount: 100, tier: 'pro' });
  const payloadB = JSON.stringify({ amount: 200, tier: 'pro' });

  const first = await runWithIdempotency(
    store,
    'checkout',
    'req-001',
    payloadA,
    async () => {
      calls += 1;
      return { status: 201, body: { orderId: 'ord_1', calls } };
    },
    { ttlMs: 60_000, now: t0 },
  );
  assert.equal(first.status, 201);
  assert.equal(first.headers.get('X-Idempotent-Replay'), null);
  assert.deepEqual(await first.json(), { orderId: 'ord_1', calls: 1 });

  const replay = await runWithIdempotency(
    store,
    'checkout',
    'req-001',
    payloadA,
    async () => {
      calls += 1;
      return { status: 201, body: { orderId: 'ord_2', calls } };
    },
    { ttlMs: 60_000, now: new Date(t0.getTime() + 10_000) },
  );
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('X-Idempotent-Replay'), '1');
  assert.deepEqual(await replay.json(), { orderId: 'ord_1', calls: 1 });
  assert.equal(calls, 1);

  const conflict = await runWithIdempotency(
    store,
    'checkout',
    'req-001',
    payloadB,
    async () => {
      calls += 1;
      return { status: 201, body: { orderId: 'ord_3', calls } };
    },
    { ttlMs: 60_000, now: new Date(t0.getTime() + 20_000) },
  );
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: 'idempotency_payload_mismatch' });
  assert.equal(calls, 1);

  const afterExpiry = await runWithIdempotency(
    store,
    'checkout',
    'req-001',
    payloadB,
    async () => {
      calls += 1;
      return { status: 201, body: { orderId: 'ord_4', calls } };
    },
    { ttlMs: 60_000, now: new Date(t0.getTime() + 61_000) },
  );
  assert.equal(afterExpiry.status, 201);
  assert.equal(afterExpiry.headers.get('X-Idempotent-Replay'), null);
  assert.deepEqual(await afterExpiry.json(), { orderId: 'ord_4', calls: 2 });
});
