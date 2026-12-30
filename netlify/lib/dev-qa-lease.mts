// DQB-AF-01: Hub-Controlled Dev/QA Client Bot Studio (1.1.0)
// Pure Node Ed25519 lease signer (HNMO-DEV-QA-LEASE-V1\n), fail-closed verifier,
// instant revoke state, and private QA report validation/redaction (<= 2 MB screenshot, <= 10 packets, <= 30d retention).

import { createHash, randomBytes, sign as edSign, verify as edVerify } from 'node:crypto';
import type { Store } from './hub.mts';
import { keyIdOf } from './keys.mts';
import { mutate } from './ledger.mts';

export const DEV_QA_LEASE_DOMAIN = 'HNMO-DEV-QA-LEASE-V1\n';
export const DEV_QA_LEASE_DOMAIN_NAME = 'HNMO-DEV-QA-LEASE-V1';
export const DEV_QA_FEATURE_SWITCH = 'dev-qa:bot-studio';
export const DEV_QA_LEASE_TTL_24H_SEC = 86_400;
export const DEV_QA_LEASE_TTL_7D_SEC = 604_800;
export const MIN_VISIBLE_BOTS = 1;
export const MAX_VISIBLE_BOTS = 5;
export const MIN_SWARM_BOTS = 10;
export const MAX_SWARM_BOTS = 50;
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const MAX_QA_REPORT_SCREENSHOT_BYTES = 2 * 1024 * 1024;
export const MAX_QA_REPORT_PACKETS = 10;
export const MAX_QA_REPORT_FINDINGS = 100;
export const MAX_QA_REPORT_RETENTION_DAYS = 30;

export const DEV_QA_CONFIG_KEY = 'config/dev-qa-bot-studio';
export const DEV_QA_LEASES_PREFIX = 'dev-qa/leases/';
export const DEV_QA_REPORTS_PREFIX = 'qa-reports/';

const HEX16_RE = /^[0-9a-f]{16}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,64}$/;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|1?\d\d?)\b/g;
const SECRET_RE = /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{6,}|whsec_[A-Za-z0-9]{6,}|gh[pousr]_[A-Za-z0-9]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/gi;
const FORBIDDEN_HOST_RE = /https?:\/\/(?:[\w.-]+\.)?(?:github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org)\S*/gi;
const SENSITIVE_FIELD_RE = /(?:password|passwd|ticket|token|secret|auth|cookie|session)=([^\s&;]+)/gi;

export interface DevQaLeaseInput {
  devGoogleIdHash?: string;
  devGoogleIdentity?: string;
  targetHostId?: string;
  targetOriginHash?: string;
  targetOrigin?: string;
  ttlSeconds: number;
  revision: number;
  maxVisibleBots: number;
  maxSwarmBots: number;
  allowIsolatedTestSpeedMultiplier?: boolean;
  revoked?: boolean;
}

export interface DevQaLeasePayload {
  leaseId: string;
  featureSwitch: typeof DEV_QA_FEATURE_SWITCH;
  devGoogleIdHash: string;
  targetHostId: string | null;
  targetOriginHash: string | null;
  ttlSeconds: 86400 | 604800;
  revision: number;
  issuedAtUtc: string;
  expiresAtUtc: string;
  nonce: string;
  maxVisibleBots: number;
  maxSwarmBots: number;
  allowIsolatedTestSpeedMultiplier: boolean;
  revoked: boolean;
}

export interface SignedDevQaLeaseEnvelope {
  schemaVersion: 1;
  domain: typeof DEV_QA_LEASE_DOMAIN_NAME;
  kid: string;
  signatureBase64Url: string;
  payload: DevQaLeasePayload;
}

export interface DevQaBotStudioConfig {
  enabled: boolean;
  revision: number;
  revokedLeaseIds: string[];
  alertOnP0P1: boolean;
  alertWebhookUrl: string;
  updatedAt: string | null;
}

export interface DevQaPacketEntry {
  opcode: string;
  direction: 'C2S' | 'S2C';
  byteLength: number;
  offsetMs: number;
  redactedHexPreview: string;
}

export interface DevQaFindingInput {
  severity: 'P0' | 'P1' | 'P2';
  code: string;
  messageEn: string;
  messageVi: string;
  mapId: number;
  coords: { x: number; y: number };
  screenshotRef?: string;
  lastPacketsRedacted?: DevQaPacketEntry[];
}

