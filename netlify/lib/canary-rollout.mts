// HUB-110-13 + HUB-110-13-CONFORMANCE: Canary / Live-Test Hosts Rollout
// State machine: staged -> pilot -> promoted | withdrawn; staged -> withdrawn.
// Enforces strict 16-hex testMachineIds, CAS expectedRevision, withdrawnTags lock, and tamper-evident SHA-256 hash-chained audit log.
import { createHash } from 'node:crypto';
import type { Store } from './hub.mts';
import { compareTags, purgeLatest, TAG, updateLatest } from './latest-state.mts';
import { mutate } from './ledger.mts';
import { SHA256 } from './release-files.mts';
import type { LatestRelease } from './updates.mts';

export const CANARY_PILOT_KEY = 'config/pilot-release';
export const CANARY_AUDIT_KEY = 'audit/pilot-releases';
const MAX_CANARY_AUDIT = 100;
const MACHINE_ID_RE = /^[0-9a-f]{16}$/;
const KEY_ID_RE = /^[0-9a-f]{16}$/;
const GENESIS_HASH = '0'.repeat(64);

export type CanaryStatus = 'staged' | 'pilot' | 'promoted' | 'withdrawn';
export type CanaryAuditAction = 'staged' | 'testers-updated' | 'pilot-started' | 'promoted' | 'withdrawn';

export interface PilotReleaseRecord {
  schemaVersion: 1;
  status: CanaryStatus;
  revision: number;
  tag: string;
  manifestSha256: string;
  targetManifestSha256?: Record<string, string>;
  signatureVerified: boolean;
  signatureKeyId: string | null;
  r2Prefix: string;
  notes?: string | null;
  notesVi?: string | null;
  testMachineIds: string[];
  stagedAt: string;
  stagedBy: string;
  pilotStartedAt: string | null;
  pilotStartedBy: string | null;
  promotedAt: string | null;
  promotedBy: string | null;
  withdrawnAt: string | null;
  withdrawnBy: string | null;
  withdrawnTags?: string[];
  lastPurgeOk?: boolean | null;
}

export interface CanaryAuditEntry {
  timestamp: string;
  by: string;
  action: CanaryAuditAction;
  tag: string;
  revision: number;
  testMachineIds?: string[];
  reason?: string | null;
  prevHash: string;
  entryHash: string;
}

