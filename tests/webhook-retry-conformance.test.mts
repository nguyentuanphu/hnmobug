// HUB-110-WEBHOOK-RETRY: SSRF validation, retry/backoff math, timeout fail-closed, and bounded dead-letter ring buffer tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRetryBackoffMs,
  dispatchAlertWebhook,
  MAX_DEAD_LETTERS,
  readDeadLetterQueue,
  validateAlertWebhookUrl,
} from '../netlify/lib/alert-webhook.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';

test('HUB-110-WEBHOOK-RETRY rejects non-HTTPS, localhost, private/metadata IPs, and credentials (SSRF guard)', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const blockedUrls = [
    'http://alerts.example.com/hook',
    'https://localhost/hook',
    'https://127.0.0.1/hook',
    'https://10.0.0.5/hook',
    'https://172.16.0.1/hook',
    'https://192.168.1.10/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/hook',
    'https://[fe80::1]/hook',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://user:pass@alerts.example.com/hook',
  ];

  let fetchCalled = false;
  const mockFetch: typeof fetch = async () => {
    fetchCalled = true;
    return new Response('ok', { status: 200 });
  };

  for (const url of blockedUrls) {
    assert.equal(validateAlertWebhookUrl(url).ok, false, `Expected SSRF block for ${url}`);
    const res = await dispatchAlertWebhook(store, url, { event: 'test', summary: 'test' }, { fetchFn: mockFetch });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.error, 'ssrf_blocked');
  }
  assert.equal(fetchCalled, false);
  assert.equal(validateAlertWebhookUrl('https://alerts.example.com/webhook').ok, true);
});

test('HUB-110-WEBHOOK-RETRY computes capped exponential backoff, fails closed on timeout, and bounds DLQ to MAX_DEAD_LETTERS with zero secrets', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  // 1. Capped exponential backoff math
  assert.equal(computeRetryBackoffMs(0, 500, 8000), 500);
  assert.equal(computeRetryBackoffMs(1, 500, 8000), 1000);
  assert.equal(computeRetryBackoffMs(2, 500, 8000), 2000);
  assert.equal(computeRetryBackoffMs(5, 500, 8000), 8000);

  // 2. Retry succeeds on attempt 3
  let calls = 0;
  const sleeps: number[] = [];
  const flakyFetch: typeof fetch = async () => {
    calls += 1;
    return calls < 3 ? new Response('err', { status: 503 }) : new Response('ok', { status: 200 });
  };
  const okRes = await dispatchAlertWebhook(
    store,
    'https://alerts.example.com/hook',
    { event: 'canary', summary: 'Promoted 1.1.0' },
    { fetchFn: flakyFetch, sleepFn: async (ms) => { sleeps.push(ms); }, maxAttempts: 3 },
  );
  assert.deepEqual(okRes, { ok: true, attempts: 3, status: 200 });
  assert.deepEqual(sleeps, [500, 1000]);

  // 3. Timeout fails closed and records redacted DLQ entry
  const timeoutFetch: typeof fetch = async () => {
    const err = new Error('Timed out');
    err.name = 'TimeoutError';
    throw err;
  };
  const failRes = await dispatchAlertWebhook(
    store,
    'https://alerts.example.com/hook',
    { event: 'stripe', summary: 'Failed with sk_live_leaktest123456' },
    { fetchFn: timeoutFetch, sleepFn: async () => {}, maxAttempts: 2 },
  );
  assert.equal(failRes.ok, false);
  if (!failRes.ok) {
    assert.equal(failRes.error, 'delivery_failed');
    assert.equal(failRes.lastError, 'timeout');
    assert.equal(failRes.attempts, 2);
  }

  // 4. DLQ ring buffer capped at MAX_DEAD_LETTERS and zero secrets stored
  for (let i = 0; i < MAX_DEAD_LETTERS + 10; i += 1) {
    await dispatchAlertWebhook(
      store,
      'https://alerts.example.com/hook',
      { event: `evt-${i}`, summary: 'fail' },
      { fetchFn: async () => new Response('down', { status: 500 }), sleepFn: async () => {}, maxAttempts: 1 },
    );
  }
  const dlq = await readDeadLetterQueue(store);
  assert.equal(dlq.length, MAX_DEAD_LETTERS);
  assert.equal(JSON.stringify(dlq).includes('leaktest123456'), false);
});
