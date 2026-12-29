// Per-host / per-IP sliding-window burst abuse circuit breaker (keyed hash only, LRU bounded).
import { createHmac } from 'node:crypto';

export type CircuitState = 'Closed' | 'Open' | 'HalfOpen';

export interface AbuseCircuitOptions {
  windowMs?: number;
  burstThreshold?: number;
  baseCooldownMs?: number;
  maxCooldownMs?: number;
  maxEntries?: number;
  hashSalt?: string;
}

interface BucketRecord {
  failures: number[];
  state: CircuitState;
  openedUntilMs: number;
  tripCount: number;
  halfOpenInFlight: boolean;
}

export interface CircuitCheckResult {
  allowed: boolean;
  state: CircuitState;
  retryAfterSec: number;
  headers: Record<string, string>;
}

/**
 * Sliding-window abuse circuit breaker with keyed-hash storage (zero plaintext IPs),
 * bounded exponential cooldown, HalfOpen recovery, and memory-cap LRU eviction.
 */
export class AbuseCircuitBreaker {
  private readonly windowMs: number;
  private readonly burstThreshold: number;
  private readonly baseCooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly maxEntries: number;
  private readonly hashSalt: string;
  private readonly buckets = new Map<string, BucketRecord>();

  constructor(options: AbuseCircuitOptions = {}) {
    this.windowMs = options.windowMs ?? 60_000;
    this.burstThreshold = options.burstThreshold ?? 5;
    this.baseCooldownMs = options.baseCooldownMs ?? 15_000;
    this.maxCooldownMs = options.maxCooldownMs ?? 300_000;
    this.maxEntries = options.maxEntries ?? 1024;
    this.hashSalt = options.hashSalt ?? 'hnmo-abuse-circuit-v1';
  }

  hashKey(rawKey: string): string {
    return createHmac('sha256', this.hashSalt).update(rawKey, 'utf8').digest('hex').slice(0, 32);
  }

  private getOrTouch(hashed: string): BucketRecord | undefined {
    const rec = this.buckets.get(hashed);
    if (!rec) return undefined;
    this.buckets.delete(hashed);
    this.buckets.set(hashed, rec);
    return rec;
  }

  private ensureBucket(hashed: string): BucketRecord {
    const existing = this.getOrTouch(hashed);
    if (existing) return existing;
    if (this.buckets.size >= this.maxEntries) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) this.buckets.delete(oldestKey);
    }
    const created: BucketRecord = {
      failures: [],
      state: 'Closed',
      openedUntilMs: 0,
      tripCount: 0,
      halfOpenInFlight: false,
    };
    this.buckets.set(hashed, created);
    return created;
  }

  check(rawKey: string, nowMs = Date.now()): CircuitCheckResult {
    const hashed = this.hashKey(rawKey);
    const rec = this.getOrTouch(hashed);
    if (!rec || rec.state === 'Closed') {
      return { allowed: true, state: 'Closed', retryAfterSec: 0, headers: {} };
    }

    if (rec.state === 'Open') {
      if (nowMs < rec.openedUntilMs) {
        const retryAfterSec = Math.max(1, Math.ceil((rec.openedUntilMs - nowMs) / 1000));
        return {
          allowed: false,
          state: 'Open',
          retryAfterSec,
          headers: { 'Retry-After': String(retryAfterSec) },
        };
      }
      rec.state = 'HalfOpen';
      rec.halfOpenInFlight = true;
      return { allowed: true, state: 'HalfOpen', retryAfterSec: 0, headers: {} };
    }

    // HalfOpen: allow at most one probe at a time
    if (rec.halfOpenInFlight) {
      return { allowed: false, state: 'HalfOpen', retryAfterSec: 1, headers: { 'Retry-After': '1' } };
    }
    rec.halfOpenInFlight = true;
    return { allowed: true, state: 'HalfOpen', retryAfterSec: 0, headers: {} };
  }

  recordSuccess(rawKey: string): void {
    const hashed = this.hashKey(rawKey);
    const rec = this.getOrTouch(hashed);
    if (!rec) return;
    rec.failures = [];
    rec.state = 'Closed';
    rec.openedUntilMs = 0;
    rec.tripCount = 0;
    rec.halfOpenInFlight = false;
  }

  recordFailure(rawKey: string, nowMs = Date.now()): CircuitCheckResult {
    const hashed = this.hashKey(rawKey);
    const rec = this.ensureBucket(hashed);
    const cutoff = nowMs - this.windowMs;
    rec.failures = rec.failures.filter((t) => t > cutoff);
    rec.failures.push(nowMs);

    if (rec.state === 'HalfOpen' || rec.failures.length >= this.burstThreshold) {
      const exp = Math.min(rec.tripCount, 6);
      const cooldownMs = Math.min(this.baseCooldownMs * (2 ** exp), this.maxCooldownMs);
      rec.state = 'Open';
      rec.openedUntilMs = nowMs + cooldownMs;
      rec.tripCount += 1;
      rec.halfOpenInFlight = false;
      const retryAfterSec = Math.max(1, Math.ceil(cooldownMs / 1000));
      return {
        allowed: false,
        state: 'Open',
        retryAfterSec,
        headers: { 'Retry-After': String(retryAfterSec) },
      };
    }

    return { allowed: true, state: rec.state, retryAfterSec: 0, headers: {} };
  }

  size(): number {
    return this.buckets.size;
  }

  debugHasRawKey(rawKey: string): boolean {
    return this.buckets.has(rawKey);
  }
}

export const abuseCircuitBreaker = new AbuseCircuitBreaker();
