// When something a server is told last changed: for all servers, and for single computers. Servers read this small answer
// from the CDN (GET /api/host-mark, no function runs) and ask for their licence and switches only when their own mark
// moved (owner, 2026-12-26: the Hub must not cost many function calls). Computers appear only as short hashes.
import { createHash } from 'node:crypto';
import type { Store } from '@netlify/blobs';
import { purge } from './cdn.mts';
import { mutate } from './ledger.mts';

export const HOST_MARK_KEY = 'config/host-mark';
/** Older computers leave the list; their servers ask once more than needed. */
const MOST_MACHINES = 500;

export interface HostMark { all: number; machines: Record<string, number> }

/** What the console does that changes a server's licence or switches. */
const CHANGING_ACTIONS = new Set([
  'limits-enforce', 'limits-aside', 'features-policy', 'host-features', 'host-rules', 'seasons', 'host-account-action', 'legacy-cutover',
  'issue', 'grant-licences', 'revoke', 'confirm-computer', 'shop-order-paid', 'delete-licence', 'delete-machine', 'forget', 'developer-machine',
]);

export const changesServers = (action: string): boolean => CHANGING_ACTIONS.has(action);

export const machineMark = (machine: string): string => createHash('sha256').update(`host-mark:${machine.toLowerCase()}`).digest('hex').slice(0, 16);

export async function readHostMark(store: Store): Promise<HostMark> {
  const saved = (await store.get(HOST_MARK_KEY, { type: 'json' })) as Partial<HostMark> | null;
  return { all: Number(saved?.all) || 0, machines: saved?.machines ?? {} };
}

/** Moves the mark of these computers, or of all when none is named. */
export async function markServers(store: Store, machines: string[], now = new Date()): Promise<void> {
  await mutate<HostMark, null>(store, HOST_MARK_KEY, async (current) => {
    const time = Math.max(now.getTime(), (current?.all ?? 0) + 1);
    if (!machines.length) return { next: { all: time, machines: {} }, result: null };
    const all = { ...current?.machines, ...Object.fromEntries(machines.map((m) => [machineMark(m), time])) };
    const newest = Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, MOST_MACHINES);
    return { next: { all: current?.all ?? 0, machines: Object.fromEntries(newest) }, result: null };
  });
  await purge('host-mark');
}
