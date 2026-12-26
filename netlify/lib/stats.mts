// Hub statistics aggregation for the console Statistics view and the daily digest.
import { isTestMachine, listJson, type HostRecord, type MachineMark, type SetupRecord, type Store } from './hub.mts';
import { readGatedDownloadStats, type GatedDownloadStatsSummary } from './gated-downloads.mts';
import { ALLOWED_SOURCES, readDownloadStats, type DownloadCounts, type SourceTag } from './source.mts';
import { normalizeSeason, STATS_INTERVAL_HOURS, type SeasonKey, type StoredServerStats, type StoredSystemTotals } from './statistics.mts';

const DAY_MS = 24 * 3600 * 1000;
export const SILENT_DAYS = 14;
export const ABANDONED_DAYS = 60;

export type HostStatus = 'active' | 'silent' | 'abandoned';

export interface HostRunSummary {
  machine: string;
  gameName: string;
  country: string;
  os: string;
  version: string;
  source: SourceTag | 'unknown';
  firstSeen: string;
  lastSeen: string;
  runDays: number;
  uptimeHours: number;
  peakPlayers: number;
  silent: boolean;
}

export interface ServerStatRow {
  machine: string;
  gameName: string;
  country: string;
  city: string;
  seasons: SeasonKey[];
  version: string;
  os: string;
  firstSeen: string;
  lastSeen: string;
  lastReportAt: string | null;
  status: HostStatus;
  runDays: number;
  uptimeHours: number;
  lastPlayers: number;
  peakPlayers: number;
  crashes: number;
  restarts: number;
  backupOk: boolean | null;
  backupAt: string | null;
  uptimeDays14: ('ok' | 'warn' | 'off')[];
  logins7d: number;
  newChars7d: number;
}

export interface StatsWarning {
  machine: string;
  gameName: string;
  country: string;
  city: string;
  kind: 'crashes' | 'backup' | 'silent';
  value: number;
}

export interface HubStats {
  totalHosts: number;
  activeHosts: number;
  silentHosts: number;
  abandonedHosts: number;
  newLast7Days: number;
  newLast24Hours: number;
  totalUptimeHours: number;
  highestPeak: number;
  playersAtLastReport: number;
  lastReportAt: string | null;
  statsHours: number;
  byCountry: Record<string, number>;
  byOs: Record<string, number>;
  byVersion: Record<string, number>;
  bySource: Record<string, number>;
  bySeason: Record<SeasonKey, { hosts: number; players: number }>;
  newPerWeek: { week: string; count: number }[];
  downloads: { total: DownloadCounts; byDay: { day: string; counts: DownloadCounts }[] };
  gatedDownloads: GatedDownloadStatsSummary;
  hosts: HostRunSummary[];
  servers: ServerStatRow[];
  series24h: { label: string; players: number }[];
  series7d: { day: string; peak: number; avg: number; logins: number; newCharacters: number }[];
  series30d: { day: string; peak: number; avg: number }[];
  heatmap7x24: { dayIndex: number; hours: number[] }[];
  health: {
    totalCrashes: number;
    totalRestarts: number;
    backupOkCount: number;
    backupTotalCount: number;
    warnings: StatsWarning[];
  };
  growth: {
    newThisWeek: number;
    newLastWeek: number;
    totalDownloads: number;
    activeRate: number;
    weekly: { week: string; newHosts: number; downloads: number }[];
    funnel: { total: number; active: number; silent: number; abandoned: number };
  };
  systemTotals: StoredSystemTotals | null;
}

function inc(map: Record<string, number>, key: string): void {
  const k = key.trim() || 'unknown';
  map[k] = (map[k] ?? 0) + 1;
}

function utcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function sydneyWeekKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  const sydney = new Date(d.toLocaleString('en-US', { timeZone: 'Australia/Sydney' }));
  const day = sydney.getDay();
  const diff = (day + 6) % 7; // Monday start
  sydney.setDate(sydney.getDate() - diff);
  const y = sydney.getFullYear();
  const m = String(sydney.getMonth() + 1).padStart(2, '0');
  const dt = String(sydney.getDate()).padStart(2, '0');
  return `${y}-${m}-${dt}`;
}

function sumDownloads(c: DownloadCounts): number {
  return (c.fb || 0) + (c.yt || 0) + (c.google || 0) + (c.friend || 0) + (c.other || 0);
}

