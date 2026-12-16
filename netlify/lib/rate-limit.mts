// Atomic sliding/fixed-window rate limiting backed by Netlify Blobs ETag compare-and-set (design-i122 §0.3 & §1.3).
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';

interface RateBucket {
  count: number;
  resetAt: string;
  lastAt?: string;
}

export interface RateCheckResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  count: number;
}

/**
 * Atomically consumes 1 slot in `limits/<bucketKey>` within `windowMs`. Optionally enforces a minimum `cooldownMs`
 * between accepted events without incrementing past the limit.
 */
export async function consumeRateLimit(
  store: Store,
  bucketKey: string,
  limit: number,
  windowMs: number,
  now = new Date(),
  cooldownMs = 0,
): Promise<RateCheckResult> {
  const nowMs = now.getTime();
  const key = `limits/${bucketKey}`;
  return mutate<RateBucket, RateCheckResult>(store, key, async current => {
    const currentResetMs = current ? Date.parse(current.resetAt) : 0;
    const expired = !current || Number.isNaN(currentResetMs) || nowMs >= currentResetMs;
    const count = expired ? 0 : current.count;
    const resetMs = expired ? nowMs + windowMs : currentResetMs;

    if (!expired && cooldownMs > 0 && current.lastAt) {
      const lastMs = Date.parse(current.lastAt);
      const waitMs = lastMs + cooldownMs - nowMs;
      if (waitMs > 0) {
        return {
          keep: {
            allowed: false,
            remaining: Math.max(0, limit - count),
            retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
            count,
          },
        };
      }
    }

    if (count >= limit) {
      return {
        keep: {
          allowed: false,
          remaining: 0,
          retryAfterSeconds: Math.max(1, Math.ceil((resetMs - nowMs) / 1000)),
          count,
        },
      };
    }

    const nextCount = count + 1;
    const next: RateBucket = {
      count: nextCount,
      resetAt: new Date(resetMs).toISOString(),
      lastAt: now.toISOString(),
    };
    return {
      next,
      result: {
        allowed: true,
        remaining: Math.max(0, limit - nextCount),
        retryAfterSeconds: Math.max(1, Math.ceil((resetMs - nowMs) / 1000)),
        count: nextCount,
      },
    };
  });
}

/** Enforces a minimum polling interval without rejecting with an incremented quota on each premature poll. */
export async function checkPollCadence(
  store: Store,
  bucketKey: string,
  limit: number,
  windowMs: number,
  cooldownMs: number,
  now = new Date(),
): Promise<RateCheckResult> {
  return consumeRateLimit(store, bucketKey, limit, windowMs, now, cooldownMs);
}
