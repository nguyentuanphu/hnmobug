// HUB-110-W7-CANARY-LOCK: 3-Layer Canary / Pre-Release Lock & Signing (1.1.0)
// 1) Private short-lived HMAC download URLs (15m TTL) for allowlisted testers
// 2) Machine-bound Ed25519 Canary Lease (HNMO-CANARY-LEASE-V1\n) with instant Hub revoke
// 3) Bounded, PII-free canary download audit log

import { createHash, createHmac, randomBytes, sign as edSign, timingSafeEqual, verify as edVerify } from 'node:crypto';
import type { Store } from './hub.mts';
import { keyIdOf } from './keys.mts';
import { mutate } from './ledger.mts';

export const CANARY_LEASE_DOMAIN = 'HNMO-CANARY-LEASE-V1\n';
export const CANARY_LEASE_DOMAIN_NAME = 'HNMO-CANARY-LEASE-V1';
export const CANARY_URL_DOMAIN = 'HNMO-CANARY-URL-V1\n';
export const CANARY_URL_TTL_SECONDS = 900; // 15 minutes
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const CANARY_LEASE_CONFIG_KEY = 'config/canary-leases';
export const CANARY_DOWNLOAD_AUDIT_KEY = 'audit/canary-downloads';
export const MAX_CANARY_DOWNLOAD_AUDIT = 200;

const HEX16_RE = /^[0-9a-f]{16}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const SAFE_TAG_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9._-]+)?$/;
const SAFE_ARTIFACT_RE = /^[a-zA-Z0-9._-]{3,128}$/;

export interface CanaryLeasePayload {
  leaseId: string;
  machineIdHash: string;
  versionTag: string;
  revision: number;
  issuedAtUtc: string;
  expiresAtUtc: string;
  nonce: string;
  revoked: boolean;
}

export interface SignedCanaryLeaseEnvelope {
  schemaVersion: 1;
  domain: typeof CANARY_LEASE_DOMAIN_NAME;
  kid: string;
  signatureBase64Url: string;
  payload: CanaryLeasePayload;
}

export interface CanaryLeaseConfig {
  revision: number;
  revokedLeaseIds: string[];
  revokedMachineHashes: string[];
  updatedAt: string | null;
}

export interface CanaryDownloadAuditEntry {
  timestamp: string;
  machineIdHash: string;
  accountHash: string;
  versionTag: string;
  artifactName: string;
  outcome: 'issued' | 'denied';
  reason?: string;
}

export function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function hashMachineId(machineId: string): string {
  return sha256Hex(machineId.trim().toLowerCase());
}

