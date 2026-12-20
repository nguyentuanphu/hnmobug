// L2 Licence Concurrency tracking: tracks optional `bootId` sightings per licence across `/api/weekly`
// and `/api/update-check`, surfaces `concurrencyFlags` in the owner Console, and supports per-machine
// exclusion ("withdraw extras to free 10") so extra machines fall back to free 10 while keeping the primary active.
import { toIpHash, listJson, type CloneRecord, type LicenceRecord, type SeenRecord, type Store } from './hub.mts';
import { mutate } from './ledger.mts';
import { cleanMachine } from './report.mts';

export const CONCURRENCY_PREFIX = 'concurrency/';
export const CONCURRENCY_WINDOW_MS = 7 * 24 * 3600_000;
export const ALTERNATING_BOOT_WINDOW_MS = 48 * 3600_000;
const RETENTION_MS = 30 * 24 * 3600_000;
const MAX_BOOT_SIGHTINGS = 32;
const MAX_BOOT_PINGS = 16;

export interface ConcurrencySighting {
  bootId: string;
  machine: string;
  legacyMachine: string | null;
  ipHash?: string;
  firstSeen: string;
  lastSeen: string;
  pings?: string[];
}

export interface LicenceConcurrencyRecord {
  licenceId: string;
  primaryMachine: string | null;
  excludedMachines: string[];
  excludedAt?: Record<string, string>;
  boots: ConcurrencySighting[];
  updatedAt: string;
}

export interface ConcurrencyFlag {
  licenceId: string;
  licensee: string | null;
  boundMachine: string | null;
  primaryMachine: string | null;
  excludedMachines: string[];
  activeBootIds: string[];
  activeMachines: string[];
  reason: 'multi-machine-boots' | 'alternating-boots';
  lastSeen: string;
  boots: { bootId: string; machine: string; lastSeen: string }[];
}

/** Validates an optional per-process `bootId` token sent by an HNMO server. */
export function cleanBootId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  return /^[A-Za-z0-9._-]{4,64}$/.test(cleaned) ? cleaned : '';
}

const cleanLicenceId = (value: unknown): string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(value.trim()) ? value.trim() : '';

