// Registered Host Picker for Owner Console (QA & Dev Bots + Canary Pre-Release)
// Joins hosts/, setups/, directory-codes/, and buildConsoleHostsEnrichment() for owner-only dropdown selection.
import { sydneyDay } from './day.mts';
import type { DirectoryEntry } from './directory.mts';
import { buildConsoleHostsEnrichment } from './host-links.mts';
import { listJson, type HostRecord, type SetupRecord, type Store } from './hub.mts';

export interface HostPickerItem {
  hostId: string;
  machineId: string;
  serverName: string;
  websiteOrigin: string | null;
  ownerEmail: string | null;
  lastSeenAt: string | null;
  status: 'online' | 'offline' | 'disabled';
  isTest: boolean;
}

export interface HostPickerFilters {
  q?: string;
  onlineOnly?: boolean;
  testOnly?: boolean;
}

function extractOrigin(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function newestIso(...candidates: Array<string | null | undefined>): string | null {
  let bestIso: string | null = null;
  let bestMs = -Infinity;
  for (const c of candidates) {
    if (!c) continue;
    const ms = Date.parse(c);
    if (!Number.isNaN(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = new Date(ms).toISOString();
    }
  }
  return bestIso;
}

export async function listRegisteredHostPickerItems(
  store: Store,
  filters: HostPickerFilters = {},
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<HostPickerItem[]> {
  const [hosts, setups, dirEntries, enrichment] = await Promise.all([
    listJson<HostRecord>(store, 'hosts/'),
    listJson<SetupRecord>(store, 'setups/'),
    listJson<DirectoryEntry & { websiteUrl?: string; lastSeenAt?: string }>(store, 'directory-codes/'),
    buildConsoleHostsEnrichment(store, sydneyDay(now), now, env),
  ]);

  const hostByMachine = new Map(hosts.map((h) => [h.machine.toLowerCase(), h]));
  const setupByMachine = new Map(setups.map((s) => [s.machine.toLowerCase(), s]));
  const dirByMachine = new Map<string, DirectoryEntry & { websiteUrl?: string; lastSeenAt?: string }>();
  for (const d of dirEntries) {
    if (d?.machine) dirByMachine.set(d.machine.toLowerCase(), d);
  }

  const allMachines = new Set<string>([
    ...hostByMachine.keys(),
    ...setupByMachine.keys(),
    ...dirByMachine.keys(),
  ]);

  const items: HostPickerItem[] = [];
  for (const machine of allMachines) {
    const h = hostByMachine.get(machine) ?? null;
    const s = setupByMachine.get(machine) ?? null;
    const d = dirByMachine.get(machine) ?? null;
    const enriched = enrichment.byMachine[machine] ?? enrichment.byMachine[h?.machine ?? ''] ?? null;

    const serverName =
      h?.latest?.game?.name?.trim() ||
      s?.game?.name?.trim() ||
      d?.name?.trim() ||
      machine;

    const websiteOrigin =
      extractOrigin(d?.websiteUrl) ??
      extractOrigin(d?.connectUrl) ??
      null;

    const ownerEmail = enriched?.owner?.email ?? null;
    const lastSeenAt = newestIso(h?.lastSeen, s?.at, d?.lastSeenAt);

    let status: HostPickerItem['status'] = 'offline';
    if (enriched?.owner?.disabledAt) {
      status = 'disabled';
    } else if ((h?.latest?.players?.online ?? 0) > 0 || (h?.lastSeen && now.getTime() - Date.parse(h.lastSeen) <= 24 * 3600_000)) {
      status = 'online';
    }

    items.push({
      hostId: machine,
      machineId: machine,
      serverName,
      websiteOrigin,
      ownerEmail,
      lastSeenAt,
      status,
      isTest: Boolean(h?.latest?.test || s?.test),
    });
  }

  let filtered = items;
  if (filters.onlineOnly) {
    filtered = filtered.filter((i) => i.status === 'online');
  }
  if (filters.testOnly) {
    filtered = filtered.filter((i) => i.isTest);
  }
  if (filters.q && filters.q.trim()) {
    const needle = filters.q.trim().toLowerCase();
    filtered = filtered.filter(
      (i) =>
        i.hostId.includes(needle) ||
        i.serverName.toLowerCase().includes(needle) ||
        (i.websiteOrigin ?? '').includes(needle) ||
        (i.ownerEmail ?? '').toLowerCase().includes(needle),
    );
  }

  filtered.sort((a, b) => {
    const aMs = a.lastSeenAt ? Date.parse(a.lastSeenAt) : 0;
    const bMs = b.lastSeenAt ? Date.parse(b.lastSeenAt) : 0;
    if (bMs !== aMs) return bMs - aMs;
    return a.serverName.localeCompare(b.serverName);
  });

  return filtered;
}
