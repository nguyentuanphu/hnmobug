// HUB-110-ABUSE-METRICS: Privacy-preserving security counter tests (zero PII, bounded retention, spike reporting, owner-only Console).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import consoleFn from '../netlify/functions/console.mts';
import {
  ABUSE_METRICS_KEY,
  MAX_HOUR_BUCKETS,
  readAbuseMetricsSummary,
  recordAbuseEvent,
} from '../netlify/lib/abuse-metrics.mts';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HNMO_ACCOUNTS_SECRET ??= 'x'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');

test('HUB-110-ABUSE-METRICS scrubs PII, bounds retention to MAX_HOUR_BUCKETS, and reports spikes accurately', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  // 1. Attempt to inject email, IP, and secret token in labels -> scrubbed cleanly
  await recordAbuseEvent(store, {
    route: '/api/account/confirm-computer',
    status: 'step-up-failed',
    reason: 'player@example.com',
  }, new Date('2026-12-29T10:15:00.000Z'));
  await recordAbuseEvent(store, {
    route: '/api/auth/email/verify',
    status: 429,
    reason: '203.0.113.42',
  }, new Date('2026-12-29T10:20:00.000Z'));
  await recordAbuseEvent(store, {
    route: '/api/licence-stripe',
    status: 401,
    reason: 'sk_live_leaktest9999',
  }, new Date('2026-12-29T10:25:00.000Z'));

  const rawStored = JSON.stringify(await store.get(ABUSE_METRICS_KEY, { type: 'json' }));
  assert.equal(rawStored.includes('player@example.com'), false);
  assert.equal(rawStored.includes('203.0.113.42'), false);
  assert.equal(rawStored.includes('leaktest9999'), false);

  // 2. Spike detection
  for (let i = 0; i < 12; i += 1) {
    await recordAbuseEvent(store, {
      route: '/api/account/confirm-computer',
      status: 403,
      reason: 'step-up-required',
    }, new Date('2026-12-29T11:05:00.000Z'));
  }

  const summary = await readAbuseMetricsSummary(store, { spikeThreshold: 10 });
  assert.equal(summary.totalEvents, 15);
  assert.equal(summary.spikes.length, 1);
  assert.deepEqual(summary.spikes[0], {
    hourBucket: '2026-12-29T11:00:00Z',
    route: '/api/account/confirm-computer',
    status: 403,
    reason: 'step-up-required',
    count: 12,
  });

  // 3. Bounded retention across > MAX_HOUR_BUCKETS distinct hours
  const baseMs = Date.parse('2026-12-30T00:00:00.000Z');
  for (let h = 0; h < MAX_HOUR_BUCKETS + 10; h += 1) {
    await recordAbuseEvent(store, {
      route: '/api/update-check',
      status: 401,
      reason: 'bad-token',
    }, new Date(baseMs + h * 3600_000));
  }
  const bounded = await readAbuseMetricsSummary(store);
  assert.equal(bounded.bucketCount, MAX_HOUR_BUCKETS);

  // 4. Owner-only Console abuse-metrics endpoint
  const base = `https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/`;
  assert.equal((await consoleFn(new Request(base + 'abuse-metrics', { headers: { 'X-Console': '1' } }), { ip: '198.51.100.5' })).status, 401);

  const loginRes = await consoleFn(new Request(base + 'login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Console': '1' },
    body: JSON.stringify({
      password: 'correct horse battery',
      code: totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000)),
    }),
  }), { ip: '198.51.100.5' });
  const cookies = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const okRes = await consoleFn(new Request(base + 'abuse-metrics', { headers: { 'X-Console': '1', cookie: cookies } }), { ip: '198.51.100.5' });
  assert.equal(okRes.status, 200);
  const okJson = (await okRes.json()) as { ok: boolean; bucketCount: number };
  assert.equal(okJson.ok, true);
  assert.equal(okJson.bucketCount, MAX_HOUR_BUCKETS);
});