/** Records an optional `bootId` sighting for a paid/trial licence without storing raw IPs. */
export async function noteLicenceBoot(
  store: Store,
  input: {
    licenceId: string;
    machine: string;
    legacyMachine?: string | null;
    bootId?: unknown;
    ip?: string | null;
    now?: Date;
  },
): Promise<LicenceConcurrencyRecord | null> {
  const licenceId = cleanLicenceId(input.licenceId);
  if (!licenceId || licenceId === 'free') return null;
  const bootId = cleanBootId(input.bootId);
  const machine = cleanMachine(input.machine);
  if (!bootId || !machine) return null;

  const legacyRaw = cleanMachine(input.legacyMachine);
  const legacy = legacyRaw && legacyRaw !== machine ? legacyRaw : null;
  const now = input.now ?? new Date();
  const at = now.toISOString();
  const cutoff = now.getTime() - RETENTION_MS;
  const hashedIp = toIpHash(input.ip);

  return mutate<LicenceConcurrencyRecord | null, LicenceConcurrencyRecord | null>(
    store,
    `${CONCURRENCY_PREFIX}${licenceId}`,
    async (cur) => {
      const existing: LicenceConcurrencyRecord = cur ?? {
        licenceId,
        primaryMachine: machine,
        excludedMachines: [],
        boots: [],
        updatedAt: at,
      };
      const excluded = new Set((existing.excludedMachines ?? []).map((x) => x.toLowerCase()));
      if (excluded.has(machine) || (legacy !== null && excluded.has(legacy))) {
        return { keep: existing };
      }
      const isExcludedSighting = (s: ConcurrencySighting): boolean =>
        excluded.has(s.machine.toLowerCase()) || Boolean(s.legacyMachine && excluded.has(s.legacyMachine.toLowerCase()));
      const retained = (existing.boots ?? []).filter((b) => {
        const ts = Date.parse(b.lastSeen);
        return Number.isFinite(ts) && ts >= cutoff;
      });
      const idx = retained.findIndex(
        (b) => b.bootId === bootId && (b.machine === machine || (legacy !== null && b.machine === legacy)),
      );
      let nextBoots: ConcurrencySighting[];
      if (idx >= 0) {
        const prev = retained[idx];
        const pings = Array.isArray(prev.pings) && prev.pings.length
          ? prev.pings
          : (prev.firstSeen === prev.lastSeen ? [prev.firstSeen] : [prev.firstSeen, prev.lastSeen]);
        const updatedSighting: ConcurrencySighting = {
          bootId,
          machine,
          legacyMachine: legacy ?? prev.legacyMachine,
          ...(hashedIp ? { ipHash: hashedIp } : prev.ipHash ? { ipHash: prev.ipHash } : {}),
          firstSeen: prev.firstSeen,
          lastSeen: at,
          pings: [...pings, at].slice(-MAX_BOOT_PINGS),
        };
        nextBoots = retained.map((b, i) => (i === idx ? updatedSighting : b));
      } else {
        const createdSighting: ConcurrencySighting = {
          bootId,
          machine,
          legacyMachine: legacy,
          ...(hashedIp ? { ipHash: hashedIp } : {}),
          firstSeen: at,
          lastSeen: at,
          pings: [at],
        };
        nextBoots = [...retained, createdSighting];
      }

      nextBoots = nextBoots
        .sort((a, b) =>
          Number(isExcludedSighting(a)) - Number(isExcludedSighting(b))
          || b.lastSeen.localeCompare(a.lastSeen)
          || a.bootId.localeCompare(b.bootId),
        )
        .slice(0, MAX_BOOT_SIGHTINGS);

      const primaryMachine = existing.primaryMachine && !excluded.has(existing.primaryMachine.toLowerCase())
        ? existing.primaryMachine
        : (!excluded.has(machine) ? machine : null);

      const next: LicenceConcurrencyRecord = {
        licenceId,
        primaryMachine,
        excludedMachines: [...excluded],
        ...(existing.excludedAt ? { excludedAt: existing.excludedAt } : {}),
        boots: nextBoots,
        updatedAt: at,
      };
      return { next, result: next };
    },
  );
}

/** Returns true when `machine` (or its `legacyMachine`) belongs to the lowercased `excluded` set. */
export function isMachineInExcludedSet(
  excluded: ReadonlySet<string>,
  machine: string,
  legacyMachine?: string | null,
): boolean {
  if (excluded.size === 0) return false;
  const m = cleanMachine(machine);
  if (!m) return false;
  if (excluded.has(m)) return true;
  const leg = cleanMachine(legacyMachine);
  return Boolean(leg && leg !== m && excluded.has(leg));
}

/** Loads the lowercased set of excluded machine IDs for `licenceId`. */
export async function getExcludedMachines(store: Store, licenceId: string): Promise<Set<string>> {
  const id = cleanLicenceId(licenceId);
  if (!id || id === 'free') return new Set();
  const rec = (await store.get(`${CONCURRENCY_PREFIX}${id}`, { type: 'json' })) as LicenceConcurrencyRecord | null;
  if (!rec || !Array.isArray(rec.excludedMachines) || rec.excludedMachines.length === 0) return new Set();
  return new Set(rec.excludedMachines.map((x) => x.toLowerCase()));
}

/** Returns true when `machine` (or its `legacyMachine`) was explicitly excluded from `licenceId` via withdraw-extras. */
export async function isMachineExcludedFromLicence(
  store: Store,
  licenceId: string,
  machine: string,
  legacyMachine?: string | null,
): Promise<boolean> {
  const excluded = await getExcludedMachines(store, licenceId);
  return isMachineInExcludedSet(excluded, machine, legacyMachine);
}

