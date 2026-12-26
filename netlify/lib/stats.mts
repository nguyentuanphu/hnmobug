// Hub statistics aggregation for the console Statistics view and the daily digest.
// Reads the precomputed `stats-prepared/summary` (written on report arrival) and `stats-totals/system`
// rather than scanning every server's statistics file on each console open.
import { sydneyDay } from './day.mts';
import { isTestMachine, listJson, type HostRecord, type MachineMark, type SetupRecord, type Store } from './hub.mts';
import { readGatedDownloadStats, type GatedDownloadStatsSummary } from './gated-downloads.mts';
import { ALLOWED_SOURCES, readDownloadStats, type DownloadCounts, type SourceTag } from './source.mts';
import {
  normalizeSeason,
  STATS_INTERVAL_HOURS,
  type PreparedStatsSummary,
  type SeasonKey,
  type StoredSystemTotals,
} from './statistics.mts';
import { type StoredTestBotRun } from './test-bots.mts';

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
  folder: string;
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

export interface TestBotRunRow extends StoredTestBotRun {
  gameName: string;
  country: string;
  city: string;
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
    weekly: { week: string; newHosts: number; downloads: number; activeServers?: number; peak?: number; logins?: number }[];
    funnel: { total: number; active: number; silent: number; abandoned: number };
  };
  systemTotals: StoredSystemTotals | null;
  testBots: TestBotRunRow[];
}

