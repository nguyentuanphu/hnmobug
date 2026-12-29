// HUB-110-BACKUP-SCHEMA: Safe Hub state export/backup redaction, SHA-256 manifest integrity verification,
// stepUpToken-protected restore, and tamper-evident SHA-256 hash-chained audit log.
import { createHash } from 'node:crypto';
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';

export const HUB_BACKUP_SCHEMA_VERSION = 'hub-backup-v1' as const;
export const BACKUP_AUDIT_KEY = 'audit/hub-backup';
const MAX_BACKUP_AUDIT = 100;
const GENESIS_HASH = '0'.repeat(64);

/** Store key prefixes that hold transient auth/session/secret material and are excluded from backups. */
const EXCLUDED_KEY_PREFIXES = [
  'sessions/',
  'account-sessions/',
  'step-up-tokens/',
  'oauth-states/',
  'email-challenges/',
  'client-auth/',
  'account-claims/',
  'keys/',
  'audit/hub-backup',
];

/** JSON property names whose values must be redacted if encountered anywhere in exported Hub records. */
const SECRET_FIELD_RE =
  /^(?:.*(?:secret|privatekey|privatepem|apikey|webhookkey|passwordhash|totpsecret|token|cookievalue|sealed|signingkey).*|sk_(?:live|test)_.*|rk_(?:live|test)_.*|whsec_.*)$/i;
const SECRET_VALUE_RE = /^(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{6,}|^whsec_[A-Za-z0-9]{6,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

export interface HubBackupEntry {
  key: string;
  sha256: string;
  sizeBytes: number;
  data: unknown;
}

export interface HubBackupManifest {
  schemaVersion: typeof HUB_BACKUP_SCHEMA_VERSION;
  createdAt: string;
  createdBy: string;
  entryCount: number;
  redactedFields: number;
  excludedKeys: number;
  entriesSha256: string;
  manifestSha256: string;
  entries: HubBackupEntry[];
}

export interface BackupAuditEntry {
  timestamp: string;
  by: string;
  action: 'exported' | 'verified' | 'restored' | 'rejected';
  manifestSha256: string;
  entryCount: number;
  reason?: string | null;
  prevHash: string;
  entryHash: string;
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function canonicalEntriesDigest(entries: HubBackupEntry[]): string {
  const summary = entries.map((e) => ({ key: e.key, sha256: e.sha256, sizeBytes: e.sizeBytes }));
  return sha256Hex(JSON.stringify(summary));
}

function computeManifestSha256(m: Omit<HubBackupManifest, 'manifestSha256'>): string {
  return sha256Hex(
    JSON.stringify({
      schemaVersion: m.schemaVersion,
      createdAt: m.createdAt,
      createdBy: m.createdBy,
      entryCount: m.entryCount,
      redactedFields: m.redactedFields,
      excludedKeys: m.excludedKeys,
      entriesSha256: m.entriesSha256,
    }),
  );
}

export function computeAuditHash(entry: Omit<BackupAuditEntry, 'entryHash'>): string {
  return sha256Hex(
    JSON.stringify({
      timestamp: entry.timestamp,
      by: entry.by,
      action: entry.action,
      manifestSha256: entry.manifestSha256,
      entryCount: entry.entryCount,
      reason: entry.reason ?? null,
      prevHash: entry.prevHash,
    }),
  );
}

export function verifyBackupAuditChain(entriesNewestFirst: BackupAuditEntry[]): boolean {
  if (entriesNewestFirst.length === 0) return true;
  const chronological = [...entriesNewestFirst].reverse();
  let expectedPrev = GENESIS_HASH;
  for (const entry of chronological) {
    if (entry.prevHash !== expectedPrev) return false;
    const { entryHash, ...rest } = entry;
    if (computeAuditHash(rest) !== entryHash) return false;
    expectedPrev = entryHash;
  }
  return true;
}

async function appendBackupAudit(store: Store, entry: Omit<BackupAuditEntry, 'prevHash' | 'entryHash'>): Promise<void> {
  await mutate<BackupAuditEntry[], void>(store, BACKUP_AUDIT_KEY, async (stored) => {
    const list = Array.isArray(stored) ? stored.filter((e) => typeof e?.action === 'string') : [];
    const prevHash = list[0]?.entryHash ?? GENESIS_HASH;
    const withPrev = { ...entry, prevHash };
    const full: BackupAuditEntry = { ...withPrev, entryHash: computeAuditHash(withPrev) };
    return { next: [full, ...list].slice(0, MAX_BACKUP_AUDIT), result: undefined };
  });
}

export async function readBackupAudit(store: Store): Promise<BackupAuditEntry[]> {
  const raw = await store.get(BACKUP_AUDIT_KEY, { type: 'json' });
  return Array.isArray(raw) ? (raw as BackupAuditEntry[]) : [];
}

function redactSecrets(value: unknown, counter: { count: number }): unknown {
  if (typeof value === 'string') {
    if (SECRET_VALUE_RE.test(value)) {
      counter.count += 1;
      return '[REDACTED]';
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, counter));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (SECRET_FIELD_RE.test(k) && v !== '[REDACTED]' && v !== null && v !== undefined && v !== false && v !== true) {
        counter.count += 1;
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecrets(v, counter);
      }
    }
    return out;
  }
  return value;
}

export function isExcludedBackupKey(key: string): boolean {
  return EXCLUDED_KEY_PREFIXES.some((prefix) => key === prefix || key.startsWith(prefix));
}

export async function exportHubBackup(
  store: Store,
  by: string,
  now = new Date(),
): Promise<HubBackupManifest> {
  const { blobs } = await store.list();
  const keys = blobs.map((b) => b.key).sort((a, b) => a.localeCompare(b));
  const entries: HubBackupEntry[] = [];
  const counter = { count: 0 };
  let excludedKeys = 0;

  for (const key of keys) {
    if (isExcludedBackupKey(key)) {
      excludedKeys += 1;
      continue;
    }
    const raw = await store.get(key, { type: 'text' });
    if (raw === null) continue;
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Keep plain text payloads as strings (still scanned by SECRET_VALUE_RE).
    }
    const redacted = redactSecrets(parsed, counter);
    const serialized = JSON.stringify(redacted);
    entries.push({
      key,
      sha256: sha256Hex(serialized),
      sizeBytes: Buffer.byteLength(serialized, 'utf8'),
      data: redacted,
    });
  }

  const base: Omit<HubBackupManifest, 'manifestSha256'> = {
    schemaVersion: HUB_BACKUP_SCHEMA_VERSION,
    createdAt: now.toISOString(),
    createdBy: by,
    entryCount: entries.length,
    redactedFields: counter.count,
    excludedKeys,
    entriesSha256: canonicalEntriesDigest(entries),
    entries,
  };
  const manifest: HubBackupManifest = {
    ...base,
    manifestSha256: computeManifestSha256(base),
  };

  await appendBackupAudit(store, {
    timestamp: base.createdAt,
    by,
    action: 'exported',
    manifestSha256: manifest.manifestSha256,
    entryCount: manifest.entryCount,
  });

  return manifest;
}