export function computeAuditEntryHash(entry: Omit<CanaryAuditEntry, 'entryHash'>): string {
  const canonical = JSON.stringify({
    timestamp: entry.timestamp,
    by: entry.by,
    action: entry.action,
    tag: entry.tag,
    revision: entry.revision,
    testMachineIds: entry.testMachineIds ?? null,
    reason: entry.reason ?? null,
    prevHash: entry.prevHash,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function verifyCanaryAuditChain(entriesNewestFirst: CanaryAuditEntry[]): boolean {
  if (entriesNewestFirst.length === 0) return true;
  // Entries are stored newest-first; validate oldest -> newest.
  const chronological = [...entriesNewestFirst].reverse();
  let expectedPrev = GENESIS_HASH;
  for (const entry of chronological) {
    if (entry.prevHash !== expectedPrev) return false;
    const { entryHash, ...rest } = entry;
    if (computeAuditEntryHash(rest) !== entryHash) return false;
    expectedPrev = entryHash;
  }
  return true;
}

export function validateTestMachineIds(raw: unknown): { ok: true; ids: string[] } | { ok: false; error: 'invalid_machine_id' } {
  if (!Array.isArray(raw)) return { ok: false, error: 'invalid_machine_id' };
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') return { ok: false, error: 'invalid_machine_id' };
    const clean = item.trim().toLowerCase();
    if (!MACHINE_ID_RE.test(clean)) return { ok: false, error: 'invalid_machine_id' };
    out.add(clean);
  }
  if (out.size > 100) return { ok: false, error: 'invalid_machine_id' };
  return { ok: true, ids: Array.from(out) };
}

export function normalizeTestMachineIds(raw: unknown): string[] {
  const checked = validateTestMachineIds(raw);
  return checked.ok ? checked.ids : [];
}

async function appendCanaryAudit(store: Store, entry: Omit<CanaryAuditEntry, 'prevHash' | 'entryHash'>): Promise<void> {
  await mutate<CanaryAuditEntry[], void>(store, CANARY_AUDIT_KEY, async (stored) => {
    const list = Array.isArray(stored) ? stored.filter((e) => typeof e?.action === 'string') : [];
    const prevHash = list[0]?.entryHash ?? GENESIS_HASH;
    const withPrev = { ...entry, prevHash };
    const full: CanaryAuditEntry = { ...withPrev, entryHash: computeAuditEntryHash(withPrev) };
    return { next: [full, ...list].slice(0, MAX_CANARY_AUDIT), result: undefined };
  });
}

export async function readPilotRelease(store: Store): Promise<PilotReleaseRecord | null> {
  const raw = (await store.get(CANARY_PILOT_KEY, { type: 'json' })) as Partial<PilotReleaseRecord> | null;
  if (!raw || typeof raw.tag !== 'string' || !TAG.test(raw.tag) || typeof raw.manifestSha256 !== 'string' || !SHA256.test(raw.manifestSha256)) {
    return null;
  }
  return {
    schemaVersion: 1,
    status: raw.status ?? (raw.promotedAt ? 'promoted' : raw.withdrawnAt ? 'withdrawn' : raw.pilotStartedAt ? 'pilot' : 'staged'),
    revision: typeof raw.revision === 'number' && raw.revision >= 1 ? raw.revision : 1,
    tag: raw.tag,
    manifestSha256: raw.manifestSha256,
    ...(raw.targetManifestSha256 ? { targetManifestSha256: raw.targetManifestSha256 } : {}),
    signatureVerified: raw.signatureVerified === true,
    signatureKeyId: typeof raw.signatureKeyId === 'string' && KEY_ID_RE.test(raw.signatureKeyId) ? raw.signatureKeyId : null,
    r2Prefix: typeof raw.r2Prefix === 'string' ? raw.r2Prefix : `releases/${raw.tag}/`,
    ...(raw.notes !== undefined ? { notes: raw.notes } : {}),
    ...(raw.notesVi !== undefined ? { notesVi: raw.notesVi } : {}),
    testMachineIds: normalizeTestMachineIds(raw.testMachineIds ?? []),
    stagedAt: raw.stagedAt ?? new Date(0).toISOString(),
    stagedBy: raw.stagedBy ?? 'unknown',
    pilotStartedAt: raw.pilotStartedAt ?? null,
    pilotStartedBy: raw.pilotStartedBy ?? null,
    promotedAt: raw.promotedAt ?? null,
    promotedBy: raw.promotedBy ?? null,
    withdrawnAt: raw.withdrawnAt ?? null,
    withdrawnBy: raw.withdrawnBy ?? null,
    ...(Array.isArray(raw.withdrawnTags) ? { withdrawnTags: raw.withdrawnTags } : {}),
    ...(raw.lastPurgeOk !== undefined ? { lastPurgeOk: raw.lastPurgeOk } : {}),
  };
}

export async function readCanaryAudit(store: Store): Promise<CanaryAuditEntry[]> {
  const raw = await store.get(CANARY_AUDIT_KEY, { type: 'json' });
  return Array.isArray(raw) ? (raw as CanaryAuditEntry[]) : [];
}

export type CanaryFailure = {
  ok: false;
  error: string;
  status: number;
  currentRevision?: number;
  currentStatus?: CanaryStatus | 'none';
};

export async function stagePilotRelease(
  store: Store,
  opts: {
    tag: string;
    manifestSha256: string;
    targetManifestSha256?: Record<string, string>;
    signatureVerified?: boolean;
    signatureKeyId?: string | null;
    notes?: string;
    notesVi?: string;
    testMachineIds?: unknown;
    expectedRevision?: number;
    by: string;
  },
  now = new Date(),
): Promise<{ ok: true; pilot: PilotReleaseRecord } | CanaryFailure> {
  if (!TAG.test(opts.tag) || !SHA256.test(opts.manifestSha256)) {
    return { ok: false, error: 'invalid-pilot-release', status: 400 };
  }
  let validatedIds: string[] = [];
  if (opts.testMachineIds !== undefined) {
    const check = validateTestMachineIds(opts.testMachineIds);
    if (!check.ok) return { ok: false, error: check.error, status: 400 };
    validatedIds = check.ids;
  }

  const nowIso = now.toISOString();
  const outcome = await mutate<PilotReleaseRecord, { ok: true; pilot: PilotReleaseRecord } | CanaryFailure>(
    store,
    CANARY_PILOT_KEY,
    async (existing) => {
      const curRev = existing?.revision ?? 0;
      const curStatus: CanaryStatus | 'none' = existing?.status ?? 'none';
      if (opts.expectedRevision !== undefined && opts.expectedRevision !== curRev) {
        return { keep: { ok: false, error: 'revision_conflict', status: 409, currentRevision: curRev, currentStatus: curStatus } };
      }
      if (existing?.withdrawnTags?.includes(opts.tag)) {
        return { keep: { ok: false, error: 'tag_withdrawn', status: 409, currentRevision: curRev, currentStatus: curStatus } };
      }
      const keyId = typeof opts.signatureKeyId === 'string' && KEY_ID_RE.test(opts.signatureKeyId)
        ? opts.signatureKeyId.toLowerCase()
        : null;
      const pilot: PilotReleaseRecord = {
        schemaVersion: 1,
        status: 'staged',
        revision: curRev + 1,
        tag: opts.tag,
        manifestSha256: opts.manifestSha256.toLowerCase(),
        ...(opts.targetManifestSha256 ? { targetManifestSha256: opts.targetManifestSha256 } : {}),
        signatureVerified: opts.signatureVerified === true && keyId !== null,
        signatureKeyId: keyId,
        r2Prefix: `releases/${opts.tag}/`,
        ...(typeof opts.notes === 'string' && opts.notes.trim() ? { notes: opts.notes.trim().slice(0, 500) } : {}),
        ...(typeof opts.notesVi === 'string' && opts.notesVi.trim() ? { notesVi: opts.notesVi.trim().slice(0, 500) } : {}),
        testMachineIds: opts.testMachineIds !== undefined ? validatedIds : (existing?.testMachineIds ?? []),
        stagedAt: nowIso,
        stagedBy: opts.by,
        pilotStartedAt: null,
        pilotStartedBy: null,
        promotedAt: null,
        promotedBy: null,
        withdrawnAt: null,
        withdrawnBy: null,
        ...(existing?.withdrawnTags ? { withdrawnTags: existing.withdrawnTags } : {}),
      };
      return { next: pilot, result: { ok: true, pilot } };
    },
  );

  if (outcome.ok) {
    await appendCanaryAudit(store, {
      timestamp: nowIso,
      by: opts.by,
      action: 'staged',
      tag: outcome.pilot.tag,
      revision: outcome.pilot.revision,
      testMachineIds: outcome.pilot.testMachineIds,
    });
  }
  return outcome;
}

export async function setPilotTestMachineIds(
  store: Store,
  machineIds: unknown,
  by: string,
  now = new Date(),
  expectedRevision?: number,
): Promise<{ ok: true; pilot: PilotReleaseRecord } | CanaryFailure> {
  const check = validateTestMachineIds(machineIds);
  if (!check.ok) return { ok: false, error: check.error, status: 400 };

  const outcome = await mutate<PilotReleaseRecord, { ok: true; pilot: PilotReleaseRecord } | CanaryFailure>(
    store,
    CANARY_PILOT_KEY,
    async (existing) => {
      if (!existing) {
        return { keep: { ok: false, error: 'no-pilot-staged', status: 409, currentRevision: 0, currentStatus: 'none' } };
      }
      if (expectedRevision !== undefined && expectedRevision !== existing.revision) {
        return { keep: { ok: false, error: 'revision_conflict', status: 409, currentRevision: existing.revision, currentStatus: existing.status } };
      }
      if (existing.status === 'promoted' || existing.status === 'withdrawn') {
        return { keep: { ok: false, error: `already_${existing.status}`, status: 409, currentRevision: existing.revision, currentStatus: existing.status } };
      }
      const updated: PilotReleaseRecord = {
        ...existing,
        revision: existing.revision + 1,
        testMachineIds: check.ids,
      };
      return { next: updated, result: { ok: true, pilot: updated } };
    },
  );

  if (outcome.ok) {
    await appendCanaryAudit(store, {
      timestamp: now.toISOString(),
      by,
      action: 'testers-updated',
      tag: outcome.pilot.tag,
      revision: outcome.pilot.revision,
      testMachineIds: check.ids,
    });
  }
  return outcome;
}

export async function startPilotRelease(
  store: Store,
  tag: string,
  by: string,
  now = new Date(),
  expectedRevision?: number,
): Promise<{ ok: true; pilot: PilotReleaseRecord } | CanaryFailure> {
  const nowIso = now.toISOString();
  const outcome = await mutate<PilotReleaseRecord, { ok: true; pilot: PilotReleaseRecord } | CanaryFailure>(
    store,
    CANARY_PILOT_KEY,
    async (existing) => {
      if (!existing || existing.tag !== tag) {
        return { keep: { ok: false, error: 'pilot-not-staged', status: 409, currentRevision: existing?.revision ?? 0, currentStatus: existing?.status ?? 'none' } };
      }
      if (expectedRevision !== undefined && expectedRevision !== existing.revision) {
        return { keep: { ok: false, error: 'revision_conflict', status: 409, currentRevision: existing.revision, currentStatus: existing.status } };
      }
      if (existing.status !== 'staged') {
        return { keep: { ok: false, error: 'invalid-transition', status: 409, currentRevision: existing.revision, currentStatus: existing.status } };
      }
      if (!existing.signatureVerified || !existing.signatureKeyId) {
        return { keep: { ok: false, error: 'verification_failed', status: 409, currentRevision: existing.revision, currentStatus: existing.status } };
      }
      if (existing.testMachineIds.length === 0) {
        return { keep: { ok: false, error: 'no_testers_configured', status: 400, currentRevision: existing.revision, currentStatus: existing.status } };
      }
      const next: PilotReleaseRecord = {
        ...existing,
        status: 'pilot',
        revision: existing.revision + 1,
        pilotStartedAt: nowIso,
        pilotStartedBy: by,
      };
      return { next, result: { ok: true, pilot: next } };
    },
  );

  if (outcome.ok) {
    await appendCanaryAudit(store, {
      timestamp: nowIso,
      by,
      action: 'pilot-started',
      tag: outcome.pilot.tag,
      revision: outcome.pilot.revision,
      testMachineIds: outcome.pilot.testMachineIds,
    });
  }
  return outcome;
}

export async function withdrawPilotRelease(
  store: Store,
  by: string,
  now = new Date(),
  expectedRevision?: number,
  reason?: string,
): Promise<{ ok: true; tag: string; pilot: PilotReleaseRecord } | CanaryFailure> {
  const nowIso = now.toISOString();
  const outcome = await mutate<PilotReleaseRecord, { ok: true; tag: string; pilot: PilotReleaseRecord } | CanaryFailure>(
    store,
    CANARY_PILOT_KEY,
    async (existing) => {
      if (!existing) {
        return { keep: { ok: false, error: 'not-staged', status: 409, currentRevision: 0, currentStatus: 'none' } };
      }
      if (expectedRevision !== undefined && expectedRevision !== existing.revision) {
        return { keep: { ok: false, error: 'revision_conflict', status: 409, currentRevision: existing.revision, currentStatus: existing.status } };
      }
      if (existing.status === 'promoted') {
        return { keep: { ok: false, error: 'already_promoted', status: 409, currentRevision: existing.revision, currentStatus: existing.status } };
      }
      if (existing.status === 'withdrawn') {
        return { keep: { ok: false, error: 'already_withdrawn', status: 409, currentRevision: existing.revision, currentStatus: existing.status } };
      }
      const withdrawnTags = Array.from(new Set([existing.tag, ...(existing.withdrawnTags ?? [])])).slice(0, 50);
      const next: PilotReleaseRecord = {
        ...existing,
        status: 'withdrawn',
        revision: existing.revision + 1,
        withdrawnAt: nowIso,
        withdrawnBy: by,
        withdrawnTags,
      };
      return { next, result: { ok: true, tag: existing.tag, pilot: next } };
    },
  );

  if (outcome.ok) {
    await appendCanaryAudit(store, {
      timestamp: nowIso,
      by,
      action: 'withdrawn',
      tag: outcome.tag,
      revision: outcome.pilot.revision,
      ...(typeof reason === 'string' && reason.trim() ? { reason: reason.trim().slice(0, 240) } : {}),
    });
  }
  return outcome;
}

export async function pilotReleaseForMachine(
  store: Store,
  machineId: string,
  latest: LatestRelease | null,
): Promise<PilotReleaseRecord | null> {
  const pilot = await readPilotRelease(store);
  if (!pilot || pilot.status !== 'pilot' || pilot.withdrawnAt || pilot.promotedAt) return null;
  if (latest?.tag && compareTags(pilot.tag, latest.tag) <= 0) return null;
  if (!pilot.testMachineIds.includes(machineId.toLowerCase())) return null;
  return pilot;
}

export async function promotePilotToLatest(
  store: Store,
  tag: string,
  by: string,
  now = new Date(),
  expectedRevision?: number,
): Promise<{ ok: true; latest: LatestRelease; pilot: PilotReleaseRecord } | CanaryFailure> {
  const pilot = await readPilotRelease(store);
  if (!pilot || pilot.tag !== tag || pilot.status !== 'pilot' || pilot.withdrawnAt) {
    return {
      ok: false,
      error: pilot?.status === 'promoted' ? 'already_promoted' : 'pilot-not-staged',
      status: 409,
      currentRevision: pilot?.revision ?? 0,
      currentStatus: pilot?.status ?? 'none',
    };
  }
  if (expectedRevision !== undefined && expectedRevision !== pilot.revision) {
    return { ok: false, error: 'revision_conflict', status: 409, currentRevision: pilot.revision, currentStatus: pilot.status };
  }
  if (!pilot.signatureVerified || !pilot.signatureKeyId) {
    return { ok: false, error: 'verification_failed', status: 409, currentRevision: pilot.revision, currentStatus: pilot.status };
  }

  const nowIso = now.toISOString();
  type PromoteResult = { ok: true; latest: LatestRelease } | CanaryFailure;
  const outcome = await updateLatest<PromoteResult>(store, (current) => {
    if (current?.tag && compareTags(pilot.tag, current.tag) < 0) {
      return { result: { ok: false, error: 'older-than-latest', status: 409 } };
    }
    const next: LatestRelease = {
      ...(current ?? { tag: pilot.tag, published: nowIso, notes: '', url: '' }),
      tag: pilot.tag,
      published: nowIso,
      notes: pilot.notes ?? current?.notes ?? '',
      manifestSha256: pilot.manifestSha256,
      ...(pilot.targetManifestSha256 ? { targetManifestSha256: pilot.targetManifestSha256 } : {}),
    };
    return { next, result: { ok: true, latest: next } };
  });

  if (outcome.busy) return { ok: false, error: 'busy', status: 503 };
  if (!outcome.result.ok) return outcome.result;

  const purgeOk = await purgeLatest();
  const promotedPilot = await mutate<PilotReleaseRecord, PilotReleaseRecord>(store, CANARY_PILOT_KEY, async (cur) => {
    const base = cur ?? pilot;
    const next: PilotReleaseRecord = {
      ...base,
      status: 'promoted',
      revision: base.revision + 1,
      promotedAt: nowIso,
      promotedBy: by,
      lastPurgeOk: purgeOk,
    };
    return { next, result: next };
  });

  await appendCanaryAudit(store, {
    timestamp: nowIso,
    by,
    action: 'promoted',
    tag: pilot.tag,
    revision: promotedPilot.revision,
    testMachineIds: pilot.testMachineIds,
  });
  return { ok: true, latest: outcome.result.latest, pilot: promotedPilot };
}