function inc(map: Record<string, number>, key: string): void {
  const k = key.trim() || 'unknown';
  map[k] = (map[k] ?? 0) + 1;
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

function emptyPrepared(now: Date): PreparedStatsSummary {
  const nowMs = now.getTime();
  const last7Keys: string[] = [];
  for (let i = 6; i >= 0; i--) last7Keys.push(sydneyDay(new Date(nowMs - i * DAY_MS)));
  const last30Keys: string[] = [];
  for (let i = 29; i >= 0; i--) last30Keys.push(sydneyDay(new Date(nowMs - i * DAY_MS)));
  return {
    updatedAt: now.toISOString(),
    lastReportAt: null,
    playersAtLastReport: 0,
    highestPeak: 0,
    totalUptimeHours: 0,
    bySeason: {
      s6: { hosts: 0, players: 0 },
      s9: { hosts: 0, players: 0 },
      arena: { hosts: 0, players: 0 },
      classic: { hosts: 0, players: 0 },
    },
    series24h: Array.from({ length: 24 }, (_, h) => ({ label: `${String(h).padStart(2, '0')}:00`, players: 0 })),
    series7d: last7Keys.map((day) => ({ day, peak: 0, avg: 0, logins: 0, newCharacters: 0 })),
    series30d: last30Keys.map((day) => ({ day, peak: 0, avg: 0 })),
    heatmap7x24: Array.from({ length: 7 }, (_, dayIndex) => ({ dayIndex, hours: Array(24).fill(0) })),
    health: { totalCrashes: 0, totalRestarts: 0, backupOkCount: 0, backupTotalCount: 0 },
    servers: [],
  };
}

export async function computeHubStats(store: Store, now = new Date()): Promise<HubStats> {
  const [hosts, setups, marks, downloads, gatedDownloads, preparedRaw, systemTotals, rawTestBots] = await Promise.all([
    listJson<HostRecord>(store, 'hosts/'),
    listJson<SetupRecord>(store, 'setups/'),
    listJson<MachineMark>(store, 'marks/'),
    readDownloadStats(store),
    readGatedDownloadStats(store),
    store.get('stats-prepared/summary', { type: 'json' }) as Promise<PreparedStatsSummary | null>,
    store.get('stats-totals/system', { type: 'json' }) as Promise<StoredSystemTotals | null>,
    store.get('test-bots/recent', { type: 'json' }) as Promise<StoredTestBotRun[] | null>,
  ]);

  const prepared = preparedRaw ?? emptyPrepared(now);
  const markOf = (machine: string) => marks.find((m) => m.machine === machine);
  const setupByMachine = new Map<string, SetupRecord>();
  for (const s of setups) setupByMachine.set(s.machine, s);

  const hostByMachine = new Map<string, HostRecord>();
  for (const h of hosts) hostByMachine.set(h.machine, h);

  const prepByMachine = new Map<string, PreparedStatsSummary['servers'][number][]>();
  for (const ps of prepared.servers) {
    const arr = prepByMachine.get(ps.machine) ?? [];
    arr.push(ps);
    prepByMachine.set(ps.machine, arr);
  }

  const allMachines = new Set<string>([
    ...setupByMachine.keys(),
    ...hostByMachine.keys(),
    ...prepByMachine.keys(),
  ]);

  const byCountry: Record<string, number> = {};
  const byOs: Record<string, number> = {};
  const byVersion: Record<string, number> = {};
  const bySource: Record<string, number> = { fb: 0, yt: 0, google: 0, friend: 0, other: 0, unknown: 0 };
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

  const nowMs = now.getTime();

  for (const machine of allMachines) {
    const setup = setupByMachine.get(machine);
    const host = hostByMachine.get(machine);
    const preps = prepByMachine.get(machine) ?? [undefined];
    const mark = markOf(machine);
    const isTest = host ? isTestMachine(host.latest.test, mark) : isTestMachine(setup?.test, mark);
    if (isTest) continue;

    for (const prep of preps) {
      const firstSeen = host?.firstSeen ?? prep?.firstAt ?? setup?.firstAt ?? setup?.at ?? now.toISOString();
      const lastSeen = prep?.lastAt ?? host?.lastSeen ?? setup?.at ?? firstSeen;

      const firstMs = Date.parse(firstSeen);
      const lastMs = Date.parse(lastSeen);
      const ageDays = Number.isFinite(lastMs) ? (nowMs - lastMs) / DAY_MS : 0;
      const status: HostStatus = ageDays >= ABANDONED_DAYS ? 'abandoned' : ageDays >= SILENT_DAYS ? 'silent' : 'active';
      const silent = status !== 'active';

      if (prep === preps[0]) {
        if (status === 'active') activeHosts++;
        else if (status === 'silent') silentHosts++;
        else abandonedHosts++;

        if (Number.isFinite(firstMs)) {
          if (nowMs - firstMs <= 7 * DAY_MS) newLast7Days++;
          if (nowMs - firstMs <= DAY_MS) newLast24Hours++;
          inc(weekCounts, sydneyWeekKey(firstSeen));
        }
      }

      const country = host?.lastCountry || setup?.country || 'unknown';
      const city = host?.lastCity || setup?.city || '';
      const os = prep?.os || host?.latest.os || setup?.system.os || 'unknown';
      const version = prep?.version || host?.latest.version || setup?.version || 'unknown';
      const source: SourceTag | 'unknown' = setup?.heardFrom && (ALLOWED_SOURCES as readonly string[]).includes(setup.heardFrom)
        ? setup.heardFrom
        : 'unknown';
      const gameName = host?.latest.game.name || setup?.game.name || '(unnamed)';

      const uptimeHours = Math.max(host?.totalUptimeHours ?? host?.latest.uptimeHours ?? 0, prep?.uptimeHours ?? 0);
      const peakPlayers = Math.max(host?.latest.players.peak ?? 0, prep?.peakPlayers ?? 0);
      const lastPlayers = prep ? prep.lastPlayers : (host?.latest.players.peak ?? 0);

      const seasons: SeasonKey[] = prep?.seasons?.length
        ? prep.seasons
        : (() => {
            const maybe = normalizeSeason((host?.latest as { season?: unknown } | undefined)?.season);
            return maybe ? [maybe] : ['s6'];
          })();

      if (status === 'active') playersAtLastReport += lastPlayers;

      const crashes = prep?.crashes ?? host?.latest.health?.crashes ?? 0;
      const restarts = prep?.restarts ?? 0;

      if (prep === preps[0]) {
        if (crashes >= 3) warnings.push({ machine, gameName, country, city, kind: 'crashes', value: crashes });
        if (prep && !prep.backupOk) warnings.push({ machine, gameName, country, city, kind: 'backup', value: 1 });
        if (status === 'silent') warnings.push({ machine, gameName, country, city, kind: 'silent', value: Math.round(ageDays) });
        inc(byCountry, country);
        inc(byOs, os);
        inc(byVersion, version);
        inc(bySource, source);
      }
      totalUptimeHours += uptimeHours;
      if (peakPlayers > highestPeak) highestPeak = peakPlayers;

      const runDays = Number.isFinite(firstMs) && Number.isFinite(lastMs)
        ? Math.max(0, Math.round((lastMs - firstMs) / DAY_MS))
        : 0;

      if (prep === preps[0]) {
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
      }

      serverRows.push({
        machine,
        folder: prep?.folder ?? '',
        gameName,
        country,
        city,
        seasons,
        version,
        os,
        firstSeen,
        lastSeen,
        lastReportAt: prep?.lastAt ?? null,
        status,
        runDays,
        uptimeHours,
        lastPlayers,
        peakPlayers,
        crashes,
        restarts,
        backupOk: prep ? prep.backupOk : null,
        backupAt: prep?.backupAt ?? null,
        uptimeDays14: prep?.uptimeDays14 ?? Array(14).fill('off'),
        logins7d: prep?.logins7d ?? 0,
        newChars7d: prep?.newChars7d ?? 0,
      });
    }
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
  const sysWeekly = systemTotals?.weekly ?? {};
  const allWeeks = new Set<string>([
    ...newPerWeek.map((w) => w.week),
    ...Object.keys(dlByWeek),
    ...Object.keys(sysWeekly),
  ]);
  const weeklyGrowth = [...allWeeks]
    .filter((w) => w !== 'unknown')
    .sort((a, b) => a.localeCompare(b))
    .map((week) => {
      const sw = sysWeekly[week];
      const testBots: TestBotRunRow[] = (Array.isArray(rawTestBots) ? rawTestBots : []).map((r) => {
    const setup = setupByMachine.get(r.machine);
    const host = hostByMachine.get(r.machine);
    return {
      ...r,
      gameName: host?.latest.game.name || setup?.game.name || '(unnamed)',
      country: host?.lastCountry || setup?.country || 'unknown',
      city: host?.lastCity || setup?.city || '',
    };
  });

  return {
        week,
        newHosts: weekCounts[week] ?? 0,
        downloads: (dlByWeek[week] ?? 0) + (sw?.downloads ?? 0),
        activeServers: sw?.activeServers,
        peak: sw?.peak,
        logins: sw?.logins,
      };
    });

  const totalHosts = serverRows.length;
  const totalDownloads = sumDownloads(downloads.total) + (gatedDownloads?.total || 0);
  const thisWeekKey = sydneyWeekKey(now.toISOString());
  const lastWeekKey = sydneyWeekKey(new Date(nowMs - 7 * DAY_MS).toISOString());

  const testBots: TestBotRunRow[] = (Array.isArray(rawTestBots) ? rawTestBots : []).map((r) => {
    const setup = setupByMachine.get(r.machine);
    const host = hostByMachine.get(r.machine);
    return {
      ...r,
      gameName: host?.latest.game.name || setup?.game.name || '(unnamed)',
      country: host?.lastCountry || setup?.country || 'unknown',
      city: host?.lastCity || setup?.city || '',
    };
  });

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
    lastReportAt: prepared.lastReportAt,
    statsHours: STATS_INTERVAL_HOURS,
    byCountry,
    byOs,
    byVersion,
    bySource,
    bySeason: prepared.bySeason,
    newPerWeek,
    downloads,
    gatedDownloads,
    hosts: hostSummaries,
    servers: serverRows,
    series24h: prepared.series24h,
    series7d: prepared.series7d,
    series30d: prepared.series30d,
    heatmap7x24: prepared.heatmap7x24,
    health: {
      totalCrashes: prepared.health.totalCrashes,
      totalRestarts: prepared.health.totalRestarts,
      backupOkCount: prepared.health.backupOkCount,
      backupTotalCount: prepared.health.backupTotalCount,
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
    testBots,
  };
}