export type VerifyBackupResult =
  | { ok: true; manifest: HubBackupManifest }
  | { ok: false; error: 'invalid_schema' | 'truncated_backup' | 'checksum_mismatch' | 'excluded_key_present' | 'unredacted_secret' };

export function verifyHubBackup(candidate: unknown): VerifyBackupResult {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { ok: false, error: 'invalid_schema' };
  }
  const m = candidate as Partial<HubBackupManifest>;
  if (
    m.schemaVersion !== HUB_BACKUP_SCHEMA_VERSION ||
    typeof m.createdAt !== 'string' ||
    typeof m.createdBy !== 'string' ||
    typeof m.entryCount !== 'number' ||
    typeof m.redactedFields !== 'number' ||
    typeof m.excludedKeys !== 'number' ||
    typeof m.entriesSha256 !== 'string' ||
    typeof m.manifestSha256 !== 'string' ||
    !Array.isArray(m.entries)
  ) {
    return { ok: false, error: 'invalid_schema' };
  }
  if (m.entries.length !== m.entryCount) {
    return { ok: false, error: 'truncated_backup' };
  }

  for (const entry of m.entries) {
    if (!entry || typeof entry.key !== 'string' || typeof entry.sha256 !== 'string' || typeof entry.sizeBytes !== 'number') {
      return { ok: false, error: 'invalid_schema' };
    }
    if (isExcludedBackupKey(entry.key)) {
      return { ok: false, error: 'excluded_key_present' };
    }
    const serialized = JSON.stringify(entry.data);
    if (serialized === undefined) return { ok: false, error: 'invalid_schema' };
    if (sha256Hex(serialized) !== entry.sha256 || Buffer.byteLength(serialized, 'utf8') !== entry.sizeBytes) {
      return { ok: false, error: 'checksum_mismatch' };
    }
    const leakCheck = { count: 0 };
    redactSecrets(entry.data, leakCheck);
    if (leakCheck.count > 0) {
      return { ok: false, error: 'unredacted_secret' };
    }
  }

  if (canonicalEntriesDigest(m.entries) !== m.entriesSha256) {
    return { ok: false, error: 'checksum_mismatch' };
  }
  const { manifestSha256, ...rest } = m as HubBackupManifest;
  if (computeManifestSha256(rest) !== manifestSha256) {
    return { ok: false, error: 'checksum_mismatch' };
  }

  return { ok: true, manifest: m as HubBackupManifest };
}

export async function restoreHubBackup(
  store: Store,
  candidate: unknown,
  by: string,
  opts: { dryRun?: boolean } = {},
  now = new Date(),
): Promise<{ ok: true; dryRun: boolean; restoredKeys: number; manifestSha256: string } | { ok: false; error: string }> {
  const verified = verifyHubBackup(candidate);
  const ts = now.toISOString();
  if (!verified.ok) {
    const m = candidate as Partial<HubBackupManifest> | null;
    await appendBackupAudit(store, {
      timestamp: ts,
      by,
      action: 'rejected',
      manifestSha256: typeof m?.manifestSha256 === 'string' ? m.manifestSha256 : 'invalid',
      entryCount: Array.isArray(m?.entries) ? m.entries.length : 0,
      reason: verified.error,
    });
    return { ok: false, error: verified.error };
  }

  const { manifest } = verified;
  if (opts.dryRun) {
    await appendBackupAudit(store, {
      timestamp: ts,
      by,
      action: 'verified',
      manifestSha256: manifest.manifestSha256,
      entryCount: manifest.entryCount,
    });
    return { ok: true, dryRun: true, restoredKeys: manifest.entryCount, manifestSha256: manifest.manifestSha256 };
  }

  for (const entry of manifest.entries) {
    await store.setJSON(entry.key, entry.data);
  }
  await appendBackupAudit(store, {
    timestamp: ts,
    by,
    action: 'restored',
    manifestSha256: manifest.manifestSha256,
    entryCount: manifest.entryCount,
  });
  return { ok: true, dryRun: false, restoredKeys: manifest.entryCount, manifestSha256: manifest.manifestSha256 };
}