export interface DevQaReportPayload {
  reportId: string;
  leaseId: string;
  scenarioId: string;
  clientKind: 'web' | 'desktop';
  seasonCode: string;
  buildVersion: string;
  startedAtUtc: string;
  endedAtUtc: string;
  status: 'PASS' | 'FAIL';
  counts: {
    total: number;
    passed: number;
    failed: number;
    p0: number;
    p1: number;
    p2: number;
  };
  findings: DevQaFindingInput[];
  retentionExpiresAtUtc?: string;
}

export function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function hashDevGoogleId(identity: string): string {
  return sha256Hex(identity.trim().toLowerCase());
}

export function hashTargetOrigin(origin: string): string {
  return sha256Hex(origin.trim().toLowerCase().replace(/\/+$/, ''));
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function redactSensitiveText(raw: string, maxLen = 400): string {
  return raw
    .replace(EMAIL_RE, '<redacted>')
    .replace(IPV4_RE, '<redacted>')
    .replace(SECRET_RE, '<redacted>')
    .replace(FORBIDDEN_HOST_RE, '<redacted>')
    .replace(SENSITIVE_FIELD_RE, (_, __, idx, str) => {
      const prefix = str.slice(idx).split('=')[0];
      return `${prefix}=<redacted>`;
    })
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function sanitizeRedactedPackets(packets: unknown): DevQaPacketEntry[] {
  if (!Array.isArray(packets)) return [];
  return packets.slice(0, MAX_QA_REPORT_PACKETS).map((pkt) => {
    const p = (pkt && typeof pkt === 'object' ? pkt : {}) as Record<string, unknown>;
    const direction = p.direction === 'S2C' ? 'S2C' : 'C2S';
    const opcode = typeof p.opcode === 'string' ? redactSensitiveText(p.opcode, 32) : '0x00';
    const byteLength = typeof p.byteLength === 'number' && Number.isFinite(p.byteLength) && p.byteLength >= 0 ? Math.floor(p.byteLength) : 0;
    const offsetMs = typeof p.offsetMs === 'number' && Number.isFinite(p.offsetMs) && p.offsetMs >= 0 ? Math.floor(p.offsetMs) : 0;
    const previewRaw = typeof p.redactedHexPreview === 'string' ? p.redactedHexPreview : '';
    const redactedHexPreview = redactSensitiveText(previewRaw, 160);
    return { opcode, direction, byteLength, offsetMs, redactedHexPreview };
  });
}

export function signDevQaLease(params: {
  input: DevQaLeaseInput;
  privateKeyPem: string;
  publicKeyPem: string;
  now?: Date;
}): { ok: true; envelope: SignedDevQaLeaseEnvelope } | { ok: false; error: string } {
  const { input } = params;
  const now = params.now ?? new Date();

  const devGoogleIdHash = input.devGoogleIdHash
    ? input.devGoogleIdHash.trim().toLowerCase()
    : input.devGoogleIdentity
      ? hashDevGoogleId(input.devGoogleIdentity)
      : '';
  if (!HEX64_RE.test(devGoogleIdHash)) {
    return { ok: false, error: 'invalid_dev_google_id_hash' };
  }

  const targetHostId = input.targetHostId ? input.targetHostId.trim().toLowerCase() : null;
  if (targetHostId !== null && !HEX16_RE.test(targetHostId)) {
    return { ok: false, error: 'invalid_target_host_id' };
  }

  const targetOriginHash = input.targetOriginHash
    ? input.targetOriginHash.trim().toLowerCase()
    : input.targetOrigin
      ? hashTargetOrigin(input.targetOrigin)
      : null;
  if (targetOriginHash !== null && !HEX64_RE.test(targetOriginHash)) {
    return { ok: false, error: 'invalid_target_origin_hash' };
  }

  if (!targetHostId && !targetOriginHash) {
    return { ok: false, error: 'missing_target_binding' };
  }

  if (input.ttlSeconds !== DEV_QA_LEASE_TTL_24H_SEC && input.ttlSeconds !== DEV_QA_LEASE_TTL_7D_SEC) {
    return { ok: false, error: 'invalid_ttl_seconds' };
  }

  if (!Number.isInteger(input.revision) || input.revision < 0) {
    return { ok: false, error: 'invalid_revision' };
  }

  if (!Number.isInteger(input.maxVisibleBots) || input.maxVisibleBots < MIN_VISIBLE_BOTS || input.maxVisibleBots > MAX_VISIBLE_BOTS) {
    return { ok: false, error: 'invalid_max_visible_bots' };
  }

  if (!Number.isInteger(input.maxSwarmBots) || input.maxSwarmBots < MIN_SWARM_BOTS || input.maxSwarmBots > MAX_SWARM_BOTS) {
    return { ok: false, error: 'invalid_max_swarm_bots' };
  }

  const payload: DevQaLeasePayload = {
    leaseId: `dqb_${randomBytes(8).toString('hex')}`,
    featureSwitch: DEV_QA_FEATURE_SWITCH,
    devGoogleIdHash,
    targetHostId,
    targetOriginHash,
    ttlSeconds: input.ttlSeconds,
    revision: input.revision,
    issuedAtUtc: now.toISOString(),
    expiresAtUtc: new Date(now.getTime() + input.ttlSeconds * 1000).toISOString(),
    nonce: `q_${randomBytes(8).toString('hex')}`,
    maxVisibleBots: input.maxVisibleBots,
    maxSwarmBots: input.maxSwarmBots,
    allowIsolatedTestSpeedMultiplier: input.allowIsolatedTestSpeedMultiplier === true,
    revoked: input.revoked === true,
  };

  const kid = keyIdOf(params.publicKeyPem);
  const signingBytes = Buffer.concat([
    Buffer.from(DEV_QA_LEASE_DOMAIN, 'utf8'),
    Buffer.from(canonicalJson(payload), 'utf8'),
  ]);
  const signatureBase64Url = edSign(null, signingBytes, params.privateKeyPem).toString('base64url');

  return {
    ok: true,
    envelope: {
      schemaVersion: 1,
      domain: DEV_QA_LEASE_DOMAIN_NAME,
      kid,
      signatureBase64Url,
      payload,
    },
  };
}

export function verifyDevQaLease(params: {
  envelope: SignedDevQaLeaseEnvelope;
  publicKeyPem: string;
  now?: Date;
  expectedDevGoogleIdHash?: string;
  expectedTargetHostId?: string;
  expectedTargetOriginHash?: string;
  persistedClockHighWaterUtc?: string | null;
  lastAcceptedRevision?: number;
  revokedLeaseIds?: readonly string[];
  usedNonces?: ReadonlySet<string>;
}): { ok: true; payload: DevQaLeasePayload } | { ok: false; reason: string } {
  const { envelope, publicKeyPem } = params;
  if (!envelope || envelope.schemaVersion !== 1 || envelope.domain !== DEV_QA_LEASE_DOMAIN_NAME || !envelope.signatureBase64Url || !envelope.payload) {
    return { ok: false, reason: 'invalid_envelope' };
  }

  let expectedKid: string;
  try {
    expectedKid = keyIdOf(publicKeyPem);
  } catch {
    return { ok: false, reason: 'invalid_public_key' };
  }
  if (envelope.kid !== expectedKid) {
    return { ok: false, reason: 'kid_mismatch' };
  }

  const signingBytes = Buffer.concat([
    Buffer.from(DEV_QA_LEASE_DOMAIN, 'utf8'),
    Buffer.from(canonicalJson(envelope.payload), 'utf8'),
  ]);
  let sigValid = false;
  try {
    sigValid = edVerify(null, signingBytes, publicKeyPem, Buffer.from(envelope.signatureBase64Url, 'base64url'));
  } catch {
    sigValid = false;
  }
  if (!sigValid) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const p = envelope.payload;
  if (p.featureSwitch !== DEV_QA_FEATURE_SWITCH) {
    return { ok: false, reason: 'invalid_feature_switch' };
  }
  if (p.revoked || params.revokedLeaseIds?.includes(p.leaseId)) {
    return { ok: false, reason: 'lease_revoked' };
  }
  if (p.ttlSeconds !== DEV_QA_LEASE_TTL_24H_SEC && p.ttlSeconds !== DEV_QA_LEASE_TTL_7D_SEC) {
    return { ok: false, reason: 'invalid_ttl' };
  }
  if (!Number.isInteger(p.maxVisibleBots) || p.maxVisibleBots < MIN_VISIBLE_BOTS || p.maxVisibleBots > MAX_VISIBLE_BOTS) {
    return { ok: false, reason: 'invalid_visible_bots_cap' };
  }
  if (!Number.isInteger(p.maxSwarmBots) || p.maxSwarmBots < MIN_SWARM_BOTS || p.maxSwarmBots > MAX_SWARM_BOTS) {
    return { ok: false, reason: 'invalid_swarm_bots_cap' };
  }

  if (params.expectedDevGoogleIdHash && p.devGoogleIdHash !== params.expectedDevGoogleIdHash.trim().toLowerCase()) {
    return { ok: false, reason: 'dev_google_id_mismatch' };
  }
  if (params.expectedTargetHostId && p.targetHostId !== params.expectedTargetHostId.trim().toLowerCase()) {
    return { ok: false, reason: 'target_host_mismatch' };
  }
  if (params.expectedTargetOriginHash && p.targetOriginHash !== params.expectedTargetOriginHash.trim().toLowerCase()) {
    return { ok: false, reason: 'target_origin_mismatch' };
  }

  const nowMs = (params.now ?? new Date()).getTime();
  const issuedMs = Date.parse(p.issuedAtUtc);
  const expiresMs = Date.parse(p.expiresAtUtc);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs)) {
    return { ok: false, reason: 'invalid_timestamps' };
  }
  if (issuedMs > nowMs + MAX_CLOCK_SKEW_MS) {
    return { ok: false, reason: 'issued_in_future' };
  }
  if (nowMs >= expiresMs) {
    return { ok: false, reason: 'lease_expired' };
  }
  if (params.persistedClockHighWaterUtc) {
    const hwMs = Date.parse(params.persistedClockHighWaterUtc);
    if (Number.isFinite(hwMs) && nowMs < hwMs - MAX_CLOCK_SKEW_MS) {
      return { ok: false, reason: 'clock_rollback_detected' };
    }
  }
  if (typeof params.lastAcceptedRevision === 'number' && p.revision < params.lastAcceptedRevision) {
    return { ok: false, reason: 'stale_revision' };
  }
  if (params.usedNonces?.has(p.nonce)) {
    return { ok: false, reason: 'replayed_nonce' };
  }

  return { ok: true, payload: p };
}

