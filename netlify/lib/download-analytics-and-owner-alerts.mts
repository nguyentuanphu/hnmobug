// HUB-110-DOWNLOAD-ANALYTICS-AND-OWNER-ALERTS:
// 1. Download Counter & Owner Console Analytics Card (total & today's downloads by artifact, OS, version).
// 2. Opt-in, default-OFF, fire-and-forget Instant Owner Alerts via Discord Webhook & Telegram Bot.

import { validateAlertWebhookUrl } from './alert-webhook.mts';
import { sydneyDay } from './day.mts';
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';

export const DOWNLOAD_ANALYTICS_KEY = 'stats/download-analytics-v1';
export const MAX_DAILY_ANALYTICS_BUCKETS = 90;
export const DEFAULT_OWNER_ALERT_TIMEOUT_MS = 4_000;
export const DEFAULT_ALERT_DEDUP_WINDOW_MS = 60_000;
export const DEFAULT_ALERT_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_ALERT_RATE_LIMIT_MAX = 10;
export const MAX_ALERT_DEDUP_ENTRIES = 500;
export const DEFAULT_LEGACY_SERVER_NAME = 'HenryN Mu Online';

export const DOWNLOAD_ARTIFACT_TYPES = ['server', 'client'] as const;
export type DownloadArtifactType = (typeof DOWNLOAD_ARTIFACT_TYPES)[number];

export const DOWNLOAD_OS_TYPES = ['windows', 'macos', 'linux'] as const;
export type DownloadOs = (typeof DOWNLOAD_OS_TYPES)[number];

export interface DownloadCounterBucket {
  downloads: number;
  byArtifact: Record<DownloadArtifactType, number>;
  byOs: Record<DownloadOs, number>;
  byVersion: Record<string, number>;
}

export interface DownloadAnalyticsState {
  schemaVersion: 1;
  updatedAt: string;
  total: DownloadCounterBucket;
  byDay: Record<string, DownloadCounterBucket>;
}

export interface RecordDownloadInput {
  artifact: DownloadArtifactType;
  os: DownloadOs;
  version: string;
  at?: Date;
}

export interface DownloadAnalyticsCardViewModel {
  schemaVersion: 1;
  todayDay: string;
  updatedAt: string;
  total: DownloadCounterBucket;
  today: DownloadCounterBucket;
  topVersions: Array<{ version: string; total: number; today: number }>;
}

export interface OwnerAlertsConfig {
  discordWebhookUrl: string | null;
  telegramBotToken: string | null;
  telegramChatId: string | null;
  telegramApiBaseUrl: string;
  timeoutMs: number;
}

export interface NewHostRegistrationAlert {
  hostName: string;
  email?: string;
  emailDomain?: string;
  region: string;
  googleDisplayName?: string;
  googleHandle?: string;
  hostId?: string;
  at?: string;
}

export interface FirstServerOnlineAlert {
  serverName: string;
  version: string;
  region?: string;
  googleDisplayName?: string;
  googleHandle?: string;
  hostId?: string;
  at?: string;
}

export interface DailySummaryDigestInput {
  day?: string;
  downloadsToday: number;
  newHosts: number;
  onlineServers: number;
  byArtifact?: Partial<Record<DownloadArtifactType, number>>;
  byOs?: Partial<Record<DownloadOs, number>>;
}

export interface AlertChannelOutcome {
  channel: 'discord' | 'telegram';
  enabled: boolean;
  sent: boolean;
  status?: number;
  error?: string;
}

export interface OwnerAlertDispatchResult {
  dispatched: boolean;
  suppressed?: 'dedup' | 'rate_limited';
  outcomes: AlertChannelOutcome[];
}

export interface OwnerAlertRateLimiter {
  tryAcquire(dedupKey?: string, nowMs?: number): { allowed: true } | { allowed: false; reason: 'dedup' | 'rate_limited' };
  reset(): void;
}