export function isPrereleaseTag(tag: string): boolean {
  return /-(?:rc|canary|beta)/i.test(tag);
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

function hmacSigningSecret(secret: string): Buffer {
  if (!secret || secret.length < 16) {
    throw new Error('Canary HMAC secret must be at least 16 characters');
  }
  return createHash('sha256').update(`canary-url:${secret}`, 'utf8').digest();
}

export function signCanaryDownloadUrl(params: {
  baseUrl: string;
  versionTag: string;
  machineId: string;
  accountId: string;
  artifactName: string;
  secret: string;
  ttlSeconds?: number;
  now?: Date;
}): { ok: true; url: string; expiresAtUtc: string; nonce: string } | { ok: false; error: string } {
  const versionTag = params.versionTag.trim();
  const machineId = params.machineId.trim().toLowerCase();
  const accountId = params.accountId.trim();
  const artifactName = params.artifactName.trim();
  if (!SAFE_TAG_RE.test(versionTag)) return { ok: false, error: 'invalid_version_tag' };
  if (!HEX16_RE.test(machineId)) return { ok: false, error: 'invalid_machine_id' };
  if (!accountId) return { ok: false, error: 'invalid_account_id' };
  if (!SAFE_ARTIFACT_RE.test(artifactName) || artifactName.includes('..')) {
    return { ok: false, error: 'invalid_artifact_name' };
  }

  const ttl = Math.min(CANARY_URL_TTL_SECONDS, Math.max(60, Math.floor(params.ttlSeconds ?? CANARY_URL_TTL_SECONDS)));
  const now = params.now ?? new Date();
  const exp = Math.floor(now.getTime() / 1000) + ttl;
  const nonce = randomBytes(8).toString('hex');
  const mid = hashMachineId(machineId);
  const aid = sha256Hex(accountId);

  const canonical = `${CANARY_URL_DOMAIN}${versionTag}\n${mid}\n${aid}\n${artifactName}\n${exp}\n${nonce}`;
  const sig = createHmac('sha256', hmacSigningSecret(params.secret)).update(canonical, 'utf8').digest('base64url');

  const u = new URL(params.baseUrl);
  u.searchParams.set('tag', versionTag);
  u.searchParams.set('artifact', artifactName);
  u.searchParams.set('mid', mid);
  u.searchParams.set('aid', aid);
  u.searchParams.set('exp', String(exp));
  u.searchParams.set('nonce', nonce);
  u.searchParams.set('sig', sig);

  return {
    ok: true,
    url: u.toString(),
    expiresAtUtc: new Date(exp * 1000).toISOString(),
    nonce,
  };
}

export function verifyCanaryDownloadSignature(params: {
  url: string | URL;
  secret: string;
  expectedMachineId?: string;
  expectedAccountId?: string;
  usedNonces?: ReadonlySet<string>;
  now?: Date;
}): { ok: true; versionTag: string; artifactName: string; machineIdHash: string; accountHash: string; nonce: string } | { ok: false; reason: string } {
  const u = typeof params.url === 'string' ? new URL(params.url) : params.url;
  const versionTag = (u.searchParams.get('tag') ?? '').trim();
  const artifactName = (u.searchParams.get('artifact') ?? '').trim();
  const mid = (u.searchParams.get('mid') ?? '').trim().toLowerCase();
  const aid = (u.searchParams.get('aid') ?? '').trim().toLowerCase();
  const expRaw = u.searchParams.get('exp') ?? '';
  const nonce = (u.searchParams.get('nonce') ?? '').trim();
  const sig = (u.searchParams.get('sig') ?? '').trim();

  if (!SAFE_TAG_RE.test(versionTag) || !SAFE_ARTIFACT_RE.test(artifactName) || artifactName.includes('..')) {
    return { ok: false, reason: 'invalid_params' };
  }
  if (!HEX64_RE.test(mid) || !HEX64_RE.test(aid) || !nonce || !sig) {
    return { ok: false, reason: 'invalid_params' };
  }
  const exp = Number(expRaw);
  if (!Number.isInteger(exp) || exp <= 0) {
    return { ok: false, reason: 'invalid_expiry' };
  }

  const nowSec = Math.floor((params.now ?? new Date()).getTime() / 1000);
  if (nowSec >= exp) {
    return { ok: false, reason: 'url_expired' };
  }
  if (exp > nowSec + CANARY_URL_TTL_SECONDS + 60) {
    return { ok: false, reason: 'ttl_exceeds_limit' };
  }
  if (params.expectedMachineId && hashMachineId(params.expectedMachineId) !== mid) {
    return { ok: false, reason: 'machine_mismatch' };
  }
  if (params.expectedAccountId && sha256Hex(params.expectedAccountId.trim()) !== aid) {
    return { ok: false, reason: 'account_mismatch' };
  }
  if (params.usedNonces?.has(nonce)) {
    return { ok: false, reason: 'replayed_nonce' };
  }

  const canonical = `${CANARY_URL_DOMAIN}${versionTag}\n${mid}\n${aid}\n${artifactName}\n${exp}\n${nonce}`;
  const expectedSig = createHmac('sha256', hmacSigningSecret(params.secret)).update(canonical, 'utf8').digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  return { ok: true, versionTag, artifactName, machineIdHash: mid, accountHash: aid, nonce };
}

export function signCanaryLease(params: {
  machineId: string;
  versionTag: string;
  expiresAtUtc: string;
  revision: number;
  privateKeyPem: string;
  publicKeyPem: string;
  revoked?: boolean;
  now?: Date;
}): { ok: true; envelope: SignedCanaryLeaseEnvelope } | { ok: false; error: string } {
  const machineId = params.machineId.trim().toLowerCase();
  const versionTag = params.versionTag.trim();
  if (!HEX16_RE.test(machineId)) return { ok: false, error: 'invalid_machine_id' };
  if (!SAFE_TAG_RE.test(versionTag)) return { ok: false, error: 'invalid_version_tag' };
  if (!Number.isInteger(params.revision) || params.revision < 0) return { ok: false, error: 'invalid_revision' };

  const now = params.now ?? new Date();
  const expMs = Date.parse(params.expiresAtUtc);
  if (!Number.isFinite(expMs) || expMs <= now.getTime()) {
    return { ok: false, error: 'invalid_expires_at' };
  }

  const payload: CanaryLeasePayload = {
    leaseId: `cnl_${randomBytes(8).toString('hex')}`,
    machineIdHash: hashMachineId(machineId),
    versionTag,
    revision: params.revision,
    issuedAtUtc: now.toISOString(),
    expiresAtUtc: new Date(expMs).toISOString(),
    nonce: `cn_${randomBytes(8).toString('hex')}`,
    revoked: params.revoked === true,
  };

  const kid = keyIdOf(params.publicKeyPem);
  const signingBytes = Buffer.concat([
    Buffer.from(CANARY_LEASE_DOMAIN, 'utf8'),
    Buffer.from(canonicalJson(payload), 'utf8'),
  ]);
  const signatureBase64Url = edSign(null, signingBytes, params.privateKeyPem).toString('base64url');

  return {
    ok: true,
    envelope: {
      schemaVersion: 1,
      domain: CANARY_LEASE_DOMAIN_NAME,
      kid,
      signatureBase64Url,
      payload,
    },
  };
}

export function verifyCanaryLease(params: {
  envelope: SignedCanaryLeaseEnvelope;
  publicKeyPem: string;
  expectedMachineId?: string;
  expectedVersionTag?: string;
  persistedClockHighWaterUtc?: string | null;
  lastAcceptedRevision?: number;
  revokedLeaseIds?: readonly string[];
  revokedMachineHashes?: readonly string[];
  usedNonces?: ReadonlySet<string>;
  now?: Date;
}): { ok: true; payload: CanaryLeasePayload } | { ok: false; reason: string } {
  const { envelope, publicKeyPem } = params;
  if (!envelope || envelope.schemaVersion !== 1 || envelope.domain !== CANARY_LEASE_DOMAIN_NAME || !envelope.signatureBase64Url || !envelope.payload) {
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
    Buffer.from(CANARY_LEASE_DOMAIN, 'utf8'),
    Buffer.from(canonicalJson(envelope.payload), 'utf8'),
  ]);
  let sigValid = false;
  try {
    sigValid = edVerify(null, signingBytes, publicKeyPem, Buffer.from(envelope.signatureBase64Url, 'base64url'));
  } catch {
    sigValid = false;
  }
  if (!sigValid) return { ok: false, reason: 'invalid_signature' };

  const p = envelope.payload;
  if (p.revoked || params.revokedLeaseIds?.includes(p.leaseId) || params.revokedMachineHashes?.includes(p.machineIdHash)) {
    return { ok: false, reason: 'lease_revoked' };
  }
  if (params.expectedMachineId && p.machineIdHash !== hashMachineId(params.expectedMachineId)) {
    return { ok: false, reason: 'machine_mismatch' };
  }
  if (params.expectedVersionTag && p.versionTag !== params.expectedVersionTag.trim()) {
    return { ok: false, reason: 'version_mismatch' };
  }

  const nowMs = (params.now ?? new Date()).getTime();
  const issuedMs = Date.parse(p.issuedAtUtc);
  const expiresMs = Date.parse(p.expiresAtUtc);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs)) {
    return { ok: false, reason: 'invalid_timestamps' };
  }
  if (issuedMs > nowMs + MAX_CLOCK_SKEW_MS) return { ok: false, reason: 'issued_in_future' };
  if (nowMs >= expiresMs) return { ok: false, reason: 'lease_expired' };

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

