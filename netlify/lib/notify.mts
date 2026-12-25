// Owner push notification triggers (immediate + daily digest).
// Never puts IP addresses, contact details, or licence keys/ids in any notification text.
import { createHash } from 'node:crypto';
import type { HostRecord, SetupRecord, Store } from './hub.mts';
import { sendPushToAll, type FetchLike, type PushPayload, type PushSendResult } from './push.mts';
import { computeHubStats } from './stats.mts';

export interface NotifySettings {
  crashThreshold: number;
}

export const DEFAULT_CRASH_THRESHOLD = 5;

export async function readNotifySettings(store: Store): Promise<NotifySettings> {
  const raw = (await store.get('config/notify', { type: 'json' })) as Partial<NotifySettings> | null;
  const n = Number(raw?.crashThreshold ?? DEFAULT_CRASH_THRESHOLD);
  return {
    crashThreshold: Number.isFinite(n) && n >= 1 && n <= 10000 ? Math.round(n) : DEFAULT_CRASH_THRESHOLD,
  };
}

export async function saveNotifySettings(store: Store, input: unknown): Promise<NotifySettings | null> {
  if (!input || typeof input !== 'object') return null;
  const n = Number((input as Record<string, unknown>).crashThreshold);
  if (!Number.isInteger(n) || n < 1 || n > 10000) return null;
  const saved: NotifySettings = { crashThreshold: n };
  await store.setJSON('config/notify', saved);
  return saved;
}

export function consoleBasePath(env: Record<string, string | undefined> = process.env): string {
  const slug = (env.CONSOLE_SLUG ?? '').trim();
  return slug.length >= 12 ? `/c/${slug}` : '/c/console';
}

function hostUrl(machine: string, env: Record<string, string | undefined>): string {
  return `${consoleBasePath(env)}/#host=${encodeURIComponent(machine)}`;
}

async function sendOnce(
  store: Store,
  dedupKey: string,
  payload: PushPayload,
  fetchFn?: FetchLike,
  env: Record<string, string | undefined> = process.env,
): Promise<{ skipped: boolean; result?: PushSendResult }> {
  if (await store.get(dedupKey)) return { skipped: true };
  await store.set(dedupKey, new Date().toISOString());
  const result = await sendPushToAll(store, payload, fetchFn, env);
  return { skipped: false, result };
}

/** Immediate trigger: first /api/setup for a machine id. Never includes IP, contact, or licence; the nearest town is a guess. */
export async function notifyNewHost(
  store: Store,
  setup: SetupRecord,
  isFirstForMachine: boolean,
  fetchFn?: FetchLike,
  env: Record<string, string | undefined> = process.env,
): Promise<{ skipped: boolean; result?: PushSendResult }> {
  if (!isFirstForMachine || setup.test) return { skipped: true };
  const game = setup.game.name || 'Unnamed server';
  const country = [setup.city, setup.country].filter(Boolean).join(', ') || 'Unknown country';
  const os = setup.system.os || 'Unknown OS';
  const version = setup.version || 'unknown';
  return sendOnce(
    store,
    `notify-sent/new-host/${setup.machine}`,
    {
      title: `New HNMO host: ${game}`,
      body: `${country} · ${os} · v${version}`,
      url: hostUrl(setup.machine, env),
      tag: `new-host-${setup.machine}`,
    },
    fetchFn,
    env,
  );
}

/** Immediate trigger: weekly report reports integrity === 'modified'. */
export async function notifyIntegrityModified(
  store: Store,
  host: HostRecord,
  fetchFn?: FetchLike,
  env: Record<string, string | undefined> = process.env,
): Promise<{ skipped: boolean; result?: PushSendResult }> {
  if (host.latest.health.integrity !== 'modified') return { skipped: true };
  const game = host.latest.game.name || `Host ${host.machine.slice(0, 8)}`;
  return sendOnce(
    store,
    `notify-sent/integrity/${host.machine}`,
    {
      title: `Integrity MODIFIED: ${game}`,
      body: `${host.latest.os || 'Unknown OS'} · v${host.latest.version || 'unknown'}`,
      url: hostUrl(host.machine, env),
      tag: `integrity-${host.machine}`,
    },
    fetchFn,
    env,
  );
}

