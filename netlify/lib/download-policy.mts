// Owner-controlled public download & auto-update switches (config/download-policy).
// Fails OPEN on Blobs read errors or missing/malformed records so transient store errors never lock out downloads or
// auto-updates. Client manifest/signature keys ('client-manifest', 'client-signature') are NEVER blocked.
import { purge } from './cdn.mts';
import type { Store } from './hub.mts';
import { effectiveMacosTag, hasCurrentMacos, normalizeLatest } from './latest-state.mts';
import { mutate } from './ledger.mts';
import type { LatestRelease } from './updates.mts';

export const DOWNLOAD_POLICY_KEY = 'config/download-policy';
export const DOWNLOAD_POLICY_AUDIT_KEY = 'audit/download-policy';
export const DOWNLOAD_POLICY_TAG = 'download-policy';
export const MACOS_COMING_SOON_MESSAGE = 'macOS version coming soon';
export const MACOS_CLIENT_COMING_SOON_MESSAGE = 'macOS desktop client coming soon';
export const IOS_COMING_SOON_MESSAGE = 'iOS version coming soon';
export const ANDROID_COMING_SOON_MESSAGE = 'Android version coming soon';

/**
 * The macOS version which is published for the updater but not yet offered on the website (owner, 24 Dec 2026: "coming
 * soon" stays until the owner tried it on a real Mac). To open the download, set this to an empty string.
 */
const MACOS_HELD_VERSION = '1.0.8';
const macosHeldVersion = () => process.env.MACOS_DOWNLOAD_HOLD ?? MACOS_HELD_VERSION;
export const MAX_DOWNLOAD_POLICY_AUDIT = 50;

export interface DownloadPolicy {
  /** Desktop game client binary archive (HNMO-client.zip, ?os=client). Never blocks client-manifest or client-signature. */
  client: boolean;
  /** Master switch for server & platform packages (HNMO.zip / ?os=all, html_url, and platform packages). */
  server: boolean;
  /** Windows server package (HNMO-windows-x64.zip, ?os=windows and default /download). */
  windows: boolean;
  /** macOS server package (HNMO-macos.zip, ?os=macos, ?os=mac). */
  macos: boolean;
  /** Linux server packages (?os=linux, deb, linux-tar, linux-arm64, linux-arm64-tar). */
  linux: boolean;
  /** macOS desktop client package (default OFF until 1.1.0 .dmg ships). */
  macosClient: boolean;
  /** iOS mobile client package (default OFF: Coming soon). */
  ios: boolean;
  /** Android mobile client package (default OFF: Coming soon). */
  android: boolean;
  /** Server auto-updates (POST /api/update-check and GET /api/update-file). */
  autoUpdates: boolean;
  revision: number;
  updatedAt: string | null;
}

export const DEFAULT_DOWNLOAD_POLICY: DownloadPolicy = {
  client: true,
  server: true,
  windows: true,
  macos: true,
  linux: true,
  macosClient: false,
  ios: false,
  android: false,
  autoUpdates: true,
  revision: 0,
  updatedAt: null,
};

export const DOWNLOAD_POLICY_FIELDS = ['client', 'server', 'windows', 'macos', 'linux', 'macosClient', 'ios', 'android', 'autoUpdates'] as const;
export type DownloadPolicyField = (typeof DOWNLOAD_POLICY_FIELDS)[number];
export type DownloadPolicyPatch = Partial<Record<DownloadPolicyField, boolean>>;
export type DownloadPolicyFlags = Pick<DownloadPolicy, DownloadPolicyField>;

export interface DownloadPolicyAuditEntry {
  timestamp: string;
  deviceId: string;
  before: DownloadPolicyFlags;
  after: DownloadPolicyFlags;
  changed: DownloadPolicyField[];
}

export const policyFlags = (policy: Pick<DownloadPolicy, DownloadPolicyField>): DownloadPolicyFlags => ({
  client: policy.client !== false,
  server: policy.server !== false,
  windows: policy.windows !== false,
  macos: policy.macos !== false,
  linux: policy.linux !== false,
  macosClient: policy.macosClient === true,
  ios: policy.ios === true,
  android: policy.android === true,
  autoUpdates: policy.autoUpdates !== false,
});

/** Only explicit `false` disables a switch; missing or non-boolean fields fail open to `true` (except default-OFF mobile/macOS client switches). */
export function normalizeDownloadPolicy(raw: unknown): DownloadPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_DOWNLOAD_POLICY };
  const r = raw as Record<string, unknown>;
  return {
    client: r.client !== false,
    server: r.server !== false,
    windows: r.windows !== false,
    macos: r.macos !== false,
    linux: r.linux !== false,
    macosClient: r.macosClient === true,
    ios: r.ios === true,
    android: r.android === true,
    autoUpdates: r.autoUpdates !== false,
    revision: typeof r.revision === 'number' && Number.isInteger(r.revision) && r.revision >= 0 ? r.revision : 0,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt.slice(0, 40) : null,
  };
}