export async function readDevQaConfig(store: Store): Promise<DevQaBotStudioConfig> {
  const stored = (await store.get(DEV_QA_CONFIG_KEY, { type: 'json' })) as Partial<DevQaBotStudioConfig> | null;
  return {
    enabled: stored?.enabled === true,
    revision: typeof stored?.revision === 'number' && Number.isInteger(stored.revision) ? stored.revision : 0,
    revokedLeaseIds: Array.isArray(stored?.revokedLeaseIds)
      ? stored.revokedLeaseIds.filter((id): id is string => typeof id === 'string').slice(0, 500)
      : [],
    alertOnP0P1: stored?.alertOnP0P1 === true,
    alertWebhookUrl: typeof stored?.alertWebhookUrl === 'string' ? stored.alertWebhookUrl.trim() : '',
    updatedAt: typeof stored?.updatedAt === 'string' ? stored.updatedAt : null,
  };
}

export async function revokeDevQaLease(store: Store, leaseId: string, now = new Date()): Promise<DevQaBotStudioConfig> {
  return mutate<Partial<DevQaBotStudioConfig>, DevQaBotStudioConfig>(store, DEV_QA_CONFIG_KEY, async (cur) => {
    const prev = cur ?? {};
    const existing = Array.isArray(prev.revokedLeaseIds) ? prev.revokedLeaseIds.filter((id): id is string => typeof id === 'string') : [];
    const revokedLeaseIds = existing.includes(leaseId) ? existing : [leaseId, ...existing].slice(0, 500);
    const next: DevQaBotStudioConfig = {
      enabled: prev.enabled === true,
      revision: (typeof prev.revision === 'number' && Number.isInteger(prev.revision) ? prev.revision : 0) + 1,
      revokedLeaseIds,
      alertOnP0P1: prev.alertOnP0P1 === true,
      alertWebhookUrl: typeof prev.alertWebhookUrl === 'string' ? prev.alertWebhookUrl.trim() : '',
      updatedAt: now.toISOString(),
    };
    return { next, result: next };
  });
}