/** Immediate trigger: licence seen on 2+ computers (newly withdrawn). Never includes licence key/id or IP. */
export async function notifySharedLicence(
  store: Store,
  machine: string,
  gameName: string,
  computerCount: number,
  newlyWithdrawn: boolean,
  fetchFn?: FetchLike,
  env: Record<string, string | undefined> = process.env,
): Promise<{ skipped: boolean; result?: PushSendResult }> {
  if (!newlyWithdrawn || computerCount < 2) return { skipped: true };
  const game = gameName || `Host ${machine.slice(0, 8)}`;
  return sendOnce(
    store,
    `notify-sent/shared-licence/${machine}`,
    {
      title: `Licence shared on ${computerCount} machines`,
      body: `${game} · flagged for owner review`,
      url: hostUrl(machine, env),
      tag: `shared-licence-${machine}`,
    },
    fetchFn,
    env,
  );
}

/** Immediate trigger: weekly crashes jump over the console threshold. */
export async function notifyCrashSpike(
  store: Store,
  host: HostRecord,
  previousCrashes: number,
  fetchFn?: FetchLike,
  env: Record<string, string | undefined> = process.env,
): Promise<{ skipped: boolean; result?: PushSendResult }> {
  const settings = await readNotifySettings(store);
  const crashes = host.latest.health.crashes;
  if (crashes < settings.crashThreshold || previousCrashes >= settings.crashThreshold) {
    return { skipped: true };
  }
  const game = host.latest.game.name || `Host ${host.machine.slice(0, 8)}`;
  return sendOnce(
    store,
    `notify-sent/crash-spike/${host.machine}`,
    {
      title: `Crash spike: ${game}`,
      body: `${crashes} crashes this week (threshold ${settings.crashThreshold})`,
      url: hostUrl(host.machine, env),
      tag: `crash-spike-${host.machine}`,
    },
    fetchFn,
    env,
  );
}

export interface DigestOutcome {
  skipped: boolean;
  reason?: string;
  payload?: PushPayload;
  result?: PushSendResult;
}

/** Builds and sends the daily digest, skipping if nothing changed since the previous digest. */
export async function sendDailyDigest(
  store: Store,
  now = new Date(),
  fetchFn?: FetchLike,
  env: Record<string, string | undefined> = process.env,
): Promise<DigestOutcome> {
  const stats = await computeHubStats(store, now);
  const versions = Object.entries(stats.byVersion)
    .sort((a, b) => b[1] - a[1])
    .map(([v, n]) => `${v}:${n}`)
    .join(', ') || 'none';
  const dlTotal = stats.downloads.total;
  const dlSummary = `fb:${dlTotal.fb} yt:${dlTotal.yt} g:${dlTotal.google} fr:${dlTotal.friend} oth:${dlTotal.other}`;
  const stateObj = {
    newLast24Hours: stats.newLast24Hours,
    activeHosts: stats.activeHosts,
    silentHosts: stats.silentHosts,
    versions,
    totalUptimeHours: stats.totalUptimeHours,
    highestPeak: stats.highestPeak,
    dlSummary,
  };
  const fingerprint = createHash('sha256').update(JSON.stringify(stateObj)).digest('hex');
  const lastFingerprint = await store.get('notify-digest/last', { type: 'text' });
  if (lastFingerprint === fingerprint) {
    return { skipped: true, reason: 'unchanged' };
  }

  const payload: PushPayload = {
    title: `HNMO daily: ${stats.activeHosts} active, ${stats.silentHosts} silent`,
    body: `New 24h: ${stats.newLast24Hours} · Peak: ${stats.highestPeak} · Up: ${stats.totalUptimeHours}h · Ver: ${versions} · DL: ${dlSummary}`,
    url: `${consoleBasePath(env)}/#stats`,
    tag: 'daily-digest',
  };

  await store.set('notify-digest/last', fingerprint);
  const result = await sendPushToAll(store, payload, fetchFn, env);
  return { skipped: false, payload, result };
}
