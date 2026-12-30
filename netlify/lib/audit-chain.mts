// HUB-110-AUDIT-VERIFIER: Unified read-only tamper-evident audit-chain verifier across all hash-chained Hub audit streams.
import { createHash } from 'node:crypto';
import {
  CANARY_AUDIT_KEY,
  computeAuditEntryHash,
  readCanaryAudit,
  type CanaryAuditEntry,
} from './canary-rollout.mts';
import {
  BACKUP_AUDIT_KEY,
  computeAuditHash as computeBackupAuditHash,
  readBackupAudit,
  type BackupAuditEntry,
} from './hub-backup.mts';
import type { Store } from './hub.mts';

export const CONSOLE_SECURITY_AUDIT_KEY = 'audit/console-security';
export const GENESIS_AUDIT_HASH = '0'.repeat(64);

export interface AuditChainReport {
  valid: boolean;
  checkedCount: number;
  firstBrokenIndex: number | null;
  headHash: string | null;
}

export interface AllHubAuditChainsReport {
  allValid: boolean;
  streams: {
    [CANARY_AUDIT_KEY]: AuditChainReport;
    [BACKUP_AUDIT_KEY]: AuditChainReport;
    [CONSOLE_SECURITY_AUDIT_KEY]: AuditChainReport;
  };
}

export interface ConsoleSecurityAuditEntry {
  timestamp: string;
  by: string;
  action: string;
  target: string;
  prevHash: string;
  entryHash: string;
}

export function computeConsoleSecurityAuditHash(entry: Omit<ConsoleSecurityAuditEntry, 'entryHash'>): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        timestamp: entry.timestamp,
        by: entry.by,
        action: entry.action,
        target: entry.target,
        prevHash: entry.prevHash,
      }),
      'utf8',
    )
    .digest('hex');
}

export function verifyHashChain<T extends { prevHash?: unknown; entryHash?: unknown }>(
  entriesNewestFirst: T[],
  computeHash: (entry: Omit<T, 'entryHash'>) => string,
): AuditChainReport {
  if (!Array.isArray(entriesNewestFirst) || entriesNewestFirst.length === 0) {
    return { valid: true, checkedCount: 0, firstBrokenIndex: null, headHash: null };
  }
  const headHash = typeof entriesNewestFirst[0]?.entryHash === 'string' ? entriesNewestFirst[0].entryHash : null;
  const chronological = [...entriesNewestFirst].reverse();
  let expectedPrev = GENESIS_AUDIT_HASH;

  for (let i = 0; i < chronological.length; i += 1) {
    const entry = chronological[i];
    if (!entry || typeof entry.prevHash !== 'string' || typeof entry.entryHash !== 'string') {
      return { valid: false, checkedCount: i + 1, firstBrokenIndex: i, headHash };
    }
    if (entry.prevHash !== expectedPrev) {
      return { valid: false, checkedCount: i + 1, firstBrokenIndex: i, headHash };
    }
    const { entryHash, ...rest } = entry;
    if (computeHash(rest as Omit<T, 'entryHash'>) !== entryHash) {
      return { valid: false, checkedCount: i + 1, firstBrokenIndex: i, headHash };
    }
    expectedPrev = entryHash;
  }

  return {
    valid: true,
    checkedCount: chronological.length,
    firstBrokenIndex: null,
    headHash,
  };
}

export async function verifyAllHubAuditChains(store: Store): Promise<AllHubAuditChainsReport> {
  const [canaryEntries, backupEntries, consoleSecRaw] = await Promise.all([
    readCanaryAudit(store),
    readBackupAudit(store),
    store.get(CONSOLE_SECURITY_AUDIT_KEY, { type: 'json' }) as Promise<ConsoleSecurityAuditEntry[] | null>,
  ]);

  const canaryReport = verifyHashChain<CanaryAuditEntry>(canaryEntries, computeAuditEntryHash);
  const backupReport = verifyHashChain<BackupAuditEntry>(backupEntries, computeBackupAuditHash);
  const consoleSecEntries = Array.isArray(consoleSecRaw) ? consoleSecRaw : [];
  const consoleSecReport = verifyHashChain<ConsoleSecurityAuditEntry>(consoleSecEntries, computeConsoleSecurityAuditHash);

  return {
    allValid: canaryReport.valid && backupReport.valid && consoleSecReport.valid,
    streams: {
      [CANARY_AUDIT_KEY]: canaryReport,
      [BACKUP_AUDIT_KEY]: backupReport,
      [CONSOLE_SECURITY_AUDIT_KEY]: consoleSecReport,
    },
  };
}
