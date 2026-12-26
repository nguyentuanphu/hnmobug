// Server statistics ingestion (POST /api/statistics) and storage helpers.
// Stores totals only: never accepts, reads, or stores player names or player IPs.
// Keeps 12 weeks (84 days) of per-server daily/hourly detail and permanent system totals.
import { cleanMachine } from './report.mts';
import { type Store } from './hub.mts';
import { mutate } from './ledger.mts';

export const STATS_INTERVAL_HOURS = 48;
export const MAX_STATISTICS_BYTES = 64 * 1024;
export const MAX_DAYS_PER_REPORT = 14;
export const DETAIL_RETENTION_DAYS = 84; // 12 weeks

export type SeasonKey = 's6' | 's9' | 'arena' | 'classic';

export interface DayStats {
  hours: (number | null)[];
  logins: number;
  newCharacters: number;
  folderPeak: number;
}

export interface StatisticsReport {
  machine: string;
  season: SeasonKey;
  version: string;
  os: string;
  at: string;
  uptimeSeconds: number;
  crashes: number;
  restarts: number;
  backupOk: boolean;
  backupAt: string | null;
  days: Record<string, DayStats>;
}

export interface StoredServerStats {
  machine: string;
  season: SeasonKey;
  seasons: SeasonKey[];
  version: string;
  os: string;
  firstAt: string;
  lastAt: string;
  uptimeSeconds: number;
  crashes: number;
  restarts: number;
  backupOk: boolean;
  backupAt: string | null;
  days: Record<string, DayStats>;
}

export interface StoredSystemTotals {
  totalReports: number;
  totalLogins: number;
  totalNewCharacters: number;
  totalCrashes: number;
  totalRestarts: number;
  bySeason: Record<SeasonKey, { reports: number; logins: number; newCharacters: number }>;
  updatedAt: string;
}

const ALLOWED_TOP_KEYS = new Set([
  'machine',
  'season',
  'version',
  'os',
  'at',
  'uptimeSeconds',
  'crashes',
  'restarts',
  'backupOk',
  'backupAt',
  'days',
]);

const ALLOWED_DAY_KEYS = new Set([
  'hours',
  'logins',
  'newCharacters',
  'folderPeak',
]);

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 3600 * 1000;

export function normalizeSeason(raw: unknown): SeasonKey | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (s === 's6' || s === 'season6' || s === 'season 6' || s === 'season 6.3' || s === 's6.3') return 's6';
  if (s === 's9' || s === 'season9' || s === 'season 9') return 's9';
  if (s === 'arena') return 'arena';
  if (s === 'classic' || s === '0.97d' || s === 'classic 0.97d') return 'classic';
  return null;
}

function asNonNegInt(v: unknown, max = 10_000_000): number | null {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max) return null;
  return v;
}

function asIso(v: unknown): string | null {
  if (typeof v !== 'string' || v.length < 10 || v.length > 40) return null;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export type ParseResult =
  | { ok: true; report: StatisticsReport }
  | { ok: false; status: number; error: string; field?: string };

export function parseStatisticsPayload(rawText: string): ParseResult {
  if (Buffer.byteLength(rawText, 'utf8') > MAX_STATISTICS_BYTES) {
    return { ok: false, status: 413, error: 'payload_too_large' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, status: 400, error: 'invalid_json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: 'invalid_body' };
  }
  const obj = parsed as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      return { ok: false, status: 400, error: 'unknown_field', field: key };
    }
  }

  const machine = cleanMachine(obj.machine);
  if (!machine) return { ok: false, status: 400, error: 'invalid_machine' };

  const season = normalizeSeason(obj.season);
  if (!season) return { ok: false, status: 400, error: 'invalid_season' };

  if (typeof obj.version !== 'string' || !obj.version.trim() || obj.version.length > 40) {
    return { ok: false, status: 400, error: 'invalid_version' };
  }
  const version = obj.version.trim().slice(0, 40);

  if (typeof obj.os !== 'string' || !obj.os.trim() || obj.os.length > 80) {
    return { ok: false, status: 400, error: 'invalid_os' };
  }
  const os = obj.os.trim().slice(0, 80);

  const at = asIso(obj.at);
  if (!at) return { ok: false, status: 400, error: 'invalid_at' };

  const uptimeSeconds = asNonNegInt(obj.uptimeSeconds, 1_000_000_000);
  if (uptimeSeconds === null) return { ok: false, status: 400, error: 'invalid_uptimeSeconds' };

  const crashes = asNonNegInt(obj.crashes, 1_000_000);
  if (crashes === null) return { ok: false, status: 400, error: 'invalid_crashes' };

  const restarts = asNonNegInt(obj.restarts, 1_000_000);
  if (restarts === null) return { ok: false, status: 400, error: 'invalid_restarts' };

  if (typeof obj.backupOk !== 'boolean') {
    return { ok: false, status: 400, error: 'invalid_backupOk' };
  }
  const backupOk = obj.backupOk;

  let backupAt: string | null = null;
  if (obj.backupAt !== null && obj.backupAt !== undefined) {
    backupAt = asIso(obj.backupAt);
    if (!backupAt) return { ok: false, status: 400, error: 'invalid_backupAt' };
  }

  if (!obj.days || typeof obj.days !== 'object' || Array.isArray(obj.days)) {
    return { ok: false, status: 400, error: 'invalid_days' };
  }
  const dayEntries = Object.entries(obj.days as Record<string, unknown>);
  if (dayEntries.length > MAX_DAYS_PER_REPORT) {
    return { ok: false, status: 400, error: 'too_many_days' };
  }

  const days: Record<string, DayStats> = {};
  for (const [dayKey, dayVal] of dayEntries) {
    if (!DAY_RE.test(dayKey) || Number.isNaN(Date.parse(dayKey + 'T00:00:00Z'))) {
      return { ok: false, status: 400, error: 'invalid_day_key', field: dayKey };
    }
    if (!dayVal || typeof dayVal !== 'object' || Array.isArray(dayVal)) {
      return { ok: false, status: 400, error: 'invalid_day_value', field: dayKey };
    }
    const dObj = dayVal as Record<string, unknown>;
    for (const k of Object.keys(dObj)) {
      if (!ALLOWED_DAY_KEYS.has(k)) {
        return { ok: false, status: 400, error: 'unknown_field', field: `${dayKey}.${k}` };
      }
    }
    if (!Array.isArray(dObj.hours) || dObj.hours.length !== 24) {
      return { ok: false, status: 400, error: 'invalid_hours', field: dayKey };
    }
    const hours: (number | null)[] = [];
    for (const h of dObj.hours) {
      if (h === null) {
        hours.push(null);
      } else {
        const n = asNonNegInt(h, 100_000);
        if (n === null) return { ok: false, status: 400, error: 'invalid_hour_value', field: dayKey };
        hours.push(n);
      }
    }
    const logins = asNonNegInt(dObj.logins, 10_000_000);
    const newCharacters = asNonNegInt(dObj.newCharacters, 10_000_000);
    const folderPeak = asNonNegInt(dObj.folderPeak, 100_000);
    if (logins === null || newCharacters === null || folderPeak === null) {
      return { ok: false, status: 400, error: 'invalid_day_counts', field: dayKey };
    }
    days[dayKey] = { hours, logins, newCharacters, folderPeak };
  }

  return {
    ok: true,
    report: {
      machine,
      season,
      version,
      os,
      at,
      uptimeSeconds,
      crashes,
      restarts,
      backupOk,
      backupAt,
      days,
    },
  };
}

