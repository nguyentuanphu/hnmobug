// Hub statistics aggregation for the console Statistics view and the daily digest.
import { isTestMachine, listJson, type HostRecord, type MachineMark, type SetupRecord, type Store } from './hub.mts';
import { readGatedDownloadStats, type GatedDownloadStatsSummary } from './gated-downloads.mts';
import { ALLOWED_SOURCES, readDownloadStats, type DownloadCounts, type SourceTag } from './source.mts';

const DAY_MS = 24 * 3600 * 1000;
export const SILENT_DAYS = 14;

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

export interface HubStats {
  totalHosts: number;
  activeHosts: number;
  silentHosts: number;
  newLast7Days: number;
  newLast24Hours: number;
  totalUptimeHours: number;
  highestPeak: number;
  byCountry: Record<string, number>;
  byOs: Record<string, number>;
  byVersion: Record<string, number>;
  bySource: Record<string, number>;
  newPerWeek: { week: string; count: number }[];
  downloads: { total: DownloadCounts; byDay: { day: string; counts: DownloadCounts }[] };
  gatedDownloads: GatedDownloadStatsSummary;
  hosts: HostRunSummary[];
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

export async function computeHubStats(store: Store, now = new Date()): Promise<HubStats> {
  const [hosts, setups, marks, downloads, gatedDownloads] = await Promise.all([
    listJson<HostRecord>(store, 'hosts/'),
    listJson<SetupRecord>(store, 'setups/'),
    listJson<MachineMark>(store, 'marks/'),
    readDownloadStats(store),
    readGatedDownloadStats(store),
  ]);

  const markOf = (machine: string) => marks.find((m) => m.machine === machine);
  const setupByMachine = new Map<string, SetupRecord>();
  for (const s of setups) setupByMachine.set(s.machine, s);

  const hostByMachine = new Map<string, HostRecord>();
  for (const h of hosts) hostByMachine.set(h.machine, h);

  const allMachines = new Set<string>([...setupByMachine.keys(), ...hostByMachine.keys()]);
  const byCountry: Record<string, number> = {};
  const byOs: Record<string, number> = {};
  const byVersion: Record<string, number> = {};
  const bySource: Record<string, number> = { fb: 0, yt: 0, google: 0, friend: 0, other: 0, unknown: 0 };
  const weekCounts: Record<string, number> = {};
  const hostSummaries: HostRunSummary[] = [];

  let activeHosts = 0;
  let silentHosts = 0;
  let newLast7Days = 0;
  let newLast24Hours = 0;
  let totalUptimeHours = 0;
  let highestPeak = 0;

  const nowMs = now.getTime();
  for (const machine of allMachines) {
    const setup = setupByMachine.get(machine);
    const host = hostByMachine.get(machine);
    const mark = markOf(machine);
    const isTest = host ? isTestMachine(host.latest.test, mark) : isTestMachine(setup?.test, mark);
    if (isTest) continue;

    const firstSeen = host?.firstSeen ?? setup?.firstAt ?? setup?.at ?? now.toISOString();
    const lastSeen = host?.lastSeen ?? setup?.at ?? firstSeen;
    const firstMs = Date.parse(firstSeen);
    const lastMs = Date.parse(lastSeen);
    const ageDays = Number.isFinite(lastMs) ? (nowMs - lastMs) / DAY_MS : 0;
    const silent = ageDays >= SILENT_DAYS;
    if (silent) silentHosts++;
    else activeHosts++;

    if (Number.isFinite(firstMs)) {
      if (nowMs - firstMs <= 7 * DAY_MS) newLast7Days++;
      if (nowMs - firstMs <= DAY_MS) newLast24Hours++;
      inc(weekCounts, sydneyWeekKey(firstSeen));
    }

    const country = host?.lastCountry || host?.country || setup?.country || 'unknown';
    const os = host?.latest.os || setup?.system.os || 'unknown';
    const version = host?.latest.version || setup?.version || 'unknown';
    const source: SourceTag | 'unknown' = setup?.heardFrom && (ALLOWED_SOURCES as readonly string[]).includes(setup.heardFrom)
      ? setup.heardFrom
      : 'unknown';
    const gameName = host?.latest.game.name || setup?.game.name || '(unnamed)';
    const uptimeHours = host?.totalUptimeHours ?? host?.latest.uptimeHours ?? 0;
    const peakPlayers = host?.latest.players.peak ?? 0;

    inc(byCountry, country);
    inc(byOs, os);
    inc(byVersion, version);
    inc(bySource, source);
    totalUptimeHours += uptimeHours;
    if (peakPlayers > highestPeak) highestPeak = peakPlayers;

    const runDays = Number.isFinite(firstMs) && Number.isFinite(lastMs)
      ? Math.max(0, Math.round((lastMs - firstMs) / DAY_MS))
      : 0;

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

  hostSummaries.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  const newPerWeek = Object.entries(weekCounts)
    .map(([week, count]) => ({ week, count }))
    .sort((a, b) => b.week.localeCompare(a.week))
    .slice(0, 12);

  return {
    totalHosts: hostSummaries.length,
    activeHosts,
    silentHosts,
    newLast7Days,
    newLast24Hours,
    totalUptimeHours,
    highestPeak,
    byCountry,
    byOs,
    byVersion,
    bySource,
    newPerWeek,
    downloads,
    gatedDownloads,
    hosts: hostSummaries,
  };
}
