// ITL-AF-01: Automatic Crash, Bug & Security Incident Telemetry (Hub Backend)
// Enforces <= 64 KB cap, SHA-256 errorFingerprint dedupe, per-installId rate limits (10/min, 100/hr),
// 4-category enum, defense-in-depth secret/PII/exclusion rejection (422), and 30-day retention auto-prune.
import { createHash } from 'node:crypto';
import { cookies, MAX_CLOCK_SKEW_MS, OWNER_CONSOLE_AUDIENCE, unsign } from './auth.mts';
import { json, listJson, type Device, type Store } from './hub.mts';
import { mutate } from './ledger.mts';
import { consumeRateLimit } from './rate-limit.mts';

export const TELEMETRY_STORE_PREFIX = 'telemetry/incidents/';
export const TELEMETRY_MAX_BODY_BYTES = 65_536; // 64 KB UTF-8
export const TELEMETRY_RETENTION_DAYS = 30;
export const TELEMETRY_RETENTION_MS = TELEMETRY_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const TELEMETRY_MAX_RECORDS = 500;
export const TELEMETRY_RATE_LIMIT_PER_MIN = 10;
export const TELEMETRY_RATE_LIMIT_PER_HOUR = 100;

export const TELEMETRY_CATEGORIES = [
  'crash',
  'network_protocol',
  'gameplay_bug',
  'security_anomaly',
] as const;
export type TelemetryCategory = (typeof TELEMETRY_CATEGORIES)[number];

export const TELEMETRY_SEVERITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type TelemetrySeverity = (typeof TELEMETRY_SEVERITIES)[number];

export const TELEMETRY_STATUSES = ['open', 'resolved', 'muted'] as const;
export type TelemetryIncidentStatus = (typeof TELEMETRY_STATUSES)[number];

export interface TelemetryIncidentRecord {
  errorFingerprint: string;
  schemaVersion: 1;
  category: TelemetryCategory;
  severity: TelemetrySeverity;
  component: string;
  version: string;
  channel: string;
  season: string | null;
  platform: string;
  code: string;
  summaryRedacted: string;
  contextRedacted: Record<string, unknown>;
  occurrenceCount: number;
  firstSeenUtc: string;
  lastSeenUtc: string;
  retentionExpiresAtUtc: string;
  status: TelemetryIncidentStatus;
}

export interface TelemetryIncidentFilters {
  category?: string;
  severity?: string;
  channel?: string;
  version?: string;
  status?: string;
}

const INSTALL_ID_RE = /^[a-f0-9]{16,32}$/;
const FINGERPRINT_RE = /^[a-f0-9]{64}$/;
const COMPONENT_RE = /^[A-Za-z0-9._-]{1,64}$/;
const CODE_RE = /^[A-Za-z0-9._:-]{1,80}$/;

const FORBIDDEN_KEY_NORMALIZED = new Set([
  'password',
  'passwd',
  'secret',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'apikey',
  'stripekey',
  'cookie',
  'setcookie',
  'authorization',
  'email',
  'ip',
  'playerip',
  'clientip',
  'remoteip',
  'account',
  'accountname',
  'characterchat',
  'chat',
  'connectionstring',
  'connstr',
  'ticket',
  'loginticket',
  'giftcode',
  'referral',
  'referralcode',
  'cashshop',
  'revenue',
  'billing',
  'invoice',
]);

const STRIPE_KEY_RE = /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|\bwhsec_[A-Za-z0-9]{8,}/i;
const GITHUB_TOKEN_RE = /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}|\bgithub_pat_[A-Za-z0-9_]{12,}/i;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/i;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const CONN_STR_RE = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|mssql):\/\/|\b(?:Server|Data Source|Host)\s*=[^;]+;\s*(?:Database|Initial Catalog|User Id|Username|Password)\s*=/i;
const DISK_PATH_RE = /(?:[A-Za-z]:\\|\\\\[A-Za-z0-9_.-]+\\|\/(?:Users|home|var|etc|opt|srv|root)\/)/;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/;
const GITHUB_URL_RE = /\b(?:api\.|raw\.)?(?:github\.com|githubusercontent\.com)\b/i;

const FORBIDDEN_KEY_SUBSTRINGS = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'stripekey',
  'cookie',
  'authorization',
  'email',
  'playerip',
  'clientip',
  'remoteip',
  'accountname',
  'characterchat',
  'connectionstring',
  'connstr',
  'loginticket',
  'giftcode',
  'referral',
  'cashshop',
  'revenue',
];

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isForbiddenKey(key: string): boolean {
  const norm = normalizeKey(key);
  if (FORBIDDEN_KEY_NORMALIZED.has(norm)) return true;
  return FORBIDDEN_KEY_SUBSTRINGS.some((sub) => norm.includes(sub));
}