export function emptySystemTotals(nowIso: string): StoredSystemTotals {
  return {
    totalReports: 0,
    totalLogins: 0,
    totalNewCharacters: 0,
    totalCrashes: 0,
    totalRestarts: 0,
    bySeason: {
      s6: { reports: 0, logins: 0, newCharacters: 0 },
      s9: { reports: 0, logins: 0, newCharacters: 0 },
      arena: { reports: 0, logins: 0, newCharacters: 0 },
      classic: { reports: 0, logins: 0, newCharacters: 0 },
    },
    updatedAt: nowIso,
  };
}

export async function recordStatisticsReport(
  store: Store,
  report: StatisticsReport,
  now = new Date(),
): Promise<{ accepted: string[]; nextUtc: string; statsHours: number }> {
  const serverKey = `stats-servers/${report.machine}`;
  const cutoffMs = now.getTime() - DETAIL_RETENTION_DAYS * DAY_MS;
  const accepted = Object.keys(report.days).sort();

  const existing = await store.get(serverKey, { type: 'json' }) as StoredServerStats | null;
  const mergedDays: Record<string, DayStats> = { ...(existing?.days ?? {}) };

  let addedLogins = 0;
  let addedNewChars = 0;
  for (const dayKey of accepted) {
    const incoming = report.days[dayKey];
    const prev = mergedDays[dayKey];
    if (prev) {
      addedLogins += Math.max(0, incoming.logins - prev.logins);
      addedNewChars += Math.max(0, incoming.newCharacters - prev.newCharacters);
    } else {
      addedLogins += incoming.logins;
      addedNewChars += incoming.newCharacters;
    }
    mergedDays[dayKey] = incoming;
  }

  for (const dayKey of Object.keys(mergedDays)) {
    const ms = Date.parse(dayKey + 'T00:00:00Z');
    if (Number.isFinite(ms) && ms < cutoffMs) {
      delete mergedDays[dayKey];
    }
  }

  const seasonsSet = new Set<SeasonKey>(existing?.seasons ?? []);
  seasonsSet.add(report.season);

  const nextServer: StoredServerStats = {
    machine: report.machine,
    season: report.season,
    seasons: [...seasonsSet],
    version: report.version,
    os: report.os,
    firstAt: existing?.firstAt ?? report.at,
    lastAt: report.at,
    uptimeSeconds: report.uptimeSeconds,
    crashes: report.crashes,
    restarts: report.restarts,
    backupOk: report.backupOk,
    backupAt: report.backupAt,
    days: mergedDays,
  };
  await store.setJSON(serverKey, nextServer);

  const nowIso = now.toISOString();
  await mutate<StoredSystemTotals, void>(
    store,
    'stats-totals/system',
    async (existingTotals) => {
      const cur = existingTotals ?? emptySystemTotals(nowIso);
      const next: StoredSystemTotals = {
        ...cur,
        bySeason: {
          s6: { ...cur.bySeason.s6 },
          s9: { ...cur.bySeason.s9 },
          arena: { ...cur.bySeason.arena },
          classic: { ...cur.bySeason.classic },
        },
      };
      next.totalReports += 1;
      next.totalLogins += addedLogins;
      next.totalNewCharacters += addedNewChars;
      next.totalCrashes += report.crashes;
      next.totalRestarts += report.restarts;
      const sb = next.bySeason[report.season];
      sb.reports += 1;
      sb.logins += addedLogins;
      sb.newCharacters += addedNewChars;
      next.updatedAt = nowIso;
      return { next, result: undefined };
    },
  );

  const nextUtc = new Date(now.getTime() + STATS_INTERVAL_HOURS * 3600 * 1000).toISOString();
  return { accepted, nextUtc, statsHours: STATS_INTERVAL_HOURS };
}