export interface DispatchOwnerAlertOptions {
  dedupKey?: string;
  rateLimiter?: OwnerAlertRateLimiter | null;
  nowMs?: number;
}

export type AlertFetchFn = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const SECRET_PATTERNS: RegExp[] = [
  /bot\d+:[A-Za-z0-9_-]{10,}/gi,
  /https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+/gi,
  /(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{6,}/g,
  /whsec_[A-Za-z0-9]{6,}/g,
  /Bearer\s+[A-Za-z0-9._-]{8,}/gi,
  /([?&](?:token|key|secret|auth)=)[^&\s]+/gi,
];

export function redactOwnerAlertSecrets(input: string): string {
  let out = String(input ?? '');
  out = out.replace(SECRET_PATTERNS[0], 'bot[REDACTED]');
  out = out.replace(SECRET_PATTERNS[1], 'https://discord.com/api/webhooks/[REDACTED]');
  out = out.replace(SECRET_PATTERNS[2], '[REDACTED_KEY]');
  out = out.replace(SECRET_PATTERNS[3], '[REDACTED_WHSEC]');
  out = out.replace(SECRET_PATTERNS[4], 'Bearer [REDACTED]');
  out = out.replace(SECRET_PATTERNS[5], '$1[REDACTED]');
  return out;
}

function emptyBucket(): DownloadCounterBucket {
  return {
    downloads: 0,
    byArtifact: { server: 0, client: 0 },
    byOs: { windows: 0, macos: 0, linux: 0 },
    byVersion: {},
  };
}

function cloneBucket(bucket: DownloadCounterBucket): DownloadCounterBucket {
  return {
    downloads: bucket.downloads,
    byArtifact: {
      server: bucket.byArtifact.server ?? 0,
      client: bucket.byArtifact.client ?? 0,
    },
    byOs: {
      windows: bucket.byOs.windows ?? 0,
      macos: bucket.byOs.macos ?? 0,
      linux: bucket.byOs.linux ?? 0,
    },
    byVersion: { ...bucket.byVersion },
  };
}

export function createEmptyDownloadAnalyticsState(at: Date = new Date()): DownloadAnalyticsState {
  return {
    schemaVersion: 1,
    updatedAt: at.toISOString(),
    total: emptyBucket(),
    byDay: {},
  };
}

function normalizeVersion(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return 'unknown';
  return trimmed.slice(0, 32);
}

function incrementBucket(
  bucket: DownloadCounterBucket,
  artifact: DownloadArtifactType,
  os: DownloadOs,
  version: string,
): void {
  bucket.downloads += 1;
  bucket.byArtifact[artifact] = (bucket.byArtifact[artifact] ?? 0) + 1;
  bucket.byOs[os] = (bucket.byOs[os] ?? 0) + 1;
  bucket.byVersion[version] = (bucket.byVersion[version] ?? 0) + 1;
}

export function applyDownloadToState(
  prev: DownloadAnalyticsState | null | undefined,
  input: RecordDownloadInput,
): DownloadAnalyticsState {
  if (!DOWNLOAD_ARTIFACT_TYPES.includes(input.artifact)) {
    throw new Error(`Invalid artifact type: ${String(input.artifact)}`);
  }
  if (!DOWNLOAD_OS_TYPES.includes(input.os)) {
    throw new Error(`Invalid OS type: ${String(input.os)}`);
  }
  const at = input.at ?? new Date();
  const day = sydneyDay(at);
  const version = normalizeVersion(input.version);

  const state: DownloadAnalyticsState = prev
    ? {
        schemaVersion: 1,
        updatedAt: at.toISOString(),
        total: cloneBucket(prev.total),
        byDay: Object.fromEntries(
          Object.entries(prev.byDay).map(([k, v]) => [k, cloneBucket(v)]),
        ),
      }
    : createEmptyDownloadAnalyticsState(at);

  incrementBucket(state.total, input.artifact, input.os, version);

  const dayBucket = state.byDay[day] ?? emptyBucket();
  incrementBucket(dayBucket, input.artifact, input.os, version);
  state.byDay[day] = dayBucket;

  // Prune oldest days beyond retention window
  const days = Object.keys(state.byDay).sort();
  if (days.length > MAX_DAILY_ANALYTICS_BUCKETS) {
    const excess = days.length - MAX_DAILY_ANALYTICS_BUCKETS;
    for (let i = 0; i < excess; i += 1) {
      delete state.byDay[days[i]];
    }
  }

  return state;
}

export async function recordDownloadAnalytics(
  store: Store,
  input: RecordDownloadInput,
): Promise<DownloadAnalyticsState> {
  return mutate<DownloadAnalyticsState, DownloadAnalyticsState>(
    store,
    DOWNLOAD_ANALYTICS_KEY,
    async (cur) => {
      const next = applyDownloadToState(cur, input);
      return { next, result: next };
    },
  );
}

export function buildDownloadAnalyticsCardViewModel(
  state: DownloadAnalyticsState | null | undefined,
  at: Date = new Date(),
): DownloadAnalyticsCardViewModel {
  const todayDay = sydneyDay(at);
  const base = state ?? createEmptyDownloadAnalyticsState(at);
  const total = cloneBucket(base.total);
  const today = base.byDay[todayDay] ? cloneBucket(base.byDay[todayDay]) : emptyBucket();

  const topVersions = Object.keys(total.byVersion)
    .map((version) => ({
      version,
      total: total.byVersion[version] ?? 0,
      today: today.byVersion[version] ?? 0,
    }))
    .sort((a, b) => b.total - a.total || a.version.localeCompare(b.version));

  return {
    schemaVersion: 1,
    todayDay,
    updatedAt: base.updatedAt,
    total,
    today,
    topVersions,
  };
}

export async function getDownloadAnalyticsCard(
  store: Store,
  at: Date = new Date(),
): Promise<DownloadAnalyticsCardViewModel> {
  const state = (await store.get(DOWNLOAD_ANALYTICS_KEY, {
    type: 'json',
  })) as DownloadAnalyticsState | null;
  return buildDownloadAnalyticsCardViewModel(state, at);
}

function isHexIpv4MappedLoopbackOrPrivate(hostname: string): boolean {
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  const low = bare.toLowerCase();
  if (!low.startsWith('::ffff:')) return false;
  const tail = low.slice('::ffff:'.length);
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (!hexMatch) return false;
  const hi = Number.parseInt(hexMatch[1], 16);
  const lo = Number.parseInt(hexMatch[2], 16);
  const a = (hi >> 8) & 0xff;
  const b = hi & 0xff;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  void lo;
  return false;
}

export function isValidPublicHttpsWebhookUrl(rawUrl: string | undefined | null): boolean {
  const res = validateAlertWebhookUrl(rawUrl);
  if (!res.ok) return false;
  if (isHexIpv4MappedLoopbackOrPrivate(res.url.hostname)) return false;
  return true;
}

export function createOwnerAlertRateLimiter(opts: {
  dedupWindowMs?: number;
  rateLimitWindowMs?: number;
  maxPerWindow?: number;
  maxDedupEntries?: number;
} = {}): OwnerAlertRateLimiter {
  const dedupWindowMs = Math.max(0, opts.dedupWindowMs ?? DEFAULT_ALERT_DEDUP_WINDOW_MS);
  const rateLimitWindowMs = Math.max(1, opts.rateLimitWindowMs ?? DEFAULT_ALERT_RATE_LIMIT_WINDOW_MS);
  const maxPerWindow = Math.max(1, opts.maxPerWindow ?? DEFAULT_ALERT_RATE_LIMIT_MAX);
  const maxDedupEntries = Math.max(10, opts.maxDedupEntries ?? MAX_ALERT_DEDUP_ENTRIES);

  const seenKeys = new Map<string, number>();
  const recentTimestamps: number[] = [];

  return {
    tryAcquire(dedupKey?: string, nowMs: number = Date.now()) {
      while (recentTimestamps.length > 0 && nowMs - recentTimestamps[0] >= rateLimitWindowMs) {
        recentTimestamps.shift();
      }
      if (recentTimestamps.length >= maxPerWindow) {
        return { allowed: false, reason: 'rate_limited' };
      }

      if (dedupKey && dedupWindowMs > 0) {
        const prevAt = seenKeys.get(dedupKey);
        if (prevAt !== undefined && nowMs - prevAt < dedupWindowMs) {
          return { allowed: false, reason: 'dedup' };
        }
        if (seenKeys.size >= maxDedupEntries) {
          for (const [k, ts] of seenKeys) {
            if (nowMs - ts >= dedupWindowMs) seenKeys.delete(k);
          }
          if (seenKeys.size >= maxDedupEntries) {
            const oldestKey = seenKeys.keys().next().value;
            if (oldestKey !== undefined) seenKeys.delete(oldestKey);
          }
        }
        seenKeys.set(dedupKey, nowMs);
      }

      recentTimestamps.push(nowMs);
      return { allowed: true };
    },
    reset() {
      seenKeys.clear();
      recentTimestamps.length = 0;
    },
  };
}

const defaultOwnerAlertRateLimiter = createOwnerAlertRateLimiter();

export function resetOwnerAlertRateLimiterForTests(): void {
  defaultOwnerAlertRateLimiter.reset();
}

export function resolveOwnerAlertsConfig(
  env: Record<string, string | undefined> = process.env,
): OwnerAlertsConfig {
  const rawDiscord = env.HNMO_OWNER_DISCORD_WEBHOOK_URL?.trim() || '';
  const discordWebhookUrl = isValidPublicHttpsWebhookUrl(rawDiscord) ? rawDiscord : null;

  const rawBotToken = env.HNMO_OWNER_TELEGRAM_BOT_TOKEN?.trim() || '';
  const rawChatId = env.HNMO_OWNER_TELEGRAM_CHAT_ID?.trim() || '';
  const telegramEnabled = Boolean(rawBotToken && rawChatId);

  const rawBase = env.HNMO_OWNER_TELEGRAM_API_BASE_URL?.trim() || 'https://api.telegram.org';
  const telegramApiBaseUrl = isValidPublicHttpsWebhookUrl(rawBase)
    ? rawBase.replace(/\/+$/, '')
    : 'https://api.telegram.org';

  return {
    discordWebhookUrl,
    telegramBotToken: telegramEnabled ? rawBotToken : null,
    telegramChatId: telegramEnabled ? rawChatId : null,
    telegramApiBaseUrl,
    timeoutMs: DEFAULT_OWNER_ALERT_TIMEOUT_MS,
  };
}

export function hasAnyOwnerAlertChannel(config: OwnerAlertsConfig): boolean {
  return Boolean(config.discordWebhookUrl || (config.telegramBotToken && config.telegramChatId));
}

function extractEmailDomain(input: { email?: string; emailDomain?: string }): string {
  const explicit = input.emailDomain?.trim();
  if (explicit) return explicit;
  const email = input.email?.trim() || '';
  const atIdx = email.lastIndexOf('@');
  if (atIdx > -1 && atIdx < email.length - 1) {
    return email.slice(atIdx + 1).toLowerCase();
  }
  return 'unknown';
}

export function formatHostDisplayName(input: {
  serverName?: string;
  googleDisplayName?: string;
  googleHandle?: string;
  hostId?: string;
}): string {
  const rawName = input.serverName?.trim() || 'unknown';
  if (rawName.toLowerCase() !== DEFAULT_LEGACY_SERVER_NAME.toLowerCase()) {
    return rawName;
  }
  const googleName = input.googleDisplayName?.trim();
  if (googleName) return `${rawName} (by ${googleName})`;
  const handle = input.googleHandle?.trim();
  if (handle) return `${rawName} (by ${handle})`;
  const hostId = input.hostId?.trim();
  if (hostId) return `${rawName} (host ${hostId.slice(0, 8)})`;
  return rawName;
}

export function formatNewHostAlertMessage(input: NewHostRegistrationAlert): {
  title: string;
  lines: string[];
} {
  const domain = extractEmailDomain(input);
  const at = input.at ?? new Date().toISOString();
  const displayHost = formatHostDisplayName({
    serverName: input.hostName,
    googleDisplayName: input.googleDisplayName,
    googleHandle: input.googleHandle,
    hostId: input.hostId,
  });
  return {
    title: 'HNMO Hub — New Host Registered',
    lines: [
      `Host: ${displayHost}`,
      `Email domain: ${domain}`,
      `Region: ${input.region.trim() || 'unknown'}`,
      `At: ${at}`,
    ],
  };
}

export function formatFirstServerOnlineMessage(input: FirstServerOnlineAlert): {
  title: string;
  lines: string[];
} {
  const at = input.at ?? new Date().toISOString();
  const displayServer = formatHostDisplayName({
    serverName: input.serverName,
    googleDisplayName: input.googleDisplayName,
    googleHandle: input.googleHandle,
    hostId: input.hostId,
  });
  const lines = [
    `Server: ${displayServer}`,
    `Version: ${input.version.trim() || 'unknown'}`,
  ];
  if (input.region?.trim()) lines.push(`Region: ${input.region.trim()}`);
  lines.push(`At: ${at}`);
  return {
    title: 'HNMO Hub — First Server Online Check-In',
    lines,
  };
}

export function buildDailySummaryDigest(input: DailySummaryDigestInput): {
  title: string;
  lines: string[];
} {
  const day = input.day ?? sydneyDay();
  const lines = [
    `Day (Sydney): ${day}`,
    `Downloads today: ${input.downloadsToday}`,
    `New hosts: ${input.newHosts}`,
    `Online servers: ${input.onlineServers}`,
  ];
  if (input.byArtifact) {
    lines.push(
      `By artifact: server=${input.byArtifact.server ?? 0}, client=${input.byArtifact.client ?? 0}`,
    );
  }
  if (input.byOs) {
    lines.push(
      `By OS: windows=${input.byOs.windows ?? 0}, macos=${input.byOs.macos ?? 0}, linux=${input.byOs.linux ?? 0}`,
    );
  }
  return {
    title: `HNMO Hub — Daily Summary (${day})`,
    lines,
  };
}

export function buildDiscordAlertPayload(message: { title: string; lines: string[] }): {
  username: string;
  embeds: Array<{ title: string; description: string; color: number }>;
} {
  return {
    username: 'HNMO Hub Alerts',
    embeds: [
      {
        title: message.title,
        description: message.lines.join('\n'),
        color: 0x2b6cb0,
      },
    ],
  };
}

export function buildTelegramAlertPayload(
  chatId: string,
  message: { title: string; lines: string[] },
): {
  chat_id: string;
  text: string;
  disable_web_page_preview: boolean;
} {
  return {
    chat_id: chatId,
    text: `${message.title}\n${message.lines.join('\n')}`,
    disable_web_page_preview: true,
  };
}

export async function dispatchOwnerAlert(
  config: OwnerAlertsConfig,
  message: { title: string; lines: string[] },
  fetchFn: AlertFetchFn = fetch,
  opts: DispatchOwnerAlertOptions = {},
): Promise<OwnerAlertDispatchResult> {
  if (!hasAnyOwnerAlertChannel(config)) {
    return { dispatched: false, outcomes: [] };
  }

  const limiter = opts.rateLimiter === undefined ? defaultOwnerAlertRateLimiter : opts.rateLimiter;
  if (limiter) {
    const decision = limiter.tryAcquire(opts.dedupKey, opts.nowMs);
    if (!decision.allowed) {
      return { dispatched: false, suppressed: decision.reason, outcomes: [] };
    }
  }

  const tasks: Array<Promise<AlertChannelOutcome>> = [];

  if (config.discordWebhookUrl) {
    const url = config.discordWebhookUrl;
    const payload = buildDiscordAlertPayload(message);
    tasks.push(
      (async (): Promise<AlertChannelOutcome> => {
        try {
          const res = await fetchFn(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            redirect: 'error',
            signal: AbortSignal.timeout(config.timeoutMs),
          });
          if (res.ok) {
            return { channel: 'discord', enabled: true, sent: true, status: res.status };
          }
          return {
            channel: 'discord',
            enabled: true,
            sent: false,
            status: res.status,
            error: `http_${res.status}`,
          };
        } catch (err) {
          return {
            channel: 'discord',
            enabled: true,
            sent: false,
            error: redactOwnerAlertSecrets(err instanceof Error ? err.message : String(err)),
          };
        }
      })(),
    );
  }

  if (config.telegramBotToken && config.telegramChatId) {
    const url = `${config.telegramApiBaseUrl}/bot${config.telegramBotToken}/sendMessage`;
    const payload = buildTelegramAlertPayload(config.telegramChatId, message);
    tasks.push(
      (async (): Promise<AlertChannelOutcome> => {
        try {
          const res = await fetchFn(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            redirect: 'error',
            signal: AbortSignal.timeout(config.timeoutMs),
          });
          if (res.ok) {
            return { channel: 'telegram', enabled: true, sent: true, status: res.status };
          }
          return {
            channel: 'telegram',
            enabled: true,
            sent: false,
            status: res.status,
            error: `http_${res.status}`,
          };
        } catch (err) {
          return {
            channel: 'telegram',
            enabled: true,
            sent: false,
            error: redactOwnerAlertSecrets(err instanceof Error ? err.message : String(err)),
          };
        }
      })(),
    );
  }

  const outcomes = await Promise.all(tasks);
  return {
    dispatched: outcomes.some((o) => o.sent),
    outcomes,
  };
}

