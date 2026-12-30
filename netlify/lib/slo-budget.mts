// HUB-110-SLO-BUDGET: Lightweight bounded-window endpoint latency (p50/p95) & 5xx error-budget tracker
// with zero PII, zero IPs, and zero query strings.
export const DEFAULT_MAX_SAMPLES_PER_ROUTE = 200;
export const DEFAULT_MAX_TRACKED_ROUTES = 50;
export const DEFAULT_MAX_5XX_RATE = 0.05;

export interface RouteSloReport {
  route: string;
  requestCount: number;
  error5xxCount: number;
  error5xxRate: number;
  p50Ms: number;
  p95Ms: number;
  sampleWindowCount: number;
  budgetBreached: boolean;
}

export interface SloSummary {
  totalRequests: number;
  maxError5xxRate: number;
  alerts: Array<{ route: string; error5xxRate: number; requestCount: number }>;
  routes: RouteSloReport[];
}

export function sanitizeSloRoute(rawUrlOrPath: unknown): string {
  if (typeof rawUrlOrPath !== 'string' || !rawUrlOrPath.trim()) return '/unknown';
  let pathname = rawUrlOrPath.trim();
  try {
    if (pathname.startsWith('http://') || pathname.startsWith('https://')) {
      pathname = new URL(pathname).pathname;
    } else {
      const q = pathname.indexOf('?');
      if (q >= 0) pathname = pathname.slice(0, q);
      const h = pathname.indexOf('#');
      if (h >= 0) pathname = pathname.slice(0, h);
    }
  } catch {
    return '/unknown';
  }
  if (!pathname.startsWith('/')) pathname = `/${pathname}`;
  const clean = pathname.replace(/[^a-zA-Z0-9_./-]/g, '_').slice(0, 64);
  return clean || '/unknown';
}

export function computePercentileMs(sortedAsc: readonly number[], pct: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((pct / 100) * sortedAsc.length) - 1));
  return Number(sortedAsc[idx].toFixed(2));
}

interface RouteBucket {
  requestCount: number;
  error5xxCount: number;
  samples: number[];
}

export class SloBudgetTracker {
  private readonly maxSamples: number;
  private readonly maxRoutes: number;
  private readonly buckets = new Map<string, RouteBucket>();

  constructor(opts: { maxSamplesPerRoute?: number; maxTrackedRoutes?: number } = {}) {
    this.maxSamples = Math.max(10, Math.floor(opts.maxSamplesPerRoute ?? DEFAULT_MAX_SAMPLES_PER_ROUTE));
    this.maxRoutes = Math.max(5, Math.floor(opts.maxTrackedRoutes ?? DEFAULT_MAX_TRACKED_ROUTES));
  }

  record(routeOrUrl: string, statusCode: number, durationMs: number): void {
    const route = sanitizeSloRoute(routeOrUrl);
    const ms = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
    let bucket = this.buckets.get(route);
    if (!bucket) {
      if (this.buckets.size >= this.maxRoutes) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey !== undefined) this.buckets.delete(oldestKey);
      }
      bucket = { requestCount: 0, error5xxCount: 0, samples: [] };
      this.buckets.set(route, bucket);
    }

    bucket.requestCount += 1;
    if (statusCode >= 500 && statusCode <= 599) {
      bucket.error5xxCount += 1;
    }
    bucket.samples.push(ms);
    if (bucket.samples.length > this.maxSamples) {
      bucket.samples.shift();
    }
  }

  summary(opts: { maxError5xxRate?: number } = {}): SloSummary {
    const maxError5xxRate = opts.maxError5xxRate ?? DEFAULT_MAX_5XX_RATE;
    let totalRequests = 0;
    const routes: RouteSloReport[] = [];
    const alerts: SloSummary['alerts'] = [];

    for (const [route, bucket] of [...this.buckets.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      totalRequests += bucket.requestCount;
      const sorted = [...bucket.samples].sort((a, b) => a - b);
      const error5xxRate = bucket.requestCount > 0 ? Number((bucket.error5xxCount / bucket.requestCount).toFixed(4)) : 0;
      const budgetBreached = bucket.requestCount > 0 && error5xxRate > maxError5xxRate;
      routes.push({
        route,
        requestCount: bucket.requestCount,
        error5xxCount: bucket.error5xxCount,
        error5xxRate,
        p50Ms: computePercentileMs(sorted, 50),
        p95Ms: computePercentileMs(sorted, 95),
        sampleWindowCount: bucket.samples.length,
        budgetBreached,
      });
      if (budgetBreached) {
        alerts.push({ route, error5xxRate, requestCount: bucket.requestCount });
      }
    }

    return { totalRequests, maxError5xxRate, alerts, routes };
  }

  clear(): void {
    this.buckets.clear();
  }
}

export const defaultSloTracker = new SloBudgetTracker();