function containsUnredactedData(value: unknown, keyPath = '', depth = 0): string | null {
  if (depth > 6) return 'nesting_too_deep';
  if (typeof value === 'string') {
    if (STRIPE_KEY_RE.test(value)) return 'stripe_key_detected';
    if (GITHUB_TOKEN_RE.test(value)) return 'github_token_detected';
    if (BEARER_RE.test(value)) return 'bearer_token_detected';
    if (JWT_RE.test(value)) return 'jwt_detected';
    if (EMAIL_RE.test(value)) return 'email_detected';
    if (CONN_STR_RE.test(value)) return 'connection_string_detected';
    if (DISK_PATH_RE.test(value)) return 'local_path_detected';
    if (GITHUB_URL_RE.test(value)) return 'github_url_detected';
    if (keyPath !== 'version' && IPV4_RE.test(value)) return 'ipv4_detected';
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = containsUnredactedData(value[i], `${keyPath}[${i}]`, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (isForbiddenKey(k)) {
      return `forbidden_field:${k}`;
    }
    const hit = containsUnredactedData(v, k, depth + 1);
    if (hit) return hit;
  }
  return null;
}

export function computeErrorFingerprint(input: {
  category: string;
  component: string;
  code: string;
  topFrameOrRule?: string;
}): string {
  const normalized = [
    input.category.trim().toLowerCase(),
    input.component.trim().toLowerCase(),
    input.code.trim().toUpperCase(),
    (input.topFrameOrRule ?? '').trim().toLowerCase(),
  ].join('|');
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export type ValidateIncidentResult =
  | {
      ok: true;
      installId: string;
      incident: Omit<
        TelemetryIncidentRecord,
        'occurrenceCount' | 'firstSeenUtc' | 'lastSeenUtc' | 'retentionExpiresAtUtc' | 'status'
      >;
    }
  | { ok: false; status: 400 | 422; error: string; detail?: string };

export function validateTelemetryIncidentPayload(
  body: Record<string, unknown>,
  now = new Date(),
): ValidateIncidentResult {
  // Defense-in-depth PII, secret, path, IP, and excluded-domain check (422)
  const leakReason = containsUnredactedData(body);
  if (leakReason) {
    return { ok: false, status: 422, error: 'unredacted_payload_rejected', detail: leakReason };
  }

  const schemaVersion = body.schemaVersion === undefined ? 1 : Number(body.schemaVersion);
  if (schemaVersion !== 1) {
    return { ok: false, status: 400, error: 'invalid_schema_version' };
  }

  const installId = typeof body.installId === 'string' ? body.installId.trim().toLowerCase() : '';
  if (!INSTALL_ID_RE.test(installId)) {
    return { ok: false, status: 400, error: 'invalid_install_id' };
  }

  const category = typeof body.category === 'string' ? body.category.trim() : '';
  if (!(TELEMETRY_CATEGORIES as readonly string[]).includes(category)) {
    return { ok: false, status: 400, error: 'invalid_category' };
  }

  const severity = body.severity === undefined ? 'P2' : typeof body.severity === 'string' ? body.severity.trim().toUpperCase() : '';
  if (!(TELEMETRY_SEVERITIES as readonly string[]).includes(severity)) {
    return { ok: false, status: 400, error: 'invalid_severity' };
  }

  const component = typeof body.component === 'string' ? body.component.trim() : '';
  if (!COMPONENT_RE.test(component)) {
    return { ok: false, status: 400, error: 'invalid_component' };
  }

  const version = typeof body.version === 'string' ? body.version.trim() : '';
  if (!version || version.length > 48) {
    return { ok: false, status: 400, error: 'invalid_version' };
  }

  const channel = typeof body.channel === 'string' && body.channel.trim() ? body.channel.trim().slice(0, 32) : 'unknown';
  const season = typeof body.season === 'string' && body.season.trim() ? body.season.trim().slice(0, 24) : null;
  const platform = typeof body.platform === 'string' && body.platform.trim() ? body.platform.trim().slice(0, 32) : 'unknown';

  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (!CODE_RE.test(code)) {
    return { ok: false, status: 400, error: 'invalid_code' };
  }

  let errorFingerprint: string;
  if (body.errorFingerprint !== undefined && body.errorFingerprint !== null && body.errorFingerprint !== '') {
    if (typeof body.errorFingerprint !== 'string' || !FINGERPRINT_RE.test(body.errorFingerprint.trim().toLowerCase())) {
      return { ok: false, status: 400, error: 'invalid_error_fingerprint' };
    }
    errorFingerprint = body.errorFingerprint.trim().toLowerCase();
  } else {
    const topFrame = typeof body.topFrameOrRule === 'string' ? body.topFrameOrRule : '';
    errorFingerprint = computeErrorFingerprint({ category, component, code, topFrameOrRule: topFrame });
  }

  const summaryRedacted = typeof body.summaryRedacted === 'string' ? body.summaryRedacted.trim() : '';
  if (!summaryRedacted || summaryRedacted.length > 512) {
    return { ok: false, status: 400, error: 'invalid_summary_redacted' };
  }

  if (body.occurredAtUtc !== undefined) {
    if (typeof body.occurredAtUtc !== 'string' || Number.isNaN(Date.parse(body.occurredAtUtc))) {
      return { ok: false, status: 400, error: 'invalid_occurred_at_utc' };
    }
  }

  let contextRedacted: Record<string, unknown> = {};
  if (body.contextRedacted !== undefined && body.contextRedacted !== null) {
    if (typeof body.contextRedacted !== 'object' || Array.isArray(body.contextRedacted)) {
      return { ok: false, status: 400, error: 'invalid_context_redacted' };
    }
    const entries = Object.entries(body.contextRedacted as Record<string, unknown>);
    if (entries.length > 32) {
      return { ok: false, status: 400, error: 'context_too_many_keys' };
    }
    contextRedacted = Object.fromEntries(entries);
  }

  void now;
  return {
    ok: true,
    installId,
    incident: {
      errorFingerprint,
      schemaVersion: 1,
      category: category as TelemetryCategory,
      severity: severity as TelemetrySeverity,
      component,
      version,
      channel,
      season,
      platform,
      code,
      summaryRedacted,
      contextRedacted,
    },
  };
}

export async function checkTelemetryRateLimit(
  store: Store,
  installId: string,
  now = new Date(),
): Promise<{ allowed: true } | { allowed: false; retryAfterMs: number; retryAfterSeconds: number }> {
  const minCheck = await consumeRateLimit(
    store,
    `telemetry-min:${installId}`,
    TELEMETRY_RATE_LIMIT_PER_MIN,
    60_000,
    now,
  );
  if (!minCheck.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: minCheck.retryAfterSeconds,
      retryAfterMs: minCheck.retryAfterSeconds * 1000,
    };
  }

  const hourCheck = await consumeRateLimit(
    store,
    `telemetry-hr:${installId}`,
    TELEMETRY_RATE_LIMIT_PER_HOUR,
    3_600_000,
    now,
  );
  if (!hourCheck.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: hourCheck.retryAfterSeconds,
      retryAfterMs: hourCheck.retryAfterSeconds * 1000,
    };
  }

  return { allowed: true };
}

