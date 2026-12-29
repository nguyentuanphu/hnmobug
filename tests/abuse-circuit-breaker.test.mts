import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AbuseCircuitBreaker } from '../netlify/lib/abuse-circuit-breaker.mts';

test('AbuseCircuitBreaker trips on burst, emits Retry-After, isolates hosts, and recovers via HalfOpen', () => {
  const breaker = new AbuseCircuitBreaker({
    windowMs: 10_000,
    burstThreshold: 3,
    baseCooldownMs: 5_000,
    maxCooldownMs: 60_000,
  });
  let t = 1_800_000_000_000;

  assert.equal(breaker.check('host-A|203.0.113.10', t).allowed, true);
  assert.equal(breaker.recordFailure('host-A|203.0.113.10', t).state, 'Closed');
  assert.equal(breaker.recordFailure('host-A|203.0.113.10', t + 100).state, 'Closed');
  const tripped = breaker.recordFailure('host-A|203.0.113.10', t + 200);
  assert.equal(tripped.allowed, false);
  assert.equal(tripped.state, 'Open');
  assert.equal(tripped.headers['Retry-After'], '5');
  assert.equal(breaker.debugHasRawKey('host-A|203.0.113.10'), false);

  // Cross-host isolation: host-B remains completely unaffected
  assert.equal(breaker.check('host-B|198.51.100.20', t + 300).allowed, true);

  // Still blocked during cooldown
  const blocked = breaker.check('host-A|203.0.113.10', t + 2_000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.state, 'Open');

  // After cooldown -> HalfOpen probe allowed, success closes circuit
  const probe = breaker.check('host-A|203.0.113.10', t + 5_300);
  assert.equal(probe.allowed, true);
  assert.equal(probe.state, 'HalfOpen');
  breaker.recordSuccess('host-A|203.0.113.10');
  assert.equal(breaker.check('host-A|203.0.113.10', t + 5_400).state, 'Closed');
});

test('AbuseCircuitBreaker enforces memory-cap LRU eviction', () => {
  const breaker = new AbuseCircuitBreaker({ maxEntries: 3, burstThreshold: 2 });
  const t = 1_800_000_000_000;
  breaker.recordFailure('k1', t);
  breaker.recordFailure('k2', t + 10);
  breaker.recordFailure('k3', t + 20);
  // Touch k1 so k2 becomes least-recently-used
  breaker.check('k1', t + 30);
  breaker.recordFailure('k4', t + 40);

  assert.equal(breaker.size(), 3);
  assert.equal(breaker.recordFailure('k2', t + 50).state, 'Closed');
});
