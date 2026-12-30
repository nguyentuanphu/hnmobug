// HUB-110-ABUSE-METRICS: Privacy-preserving security-event counter aggregator bucketing 401/403/429 & failed step-up
// attempts strictly by (route, status, reason, hourBucket) with zero raw IPs, emails, tokens, or PII.
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';

export const ABUSE_METRICS_KEY = 'metrics/abuse-hourly';
export const MAX_HOUR_BUCKETS = 48;
export const MAX_COUNTERS_PER_BUCKET = 100;

export type AbuseStatus = 401 | 403 | 429 | 'step-up-failed';

export interface AbuseCounterKey {
  route: string;
  status: AbuseStatus;
  reason: string;
  count: number;
}

export interface AbuseHourBucket {
  hourBucket: string;
  total: number;
  counters: Record<string, AbuseCounterKey>;
}

export interface AbuseMetricsStore {
  buckets: Record<string, AbuseHourBucket>;
}

export interface AbuseSpike {
  hourBucket: string;
  route: string;
  status: AbuseStatus;
  reason: string;
  count: number;
}

export interface AbuseMetricsSummary {
  totalEvents: number;
  bucketCount: number;
  spikes: AbuseSpike[];
  buckets: AbuseHourBucket[];
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const TOKEN_RE = /(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]+|whsec_[A-Za-z0-9]+|eyJ[A-Za-z0-9_-]{8,}/;

export function toHourBucket(now: Date): string {
  return `${now.toISOString().slice(0, 13)}:00:00Z`;
}

export function sanitizeMetricLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (EMAIL_RE.test(trimmed) || IPV4_RE.test(trimmed) || TOKEN_RE.test(trimmed)) {
    return fallback;
  }
  const clean = trimmed.replace(/[^a-zA-Z0-9_.:/-]/g, '_').slice(0, 64);
  return clean || fallback;
}

export async function recordAbuseEvent(
  store: Store,
  input: { route: string; status: AbuseStatus; reason: string },
  now = new Date(),
): Promise<void> {
  const hourBucket = toHourBucket(now);
  const route = sanitizeMetricLabel(input.route, '/unknown');
  const reason = sanitizeMetricLabel(input.reason, 'unknown');
  const status: AbuseStatus =
    input.status === 401 || input.status === 403 || input.status === 429 || input.status === 'step-up-failed'
      ? input.status
      : 403;
  const counterId = `${route}|${status}|${reason}`;

  await mutate<AbuseMetricsStore, void>(store, ABUSE_METRICS_KEY, async (cur) => {
    const existingBuckets = cur?.buckets && typeof cur.buckets === 'object' ? { ...cur.buckets } : {};
    const prevBucket = existingBuckets[hourBucket] ?? { hourBucket, total: 0, counters: {} };
    const counters = { ...prevBucket.counters };

    if (counters[counterId] || Object.keys(counters).length < MAX_COUNTERS_PER_BUCKET) {
      const prevCount = counters[counterId]?.count ?? 0;
      counters[counterId] = { route, status, reason, count: prevCount + 1 };
    }

    existingBuckets[hourBucket] = {
      hourBucket,
      total: prevBucket.total + 1,
      counters,
    };

    // Enforce bounded bucket retention (keep newest MAX_HOUR_BUCKETS).
    const sortedKeys = Object.keys(existingBuckets).sort((a, b) => a.localeCompare(b));
    if (sortedKeys.length > MAX_HOUR_BUCKETS) {
      for (const drop of sortedKeys.slice(0, sortedKeys.length - MAX_HOUR_BUCKETS)) {
        delete existingBuckets[drop];
      }
    }

    return { next: { buckets: existingBuckets }, result: undefined };
  });
}

export async function readAbuseMetricsSummary(
  store: Store,
  opts: { spikeThreshold?: number } = {},
): Promise<AbuseMetricsSummary> {
  const spikeThreshold = Math.max(1, Math.floor(opts.spikeThreshold ?? 10));
  const raw = (await store.get(ABUSE_METRICS_KEY, { type: 'json' })) as AbuseMetricsStore | null;
  const bucketsMap = raw?.buckets && typeof raw.buckets === 'object' ? raw.buckets : {};
  const buckets = Object.values(bucketsMap).sort((a, b) => b.hourBucket.localeCompare(a.hourBucket));

  let totalEvents = 0;
  const spikes: AbuseSpike[] = [];
  for (const bucket of buckets) {
    totalEvents += bucket.total;
    for (const counter of Object.values(bucket.counters ?? {})) {
      if (counter.count >= spikeThreshold) {
        spikes.push({
          hourBucket: bucket.hourBucket,
          route: counter.route,
          status: counter.status,
          reason: counter.reason,
          count: counter.count,
        });
      }
    }
  }
  spikes.sort((a, b) => b.count - a.count || b.hourBucket.localeCompare(a.hourBucket));

  return {
    totalEvents,
    bucketCount: buckets.length,
    spikes,
    buckets,
  };
}