export async function readCanaryLeaseConfig(store: Store): Promise<CanaryLeaseConfig> {
  const stored = (await store.get(CANARY_LEASE_CONFIG_KEY, { type: 'json' })) as Partial<CanaryLeaseConfig> | null;
  return {
    revision: typeof stored?.revision === 'number' && Number.isInteger(stored.revision) ? stored.revision : 0,
    revokedLeaseIds: Array.isArray(stored?.revokedLeaseIds)
      ? stored.revokedLeaseIds.filter((x): x is string => typeof x === 'string').slice(0, 500)
      : [],
    revokedMachineHashes: Array.isArray(stored?.revokedMachineHashes)
      ? stored.revokedMachineHashes.filter((x): x is string => typeof x === 'string').slice(0, 500)
      : [],
    updatedAt: typeof stored?.updatedAt === 'string' ? stored.updatedAt : null,
  };
}

export async function revokeCanaryLease(
  store: Store,
  target: { leaseId?: string; machineId?: string },
  now = new Date(),
): Promise<CanaryLeaseConfig> {
  return mutate<Partial<CanaryLeaseConfig>, CanaryLeaseConfig>(store, CANARY_LEASE_CONFIG_KEY, async (cur) => {
    const prev = cur ?? {};
    const prevLeases = Array.isArray(prev.revokedLeaseIds) ? prev.revokedLeaseIds.filter((x): x is string => typeof x === 'string') : [];
    const prevMachines = Array.isArray(prev.revokedMachineHashes) ? prev.revokedMachineHashes.filter((x): x is string => typeof x === 'string') : [];
    const revokedLeaseIds = target.leaseId && !prevLeases.includes(target.leaseId) ? [target.leaseId, ...prevLeases].slice(0, 500) : prevLeases;
    const mHash = target.machineId && HEX16_RE.test(target.machineId.trim().toLowerCase()) ? hashMachineId(target.machineId) : null;
    const revokedMachineHashes = mHash && !prevMachines.includes(mHash) ? [mHash, ...prevMachines].slice(0, 500) : prevMachines;
    const next: CanaryLeaseConfig = {
      revision: (typeof prev.revision === 'number' && Number.isInteger(prev.revision) ? prev.revision : 0) + 1,
      revokedLeaseIds,
      revokedMachineHashes,
      updatedAt: now.toISOString(),
    };
    return { next, result: next };
  });
}

export async function recordCanaryDownloadAudit(store: Store, entry: CanaryDownloadAuditEntry): Promise<void> {
  await mutate<CanaryDownloadAuditEntry[], void>(store, CANARY_DOWNLOAD_AUDIT_KEY, async (cur) => {
    const list = Array.isArray(cur) ? cur : [];
    return { next: [entry, ...list].slice(0, MAX_CANARY_DOWNLOAD_AUDIT), result: undefined };
  });
}
