// Privacy-preserving Hub Console world heatmap / coarse region telemetry aggregator.
import { assertHubOwnerSession, type RoleGuardResult, type OwnerSessionContext } from './role-boundary.mts';

export type HeatmapWindow = '48h' | '7d';

export const HEATMAP_WINDOW_MS: Record<HeatmapWindow, number> = {
  '48h': 48 * 3600_000,
  '7d': 7 * 24 * 3600_000,
};

export const DEFAULT_K_ANONYMITY = 3;

export interface HostTelemetrySample {
  countryCode: string;
  nearestTown?: string;
  activePlayers: number;
  lastSeenIso: string;
}

export interface HeatmapBucket {
  bucketKey: string;
  countryCode: string;
  labelEn: string;
  labelVi: string;
  hostCount: number;
  playerCount: number;
  intensity: number;
  anonymized: boolean;
}

export interface WorldHeatmapReport {
  window: HeatmapWindow;
  kThreshold: number;
  totalHosts: number;
  totalPlayers: number;
  buckets: HeatmapBucket[];
}

const COUNTRY_RE = /^[A-Z]{2}$/;

function cleanCountry(raw: unknown): string {
  if (typeof raw !== 'string') return 'ZZ';
  const up = raw.trim().toUpperCase();
  return COUNTRY_RE.test(up) ? up : 'ZZ';
}

function cleanTown(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 48);
  return cleaned.length >= 2 ? cleaned : null;
}

/**
 * Aggregates host & player density into coarse region/country/town buckets with:
 * - Bounded `48h` / `7d` time windows
 * - Zero raw IPs or exact coordinates
 * - K-anonymity fallback (town buckets with `< k` hosts fold into country, and countries with `< k` fold into `OTHER`)
 * - Normalized `0..1` heat intensity score
 */
export function aggregateWorldHeatmap(
  samples: readonly HostTelemetrySample[],
  options: { window?: HeatmapWindow; kThreshold?: number; nowMs?: number } = {},
): WorldHeatmapReport {
  const window: HeatmapWindow = options.window ?? '48h';
  const kThreshold = Math.max(2, options.kThreshold ?? DEFAULT_K_ANONYMITY);
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - HEATMAP_WINDOW_MS[window];

  const recent = samples.filter((s) => {
    const t = Date.parse(s.lastSeenIso);
    return Number.isFinite(t) && t >= cutoffMs && t <= nowMs + 60_000;
  });

  if (recent.length === 0) {
    return { window, kThreshold, totalHosts: 0, totalPlayers: 0, buckets: [] };
  }

  // Group by (country, town) first
  const townGroups = new Map<string, { country: string; town: string | null; hosts: number; players: number }>();
  for (const s of recent) {
    const country = cleanCountry(s.countryCode);
    const town = cleanTown(s.nearestTown);
    const players = Number.isFinite(s.activePlayers) ? Math.max(0, Math.min(100_000, Math.floor(s.activePlayers))) : 0;
    const key = town ? `${country}:${town.toLowerCase()}` : `${country}:*`;
    const cur = townGroups.get(key) ?? { country, town, hosts: 0, players: 0 };
    cur.hosts += 1;
    cur.players += players;
    townGroups.set(key, cur);
  }

  // Fold sub-k town buckets into country buckets
  const countryBuckets = new Map<string, { country: string; town: string | null; hosts: number; players: number; anonymized: boolean }>();
  for (const [key, g] of townGroups.entries()) {
    if (g.town && g.hosts >= kThreshold) {
      countryBuckets.set(key, { country: g.country, town: g.town, hosts: g.hosts, players: g.players, anonymized: false });
    } else {
      const cKey = `${g.country}:*`;
      const cur = countryBuckets.get(cKey) ?? { country: g.country, town: null, hosts: 0, players: 0, anonymized: true };
      cur.hosts += g.hosts;
      cur.players += g.players;
      countryBuckets.set(cKey, cur);
    }
  }

  // Fold sub-k country buckets into global OTHER bucket
  const finalMap = new Map<string, { country: string; town: string | null; hosts: number; players: number; anonymized: boolean }>();
  for (const [key, b] of countryBuckets.entries()) {
    if (b.hosts >= kThreshold) {
      finalMap.set(key, b);
    } else {
      const cur = finalMap.get('GLOBAL:OTHER') ?? { country: 'ZZ', town: null, hosts: 0, players: 0, anonymized: true };
      cur.hosts += b.hosts;
      cur.players += b.players;
      finalMap.set('GLOBAL:OTHER', cur);
    }
  }

  const rawList = [...finalMap.entries()];
  const maxScore = Math.max(1, ...rawList.map(([, b]) => b.hosts * 10 + b.players));

  const buckets: HeatmapBucket[] = rawList
    .map(([bucketKey, b]) => {
      const score = b.hosts * 10 + b.players;
      const intensity = Math.round(Math.min(1, Math.max(0, score / maxScore)) * 1000) / 1000;
      const isGlobal = bucketKey === 'GLOBAL:OTHER';
      const labelEn = isGlobal
        ? 'Other regions'
        : b.town
          ? `${b.town}, ${b.country}`
          : `Region ${b.country}`;
      const labelVi = isGlobal
        ? 'Khu vực khác'
        : b.town
          ? `${b.town}, ${b.country}`
          : `Khu vực ${b.country}`;
      return {
        bucketKey,
        countryCode: b.country,
        labelEn,
        labelVi,
        hostCount: b.hosts,
        playerCount: b.players,
        intensity,
        anonymized: b.anonymized,
      };
    })
    .sort((a, b) => b.intensity - a.intensity || a.bucketKey.localeCompare(b.bucketKey));

  return {
    window,
    kThreshold,
    totalHosts: recent.length,
    totalPlayers: buckets.reduce((sum, b) => sum + b.playerCount, 0),
    buckets,
  };
}

/** Owner-only read entry point enforcing assertHubOwnerSession before returning heatmap telemetry. */
export function readOwnerWorldHeatmap(
  session: unknown,
  samples: readonly HostTelemetrySample[],
  options: { window?: HeatmapWindow; kThreshold?: number; nowMs?: number; req?: Request } = {},
): { ok: true; report: WorldHeatmapReport; owner: OwnerSessionContext } | Exclude<RoleGuardResult<OwnerSessionContext>, { ok: true }> {
  const auth = assertHubOwnerSession(session, { requireTrusted: true, req: options.req, nowMs: options.nowMs });
  if (!auth.ok) return auth;
  return {
    ok: true,
    owner: auth.principal,
    report: aggregateWorldHeatmap(samples, options),
  };
}

export const worldHeatmapAggregator = {
  aggregateWorldHeatmap,
  readOwnerWorldHeatmap,
};
