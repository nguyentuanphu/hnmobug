// HUB-110-WEBHOOK-RETRY: Safe outbound alert webhook dispatcher with strict HTTPS + public-host SSRF validation,
// bounded retries with capped exponential backoff, request timeout, and bounded dead-letter ring buffer.
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';

export const ALERT_WEBHOOK_DLQ_KEY = 'audit/alert-webhook-dlq';
export const MAX_DEAD_LETTERS = 50;
export const MAX_WEBHOOK_ATTEMPTS = 3;
export const BASE_BACKOFF_MS = 500;
export const MAX_BACKOFF_MS = 8_000;
export const DEFAULT_WEBHOOK_TIMEOUT_MS = 5_000;

const SECRET_VALUE_RE = /(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{6,}|whsec_[A-Za-z0-9]{6,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/g;

export interface AlertWebhookPayload {
  event: string;
  summary: string;
  severity?: 'info' | 'warn' | 'critical';
  at?: string;
}

export interface DeadLetterEntry {
  id: string;
  at: string;
  urlOrigin: string;
  event: string;
  summary: string;
  attempts: number;
  lastError: string;
}

export type WebhookDispatchResult =
  | { ok: true; attempts: number; status: number }
  | { ok: false; error: 'ssrf_blocked' | 'delivery_failed'; attempts: number; lastError: string };

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIp(host: string): boolean {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const ver = isIP(bare);
  if (ver === 4) return isPrivateOrReservedIpv4(bare);
  if (ver === 6) {
    const low = bare.toLowerCase();
    if (low === '::' || low === '::1') return true;
    if (low.startsWith('fc') || low.startsWith('fd')) return true; // ULA
    if (low.startsWith('fe8') || low.startsWith('fe9') || low.startsWith('fea') || low.startsWith('feb')) return true; // link-local
    if (low.startsWith('::ffff:')) {
      const mapped = low.slice('::ffff:'.length);
      if (isIP(mapped) === 4) return isPrivateOrReservedIpv4(mapped);
      const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
      if (hexMatch) {
        const hi = Number.parseInt(hexMatch[1], 16);
        const lo = Number.parseInt(hexMatch[2], 16);
        const a = (hi >> 8) & 0xff;
        const b = hi & 0xff;
        const c = (lo >> 8) & 0xff;
        const d = lo & 0xff;
        return isPrivateOrReservedIpv4(`${a}.${b}.${c}.${d}`);
      }
    }
    return false;
  }
  return false;
}

export function validateAlertWebhookUrl(rawUrl: unknown): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return { ok: false, reason: 'empty_url' };
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'malformed_url' };
  }
  if (parsed.protocol !== 'https:') return { ok: false, reason: 'https_required' };
  if (parsed.username || parsed.password) return { ok: false, reason: 'credentials_forbidden' };
  const host = parsed.hostname.toLowerCase();
  if (!host) return { ok: false, reason: 'empty_host' };
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return { ok: false, reason: 'private_host_forbidden' };
  }
  if (isPrivateOrReservedIp(host)) {
    return { ok: false, reason: 'private_ip_forbidden' };
  }
  return { ok: true, url: parsed };
}

export function computeRetryBackoffMs(
  retryIndex: number,
  baseMs = BASE_BACKOFF_MS,
  maxMs = MAX_BACKOFF_MS,
): number {
  const safeIndex = Math.max(0, Math.floor(retryIndex));
  return Math.min(maxMs, Math.max(1, Math.floor(baseMs)) * 2 ** safeIndex);
}

function sanitizeText(text: string, maxLen: number): string {
  return text.replace(SECRET_VALUE_RE, '[REDACTED]').trim().slice(0, maxLen);
}

export async function readDeadLetterQueue(store: Store): Promise<DeadLetterEntry[]> {
  const raw = await store.get(ALERT_WEBHOOK_DLQ_KEY, { type: 'json' });
  return Array.isArray(raw) ? (raw as DeadLetterEntry[]) : [];
}

async function appendDeadLetter(store: Store, entry: DeadLetterEntry): Promise<void> {
  await mutate<DeadLetterEntry[], void>(store, ALERT_WEBHOOK_DLQ_KEY, async (stored) => {
    const list = Array.isArray(stored) ? stored.filter((e) => typeof e?.id === 'string') : [];
    return { next: [entry, ...list].slice(0, MAX_DEAD_LETTERS), result: undefined };
  });
}

export async function dispatchAlertWebhook(
  store: Store,
  rawUrl: string,
  payload: AlertWebhookPayload,
  opts: {
    fetchFn?: typeof fetch;
    sleepFn?: (ms: number) => Promise<void>;
    maxAttempts?: number;
    baseBackoffMs?: number;
    maxBackoffMs?: number;
    timeoutMs?: number;
    now?: Date;
  } = {},
): Promise<WebhookDispatchResult> {
  const checked = validateAlertWebhookUrl(rawUrl);
  if (!checked.ok) {
    return { ok: false, error: 'ssrf_blocked', attempts: 0, lastError: checked.reason };
  }

  const fetchFn = opts.fetchFn ?? fetch;
  const sleepFn = opts.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const maxAttempts = Math.min(MAX_WEBHOOK_ATTEMPTS, Math.max(1, opts.maxAttempts ?? MAX_WEBHOOK_ATTEMPTS));
  const timeoutMs = Math.min(10_000, Math.max(50, opts.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS));
  const now = opts.now ?? new Date();

  const safePayload = {
    event: sanitizeText(payload.event, 80),
    summary: sanitizeText(payload.summary, 400),
    severity: payload.severity ?? 'info',
    at: payload.at ?? now.toISOString(),
  };
  const body = JSON.stringify(safePayload);

  let lastError = 'unknown';
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchFn(checked.url.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        return { ok: true, attempts: attempt, status: res.status };
      }
      lastError = `http_${res.status}`;
    } catch (err) {
      lastError = err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network_error';
    }

    if (attempt < maxAttempts) {
      const waitMs = computeRetryBackoffMs(attempt - 1, opts.baseBackoffMs, opts.maxBackoffMs);
      await sleepFn(waitMs);
    }
  }

  await appendDeadLetter(store, {
    id: randomUUID(),
    at: now.toISOString(),
    urlOrigin: checked.url.origin,
    event: safePayload.event,
    summary: safePayload.summary,
    attempts: maxAttempts,
    lastError,
  });

  return { ok: false, error: 'delivery_failed', attempts: maxAttempts, lastError };
}