export function validateAndNormalizeDevQaReport(params: {
  body: Record<string, unknown>;
  leaseId: string;
  now?: Date;
}):
  | { ok: true; report: DevQaReportPayload; screenshot?: { mime: 'image/png' | 'image/webp'; base64: string; bytes: number } }
  | { ok: false; error: string } {
  const { body, leaseId } = params;
  const now = params.now ?? new Date();

  const reportId = typeof body.reportId === 'string' && SAFE_ID_RE.test(body.reportId.trim()) ? body.reportId.trim() : '';
  const scenarioId = typeof body.scenarioId === 'string' && SAFE_ID_RE.test(body.scenarioId.trim()) ? body.scenarioId.trim() : '';
  if (!reportId || !scenarioId) {
    return { ok: false, error: 'invalid_report_or_scenario_id' };
  }

  const clientKind = body.clientKind === 'desktop' ? 'desktop' : body.clientKind === 'web' ? 'web' : null;
  if (!clientKind) {
    return { ok: false, error: 'invalid_client_kind' };
  }

  const status = body.status === 'PASS' ? 'PASS' : body.status === 'FAIL' ? 'FAIL' : null;
  if (!status) {
    return { ok: false, error: 'invalid_status' };
  }

  const rawCounts = (body.counts && typeof body.counts === 'object' ? body.counts : {}) as Record<string, unknown>;
  const toNonNegInt = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
  const counts = {
    total: toNonNegInt(rawCounts.total),
    passed: toNonNegInt(rawCounts.passed),
    failed: toNonNegInt(rawCounts.failed),
    p0: toNonNegInt(rawCounts.p0),
    p1: toNonNegInt(rawCounts.p1),
    p2: toNonNegInt(rawCounts.p2),
  };

  if (Array.isArray(body.findings) && body.findings.length > MAX_QA_REPORT_FINDINGS) {
    return { ok: false, error: 'too_many_findings' };
  }

  const rawFindings = Array.isArray(body.findings) ? body.findings : [];
  const findings: DevQaFindingInput[] = [];
  for (const item of rawFindings) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    if (Array.isArray(f.lastPacketsRedacted) && f.lastPacketsRedacted.length > MAX_QA_REPORT_PACKETS) {
      return { ok: false, error: 'too_many_packets' };
    }
    const severity = f.severity === 'P0' || f.severity === 'P1' || f.severity === 'P2' ? f.severity : 'P2';
    const rawCoords = (f.coords && typeof f.coords === 'object' ? f.coords : {}) as Record<string, unknown>;
    findings.push({
      severity,
      code: typeof f.code === 'string' ? redactSensitiveText(f.code, 64) : 'QA_FINDING',
      messageEn: typeof f.messageEn === 'string' ? redactSensitiveText(f.messageEn, 300) : '',
      messageVi: typeof f.messageVi === 'string' ? redactSensitiveText(f.messageVi, 300) : '',
      mapId: typeof f.mapId === 'number' && Number.isInteger(f.mapId) && f.mapId >= 0 ? f.mapId : 0,
      coords: {
        x: typeof rawCoords.x === 'number' && Number.isFinite(rawCoords.x) ? Math.floor(rawCoords.x) : 0,
        y: typeof rawCoords.y === 'number' && Number.isFinite(rawCoords.y) ? Math.floor(rawCoords.y) : 0,
      },
      ...(typeof f.screenshotRef === 'string' ? { screenshotRef: redactSensitiveText(f.screenshotRef, 128) } : {}),
      lastPacketsRedacted: sanitizeRedactedPackets(f.lastPacketsRedacted),
    });
  }

  let screenshot: { mime: 'image/png' | 'image/webp'; base64: string; bytes: number } | undefined;
  if (typeof body.screenshotBase64 === 'string' && body.screenshotBase64.trim().length > 0) {
    const mime = body.screenshotMime === 'image/png' ? 'image/png' : body.screenshotMime === 'image/webp' ? 'image/webp' : null;
    if (!mime) {
      return { ok: false, error: 'invalid_screenshot_mime' };
    }
    const buf = Buffer.from(body.screenshotBase64.trim(), 'base64');
    if (buf.byteLength === 0 || buf.byteLength > MAX_QA_REPORT_SCREENSHOT_BYTES) {
      return { ok: false, error: 'screenshot_exceeds_2mb' };
    }
    screenshot = { mime, base64: buf.toString('base64'), bytes: buf.byteLength };
  }

  const maxRetentionMs = MAX_QA_REPORT_RETENTION_DAYS * 24 * 3600 * 1000;
  const maxRetentionDate = new Date(now.getTime() + maxRetentionMs);
  let retentionExpiresAtUtc = maxRetentionDate.toISOString();
  if (typeof body.retentionExpiresAtUtc === 'string') {
    const parsed = Date.parse(body.retentionExpiresAtUtc);
    if (!Number.isFinite(parsed) || parsed <= now.getTime() || parsed > maxRetentionDate.getTime()) {
      return { ok: false, error: 'invalid_retention_window' };
    }
    retentionExpiresAtUtc = new Date(parsed).toISOString();
  }

  const report: DevQaReportPayload = {
    reportId,
    leaseId,
    scenarioId,
    clientKind,
    seasonCode: typeof body.seasonCode === 'string' ? redactSensitiveText(body.seasonCode, 32) : 's6.3',
    buildVersion: typeof body.buildVersion === 'string' ? redactSensitiveText(body.buildVersion, 32) : '1.1.0',
    startedAtUtc: typeof body.startedAtUtc === 'string' ? body.startedAtUtc : now.toISOString(),
    endedAtUtc: typeof body.endedAtUtc === 'string' ? body.endedAtUtc : now.toISOString(),
    status,
    counts,
    findings,
    retentionExpiresAtUtc,
  };

  return { ok: true, report, screenshot };
}
