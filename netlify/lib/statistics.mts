// Server statistics ingestion (POST /api/statistics) and storage helpers.
// Stores totals only: never accepts, reads, or stores player names or player IPs.
// Keeps 12 weeks (84 days) of per-server daily/hourly detail per season,
// permanent weekly & cumulative system totals, and a prepared summary for O(1) console reads.
import { sydneyDay } from './day.mts';
import { cleanFolder } from './limits.mts';
import { cleanMachine } from './report.mts';
import { listJson, type Store } from './hub.mts';
import { mutate } from './ledger.mts';

export const STATS_INTERVAL_HOURS = 48;
export const MAX_STATISTICS_BYTES = 64 * 1024;
export const MAX_DAYS_PER_REPORT = 14;
export const DETAIL_RETENTION_DAYS = 84; // 12 weeks

export type SeasonKey = 's6' | 's9' | 'arena' | 'classic';
export const VALID_SEASON_KEYS: readonly SeasonKey[] = ['s6', 's9', 'arena', 'classic'];

export interface DayStats {
  hours: (number | null)[];
  logins: number;
  newCharacters: number;
  folderPeak: number;
}

export interface StatisticsReport {
  machine: string;
  folder: string;
  version: string;
  os: string;
  at: string;
  uptimeSeconds: number;
  /** Crashes since the previous statistics report (not cumulative). */
  crashes: number;
  /** Restarts since the previous statistics report (not cumulative). */
  restarts: number;
  backupOk: boolean;
  backupAt: string | null;
  seasons: Partial<Record<SeasonKey, { days: Record<string, DayStats> }>>;
  autoErrorKey?: unknown;
  receipt?: unknown;
}

export interface StoredServerStats {
  machine: string;
  folder: string;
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
  seasonsData: Partial<Record<SeasonKey, { days: Record<string, DayStats> }>>;
}

export interface WeeklySystemLine {
  activeServers: number;
  peak: number;
  logins: number;
  newCharacters: number;
  downloads: number;
}

export interface StoredSystemTotals {
  totalReports: number;
  totalLogins: number;
  totalNewCharacters: number;
  totalCrashes: number;
  totalRestarts: number;
  bySeason: Record<SeasonKey, { reports: number; logins: number; newCharacters: number }>;
  /** Permanent weekly lines for the whole system, never pruned after 12 weeks. */
  weekly: Record<string, WeeklySystemLine>;
  updatedAt: string;
}

export interface PreparedStatsSummary {
  updatedAt: string;
  lastReportAt: string | null;
  playersAtLastReport: number;
  highestPeak: number;
  totalUptimeHours: number;
  bySeason: Record<SeasonKey, { hosts: number; players: number }>;
  series24h: { label: string; players: number }[];
  series7d: { day: string; peak: number; avg: number; logins: number; newCharacters: number }[];
  series30d: { day: string; peak: number; avg: number }[];
  heatmap7x24: { dayIndex: number; hours: number[] }[];
  health: {
    totalCrashes: number;
    totalRestarts: number;
    backupOkCount: number;
    backupTotalCount: number;
  };
  servers: {
    machine: string;
    folder: string;
    seasons: SeasonKey[];
    version: string;
    os: string;
    firstAt: string;
    lastAt: string;
    uptimeHours: number;
    lastPlayers: number;
    peakPlayers: number;
    crashes: number;
    restarts: number;
    backupOk: boolean;
    backupAt: string | null;
    uptimeDays14: ('ok' | 'warn' | 'off')[];
    logins7d: number;
    newChars7d: number;
  }[];
}

const ALLOWED_TOP_KEYS = new Set([
  'machine',
  'folder',
  'version',
  'os',
  'at',
  'uptimeSeconds',
  'crashes',
  'restarts',
  'backupOk',
  'backupAt',
  'seasons',
  'autoErrorKey',
  'receipt',
]);

const ALLOWED_SEASON_OBJ_KEYS = new Set(['days']);

