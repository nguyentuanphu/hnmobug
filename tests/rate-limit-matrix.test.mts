import assert from 'node:assert/strict';
import test from 'node:test';
import accountAuthHandler from '../netlify/functions/account-auth.mts';
import consoleHandler from '../netlify/functions/console.mts';
import hostPolicyHandler from '../netlify/functions/host-policy.mts';
import reachabilityHandler from '../netlify/functions/reachability.mts';
import { hashPassword } from '../netlify/lib/auth.mts';
import { sydneyDay } from '../netlify/lib/day.mts';
import { ipHash, useStoreForTests } from '../netlify/lib/hub.mts';
import { consumeRateLimit } from '../netlify/lib/rate-limit.mts';
import { memoryStore } from './memory-store.mts';

test('Console login brute-force lockout returns 429 + Retry-After header', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevSlug = process.env.CONSOLE_SLUG;
  const prevSess = process.env.SESSION_SECRET;
  try {
    process.env.CONSOLE_SLUG = 'demo-console';
    process.env.SESSION_SECRET = 's'.repeat(40);
    await store.setJSON('config/console', {
      passwordHash: hashPassword('correct-horse-battery-staple'),
      totpSecret: 'JBSWY3DPEHPK3PXP',
      made: new Date().toISOString(),
    });

    const ctx = { ip: '203.0.113.71' };
    let got429 = false;
    for (let i = 0; i < 15; i++) {
      const res = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Console': '1' },
        body: JSON.stringify({ password: `wrong-${i}` }),
      }), ctx);
      if (res.status === 429) {
        assert.ok(Number(res.headers.get('retry-after')) >= 1);
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'expected 429 brute-force lockout');
  } finally {
    useStoreForTests(null);
    if (prevSlug === undefined) delete process.env.CONSOLE_SLUG; else process.env.CONSOLE_SLUG = prevSlug;
    if (prevSess === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevSess;
  }
});

test('host-policy, reachability, and account-auth return 429 + Retry-After when rate-limited', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const ip = '8.8.8.8';
    const ctx = { ip };
    const today = sydneyDay();

    // 1. host-policy: pre-seed limit counter at cap -> next call returns 429 + Retry-After
    await store.set(`limits/${today}/host-policy/ip-${ipHash(ip)}`, '999999');
    const hpRes = await hostPolicyHandler(new Request('https://hnmo.au/api/host-policy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine: 'a1b2c3d4e5f60708' }),
    }), ctx);
    assert.equal(hpRes.status, 429);
    assert.ok(Number(hpRes.headers.get('retry-after')) >= 1);

    // 2. reachability: 15-minute IP limit returns 429 + Retry-After
    let reach429 = false;
    for (let i = 0; i < 50; i++) {
      const r = await reachabilityHandler(new Request('https://hnmo.au/api/reachability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }), ctx);
      if (r.status === 429) {
        assert.ok(Number(r.headers.get('retry-after')) >= 1);
        reach429 = true;
        break;
      }
    }
    assert.equal(reach429, true);

    // 3. account-auth email verify: 20/15m IP limit returns 429 + Retry-After
    let auth429 = false;
    for (let i = 0; i < 50; i++) {
      const r = await accountAuthHandler(new Request('https://hnmo.au/api/auth/email/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'a@example.com', code: '000000' }),
      }), ctx);
      if (r.status === 429) {
        assert.ok(Number(r.headers.get('retry-after')) >= 1);
        auth429 = true;
        break;
      }
    }
    assert.equal(auth429, true);
  } finally {
    useStoreForTests(null);
  }
});

test('consumeRateLimit resets cleanly after windowMs elapses', async () => {
  const store = memoryStore();
  const t0 = new Date('2026-12-29T00:00:00Z');
  assert.equal((await consumeRateLimit(store, 'matrix/reset', 1, 60_000, t0)).allowed, true);
  const blocked = await consumeRateLimit(store, 'matrix/reset', 1, 60_000, new Date(t0.getTime() + 10_000));
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
  assert.equal((await consumeRateLimit(store, 'matrix/reset', 1, 60_000, new Date(t0.getTime() + 61_000))).allowed, true);
});
