// HUB-110-SLO-BUDGET: Percentile accuracy, 5xx error-budget alert threshold, bounded ring-buffer eviction,
// zero PII/query-string storage, and owner-only Console slo-budget summary tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import consoleFn from '../netlify/functions/console.mts';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { defaultSloTracker, SloBudgetTracker } from '../netlify/lib/slo-budget.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HNMO_ACCOUNTS_SECRET ??= 'x'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');

test('HUB-110-SLO-BUDGET computes p50/p95 accurately, triggers 5xx alerts, evicts bounded ring buffer, and strips PII/queries', () => {
  const tracker = new SloBudgetTracker({ maxSamplesPerRoute: 100, maxTrackedRoutes: 10 });

  // 1. Record 100 samples 1..100ms with 10% 5xx errors -> exact p50=50, p95=95, error5xxRate=0.10 (> 0.05 alert!)
  for (let i = 1; i <= 100; i += 1) {
    const status = i <= 10 ? 503 : 200;
    tracker.record('https://hnmo.au/api/update-check?token=secret123&email=user@example.com', status, i);
  }
  const initialSummary = tracker.summary({ maxError5xxRate: 0.05 });
  assert.equal(initialSummary.routes[0].p50Ms, 50);
  assert.equal(initialSummary.routes[0].p95Ms, 95);
  assert.equal(initialSummary.routes[0].budgetBreached, true);
  assert.equal(initialSummary.alerts.length, 1);

  // 2. Push 50 more fast 10ms samples -> bounded window stays at 100 (evicts 1..50ms), total requestCount=150
  for (let i = 0; i < 50; i += 1) {
    tracker.record('/api/update-check', 200, 10);
  }

  const summary = tracker.summary({ maxError5xxRate: 0.05 });
  assert.equal(summary.totalRequests, 150);
  assert.equal(summary.routes.length, 1);
  const r = summary.routes[0];
  assert.equal(r.route, '/api/update-check');
  assert.equal(r.requestCount, 150);
  assert.equal(r.error5xxCount, 10);
  assert.equal(r.sampleWindowCount, 100);
  assert.equal(r.p50Ms, 10);
  assert.equal(r.p95Ms, 95);
  assert.equal(r.budgetBreached, true);

  // Zero PII / query string leaked anywhere in summary
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes('secret123'), false);
  assert.equal(serialized.includes('user@example.com'), false);
  assert.equal(serialized.includes('?'), false);
});

test('HUB-110-SLO-BUDGET Console slo-budget endpoint requires owner auth', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  defaultSloTracker.clear();
  t.after(() => {
    useStoreForTests(null);
    defaultSloTracker.clear();
  });

  defaultSloTracker.record('/api/health', 200, 4);
  const base = `https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/`;
  assert.equal((await consoleFn(new Request(base + 'slo-budget', { headers: { 'X-Console': '1' } }), { ip: '198.51.100.5' })).status, 401);

  const loginRes = await consoleFn(new Request(base + 'login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Console': '1' },
    body: JSON.stringify({
      password: 'correct horse battery',
      code: totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000)),
    }),
  }), { ip: '198.51.100.5' });
  const cookies = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const okRes = await consoleFn(new Request(base + 'slo-budget', { headers: { 'X-Console': '1', cookie: cookies } }), { ip: '198.51.100.5' });
  assert.equal(okRes.status, 200);
  const body = (await okRes.json()) as { ok: boolean; totalRequests: number };
  assert.equal(body.ok, true);
  assert.equal(body.totalRequests, 1);
});
