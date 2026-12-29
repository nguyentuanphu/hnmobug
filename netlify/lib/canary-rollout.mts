// HUB-110-13: Canary / Live-Test Hosts Rollout (pilot staging, testMachineIds allowlist, CAS Promote/Publish + audit log).
import type { Store } from './hub.mts';
import { compareTags, purgeLatest, TAG, updateLatest } from './latest-state.mts';
import { mutate } from './ledger.mts';
import { SHA256 } from './release-files.mts';
import type { LatestRelease } from './updates.mts';

export const CANARY_PILOT_KEY = 'config/pilot-release';
export const CANARY_AUDIT_KEY = 'audit/pilot-releases';
const MAX_CANARY_AUDIT = 100;
const MACHINE_ID_RE = /^[0-9a-f]{8,32}$/;

export interface PilotReleaseRecord {
  tag: string;
  manifestSha256: string;
  targetManifestSha256?: Record<string, string>;
  notes?: string;
  testMachineIds: string[];
  stagedAt: string;
  stagedBy: string;
  withdrawnAt?: string | null;
  promotedAt?: string | null;
}

export interface CanaryAuditEntry {
  timestamp: string;
  by: string;
  action: 'staged' | 'allowlist-updated' | 'promoted' | 'withdrawn';
  tag?: string;
  testMachineIds?: string[];
}

export function normalizeTestMachineIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (MACHINE_ID_RE.test(clean)) out.add(clean);
  }
  return Array.from(out).slice(0, 100);
}

async function appendCanaryAudit(store: Store, entry: CanaryAuditEntry): Promise<void> {
  await mutate<CanaryAuditEntry[], void>(store, CANARY_AUDIT_KEY, async (stored) => {
    const list = Array.isArray(stored) ? stored.filter((e) => typeof e?.action === 'string') : [];
    return { next: [entry, ...list].slice(0, MAX_CANARY_AUDIT), result: undefined };
  });
}

export async function readPilotRelease(store: Store): Promise<PilotReleaseRecord | null> {
  const raw = (await store.get(CANARY_PILOT_KEY, { type: 'json' })) as PilotReleaseRecord | null;
  if (!raw || typeof raw.tag !== 'string' || !TAG.test(raw.tag) || typeof raw.manifestSha256 !== 'string' || !SHA256.test(raw.manifestSha256)) {
    return null;
  }
  return {
    ...raw,
    testMachineIds: normalizeTestMachineIds(raw.testMachineIds),
  };
}

export async function readCanaryAudit(store: Store): Promise<CanaryAuditEntry[]> {
  const raw = await store.get(CANARY_AUDIT_KEY, { type: 'json' });
  return Array.isArray(raw) ? (raw as CanaryAuditEntry[]) : [];
}

export async function stagePilotRelease(
  store: Store,
  opts: {
    tag: string;
    manifestSha256: string;
    targetManifestSha256?: Record<string, string>;
    notes?: string;
    testMachineIds?: unknown;
    by: string;
  },
  now = new Date(),
): Promise<{ ok: true; pilot: PilotReleaseRecord } | { ok: false; error: string }> {
  if (!TAG.test(opts.tag) || !SHA256.test(opts.manifestSha256)) {
    return { ok: false, error: 'invalid-pilot-release' };
  }
  const existing = await readPilotRelease(store);
  const testMachineIds = opts.testMachineIds !== undefined
    ? normalizeTestMachineIds(opts.testMachineIds)
    : (existing?.testMachineIds ?? []);
  const nowIso = now.toISOString();
  const pilot: PilotReleaseRecord = {
    tag: opts.tag,
    manifestSha256: opts.manifestSha256.toLowerCase(),
    ...(opts.targetManifestSha256 ? { targetManifestSha256: opts.targetManifestSha256 } : {}),
    ...(typeof opts.notes === 'string' && opts.notes.trim() ? { notes: opts.notes.trim().slice(0, 500) } : {}),
    testMachineIds,
    stagedAt: nowIso,
    stagedBy: opts.by,
    withdrawnAt: null,
    promotedAt: null,
  };
  await store.setJSON(CANARY_PILOT_KEY, pilot);
  await appendCanaryAudit(store, {
    timestamp: nowIso,
    by: opts.by,
    action: 'staged',
    tag: pilot.tag,
    testMachineIds,
  });
  return { ok: true, pilot };
}

export async function setPilotTestMachineIds(
  store: Store,
  machineIds: unknown,
  by: string,
  now = new Date(),
): Promise<{ ok: true; pilot: PilotReleaseRecord } | { ok: false; error: string }> {
  const existing = await readPilotRelease(store);
  if (!existing) return { ok: false, error: 'no-pilot-staged' };
  const cleanIds = normalizeTestMachineIds(machineIds);
  const updated: PilotReleaseRecord = {
    ...existing,
    testMachineIds: cleanIds,
  };
  await store.setJSON(CANARY_PILOT_KEY, updated);
  await appendCanaryAudit(store, {
    timestamp: now.toISOString(),
    by,
    action: 'allowlist-updated',
    tag: updated.tag,
    testMachineIds: cleanIds,
  });
  return { ok: true, pilot: updated };
}

export async function withdrawPilotRelease(
  store: Store,
  by: string,
  now = new Date(),
): Promise<{ ok: boolean; tag?: string }> {
  const existing = await readPilotRelease(store);
  if (!existing || existing.withdrawnAt) return { ok: false };
  const nowIso = now.toISOString();
  await store.setJSON(CANARY_PILOT_KEY, {
    ...existing,
    withdrawnAt: nowIso,
  } satisfies PilotReleaseRecord);
  await appendCanaryAudit(store, {
    timestamp: nowIso,
    by,
    action: 'withdrawn',
    tag: existing.tag,
  });
  return { ok: true, tag: existing.tag };
}

export async function pilotReleaseForMachine(
  store: Store,
  machineId: string,
  latest: LatestRelease | null,
): Promise<PilotReleaseRecord | null> {
  const pilot = await readPilotRelease(store);
  if (!pilot || pilot.withdrawnAt || pilot.promotedAt) return null;
  if (latest?.tag && compareTags(pilot.tag, latest.tag) <= 0) return null;
  if (!pilot.testMachineIds.includes(machineId.toLowerCase())) return null;
  return pilot;
}

export async function promotePilotToLatest(
  store: Store,
  tag: string,
  by: string,
  now = new Date(),
): Promise<{ ok: true; latest: LatestRelease } | { ok: false; error: string; status: number }> {
  const pilot = await readPilotRelease(store);
  if (!pilot || pilot.withdrawnAt || pilot.tag !== tag) {
    return { ok: false, error: 'pilot-not-staged', status: 409 };
  }

  const nowIso = now.toISOString();
  type PromoteResult = { ok: true; latest: LatestRelease } | { ok: false; error: string; status: number };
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

  await store.setJSON(CANARY_PILOT_KEY, {
    ...pilot,
    promotedAt: nowIso,
  } satisfies PilotReleaseRecord);
  await purgeLatest();
  await appendCanaryAudit(store, {
    timestamp: nowIso,
    by,
    action: 'promoted',
    tag: pilot.tag,
    testMachineIds: pilot.testMachineIds,
  });
  return { ok: true, latest: outcome.result.latest };
}