function coalesceMachineClasses(boots: ConcurrencySighting[]): Map<string, string> {
  const canonical = new Map<string, string>();
  const link = (a: string, b: string) => {
    const ca = canonical.get(a) ?? a;
    const cb = canonical.get(b) ?? b;
    if (ca === cb) return;
    for (const [k, v] of canonical) if (v === cb) canonical.set(k, ca);
    canonical.set(b, ca);
    canonical.set(a, ca);
  };
  for (const b of boots) {
    if (!canonical.has(b.machine)) canonical.set(b.machine, b.machine);
    if (b.legacyMachine) link(b.machine, b.legacyMachine);
  }
  return canonical;
}

export function evaluateConcurrencyFlag(
  record: LicenceConcurrencyRecord,
  licence?: Pick<LicenceRecord, 'id' | 'licensee' | 'machine' | 'revoked'> | null,
  now = new Date(),
): ConcurrencyFlag | null {
  const excluded = new Set((record.excludedMachines ?? []).map((x) => x.toLowerCase()));
  const sinceMs = now.getTime() - CONCURRENCY_WINDOW_MS;
  const activeBoots = (record.boots ?? []).filter((b) => {
    if (excluded.has(b.machine.toLowerCase())) return false;
    if (b.legacyMachine && excluded.has(b.legacyMachine.toLowerCase())) return false;
    const ts = Date.parse(b.lastSeen);
    return Number.isFinite(ts) && ts >= sinceMs;
  });
  if (activeBoots.length < 2) return null;

  const classes = coalesceMachineClasses(activeBoots);
  const distinctMachines = [...new Set(activeBoots.map((b) => classes.get(b.machine) ?? b.machine))];
  const distinctBootIds = [...new Set(activeBoots.map((b) => b.bootId))];

  let reason: ConcurrencyFlag['reason'] | null = null;
  if (distinctMachines.length >= 2) {
    reason = 'multi-machine-boots';
  } else if (distinctBootIds.length >= 2) {
    // Check if two different bootIds on the same machine actually alternated (b1 -> b2 -> b1) within 48h,
    // so sequential server restarts never false-flag.
    const altSince = now.getTime() - ALTERNATING_BOOT_WINDOW_MS;
    const events: { ts: number; bootId: string }[] = [];
    for (const b of activeBoots) {
      const pings = Array.isArray(b.pings) && b.pings.length ? b.pings : [b.firstSeen, b.lastSeen];
      for (const p of pings) {
        const ts = Date.parse(p);
        if (Number.isFinite(ts) && ts >= altSince) events.push({ ts, bootId: b.bootId });
      }
    }
    events.sort((a, b) => a.ts - b.ts);
    const seen = new Set<string>();
    let prev = '';
    for (const ev of events) {
      if (prev && ev.bootId !== prev && seen.has(ev.bootId)) {
        reason = 'alternating-boots';
        break;
      }
      seen.add(ev.bootId);
      prev = ev.bootId;
    }
  }

  if (!reason) return null;

  const lastSeen = activeBoots.map((b) => b.lastSeen).sort().at(-1)!;
  const sortedBoots = [...activeBoots]
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
    .map((b) => ({ bootId: b.bootId, machine: b.machine, lastSeen: b.lastSeen }));
  const primaryMachine = record.primaryMachine && !excluded.has(record.primaryMachine)
    ? record.primaryMachine
    : (licence?.machine && !excluded.has(licence.machine.toLowerCase()) ? licence.machine.toLowerCase() : null)
      ?? [...activeBoots].sort((a, b) => a.firstSeen.localeCompare(b.firstSeen))[0]?.machine
      ?? null;

  return {
    licenceId: record.licenceId,
    licensee: licence?.licensee ?? null,
    boundMachine: licence?.machine ?? null,
    primaryMachine,
    excludedMachines: [...excluded].sort(),
    activeBootIds: distinctBootIds,
    activeMachines: [...new Set(activeBoots.map((b) => b.machine))],
    reason,
    lastSeen,
    boots: sortedBoots,
  };
}