/** Reads `config/download-policy` with fail-open handling on Blobs errors (`degraded: true` when caught). */
export async function readDownloadPolicySafe(store: Store): Promise<{ policy: DownloadPolicy; degraded: boolean }> {
  try {
    const raw = await store.get(DOWNLOAD_POLICY_KEY, { type: 'json' });
    return { policy: normalizeDownloadPolicy(raw), degraded: false };
  } catch {
    return { policy: { ...DEFAULT_DOWNLOAD_POLICY }, degraded: true };
  }
}

/** Atomically updates `config/download-policy` via ETag compare-and-set (`mutate`). */
export async function saveDownloadPolicy(
  store: Store,
  patch: DownloadPolicyPatch,
  now = new Date(),
): Promise<DownloadPolicy> {
  const { policy } = await saveDownloadPolicyWithChange(store, patch, now);
  return policy;
}

async function saveDownloadPolicyWithChange(
  store: Store,
  patch: DownloadPolicyPatch,
  now: Date,
): Promise<{ policy: DownloadPolicy; before: DownloadPolicyFlags; after: DownloadPolicyFlags; changed: DownloadPolicyField[] }> {
  const at = now.toISOString();
  return mutate<DownloadPolicy, { policy: DownloadPolicy; before: DownloadPolicyFlags; after: DownloadPolicyFlags; changed: DownloadPolicyField[] }>(
    store,
    DOWNLOAD_POLICY_KEY,
    async (stored) => {
      const current = normalizeDownloadPolicy(stored);
      const next: DownloadPolicy = {
        client: typeof patch.client === 'boolean' ? patch.client : current.client,
        server: typeof patch.server === 'boolean' ? patch.server : current.server,
        windows: typeof patch.windows === 'boolean' ? patch.windows : current.windows,
        macos: typeof patch.macos === 'boolean' ? patch.macos : current.macos,
        linux: typeof patch.linux === 'boolean' ? patch.linux : current.linux,
        macosClient: typeof patch.macosClient === 'boolean' ? patch.macosClient : current.macosClient,
        ios: typeof patch.ios === 'boolean' ? patch.ios : current.ios,
        android: typeof patch.android === 'boolean' ? patch.android : current.android,
        autoUpdates: typeof patch.autoUpdates === 'boolean' ? patch.autoUpdates : current.autoUpdates,
        revision: current.revision + 1,
        updatedAt: at,
      };
      const before = policyFlags(current);
      const after = policyFlags(next);
      const changed = DOWNLOAD_POLICY_FIELDS.filter((f) => before[f] !== after[f]);
      return { next, result: { policy: next, before, after, changed } };
    },
  );
}

/** Reads recent durable switch change audit entries (fail-safe empty list on Blobs error). */
export async function readDownloadPolicyAuditSafe(store: Store, limit = 20): Promise<DownloadPolicyAuditEntry[]> {
  try {
    const raw = await store.get(DOWNLOAD_POLICY_AUDIT_KEY, { type: 'json' });
    if (!Array.isArray(raw)) return [];
    const clean: DownloadPolicyAuditEntry[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const r = item as Record<string, unknown>;
      if (typeof r.timestamp !== 'string' || typeof r.deviceId !== 'string') continue;
      const before = policyFlags(normalizeDownloadPolicy(r.before));
      const after = policyFlags(normalizeDownloadPolicy(r.after));
      const changed = Array.isArray(r.changed)
        ? r.changed.filter((f): f is DownloadPolicyField => typeof f === 'string' && (DOWNLOAD_POLICY_FIELDS as readonly string[]).includes(f))
        : DOWNLOAD_POLICY_FIELDS.filter((f) => before[f] !== after[f]);
      clean.push({ timestamp: r.timestamp, deviceId: r.deviceId, before, after, changed });
      if (clean.length >= limit) break;
    }
    return clean;
  } catch {
    return [];
  }
}