const ALLOWED_DAY_KEYS = new Set([
  'hours',
  'logins',
  'newCharacters',
  'folderPeak',
]);

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
const KNOWN_OS_RE = /^(Windows|Linux|macOS|Darwin|FreeBSD)(\s+[A-Za-z0-9._-]+)*$/i;
const DAY_MS = 24 * 3600 * 1000;

export function normalizeSeason(raw: unknown): SeasonKey | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (s === 's6' || s === 's9' || s === 'arena' || s === 'classic') return s;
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

export function utcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function utcWeekKey(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'unknown';
  const d = new Date(ms);
  const day = d.getUTCDay();
  const diff = (day + 6) % 7; // Monday start
  d.setUTCDate(d.getUTCDate() - diff);
  return d.toISOString().slice(0, 10);
}

export type ParseResult =
  | { ok: true; report: StatisticsReport }
  | { ok: false; status: number; error: string; field?: string };

export function parseStatisticsPayload(rawText: string, now = new Date()): ParseResult {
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

  let folder = '';
  if (obj.folder !== undefined && obj.folder !== null && obj.folder !== '') {
    if (typeof obj.folder !== 'string') return { ok: false, status: 400, error: 'invalid_folder' };
    folder = cleanFolder(obj.folder);
    if (!folder) return { ok: false, status: 400, error: 'invalid_folder' };
  }

  if (typeof obj.version !== 'string' || !VERSION_RE.test(obj.version.trim()) || obj.version.length > 40) {
    return { ok: false, status: 400, error: 'invalid_version' };
  }
  const version = obj.version.trim();

  if (typeof obj.os !== 'string' || !KNOWN_OS_RE.test(obj.os.trim()) || obj.os.length > 40) {
    return { ok: false, status: 400, error: 'invalid_os' };
  }
  const os = obj.os.trim();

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

  if (!obj.seasons || typeof obj.seasons !== 'object' || Array.isArray(obj.seasons)) {
    return { ok: false, status: 400, error: 'invalid_seasons' };
  }
  const seasonEntries = Object.entries(obj.seasons as Record<string, unknown>);
  if (seasonEntries.length === 0) {
    return { ok: false, status: 400, error: 'empty_seasons' };
  }

  const todayKey = sydneyDay(now);
  const minDayKey = sydneyDay(new Date(now.getTime() - MAX_DAYS_PER_REPORT * DAY_MS));
  const seasons: Partial<Record<SeasonKey, { days: Record<string, DayStats> }>> = {};

  for (const [sKeyRaw, sVal] of seasonEntries) {
    if (!(VALID_SEASON_KEYS as readonly string[]).includes(sKeyRaw)) {
      return { ok: false, status: 400, error: 'invalid_season', field: sKeyRaw };
    }
    const sKey = sKeyRaw as SeasonKey;
    if (!sVal || typeof sVal !== 'object' || Array.isArray(sVal)) {
      return { ok: false, status: 400, error: 'invalid_season_value', field: sKey };
    }
    const sObj = sVal as Record<string, unknown>;
    for (const k of Object.keys(sObj)) {
      if (!ALLOWED_SEASON_OBJ_KEYS.has(k)) {
        return { ok: false, status: 400, error: 'unknown_field', field: `${sKey}.${k}` };
      }
    }
    if (!sObj.days || typeof sObj.days !== 'object' || Array.isArray(sObj.days)) {
      return { ok: false, status: 400, error: 'invalid_days', field: sKey };
    }
    const dayEntries = Object.entries(sObj.days as Record<string, unknown>);
    if (dayEntries.length > MAX_DAYS_PER_REPORT) {
      return { ok: false, status: 400, error: 'too_many_days', field: sKey };
    }

    const days: Record<string, DayStats> = {};
    for (const [dayKey, dayVal] of dayEntries) {
      if (!DAY_RE.test(dayKey) || Number.isNaN(Date.parse(dayKey + 'T00:00:00Z'))) {
        return { ok: false, status: 400, error: 'invalid_day_key', field: `${sKey}.${dayKey}` };
      }
      if (dayKey > todayKey || dayKey < minDayKey) {
        return { ok: false, status: 400, error: 'day_out_of_range', field: `${sKey}.${dayKey}` };
      }
      if (!dayVal || typeof dayVal !== 'object' || Array.isArray(dayVal)) {
        return { ok: false, status: 400, error: 'invalid_day_value', field: `${sKey}.${dayKey}` };
      }
      const dObj = dayVal as Record<string, unknown>;
      for (const k of Object.keys(dObj)) {
        if (!ALLOWED_DAY_KEYS.has(k)) {
          return { ok: false, status: 400, error: 'unknown_field', field: `${sKey}.${dayKey}.${k}` };
        }
      }
      if (!Array.isArray(dObj.hours) || dObj.hours.length !== 24) {
        return { ok: false, status: 400, error: 'invalid_hours', field: `${sKey}.${dayKey}` };
      }
      const hours: (number | null)[] = [];
      for (const h of dObj.hours) {
        if (h === null) {
          hours.push(null);
        } else {
          const n = asNonNegInt(h, 100_000);
          if (n === null) return { ok: false, status: 400, error: 'invalid_hour_value', field: `${sKey}.${dayKey}` };
          hours.push(n);
        }
      }
      const logins = asNonNegInt(dObj.logins, 10_000_000);
      const newCharacters = asNonNegInt(dObj.newCharacters, 10_000_000);
      const folderPeak = asNonNegInt(dObj.folderPeak, 100_000);
      if (logins === null || newCharacters === null || folderPeak === null) {
        return { ok: false, status: 400, error: 'invalid_day_counts', field: `${sKey}.${dayKey}` };
      }
      days[dayKey] = { hours, logins, newCharacters, folderPeak };
    }
    seasons[sKey] = { days };
  }

  return {
    ok: true,
    report: {
      machine,
      folder,
      version,
      os,
      at,
      uptimeSeconds,
      crashes,
      restarts,
      backupOk,
      backupAt,
      seasons,
      autoErrorKey: obj.autoErrorKey,
      receipt: obj.receipt,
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
    weekly: {},
    updatedAt: nowIso,
  };
}

function serverLastAndPeak(srv: StoredServerStats): { lastPlayers: number; peakPlayers: number } {
  let peakPlayers = 0;
  let latestDayKey = '';
  let lastPlayers = 0;
  for (const sKey of VALID_SEASON_KEYS) {
    const sData = srv.seasonsData[sKey];
    if (!sData) continue;
    for (const [dk, d] of Object.entries(sData.days)) {
      if (d.folderPeak > peakPlayers) peakPlayers = d.folderPeak;
      if (dk >= latestDayKey) {
        let dayLast = d.folderPeak;
        for (let h = 23; h >= 0; h--) {
          const v = d.hours[h];
          if (typeof v === 'number') {
            dayLast = v;
            break;
          }
        }
        if (dk > latestDayKey) {
          latestDayKey = dk;
          lastPlayers = dayLast;
        } else {
          lastPlayers += dayLast;
        }
      }
    }
  }
  return { lastPlayers, peakPlayers };
}

export async function rebuildPreparedSummary(store: Store, now = new Date()): Promise<PreparedStatsSummary> {
  const servers = await listJson<StoredServerStats>(store, 'stats-servers/');
  const nowMs = now.getTime();
  const todayKey = sydneyDay(now);
  const yesterdayKey = sydneyDay(new Date(nowMs - DAY_MS));

  const last14Keys: string[] = [];
  for (let i = 13; i >= 0; i--) last14Keys.push(sydneyDay(new Date(nowMs - i * DAY_MS)));
  const last7Keys = last14Keys.slice(7);
  const last30Keys: string[] = [];
  for (let i = 29; i >= 0; i--) last30Keys.push(sydneyDay(new Date(nowMs - i * DAY_MS)));

  const dayAgg = new Map<string, { peakSum: number; hourSum: number[]; hourCount: number[]; logins: number; newChars: number }>();
  const ensureDayAgg = (day: string) => {
    let cur = dayAgg.get(day);
    if (!cur) {
      cur = { peakSum: 0, hourSum: Array(24).fill(0), hourCount: Array(24).fill(0), logins: 0, newChars: 0 };
      dayAgg.set(day, cur);
    }
    return cur;
  };

  const heatSum: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  const heatCount: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  const series24Sum: number[] = Array(24).fill(0);

  const bySeason: Record<SeasonKey, { hosts: number; players: number }> = {
    s6: { hosts: 0, players: 0 },
    s9: { hosts: 0, players: 0 },
    arena: { hosts: 0, players: 0 },
    classic: { hosts: 0, players: 0 },
  };

  let lastReportAt: string | null = null;
  let playersAtLastReport = 0;
  let highestPeak = 0;
  let totalUptimeHours = 0;
  let totalCrashes = 0;
  let totalRestarts = 0;
  let backupOkCount = 0;
  let backupTotalCount = 0;

  const summaryServers: PreparedStatsSummary['servers'] = [];

  for (const srv of servers) {
    if (!lastReportAt || srv.lastAt > lastReportAt) lastReportAt = srv.lastAt;
    const { lastPlayers, peakPlayers } = serverLastAndPeak(srv);
    const uptimeHours = Math.round(srv.uptimeSeconds / 3600);
    totalUptimeHours += uptimeHours;
    if (peakPlayers > highestPeak) highestPeak = peakPlayers;
    playersAtLastReport += lastPlayers;
    totalCrashes += srv.crashes;
    totalRestarts += srv.restarts;
    backupTotalCount += 1;
    if (srv.backupOk) backupOkCount += 1;

    const activeDaySet = new Set<string>();
    const hasHourDaySet = new Set<string>();
    let logins7d = 0;
    let newChars7d = 0;

    for (const sKey of VALID_SEASON_KEYS) {
      const sData = srv.seasonsData[sKey];
      if (!sData) continue;
      bySeason[sKey].hosts += 1;
      const dayKeys = Object.keys(sData.days).sort();
      if (dayKeys.length) {
        const latestD = sData.days[dayKeys[dayKeys.length - 1]];
        let sLast = latestD.folderPeak;
        for (let h = 23; h >= 0; h--) {
          if (typeof latestD.hours[h] === 'number') { sLast = latestD.hours[h] as number; break; }
        }
        bySeason[sKey].players += sLast;
      }
      for (const [dk, d] of Object.entries(sData.days)) {
        activeDaySet.add(dk);
        if (d.hours.some((v) => typeof v === 'number')) hasHourDaySet.add(dk);
        if (last7Keys.includes(dk)) {
          logins7d += d.logins;
          newChars7d += d.newCharacters;
        }
        const agg = ensureDayAgg(dk);
        agg.peakSum += d.folderPeak;
        agg.logins += d.logins;
        agg.newChars += d.newCharacters;

        const dt = new Date(dk + 'T00:00:00Z');
        const monIdx = (dt.getUTCDay() + 6) % 7;
        for (let h = 0; h < 24; h++) {
          const val = d.hours[h];
          if (typeof val === 'number') {
            agg.hourSum[h] += val;
            agg.hourCount[h] += 1;
            heatSum[monIdx][h] += val;
            heatCount[monIdx][h] += 1;
            if (dk === todayKey || (dk === yesterdayKey && !sData.days[todayKey])) {
              series24Sum[h] += val;
            }
          }
        }
      }
    }

    const uptimeDays14: ('ok' | 'warn' | 'off')[] = last14Keys.map((dk) => {
      if (!activeDaySet.has(dk)) return 'off';
      return hasHourDaySet.has(dk) ? 'ok' : 'warn';
    });

    summaryServers.push({
      machine: srv.machine,
      folder: srv.folder || '',
      seasons: srv.seasons,
      version: srv.version,
      os: srv.os,
      firstAt: srv.firstAt,
      lastAt: srv.lastAt,
      uptimeHours,
      lastPlayers,
      peakPlayers,
      crashes: srv.crashes,
      restarts: srv.restarts,
      backupOk: srv.backupOk,
      backupAt: srv.backupAt,
      uptimeDays14,
      logins7d,
      newChars7d,
    });
  }

  const series24h = series24Sum.map((players, h) => ({
    label: `${String(h).padStart(2, '0')}:00`,
    players,
  }));

  const series7d = last7Keys.map((day) => {
    const agg = dayAgg.get(day);
    if (!agg) return { day, peak: 0, avg: 0, logins: 0, newCharacters: 0 };
    let hSum = 0;
    let hCnt = 0;
    for (let h = 0; h < 24; h++) { hSum += agg.hourSum[h]; hCnt += agg.hourCount[h]; }
    return {
      day,
      peak: agg.peakSum,
      avg: hCnt > 0 ? Math.round(hSum / hCnt) : 0,
      logins: agg.logins,
      newCharacters: agg.newChars,
    };
  });

  const series30d = last30Keys.map((day) => {
    const agg = dayAgg.get(day);
    if (!agg) return { day, peak: 0, avg: 0 };
    let hSum = 0;
    let hCnt = 0;
    for (let h = 0; h < 24; h++) { hSum += agg.hourSum[h]; hCnt += agg.hourCount[h]; }
    return {
      day,
      peak: agg.peakSum,
      avg: hCnt > 0 ? Math.round(hSum / hCnt) : 0,
    };
  });

  const heatmap7x24 = heatSum.map((row, dayIndex) => ({
    dayIndex,
    hours: row.map((sum, h) => (heatCount[dayIndex][h] > 0 ? Math.round(sum / heatCount[dayIndex][h]) : 0)),
  }));

  const prepared: PreparedStatsSummary = {
    updatedAt: now.toISOString(),
    lastReportAt,
    playersAtLastReport,
    highestPeak,
    totalUptimeHours,
    bySeason,
    series24h,
    series7d,
    series30d,
    heatmap7x24,
    health: { totalCrashes, totalRestarts, backupOkCount, backupTotalCount },
    servers: summaryServers,
  };
  await store.setJSON('stats-prepared/summary', prepared);
  return prepared;
}

export async function recordStatisticsReport(
  store: Store,
  report: StatisticsReport,
  now = new Date(),
): Promise<{ accepted: string[]; nextUtc: string; statsHours: number; duplicate?: boolean }> {
  const nextUtc = new Date(now.getTime() + STATS_INTERVAL_HOURS * 3600 * 1000).toISOString();
  const serverKey = report.folder ? `stats-servers/${report.machine}__${report.folder}` : `stats-servers/${report.machine}`;
  const existing = await store.get(serverKey, { type: 'json' }) as StoredServerStats | null;

  // Idempotency guard: if a report with the same or older `at` arrives again, do not double-count crashes/restarts.
  if (existing && Date.parse(report.at) <= Date.parse(existing.lastAt)) {
    return { accepted: [], nextUtc, statsHours: STATS_INTERVAL_HOURS, duplicate: true };
  }

  const cutoffMs = now.getTime() - DETAIL_RETENTION_DAYS * DAY_MS;
  const acceptedSet = new Set<string>();
  const seasonsData: StoredServerStats['seasonsData'] = { ...(existing?.seasonsData ?? {}) };
  const seasonsSet = new Set<SeasonKey>(existing?.seasons ?? []);

  let addedLogins = 0;
  let addedNewChars = 0;
  const weekDelta: Record<string, { logins: number; newChars: number; peak: number }> = {};
  const seasonDeltas: Partial<Record<SeasonKey, { reports: number; logins: number; newCharacters: number }>> = {};

  for (const sKey of VALID_SEASON_KEYS) {
    const incomingSeason = report.seasons[sKey];
    if (!incomingSeason) continue;
    seasonsSet.add(sKey);
    const prevSeasonDays = seasonsData[sKey]?.days ?? {};
    const mergedDays: Record<string, DayStats> = { ...prevSeasonDays };
    let sAddedLogins = 0;
    let sAddedNewChars = 0;

    for (const dayKey of Object.keys(incomingSeason.days).sort()) {
      acceptedSet.add(`${sKey}:${dayKey}`);
      const incoming = incomingSeason.days[dayKey];
      const prev = mergedDays[dayKey];
      // Same day twice (same season): newer report replaces the day, never added.
      // Note: if a sudden smaller number arrives for the same day, delta clamps at 0 (rare; avoids subtracting totals).
      const dLogins = prev ? Math.max(0, incoming.logins - prev.logins) : incoming.logins;
      const dChars = prev ? Math.max(0, incoming.newCharacters - prev.newCharacters) : incoming.newCharacters;
      sAddedLogins += dLogins;
      sAddedNewChars += dChars;
      addedLogins += dLogins;
      addedNewChars += dChars;
      mergedDays[dayKey] = incoming;

      const wk = utcWeekKey(dayKey + 'T00:00:00Z');
      const wd = weekDelta[wk] ?? (weekDelta[wk] = { logins: 0, newChars: 0, peak: 0 });
      wd.logins += dLogins;
      wd.newChars += dChars;
      if (incoming.folderPeak > wd.peak) wd.peak = incoming.folderPeak;
    }

    for (const dk of Object.keys(mergedDays)) {
      const ms = Date.parse(dk + 'T00:00:00Z');
      if (Number.isFinite(ms) && ms < cutoffMs) {
        delete mergedDays[dk];
      }
    }
    seasonsData[sKey] = { days: mergedDays };
    seasonDeltas[sKey] = { reports: 1, logins: sAddedLogins, newCharacters: sAddedNewChars };
  }

  const nextServer: StoredServerStats = {
    machine: report.machine,
    folder: report.folder,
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
    seasonsData,
  };
  await store.setJSON(serverKey, nextServer);

  const prepared = await rebuildPreparedSummary(store, now);
  const reportWeek = utcWeekKey(report.at);
  const activeServersCount = prepared.servers.length;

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
        weekly: { ...(cur.weekly ?? {}) },
      };
      next.totalReports += 1;
      next.totalLogins += addedLogins;
      next.totalNewCharacters += addedNewChars;
      next.totalCrashes += report.crashes;
      next.totalRestarts += report.restarts;
      for (const sKey of VALID_SEASON_KEYS) {
        const sd = seasonDeltas[sKey];
        if (!sd) continue;
        next.bySeason[sKey].reports += sd.reports;
        next.bySeason[sKey].logins += sd.logins;
        next.bySeason[sKey].newCharacters += sd.newCharacters;
      }
      for (const [wk, wd] of Object.entries(weekDelta)) {
        const prevW = next.weekly[wk] ?? { activeServers: 0, peak: 0, logins: 0, newCharacters: 0, downloads: 0 };
        next.weekly[wk] = {
          activeServers: wk === reportWeek ? Math.max(prevW.activeServers, activeServersCount) : prevW.activeServers,
          peak: Math.max(prevW.peak, wd.peak),
          logins: prevW.logins + wd.logins,
          newCharacters: prevW.newCharacters + wd.newChars,
          downloads: prevW.downloads,
        };
      }
      next.updatedAt = nowIso;
      return { next, result: undefined };
    },
  );

  return { accepted: [...acceptedSet].sort(), nextUtc, statsHours: STATS_INTERVAL_HOURS };
}