export async function pruneExpiredTelemetryIncidents(store: Store, now = new Date()): Promise<number> {
  const nowMs = now.getTime();
  const entries = await listJson<TelemetryIncidentRecord>(store, TELEMETRY_STORE_PREFIX);
  let deleted = 0;
  const active: TelemetryIncidentRecord[] = [];

  for (const record of entries) {
    const expMs = Date.parse(record.retentionExpiresAtUtc);
    const key = `${TELEMETRY_STORE_PREFIX}${record.errorFingerprint}`;
    if (Number.isNaN(expMs) || expMs <= nowMs) {
      await store.delete(key);
      deleted += 1;
    } else {
      active.push(record);
    }
  }

  if (active.length > TELEMETRY_MAX_RECORDS) {
    active.sort((a, b) => Date.parse(a.lastSeenUtc) - Date.parse(b.lastSeenUtc));
    const excess = active.length - TELEMETRY_MAX_RECORDS;
    for (let i = 0; i < excess; i += 1) {
      await store.delete(`${TELEMETRY_STORE_PREFIX}${active[i].errorFingerprint}`);
      deleted += 1;
    }
  }

  return deleted;
}

export async function recordTelemetryIncident(
  store: Store,
  input: ValidateIncidentResult & { ok: true },
  now = new Date(),
): Promise<TelemetryIncidentRecord> {
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + TELEMETRY_RETENTION_MS).toISOString();
  const key = `${TELEMETRY_STORE_PREFIX}${input.incident.errorFingerprint}`;

  const saved = await mutate<TelemetryIncidentRecord, TelemetryIncidentRecord>(store, key, async (current) => {
    const isExpired = !current || Number.isNaN(Date.parse(current.retentionExpiresAtUtc)) || Date.parse(current.retentionExpiresAtUtc) <= now.getTime();
    if (isExpired) {
      const created: TelemetryIncidentRecord = {
        ...input.incident,
        occurrenceCount: 1,
        firstSeenUtc: nowIso,
        lastSeenUtc: nowIso,
        retentionExpiresAtUtc: expiresIso,
        status: 'open',
      };
      return { next: created, result: created };
    }

    const updated: TelemetryIncidentRecord = {
      ...current,
      severity: input.incident.severity,
      version: input.incident.version,
      channel: input.incident.channel,
      season: input.incident.season,
      platform: input.incident.platform,
      summaryRedacted: input.incident.summaryRedacted,
      contextRedacted: input.incident.contextRedacted,
      occurrenceCount: current.occurrenceCount + 1,
      lastSeenUtc: nowIso,
      retentionExpiresAtUtc: expiresIso,
    };
    return { next: updated, result: updated };
  });

  await pruneExpiredTelemetryIncidents(store, now);
  return saved;
}

