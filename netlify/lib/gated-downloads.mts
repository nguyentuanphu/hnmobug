// Encrypted per-account gated host download records and anonymous per-day counters for the owner Console.
import { randomUUID } from 'node:crypto';
import {
  openAccountText,
  sealAccountText,
  type AccountRecord,
  type SealedAccountText,
} from './accounts.mts';
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';
import { cleanSource, type SourceTag } from './source.mts';

export const ACCOUNT_DOWNLOADS_PREFIX = 'account-downloads/';
export const GATED_DOWNLOAD_STATS_PREFIX = 'stats/gated-downloads/';
export const MAX_ACCOUNT_DOWNLOAD_RECORDS = 100;

export interface GatedDownloadEvent {
  id: string;
  at: string;
  day: string;
  os: string;
  version: string;
  from: SourceTag | null;
  emailSealed: SealedAccountText | null;
}

export interface AccountDownloadsRecord {
  accountId: string;
  downloads: GatedDownloadEvent[];
  updatedAt: string;
}

export interface GatedDownloadDayStats {
  total: number;
  byOs: Record<string, number>;
  byVersion: Record<string, number>;
  bySource: Record<string, number>;
}

export interface GatedDownloadDayRow extends GatedDownloadDayStats {
  day: string;
}

export interface GatedDownloadStatsSummary {
  total: number;
  byOs: Record<string, number>;
  byVersion: Record<string, number>;
  bySource: Record<string, number>;
  byDay: GatedDownloadDayRow[];
}

function normalizeOsLabel(os: string): string {
  const clean = os.trim().toLowerCase().slice(0, 32);
  return clean || 'windows';
}

function normalizeVersionLabel(version: string): string {
  const clean = version.trim().slice(0, 32);
  return clean || 'unknown';
}

function mergeCounts(target: Record<string, number>, add: Record<string, number> | undefined): void {
  if (!add || typeof add !== 'object') return;
  for (const [k, v] of Object.entries(add)) {
    const n = Number(v ?? 0);
    if (Number.isFinite(n) && n > 0) target[k] = (target[k] ?? 0) + n;
  }
}

/**
 * Records a gated host archive download against the signed-in account, encrypting the account email
 * with ACCOUNT_PII_SECRET via sealAccountText (same at-rest protection and deletion lifecycle as accounts).
 */
export async function recordAccountDownload(
  store: Store,
  input: {
    account: Pick<AccountRecord, 'id' | 'emailSealed'>;
    day: string;
    at: string;
    os: string;
    version: string;
    rawFrom: string | null;
  },
  env: NodeJS.ProcessEnv = process.env,
): Promise<GatedDownloadEvent> {
  const plainEmail = input.account.emailSealed ? openAccountText(input.account.emailSealed, env) : '';
  const emailSealed = plainEmail ? sealAccountText(plainEmail, env) : null;
  const entry: GatedDownloadEvent = {
    id: randomUUID(),
    at: input.at,
    day: input.day,
    os: normalizeOsLabel(input.os),
    version: normalizeVersionLabel(input.version),
    from: cleanSource(input.rawFrom),
    emailSealed,
  };

  const key = `${ACCOUNT_DOWNLOADS_PREFIX}${input.account.id}`;
  await mutate<AccountDownloadsRecord | null, AccountDownloadsRecord>(store, key, async (current) => {
    const existing = Array.isArray(current?.downloads) ? current.downloads : [];
    const next: AccountDownloadsRecord = {
      accountId: input.account.id,
      downloads: [entry, ...existing].slice(0, MAX_ACCOUNT_DOWNLOAD_RECORDS),
      updatedAt: input.at,
    };
    return { next, result: next };
  });

  return entry;
}

/** Deletes all stored gated download records associated with an account (called when deleting the account). */
export async function deleteAccountDownloads(store: Store, accountId: string): Promise<void> {
  await store.delete(`${ACCOUNT_DOWNLOADS_PREFIX}${accountId}`);
  const { blobs } = await store.list({ prefix: `${ACCOUNT_DOWNLOADS_PREFIX}${accountId}/` });
  for (const blob of blobs) {
    await store.delete(blob.key);
  }
}

/** Reads an account's encrypted download log (returns empty list when none or deleted). */
export async function readAccountDownloads(store: Store, accountId: string): Promise<AccountDownloadsRecord | null> {
  return (await store.get(`${ACCOUNT_DOWNLOADS_PREFIX}${accountId}`, { type: 'json' })) as AccountDownloadsRecord | null;
}

/** Increments anonymous per-day aggregate counts for signed-in host downloads (no email or accountId stored). */
export async function recordGatedDownloadDayCount(
  store: Store,
  input: { day: string; os: string; version: string; rawFrom: string | null },
): Promise<GatedDownloadDayStats> {
  const osKey = normalizeOsLabel(input.os);
  const verKey = normalizeVersionLabel(input.version);
  const srcKey = cleanSource(input.rawFrom) ?? 'direct';
  const key = `${GATED_DOWNLOAD_STATS_PREFIX}${input.day}`;

  return mutate<GatedDownloadDayStats | null, GatedDownloadDayStats>(store, key, async (current) => {
    const byOs = { ...(current?.byOs ?? {}) };
    const byVersion = { ...(current?.byVersion ?? {}) };
    const bySource = { ...(current?.bySource ?? {}) };
    byOs[osKey] = Number(byOs[osKey] ?? 0) + 1;
    byVersion[verKey] = Number(byVersion[verKey] ?? 0) + 1;
    bySource[srcKey] = Number(bySource[srcKey] ?? 0) + 1;
    const next: GatedDownloadDayStats = {
      total: Number(current?.total ?? 0) + 1,
      byOs,
      byVersion,
      bySource,
    };
    return { next, result: next };
  });
}

/** Reads anonymous per-day gated download totals for the Console Statistics view. */
export async function readGatedDownloadStats(store: Store): Promise<GatedDownloadStatsSummary> {
  const { blobs } = await store.list({ prefix: GATED_DOWNLOAD_STATS_PREFIX });
  let total = 0;
  const byOs: Record<string, number> = {};
  const byVersion: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  const byDay: GatedDownloadDayRow[] = [];

  for (const blob of blobs) {
    const day = blob.key.slice(GATED_DOWNLOAD_STATS_PREFIX.length);
    const raw = (await store.get(blob.key, { type: 'json' })) as Partial<GatedDownloadDayStats> | null;
    if (!raw) continue;
    const dayOs: Record<string, number> = {};
    const dayVer: Record<string, number> = {};
    const daySrc: Record<string, number> = {};
    mergeCounts(dayOs, raw.byOs);
    mergeCounts(dayVer, raw.byVersion);
    mergeCounts(daySrc, raw.bySource);
    const dayTotal = Number(raw.total ?? 0);
    total += Number.isFinite(dayTotal) ? dayTotal : 0;
    mergeCounts(byOs, dayOs);
    mergeCounts(byVersion, dayVer);
    mergeCounts(bySource, daySrc);
    byDay.push({
      day,
      total: Number.isFinite(dayTotal) ? dayTotal : 0,
      byOs: dayOs,
      byVersion: dayVer,
      bySource: daySrc,
    });
  }

  byDay.sort((a, b) => b.day.localeCompare(a.day));
  return { total, byOs, byVersion, bySource, byDay };
}