/** Atomically saves `config/download-policy` and appends a durable audit record in `audit/download-policy`. */
export async function saveDownloadPolicyWithAudit(
  store: Store,
  patch: DownloadPolicyPatch,
  deviceId: string,
  now = new Date(),
): Promise<{ policy: DownloadPolicy; entry: DownloadPolicyAuditEntry; audit: DownloadPolicyAuditEntry[] }> {
  const { policy, before, after, changed } = await saveDownloadPolicyWithChange(store, patch, now);
  const entry: DownloadPolicyAuditEntry = {
    timestamp: policy.updatedAt ?? now.toISOString(),
    deviceId: deviceId || 'unknown',
    before,
    after,
    changed,
  };
  const audit = await mutate<DownloadPolicyAuditEntry[], DownloadPolicyAuditEntry[]>(
    store,
    DOWNLOAD_POLICY_AUDIT_KEY,
    async (stored) => {
      const existing = Array.isArray(stored) ? stored : [];
      const next = [entry, ...existing].slice(0, MAX_DOWNLOAD_POLICY_AUDIT);
      return { next, result: next };
    },
  );
  return { policy, entry, audit };
}

/**
 * Checks whether `/download?os=<rawOs>` is allowed by policy.
 * Exact matching only: `'client-manifest'` and `'client-signature'` are NEVER blocked, even when `client` is false.
 */
export function isDownloadAllowed(policy: DownloadPolicy, rawOs: string): boolean {
  const os = rawOs.trim().toLowerCase();
  if (os === 'client-manifest' || os === 'client-signature') return true;
  if (os === 'client') return policy.client;
  if (os === 'macos-client') return policy.macosClient === true;
  if (os === 'ios') return policy.ios === true;
  if (os === 'android') return policy.android === true;
  if (!policy.server) return false;
  if (os === 'all') return true;
  if (os === 'macos' || os === 'mac') return policy.macos;
  if (os === 'linux' || os === 'deb' || os === 'linux-tar' || os === 'linux-arm64' || os === 'linux-arm64-tar') {
    return policy.linux;
  }
  return policy.windows;
}

/** Reads `config/latest` with fail-open handling on Blobs errors (`null` on outage). */
export async function readLatestSafe(store: Store): Promise<{ latest: LatestRelease | null; degraded: boolean }> {
  try {
    const raw = await store.get('config/latest', { type: 'json' });
    return { latest: normalizeLatest(raw), degraded: false };
  } catch {
    return { latest: null, degraded: true };
  }
}

export interface DownloadStatusSummary {
  client: boolean;
  server: boolean;
  windows: boolean;
  macos: boolean;
  macosComingSoon: boolean;
  macosMessage: string | null;
  macosTag: string | null;
  latestTag: string | null;
  linux: boolean;
  windowsServer: boolean;
  windowsClient: boolean;
  linuxServer: boolean;
  macosServer: boolean;
  macosClient: boolean;
  macosClientComingSoon: boolean;
  macosClientMessage: string | null;
  ios: boolean;
  iosComingSoon: boolean;
  iosMessage: string | null;
  android: boolean;
  androidComingSoon: boolean;
  androidMessage: string | null;
  autoUpdates: boolean;
  updatedAt: string | null;
}

/** Computes effective public download availability combining `config/download-policy` and `config/latest` macOS readiness. */
export function resolveDownloadStatus(
  policy: DownloadPolicy,
  latest: LatestRelease | null,
): DownloadStatusSummary {
  const latestTag = latest?.tag || null;
  const macosTag = effectiveMacosTag(latest);
  const macosComingSoon = Boolean(latestTag && (!hasCurrentMacos(latest) || macosTag === macosHeldVersion()));
  const windowsServer = policy.server && policy.windows;
  const windowsClient = policy.client;
  const linuxServer = policy.server && policy.linux;
  const macosServer = policy.server && policy.macos && !macosComingSoon;
  const macosClient = policy.macosClient === true;
  const ios = policy.ios === true;
  const android = policy.android === true;
  return {
    client: policy.client,
    server: policy.server,
    windows: windowsServer,
    macos: macosServer,
    macosComingSoon,
    macosMessage: macosComingSoon ? MACOS_COMING_SOON_MESSAGE : null,
    macosTag,
    latestTag,
    linux: linuxServer,
    windowsServer,
    windowsClient,
    linuxServer,
    macosServer,
    macosClient,
    macosClientComingSoon: !macosClient,
    macosClientMessage: macosClient ? null : MACOS_CLIENT_COMING_SOON_MESSAGE,
    ios,
    iosComingSoon: !ios,
    iosMessage: ios ? null : IOS_COMING_SOON_MESSAGE,
    android,
    androidComingSoon: !android,
    androidMessage: android ? null : ANDROID_COMING_SOON_MESSAGE,
    autoUpdates: policy.autoUpdates,
    updatedAt: policy.updatedAt,
  };
}

/** Purges the CDN cache tag for public download status/policy. */
export const purgeDownloadPolicy = (): Promise<boolean> => purge(DOWNLOAD_POLICY_TAG);