/** Lists all currently flagged licences with concurrent active `bootId`s. */
export async function listConcurrencyFlags(
  store: Store,
  preloadedLicences?: Pick<LicenceRecord, 'id' | 'licensee' | 'machine' | 'revoked'>[],
  now = new Date(),
): Promise<ConcurrencyFlag[]> {
  const [records, licences] = await Promise.all([
    listJson<LicenceConcurrencyRecord>(store, CONCURRENCY_PREFIX),
    preloadedLicences ? Promise.resolve(preloadedLicences) : listJson<LicenceRecord>(store, 'licences/'),
  ]);
  const licById = new Map(licences.map((l) => [l.id, l]));
  const flags: ConcurrencyFlag[] = [];
  for (const rec of records) {
    const flag = evaluateConcurrencyFlag(rec, licById.get(rec.licenceId) ?? null, now);
    if (flag) flags.push(flag);
  }
  return flags.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
}

export type WithdrawExtrasOutcome =
  | {
      ok: true;
      licenceId: string;
      primaryMachine: string | null;
      excludedMachines: string[];
      revokedExtraLicences: string[];
      restoredPrimary: boolean;
    }
  | { ok: false; status: 400 | 404; error: string };

function isSameLicenceScope(primary: LicenceRecord, extra: LicenceRecord): boolean {
  const pAcc = (primary.accountId ?? '').trim();
  const eAcc = (extra.accountId ?? '').trim();
  if (pAcc || eAcc) {
    return Boolean(pAcc && eAcc && pAcc === eAcc);
  }
  const pLic = (primary.licensee ?? '').trim().toLowerCase();
  const eLic = (extra.licensee ?? '').trim().toLowerCase();
  return Boolean(pLic && eLic && pLic === eLic);
}

/**
 * Owner Console action ("withdraw extras to free 10"):
 * - Keeps the primary machine's licence active (pruning excluded machines from `seen/<licenceId>` and restoring
 *   auto-withdrawal if `revokedReason` was `seen on ...`).
 * - Records per-machine exclusions on `concurrency/<licenceId>` so `weekly` (`revoked: true`) and `update-check`
 *   (`403 withdrawn`) drop extra machines back to free 10.
 * - Optionally revokes specified extra `licences/<id>` records when separate extra licences belong to the same
 *   account/licensee scope (or when `allowMismatchedExtraLicences === true`).
 */