export async function listTelemetryIncidents(
  store: Store,
  filters: TelemetryIncidentFilters = {},
  now = new Date(),
): Promise<TelemetryIncidentRecord[]> {
  await pruneExpiredTelemetryIncidents(store, now);
  let records = await listJson<TelemetryIncidentRecord>(store, TELEMETRY_STORE_PREFIX);

  if (filters.category) records = records.filter((r) => r.category === filters.category);
  if (filters.severity) records = records.filter((r) => r.severity === filters.severity);
  if (filters.channel) records = records.filter((r) => r.channel === filters.channel);
  if (filters.version) records = records.filter((r) => r.version === filters.version);
  if (filters.status) records = records.filter((r) => r.status === filters.status);

  records.sort((a, b) => Date.parse(b.lastSeenUtc) - Date.parse(a.lastSeenUtc));
  return records;
}

export async function updateTelemetryIncidentStatus(
  store: Store,
  errorFingerprint: string,
  status: TelemetryIncidentStatus,
): Promise<TelemetryIncidentRecord | null> {
  if (!FINGERPRINT_RE.test(errorFingerprint)) return null;
  const key = `${TELEMETRY_STORE_PREFIX}${errorFingerprint}`;
  const current = (await store.get(key, { type: 'json' })) as TelemetryIncidentRecord | null;
  if (!current) return null;
  const updated: TelemetryIncidentRecord = { ...current, status };
  await store.setJSON(key, updated);
  return updated;
}

interface OwnerSession {
  exp: number;
  d: string;
  aud?: string;
  sid?: unknown;
  aid?: unknown;
  sv?: number;
  iat?: number;
  absExp?: number;
}
interface OwnerTrust {
  exp: number;
  d: string;
}
type StoredDevice = Device & { sessionVersion?: number };

export async function verifyOwnerConsoleSession(
  req: Request,
  store: Store,
  now = Date.now(),
): Promise<{ ok: true; deviceId: string } | { ok: false; response: Response }> {
  const cookieMap = cookies(req);
  const session = unsign<OwnerSession>(cookieMap.hnmo_session);
  if (!session || session.exp < now || typeof session.d !== 'string' || !session.d) {
    return { ok: false, response: json({ error: 'unauthorized' }, 401) };
  }
  if (session.sid !== undefined || session.aid !== undefined) {
    return { ok: false, response: json({ error: 'unauthorized' }, 401) };
  }
  if (session.aud !== undefined && session.aud !== OWNER_CONSOLE_AUDIENCE) {
    return { ok: false, response: json({ error: 'unauthorized' }, 401) };
  }
  if (typeof session.absExp === 'number' && session.absExp <= now) {
    return { ok: false, response: json({ error: 'unauthorized' }, 401) };
  }
  if (typeof session.iat === 'number' && session.iat > now + MAX_CLOCK_SKEW_MS) {
    return { ok: false, response: json({ error: 'unauthorized' }, 401) };
  }

  const dev = (await store.get(`devices/${session.d}`, { type: 'json' })) as StoredDevice | null;
  if (!dev) {
    return { ok: false, response: json({ error: 'unauthorized' }, 401) };
  }
  if (typeof dev.sessionVersion === 'number' && session.sv !== dev.sessionVersion) {
    return { ok: false, response: json({ error: 'unauthorized' }, 401) };
  }

  const trust = unsign<OwnerTrust>(cookieMap.hnmo_device);
  if (!trust || trust.exp < now || trust.d !== session.d) {
    return { ok: false, response: json({ error: 'untrusted-device' }, 403) };
  }

  return { ok: true, deviceId: session.d };
}