export async function notifyOwnerNewHost(
  config: OwnerAlertsConfig,
  input: NewHostRegistrationAlert,
  fetchFn: AlertFetchFn = fetch,
  opts: DispatchOwnerAlertOptions = {},
): Promise<OwnerAlertDispatchResult> {
  const dedupKey =
    opts.dedupKey ??
    `new-host:${input.hostName.trim().toLowerCase()}:${extractEmailDomain(input)}`;
  return dispatchOwnerAlert(config, formatNewHostAlertMessage(input), fetchFn, {
    ...opts,
    dedupKey,
  });
}

export async function notifyOwnerFirstServerOnline(
  config: OwnerAlertsConfig,
  input: FirstServerOnlineAlert,
  fetchFn: AlertFetchFn = fetch,
  opts: DispatchOwnerAlertOptions = {},
): Promise<OwnerAlertDispatchResult> {
  const dedupKey =
    opts.dedupKey ??
    `first-server:${input.serverName.trim().toLowerCase()}:${input.version.trim()}`;
  return dispatchOwnerAlert(config, formatFirstServerOnlineMessage(input), fetchFn, {
    ...opts,
    dedupKey,
  });
}

export async function sendOwnerDailyDigest(
  config: OwnerAlertsConfig,
  input: DailySummaryDigestInput,
  fetchFn: AlertFetchFn = fetch,
  opts: DispatchOwnerAlertOptions = {},
): Promise<OwnerAlertDispatchResult> {
  const day = input.day ?? sydneyDay();
  const dedupKey = opts.dedupKey ?? `daily-digest:${day}`;
  return dispatchOwnerAlert(config, buildDailySummaryDigest(input), fetchFn, {
    ...opts,
    dedupKey,
  });
}