export async function withdrawExtraMachines(
  store: Store,
  input: {
    licenceId: unknown;
    primaryMachine?: unknown;
    extraMachines?: unknown;
    extraLicenceIds?: unknown;
    allowMismatchedExtraLicences?: unknown;
    now?: Date;
  },
): Promise<WithdrawExtrasOutcome> {
  const licenceId = cleanLicenceId(input.licenceId);
  if (!licenceId) return { ok: false, status: 400, error: 'licenceId' };

  const licence = (await store.get(`licences/${licenceId}`, { type: 'json' })) as LicenceRecord | null;
  if (!licence) return { ok: false, status: 404, error: 'unknown-licence' };

  // Validate extraLicenceIds belong to the same account/licensee scope before making any mutations,
  // unless the owner explicitly passes allowMismatchedExtraLicences: true.
  const allowMismatchedExtras = input.allowMismatchedExtraLicences === true;
  const requestedExtraIds: string[] = [];
  if (Array.isArray(input.extraLicenceIds)) {
    const seenExtraIds = new Set<string>();
    for (const rawId of input.extraLicenceIds) {
      const extraId = cleanLicenceId(rawId);
      if (!extraId || extraId === licenceId || seenExtraIds.has(extraId)) continue;
      seenExtraIds.add(extraId);
      requestedExtraIds.push(extraId);
    }
    if (!allowMismatchedExtras) {
      for (const extraId of requestedExtraIds) {
        const extraRec = (await store.get(`licences/${extraId}`, { type: 'json' })) as LicenceRecord | null;
        if (extraRec && !extraRec.revoked && !isSameLicenceScope(licence, extraRec)) {
          return { ok: false, status: 400, error: 'extra-licence-scope-mismatch' };
        }
      }
    }
  }

  const now = input.now ?? new Date();
  const at = now.toISOString();

  const [concurrencyCur, seenRec, cloneRec] = await Promise.all([
    store.get(`${CONCURRENCY_PREFIX}${licenceId}`, { type: 'json' }) as Promise<LicenceConcurrencyRecord | null>,
    store.get(`seen/${licenceId}`, { type: 'json' }) as Promise<SeenRecord | null>,
    store.get(`clones/${licenceId}`, { type: 'json' }) as Promise<CloneRecord | null>,
  ]);

  const requestedPrimary = cleanMachine(input.primaryMachine);
  const boundPrimary = cleanMachine(licence.machine);
  const existingExcluded = new Set((concurrencyCur?.excludedMachines ?? []).map((x) => x.toLowerCase()));

  const observedOrdered: string[] = [];
  const pushObserved = (m: string | null | undefined) => {
    const cm = cleanMachine(m);
    if (cm && !observedOrdered.includes(cm)) observedOrdered.push(cm);
  };
  for (const b of [...(concurrencyCur?.boots ?? [])].sort((a, b) => a.firstSeen.localeCompare(b.firstSeen))) {
    pushObserved(b.machine);
  }
  for (const c of [...(seenRec?.computers ?? [])].sort((a, b) => a.first.localeCompare(b.first))) {
    pushObserved(c.machine);
  }
  if (cloneRec) {
    pushObserved(cloneRec.firstRun?.machine);
    for (const s of cloneRec.sightings ?? []) pushObserved(s.machine);
  }

  const primaryMachine =
    requestedPrimary
    ?? boundPrimary
    ?? (concurrencyCur?.primaryMachine && !existingExcluded.has(concurrencyCur.primaryMachine.toLowerCase()) ? concurrencyCur.primaryMachine.toLowerCase() : null)
    ?? observedOrdered.find((m) => !existingExcluded.has(m))
    ?? observedOrdered[0]
    ?? null;

  const primaryIds = new Set<string>();
  if (primaryMachine) {
    primaryIds.add(primaryMachine);
    for (const b of concurrencyCur?.boots ?? []) {
      if (b.machine.toLowerCase() === primaryMachine && b.legacyMachine) primaryIds.add(b.legacyMachine.toLowerCase());
    }
    for (const c of seenRec?.computers ?? []) {
      if (c.machine.toLowerCase() === primaryMachine && c.legacy) primaryIds.add(c.legacy.toLowerCase());
    }
  }

  const toExclude = new Set<string>(existingExcluded);
  for (const p of primaryIds) toExclude.delete(p);

  if (Array.isArray(input.extraMachines) && input.extraMachines.length > 0) {
    for (const raw of input.extraMachines) {
      const m = cleanMachine(raw);
      if (m && !primaryIds.has(m)) toExclude.add(m);
    }
  } else {
    for (const m of observedOrdered) {
      if (!primaryIds.has(m)) toExclude.add(m);
    }
  }

  const updatedConcurrency = await mutate<LicenceConcurrencyRecord | null, LicenceConcurrencyRecord>(
    store,
    `${CONCURRENCY_PREFIX}${licenceId}`,
    async (cur) => {
      const excludedAt: Record<string, string> = { ...(cur?.excludedAt ?? {}) };
      for (const m of toExclude) {
        if (!excludedAt[m]) excludedAt[m] = at;
      }
      for (const p of primaryIds) delete excludedAt[p];
      const next: LicenceConcurrencyRecord = {
        licenceId,
        primaryMachine,
        excludedMachines: [...toExclude].sort(),
        excludedAt,
        boots: cur?.boots ?? [],
        updatedAt: at,
      };
      return { next, result: next };
    },
  );

  // Prune excluded machines from `seen/<licenceId>` so restoring the primary licence does not
  // immediately re-withdraw it on the next `POST /api/weekly`, while keeping non-excluded entries
  // intact so any genuinely new extra machine is still detected.
  if (toExclude.size > 0) {
    await mutate<SeenRecord | null, void>(store, `seen/${licenceId}`, async (cur) => {
      if (!cur || !Array.isArray(cur.computers) || cur.computers.length === 0) return { keep: undefined };
      const nextComputers = cur.computers.filter((c) => {
        const m = c.machine.toLowerCase();
        if (primaryIds.has(m)) return true;
        if (toExclude.has(m)) return false;
        if (c.legacy && toExclude.has(c.legacy.toLowerCase())) return false;
        return true;
      });
      if (nextComputers.length === cur.computers.length) return { keep: undefined };
      return { next: { ...cur, computers: nextComputers }, result: undefined };
    });
  }

  // If the licence had been auto-withdrawn for shared computers, restore it for the primary machine
  // now that extras are explicitly excluded and pruned from `seen/<licenceId>`.
  let restoredPrimary = false;
  if (licence.revoked && licence.revokedReason && licence.revokedReason.startsWith('seen on ')) {
    await mutate<LicenceRecord | null, void>(store, `licences/${licenceId}`, async (cur) => {
      if (!cur || !cur.revoked || !cur.revokedReason?.startsWith('seen on ')) return { keep: undefined };
      restoredPrimary = true;
      return { next: { ...cur, revoked: null, revokedReason: null }, result: undefined };
    });
  }

  const revokedExtraLicences: string[] = [];
  for (const extraId of requestedExtraIds) {
    const didRevoke = await mutate<LicenceRecord | null, boolean>(store, `licences/${extraId}`, async (cur) => {
      if (!cur || cur.revoked) return { keep: false };
      if (!allowMismatchedExtras && !isSameLicenceScope(licence, cur)) return { keep: false };
      return {
        next: { ...cur, revoked: at, revokedReason: 'withdrawn extra to free 10' },
        result: true,
      };
    });
    if (didRevoke) revokedExtraLicences.push(extraId);
  }

  return {
    ok: true,
    licenceId,
    primaryMachine: updatedConcurrency.primaryMachine,
    excludedMachines: updatedConcurrency.excludedMachines,
    revokedExtraLicences,
    restoredPrimary,
  };
}