function lastNonNullHour(srv: StoredServerStats): { players: number; peak: number } {
  const dayKeys = Object.keys(srv.days).sort();
  if (!dayKeys.length) return { players: 0, peak: 0 };
  let peak = 0;
  for (const dk of dayKeys) {
    const d = srv.days[dk];
    if (d.folderPeak > peak) peak = d.folderPeak;
  }
  const latestDay = srv.days[dayKeys[dayKeys.length - 1]];
  let lastPlayers = latestDay.folderPeak;
  for (let h = 23; h >= 0; h--) {
    const v = latestDay.hours[h];
    if (typeof v === 'number') {
      lastPlayers = v;
      break;
    }
  }
  return { players: lastPlayers, peak };
}

export async function computeHubStats(store: Store, now = new Date()): Promise<HubStats> {
  const [hosts, setups, marks, downloads, gatedDownloads, statServers, systemTotals] = await Promise.all([
    listJson<HostRecord>(store, 'hosts/'),
    listJson<SetupRecord>(store, 'setups/'),
    listJson<MachineMark>(store, 'marks/'),
    readDownloadStats(store),
    readGatedDownloadStats(store),
    listJson<StoredServerStats>(store, 'stats-servers/'),
    store.get('stats-totals/system', { type: 'json' }) as Promise<StoredSystemTotals | null>,
  ]);

  const markOf = (machine: string) => marks.find((m) => m.machine === machine);
  const setupByMachine = new Map<string, SetupRecord>();
  for (const s of setups) setupByMachine.set(s.machine, s);

  const hostByMachine = new Map<string, HostRecord>();
  for (const h of hosts) hostByMachine.set(h.machine, h);

  const statByMachine = new Map<string, StoredServerStats>();
  for (const st of statServers) statByMachine.set(st.machine, st);

  const allMachines = new Set<string>([
    ...setupByMachine.keys(),
    ...hostByMachine.keys(),
    ...statByMachine.keys(),
  ]);

  const byCountry: Record<string, number> = {};
  const byOs: Record<string, number> = {};
  const byVersion: Record<string, number> = {};
  const bySource: Record<string, number> = { fb: 0, yt: 0, google: 0, friend: 0, other: 0, unknown: 0 };
  const bySeason: Record<SeasonKey, { hosts: number; players: number }> = {
    s6: { hosts: 0, players: 0 },
    s9: { hosts: 0, players: 0 },
    arena: { hosts: 0, players: 0 },
    classic: { hosts: 0, players: 0 },
  };
  const weekCounts: Record<string, number> = {};
  const hostSummaries: HostRunSummary[] = [];
  const serverRows: ServerStatRow[] = [];
  const warnings: StatsWarning[] = [];

  let activeHosts = 0;
  let silentHosts = 0;
  let abandonedHosts = 0;
  let newLast7Days = 0;
  let newLast24Hours = 0;
  let totalUptimeHours = 0;
  let highestPeak = 0;
  let playersAtLastReport = 0;
  let lastReportAt: string | null = null;
  let totalCrashes = 0;
  let totalRestarts = 0;
  let backupOkCount = 0;
  let backupTotalCount = 0;

  const nowMs = now.getTime();
  const last14Keys: string[] = [];
  for (let i = 13; i >= 0; i--) last14Keys.push(utcDayKey(nowMs - i * DAY_MS));
  const last7Keys = last14Keys.slice(7);
  const last30Keys: string[] = [];
  for (let i = 29; i >= 0; i--) last30Keys.push(utcDayKey(nowMs - i * DAY_MS));

  // Aggregates for time-series and 7x24 heatmap across non-test servers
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
  const todayKey = utcDayKey(nowMs);
  const yesterdayKey = utcDayKey(nowMs - DAY_MS);

  for (const machine of allMachines) {
    const setup = setupByMachine.get(machine);
    const host = hostByMachine.get(machine);
    const stat = statByMachine.get(machine);
    const mark = markOf(machine);
    const isTest = host ? isTestMachine(host.latest.test, mark) : isTestMachine(setup?.test, mark);
    if (isTest) continue;

    const firstSeen = host?.firstSeen ?? stat?.firstAt ?? setup?.firstAt ?? setup?.at ?? now.toISOString();
    const lastSeen = stat?.lastAt ?? host?.lastSeen ?? setup?.at ?? firstSeen;
    if (stat?.lastAt && (!lastReportAt || stat.lastAt > lastReportAt)) {
      lastReportAt = stat.lastAt;
    }

    const firstMs = Date.parse(firstSeen);
    const lastMs = Date.parse(lastSeen);
    const ageDays = Number.isFinite(lastMs) ? (nowMs - lastMs) / DAY_MS : 0;
    const status: HostStatus = ageDays >= ABANDONED_DAYS ? 'abandoned' : ageDays >= SILENT_DAYS ? 'silent' : 'active';
    const silent = status !== 'active';

    if (status === 'active') activeHosts++;
    else if (status === 'silent') silentHosts++;
    else abandonedHosts++;

    if (Number.isFinite(firstMs)) {
      if (nowMs - firstMs <= 7 * DAY_MS) newLast7Days++;
      if (nowMs - firstMs <= DAY_MS) newLast24Hours++;
      inc(weekCounts, sydneyWeekKey(firstSeen));
    }

    const country = host?.lastCountry || setup?.country || 'unknown';
    const city = host?.lastCity || setup?.city || '';
    const os = stat?.os || host?.latest.os || setup?.system.os || 'unknown';
    const version = stat?.version || host?.latest.version || setup?.version || 'unknown';
    const source: SourceTag | 'unknown' = setup?.heardFrom && (ALLOWED_SOURCES as readonly string[]).includes(setup.heardFrom)
      ? setup.heardFrom
      : 'unknown';
    const gameName = host?.latest.game.name || setup?.game.name || '(unnamed)';

    const statHours = stat ? Math.round(stat.uptimeSeconds / 3600) : 0;
    const uptimeHours = Math.max(host?.totalUptimeHours ?? host?.latest.uptimeHours ?? 0, statHours);
    const statPeakInfo = stat ? lastNonNullHour(stat) : { players: 0, peak: 0 };
    const peakPlayers = Math.max(host?.latest.players.peak ?? 0, statPeakInfo.peak);
    const lastPlayers = stat ? statPeakInfo.players : (host?.latest.players.peak ?? 0);

    const seasons: SeasonKey[] = stat?.seasons?.length
      ? stat.seasons
      : (() => {
          const maybe = normalizeSeason((host?.latest as { season?: unknown } | undefined)?.season);
          return maybe ? [maybe] : ['s6'];
        })();

    if (status === 'active') {
      playersAtLastReport += lastPlayers;
    }
    for (const sk of seasons) {
      bySeason[sk].hosts += 1;
      if (status === 'active') bySeason[sk].players += lastPlayers;
    }

    const crashes = stat?.crashes ?? host?.latest.health?.crashes ?? 0;
    const restarts = stat?.restarts ?? 0;
    totalCrashes += crashes;
    totalRestarts += restarts;
    if (stat) {
      backupTotalCount += 1;
      if (stat.backupOk) backupOkCount += 1;
    }

    if (crashes >= 3) {
      warnings.push({ machine, gameName, country, city, kind: 'crashes', value: crashes });
    }
    if (stat && !stat.backupOk) {
      warnings.push({ machine, gameName, country, city, kind: 'backup', value: 1 });
    }
    if (status === 'silent') {
      warnings.push({ machine, gameName, country, city, kind: 'silent', value: Math.round(ageDays) });
    }

    inc(byCountry, country);
    inc(byOs, os);
    inc(byVersion, version);
    inc(bySource, source);
    totalUptimeHours += uptimeHours;
    if (peakPlayers > highestPeak) highestPeak = peakPlayers;

    const runDays = Number.isFinite(firstMs) && Number.isFinite(lastMs)
      ? Math.max(0, Math.round((lastMs - firstMs) / DAY_MS))
      : 0;

    let logins7d = 0;
    let newChars7d = 0;
    const uptimeDays14: ('ok' | 'warn' | 'off')[] = last14Keys.map((dk) => {
      const d = stat?.days[dk];
      if (!d) return 'off';
      const hasData = d.hours.some((v) => typeof v === 'number');
      return hasData ? 'ok' : 'warn';
    });

    if (stat) {
      for (const dk of last7Keys) {
        const d = stat.days[dk];
        if (d) {
          logins7d += d.logins;
          newChars7d += d.newCharacters;
        }
      }
      for (const [dk, d] of Object.entries(stat.days)) {
        const agg = ensureDayAgg(dk);
        agg.peakSum += d.folderPeak;
        agg.logins += d.logins;
        agg.newChars += d.newCharacters;

        const dt = new Date(dk + 'T00:00:00Z');
        const monIdx = (dt.getUTCDay() + 6) % 7; // Mon=0..Sun=6
        for (let h = 0; h < 24; h++) {
          const val = d.hours[h];
          if (typeof val === 'number') {
            agg.hourSum[h] += val;
            agg.hourCount[h] += 1;
            heatSum[monIdx][h] += val;
            heatCount[monIdx][h] += 1;
            if (dk === todayKey || (dk === yesterdayKey && !stat.days[todayKey])) {
              series24Sum[h] += val;
            }
          }
        }
      }
    }

    hostSummaries.push({
      machine,
      gameName,
      country,
      os,
      version,
      source,
      firstSeen,
      lastSeen,
      runDays,
      uptimeHours,
      peakPlayers,
      silent,
    });

    serverRows.push({
      machine,
      gameName,
      country,
      city,
      seasons,
      version,
      os,
      firstSeen,
      lastSeen,
      lastReportAt: stat?.lastAt ?? null,
      status,
      runDays,
      uptimeHours,
      lastPlayers,
      peakPlayers,
      crashes,
      restarts,
      backupOk: stat ? stat.backupOk : null,
      backupAt: stat?.backupAt ?? null,
      uptimeDays14,
      logins7d,
      newChars7d,
    });
  }

  hostSummaries.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  serverRows.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  warnings.sort((a, b) => b.value - a.value);

  const newPerWeek = Object.entries(weekCounts)
    .map(([week, count]) => ({ week, count }))
    .sort((a, b) => b.week.localeCompare(a.week))
    .slice(0, 12);

  const dlByWeek: Record<string, number> = {};
  for (const d of downloads.byDay || []) {
    const wk = sydneyWeekKey(d.day + 'T00:00:00Z');
    dlByWeek[wk] = (dlByWeek[wk] ?? 0) + sumDownloads(d.counts);
  }
  const allWeeks = new Set<string>([
    ...newPerWeek.map((w) => w.week),
    ...Object.keys(dlByWeek),
  ]);
  const weeklyGrowth = [...allWeeks]
    .filter((w) => w !== 'unknown')
    .sort((a, b) => a.localeCompare(b))
    .slice(-12)
    .map((week) => ({
      week,
      newHosts: weekCounts[week] ?? 0,
      downloads: dlByWeek[week] ?? 0,
    }));

  const series24h = series24Sum.map((players, h) => ({
    label: `${String(h).padStart(2, '0')}:00`,
    players,
  }));

  const series7d = last7Keys.map((day) => {
    const agg = dayAgg.get(day);
    if (!agg) return { day, peak: 0, avg: 0, logins: 0, newCharacters: 0 };
    let hSum = 0;
    let hCnt = 0;
    for (let h = 0; h < 24; h++) {
      hSum += agg.hourSum[h];
      hCnt += agg.hourCount[h];
    }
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
    for (let h = 0; h < 24; h++) {
      hSum += agg.hourSum[h];
      hCnt += agg.hourCount[h];
    }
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

  const totalHosts = serverRows.length;
  const totalDownloads = sumDownloads(downloads.total) + (gatedDownloads?.total || 0);
  const thisWeekKey = sydneyWeekKey(now.toISOString());
  const lastWeekKey = sydneyWeekKey(new Date(nowMs - 7 * DAY_MS).toISOString());

  return {
    totalHosts,
    activeHosts,
    silentHosts,
    abandonedHosts,
    newLast7Days,
    newLast24Hours,
    totalUptimeHours,
    highestPeak,
    playersAtLastReport,
    lastReportAt,
    statsHours: STATS_INTERVAL_HOURS,
    byCountry,
    byOs,
    byVersion,
    bySource,
    bySeason,
    newPerWeek,
    downloads,
    gatedDownloads,
    hosts: hostSummaries,
    servers: serverRows,
    series24h,
    series7d,
    series30d,
    heatmap7x24,
    health: {
      totalCrashes,
      totalRestarts,
      backupOkCount,
      backupTotalCount,
      warnings,
    },
    growth: {
      newThisWeek: weekCounts[thisWeekKey] ?? 0,
      newLastWeek: weekCounts[lastWeekKey] ?? 0,
      totalDownloads,
      activeRate: totalHosts > 0 ? Math.round((activeHosts / totalHosts) * 100) : 0,
      weekly: weeklyGrowth,
      funnel: {
        total: totalHosts,
        active: activeHosts,
        silent: silentHosts,
        abandoned: abandonedHosts,
      },
    },
    systemTotals: systemTotals ?? null,
  };
}