/** Scrubs stored IP hashes for a deleted machine across concurrency records while preserving exclusions. */
export async function wipeConcurrencyMachine(store: Store, machine: string): Promise<string[]> {
  const m = cleanMachine(machine);
  if (!m) return [];
  const wipedHashes = new Set<string>();
  const { blobs } = await store.list({ prefix: CONCURRENCY_PREFIX });
  for (const blob of blobs) {
    await mutate<LicenceConcurrencyRecord | null, void>(store, blob.key, async (cur) => {
      if (!cur) return { keep: undefined };
      let changed = false;
      const nextBoots: ConcurrencySighting[] = [];
      for (const b of cur.boots ?? []) {
        if (b.machine === m || b.legacyMachine === m) {
          if (b.ipHash) wipedHashes.add(b.ipHash);
          changed = true;
          continue;
        }
        nextBoots.push(b);
      }
      if (!changed) return { keep: undefined };
      return { next: { ...cur, boots: nextBoots }, result: undefined };
    });
  }
  return [...wipedHashes];
}

/** Scrubs stored IP hashes from `concurrency/<licenceId>` while keeping `primaryMachine` & `excludedMachines` intact. */
export async function wipeConcurrencyLicenceIps(store: Store, licenceId: string): Promise<string[]> {
  const id = cleanLicenceId(licenceId);
  if (!id) return [];
  const wipedHashes = new Set<string>();
  await mutate<LicenceConcurrencyRecord | null, void>(store, `${CONCURRENCY_PREFIX}${id}`, async (cur) => {
    if (!cur || !Array.isArray(cur.boots) || cur.boots.length === 0) return { keep: undefined };
    let changed = false;
    const nextBoots = cur.boots.map((b) => {
      if (!b.ipHash) return b;
      wipedHashes.add(b.ipHash);
      changed = true;
      const { ipHash: _dropped, ...rest } = b;
      return rest;
    });
    if (!changed) return { keep: undefined };
    return { next: { ...cur, boots: nextBoots }, result: undefined };
  });
  return [...wipedHashes];
}
