// One licence, one folder per computer (owner, 2026-11-28). The hub only watches and answers: servers report a folder
// id with their weekly and setup reports; the hub notes which folders each computer runs and which free computers share
// one public address, and flags what looks like more than allowed. A switch (off while the owner tests) is passed to
// the servers in the weekly and update-check answers; only when it is on does a server hold a place per folder on its
// computer. Flags are for the owner to read, never an automatic ban: many providers share one address between homes.
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { checkLicence, type Licence } from './license.mts';
import { mutate } from './ledger.mts';
import { wipeConcurrencyLicenceIps, wipeConcurrencyMachine } from './concurrency.mts';
import {
  ipHash,
  listJson,
  normalizeIp,
  type CloneRecord,
  type HostRecord,
  type LicenceRecord,
  type RequestRecord,
  type SetupRecord,
  type Store,
} from './hub.mts';

const DAY = 24 * 3600 * 1000;
export const ACTIVE_DAYS = 14;
// Keep enough observations to detect overflow of a 50-folder licence, with a bounded record.
const MAX_FOLDER_SIGHTINGS = 64;
const MAX_ADDRESS_SIGHTINGS = 20;
const WRITE_ATTEMPTS = 8;
const settingsKey = 'config/limits';

export interface LimitSettings { enforce: boolean }

export const readLimits = async (store: Store): Promise<LimitSettings> => {
  const stored = (await store.get(settingsKey, { type: 'json' })) as Partial<LimitSettings> | null;
  return { enforce: stored?.enforce === true };
};

export const saveLimits = async (store: Store, enforce: boolean): Promise<LimitSettings> => {
  await store.setJSON(settingsKey, { enforce });
  return { enforce };
};

/** A folder id a server sent (16 hex digits), or ''. */
export const cleanFolder = (value: unknown): string =>
  typeof value === 'string' && /^[0-9a-f]{16}$/i.test(value.trim()) ? value.trim().toLowerCase() : '';

/** Resolve telemetry entitlement using the current issued version when the Hub knows this licence ID. */
export function folderEntitlement(
  sent: Licence,
  issued: LicenceRecord | null,
  machine: string,
  legacy: string | null,
  today: string,
  keys: string[],
  revoked = false,
): { licenceId: string | null; allowed: number } {
  const free = { licenceId: null, allowed: 1 };
  if (!sent.valid || revoked || issued?.revoked) return free;
  const matches = (bound: string | null) => !bound || bound.toLowerCase() === machine || bound.toLowerCase() === legacy;
  if (!matches(sent.machine) || (issued && !matches(issued.machine))) return free;
  const current = issued ? checkLicence(issued.file, today, keys) : sent;
  if (!current.valid || current.id !== sent.id || !matches(current.machine)) return free;
  return { licenceId: current.id, allowed: current.folders };
}

export interface FolderRecord {
  machine: string;
  licenceId: string | null;
  /** Folders the licence lets run at once (1 without a licence). */
  allowed: number;
  /** Folder id → when it was last seen. */
  folders: Record<string, string>;
  observedAt?: string;
  entitlementChangedAt?: string;
}

export interface AddressRecord {
  address: string;
  legacyHashes?: string[];
  /** Computer → when it was last seen and the licence it showed (null on the free build). */
  machines: Record<string, { last: string; licenceId: string | null }>;
}

const recent = (at: string, now: Date) => now.getTime() - Date.parse(at) < ACTIVE_DAYS * DAY;

const prune = <T,>(entries: Record<string, T>, at: (value: T) => string, now: Date, keep: number): Record<string, T> =>
  Object.fromEntries(Object.entries(entries).filter(([, value]) => recent(at(value), now))
    .sort((a, b) => at(b[1]).localeCompare(at(a[1])) || a[0].localeCompare(b[0])).slice(0, keep));

/** Strong reads and conditional writes protect independent function instances writing the same key. */
async function updateRecord<T>(store: Store, key: string, update: (previous: T | null) => T | null): Promise<void> {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const previous = await store.getWithMetadata(key, { type: 'json' });
    const next = update(previous ? previous.data as T : null);
    if (next === null) return;
    if (previous && !previous.etag) throw new Error('Missing ETag for folder-limit telemetry');
    const result = await store.setJSON(key, next, previous ? { onlyIfMatch: previous.etag } : { onlyIfNew: true });
    if (result.modified) return;
    if (attempt + 1 < WRITE_ATTEMPTS) {
      await new Promise(resolve => setTimeout(resolve, Math.random() * (4 << Math.min(attempt, 4))));
    }
  }
  throw new Error('Concurrent folder-limit telemetry update did not settle');
}

/**
 * Notes one report: the computer's folder, and the computer at its public address.
 *
 * From HNMO 1.0.6 a folder's id is made from its install id alone (owner, 13 Dec 2026); up to 1.0.5 it also hashed the
 * folder's path. A 1.0.6 server sends its old id as `legacyFolder`: the folder's entry under the old id is the same
 * folder, so it is taken over (removed) instead of counting as a second folder of the computer. Older servers send only
 * `folder` (the old id) and are noted as before.
 */
export async function noteFolder(
  store: Store,
  info: { machine: string; folder: string; legacyFolder?: string; ip: string; licenceId: string | null; allowed: number },
  now: Date,
): Promise<void> {
  const at = now.toISOString();
  if (info.folder) {
    await updateRecord<FolderRecord>(store, `limit-folders/${info.machine}`, previous => {
      const folders = previous?.folders ?? {};
      const priorAt = previous?.observedAt ?? Object.values(folders).sort().at(-1) ?? '';
      const observedAt = at < priorAt ? priorAt : at;
      const entitlement = previous && at < priorAt ? previous : info;
      const changed = entitlement.licenceId !== previous?.licenceId || entitlement.allowed !== previous?.allowed;
      const legacy = info.legacyFolder && info.legacyFolder !== info.folder && Object.hasOwn(folders, info.legacyFolder)
        ? info.legacyFolder : '';
      if (previous && (folders[info.folder] ?? '') >= at && !changed && !legacy) return null;
      const kept = { ...folders };
      if (legacy) delete kept[legacy];
      return {
        machine: info.machine, licenceId: entitlement.licenceId, allowed: entitlement.allowed, observedAt,
        entitlementChangedAt: changed ? at : previous?.entitlementChangedAt,
        folders: prune({ ...kept, [info.folder]: (folders[info.folder] ?? '') > at ? folders[info.folder] : at },
          last => last, new Date(observedAt), MAX_FOLDER_SIGHTINGS),
      };
    });
  }
  const address = normalizeIp(info.ip);
  if (!address) return;
  const canonicalHash = ipHash(`limits|${address}`);
  const rawHash = info.ip && info.ip !== address ? ipHash(`limits|${info.ip}`) : '';
  const extraLegacy = rawHash && rawHash !== canonicalHash ? rawHash : '';
  const mappedLegacy = isIP(address) === 4 ? ipHash(`limits|::ffff:${address}`) : '';
  const allLegacyHashes = [extraLegacy, mappedLegacy].filter((h) => h && h !== canonicalHash);
  await updateRecord<AddressRecord>(store, `limit-addresses/${canonicalHash}`, previous => {
    const machines = previous?.machines ?? {};
    const sighting = machines[info.machine];
    const prevLegacy = previous?.legacyHashes ?? [];
    const hasAllLegacy = allLegacyHashes.every((h) => prevLegacy.includes(h));
    if (hasAllLegacy && sighting && (sighting.last > at || (sighting.last === at && sighting.licenceId === info.licenceId))) return null;
    const latest = Object.values(machines).reduce((last, value) => value.last > last ? value.last : last, at);
    const legacyHashes = [...new Set([...prevLegacy, ...allLegacyHashes])];
    return {
      address: canonicalHash,
      ...(legacyHashes.length ? { legacyHashes } : {}),
      machines: prune({ ...machines, [info.machine]: { last: at, licenceId: info.licenceId } },
        value => value.last, new Date(latest), MAX_ADDRESS_SIGHTINGS),
    };
  });
}

export type LimitFlagKind = 'folders' | 'address';

export interface LimitFlag {
  key: string;
  kind: LimitFlagKind;
  subject: string;
  count: number;
  /** The count is a lower bound once the retained sample fills up. */
  capped: boolean;
  allowed: number;
  licenceId: string | null;
  machines: string[];
  last: string;
  /** Identifies exactly the observed membership and entitlement shown to the owner. */
  fingerprint: string;
}

function withFingerprint(flag: Omit<LimitFlag, 'fingerprint'>, members: string[], entitlementChangedAt = ''): LimitFlag {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([flag.key, flag.licenceId, flag.allowed, entitlementChangedAt, members.sort()])).digest('hex');
  return { ...flag, fingerprint };
}

function folderFlag(record: FolderRecord, now: Date): LimitFlag | null {
  const active = Object.entries(record.folders).filter(([, last]) => recent(last, now));
  if (active.length <= record.allowed) return null;
  return withFingerprint({
    key: `folders-${record.machine}`, kind: 'folders', subject: record.machine,
    count: active.length, capped: active.length >= MAX_FOLDER_SIGHTINGS, allowed: record.allowed,
    licenceId: record.licenceId, machines: [record.machine], last: active.map(([, last]) => last).sort().at(-1)!,
  }, active.map(([id]) => id), record.entitlementChangedAt);
}

function mergeAddressMachines(
  primary: Record<string, { last: string; licenceId: string | null }>,
  legacy: Record<string, { last: string; licenceId: string | null }> | undefined,
): Record<string, { last: string; licenceId: string | null }> {
  if (!legacy) return primary;
  const merged = { ...legacy };
  for (const [machine, sighting] of Object.entries(primary)) {
    const prev = merged[machine];
    if (!prev || sighting.last >= prev.last) merged[machine] = sighting;
  }
  return merged;
}

/** Stable address flag key without raw IP so Set Aside survives legacy-to-hashed coalescing. */
export function addressFlagKey(address: string): string {
  const norm = normalizeIp(address);
  const flagId = norm ? ipHash(`limits|${norm}`) : address;
  return `address-${flagId}`;
}

function addressFlag(record: AddressRecord, now: Date): LimitFlag | null {
  const active = Object.entries(record.machines).filter(([, value]) => recent(value.last, now));
  const free = active.filter(([, value]) => value.licenceId === null);
  if (free.length <= 1) return null;
  const machines = free.map(([machine]) => machine);
  const norm = normalizeIp(record.address);
  const subject = (norm ? ipHash(`limits|${norm}`) : record.address).slice(0, 8);
  return withFingerprint({
    key: addressFlagKey(record.address), kind: 'address', subject,
    count: free.length, capped: active.length >= MAX_ADDRESS_SIGHTINGS, allowed: 1,
    licenceId: null, machines, last: free.map(([, value]) => value.last).sort().at(-1)!,
  }, [...machines]);
}

function coalesceAddressRecords(records: AddressRecord[]): AddressRecord[] {
  const byHash = new Map<string, AddressRecord>();
  const legacyPlaintext: AddressRecord[] = [];
  for (const r of records) {
    const norm = normalizeIp(r.address);
    if (norm) {
      legacyPlaintext.push(r);
    } else {
      const prev = byHash.get(r.address);
      if (prev) {
        byHash.set(r.address, {
          address: r.address,
          legacyHashes: [...new Set([...(prev.legacyHashes ?? []), ...(r.legacyHashes ?? [])])],
          machines: mergeAddressMachines(r.machines, prev.machines),
        });
      } else {
        byHash.set(r.address, r);
      }
    }
  }
  for (const plain of legacyPlaintext) {
    const norm = normalizeIp(plain.address);
    const hash = ipHash(`limits|${norm}`);
    const existing = byHash.get(hash);
    byHash.set(hash, {
      address: hash,
      legacyHashes: existing?.legacyHashes,
      machines: mergeAddressMachines(existing?.machines ?? {}, plain.machines),
    });
  }
  // Also absorb any non-canonical legacy hash records listed in a canonical record's `legacyHashes`.
  const consumed = new Set<string>();
  const combined: AddressRecord[] = [];
  for (const [key, rec] of byHash) {
    if (consumed.has(key)) continue;
    let mergedMachines = rec.machines;
    for (const lh of rec.legacyHashes ?? []) {
      if (lh === key || consumed.has(lh)) continue;
      const leg = byHash.get(lh);
      if (!leg) continue;
      consumed.add(lh);
      mergedMachines = mergeAddressMachines(mergedMachines, leg.machines);
    }
    combined.push({ address: rec.address, machines: mergedMachines });
  }
  return combined;
}

const asidePrefix = 'limit-aside/';

/** What looks like more than allowed, minus what the owner set aside (until the members or allowance change). */
export async function listLimitFlags(store: Store, now = new Date()): Promise<LimitFlag[]> {
  const [folderRecords, addressRecords, setAside] = await Promise.all([
    listJson<FolderRecord>(store, 'limit-folders/'),
    listJson<AddressRecord>(store, 'limit-addresses/'),
    store.list({ prefix: asidePrefix }),
  ]);
  const dismissed = new Set(setAside.blobs.map(blob => blob.key));
  const mergedAddresses = coalesceAddressRecords(addressRecords);
  const flags = [...folderRecords.map(record => folderFlag(record, now)),
    ...mergedAddresses.map(record => addressFlag(record, now))]
    .filter((flag): flag is LimitFlag => flag !== null);

  const visible: LimitFlag[] = [];
  for (const flag of flags) {
    const key = asidePrefix + flag.key;
    if (dismissed.has(key)) {
      const value = (await store.get(key, { type: 'json' })) as { fingerprint?: string } | null;
      if (value?.fingerprint === flag.fingerprint) continue;
    }
    visible.push(flag);
  }
  return visible.sort((a, b) => b.last.localeCompare(a.last));
}

/** Dismiss just the snapshot the owner saw, without listing unrelated records. */
export async function setFlagAside(store: Store, key: string, now: Date, fingerprint: string): Promise<boolean> {
  const match = /^(folders|address)-(.+)$/.exec(key);
  if (!match || !/^[0-9a-f]{64}$/.test(fingerprint)) return false;
  const [, kind, id] = match;
  let flag: LimitFlag | null;
  if (kind === 'folders') {
    if (!/^[0-9a-f]{8,32}$/.test(id)) return false;
    const record = (await store.get(`limit-folders/${id}`, { type: 'json' })) as FolderRecord | null;
    flag = record && folderFlag(record, now);
  } else {
    if (!/^[0-9a-f]{16}$/.test(id)) return false;
    const coalesced = coalesceAddressRecords(await listJson<AddressRecord>(store, 'limit-addresses/'));
    const record = coalesced.find(r => addressFlagKey(r.address) === key) ?? null;
    flag = record && addressFlag(record, now);
  }
  if (flag?.fingerprint !== fingerprint) return false;
  await store.setJSON(asidePrefix + key, { fingerprint, at: now.toISOString() });
  return true;
}

/** Removes address sightings tied to a deleted machine or deleted licence so deleted records retain zero IPs. */
async function pruneAddressSightings(store: Store, opts: { machine?: string; licenceId?: string }): Promise<string[]> {
  const clearedIps = new Set<string>();
  const { blobs } = await store.list({ prefix: 'limit-addresses/' });
  for (const blob of blobs) {
    const outcome = await mutate<AddressRecord | null, { status: 'keep' | 'updated' | 'delete'; ip?: string }>(store, blob.key, async (cur) => {
      if (!cur || !cur.machines) return { keep: { status: 'keep' } };
      let changed = false;
      const remaining: AddressRecord['machines'] = {};
      for (const [m, sighting] of Object.entries(cur.machines)) {
        if ((opts.machine && m === opts.machine) || (opts.licenceId && sighting.licenceId === opts.licenceId)) {
          changed = true;
          continue;
        }
        remaining[m] = sighting;
      }
      if (!changed) return { keep: { status: 'keep' } };
      const norm = normalizeIp(cur.address);
      const ip = norm || cur.address || undefined;
      if (Object.keys(remaining).length === 0) return { next: { address: cur.address, machines: {} }, result: { status: 'delete', ip } };
      return { next: { address: cur.address, machines: remaining }, result: { status: 'updated', ip } };
    });
    if (outcome.ip) clearedIps.add(outcome.ip);
    if (outcome.status === 'delete') await store.delete(blob.key);
  }
  return [...clearedIps];
}

interface SignInAccountLite {
  id: string;
  signInHistory?: { at: string; method: string; ip: string }[];
  deletedAt?: string | null;
}
interface AccountSessionLite { id?: string; accountId?: string; ip?: string }
interface ShopOrderLite { machine?: string; toMachine?: string | null; accountId?: string }

/**
 * Scrubs only sign-in history entries whose IP matches one of the erased machine/licence IPs.
 * Never wipes unrelated sign-in history or deletes sessions of a linked account.
 */
async function scrubLinkedAccountSignInIps(
  store: Store,
  accountIds: Set<string>,
  erasedIps: Set<string>,
): Promise<void> {
  if (!accountIds.size || !erasedIps.size) return;
  const erasedTokens = new Set<string>();
  for (const item of erasedIps) {
    if (!item) continue;
    erasedTokens.add(item);
    const norm = normalizeIp(item);
    if (norm) {
      erasedTokens.add(norm);
      erasedTokens.add(ipHash(norm));
    }
  }
  for (const aid of accountIds) {
    await mutate<SignInAccountLite | null, void>(store, `accounts/${aid}`, async (cur) => {
      if (!cur || !Array.isArray(cur.signInHistory) || cur.signInHistory.length === 0) return { keep: undefined };
      const nextHistory = cur.signInHistory.filter((entry) => {
        const normEntry = normalizeIp(entry.ip);
        if (erasedTokens.has(entry.ip)) return false;
        if (normEntry && (erasedTokens.has(normEntry) || erasedTokens.has(ipHash(normEntry)))) return false;
        return true;
      });
      if (nextHistory.length === cur.signInHistory.length) return { keep: undefined };
      return { next: { ...cur, signInHistory: nextHistory }, result: undefined };
    });
  }
}

async function scrubMachineFromClones(store: Store, machine: string, wipedIps: Set<string>): Promise<void> {
  const clones = await listJson<CloneRecord>(store, 'clones/');
  for (const clone of clones) {
    const firstMatches = clone.firstRun.machine === machine || clone.firstRun.legacyMachine === machine;
    const anySightingMatches = clone.sightings.some(s => s.machine === machine || s.legacyMachine === machine);
    if (!firstMatches && !anySightingMatches) continue;
    for (const s of [clone.firstRun, ...clone.sightings]) {
      if (s.machine === machine || s.legacyMachine === machine) {
        if (s.ip) wipedIps.add(s.ip);
        if (s.ipHash) wipedIps.add(s.ipHash);
      }
    }
    const remaining = clone.sightings.filter(s => s.machine !== machine && s.legacyMachine !== machine);
    if (remaining.length === 0) {
      await store.delete(`clones/${clone.licenceId}`);
      continue;
    }
    const nextFirstRun = firstMatches ? remaining[0] : clone.firstRun;
    await store.setJSON(`clones/${clone.licenceId}`, { ...clone, firstRun: nextFirstRun, sightings: remaining });
  }
}

/** Removes stored IPs tied to a deleted machine across update-checks and limit-addresses. */
export async function wipeMachineIps(store: Store, machine: string): Promise<string[]> {
  const ips = new Set<string>(await pruneAddressSightings(store, { machine }));
  const { blobs } = await store.list({ prefix: 'update-checks/' });
  for (const blob of blobs) {
    if (!blob.key.endsWith(`/${machine}`)) continue;
    const uc = (await store.get(blob.key, { type: 'json' })) as { ip?: string } | null;
    if (uc?.ip) ips.add(uc.ip);
    await store.delete(blob.key);
  }
  return [...ips];
}

/**
 * Deletes a machine and erases all IP data associated with it across `hosts/`, `setups/`,
 * `clones/`, `limit-addresses/`, `update-checks/`, and matching machine-tied `signInHistory` IPs.
 * Preserves licence records, revocations, `seen/`, `machine-licences/`, `account-licences/`, and linked account sessions.
 */
export async function deleteMachine(store: Store, machineId: string): Promise<boolean> {
  const machine = typeof machineId === 'string' ? machineId.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{8,32}$/.test(machine)) return false;

  const [host, setup, mappedLicId, allLicences, allRequests, allOrders] = await Promise.all([
    store.get(`hosts/${machine}`, { type: 'json' }) as Promise<HostRecord | null>,
    store.get(`setups/${machine}`, { type: 'json' }) as Promise<SetupRecord | null>,
    store.get(`machine-licences/${machine}`, { type: 'text' }) as Promise<string | null>,
    listJson<LicenceRecord>(store, 'licences/'),
    listJson<RequestRecord>(store, 'requests/'),
    listJson<ShopOrderLite>(store, 'shop-orders/'),
  ]);

  const erasedIps = new Set<string>();
  if (host?.lastIp) erasedIps.add(host.lastIp);
  if (setup?.ip) erasedIps.add(setup.ip);

  for (const key of [`hosts/${machine}`, `setups/${machine}`, `marks/${machine}`, `limit-folders/${machine}`]) {
    await store.delete(key);
  }
  if (setup?.legacyMachineVerified && setup.legacyMachine && setup.legacyMachine !== machine) {
    for (const key of [
      `hosts/${setup.legacyMachine}`,
      `setups/${setup.legacyMachine}`,
      `marks/${setup.legacyMachine}`,
      `limit-folders/${setup.legacyMachine}`,
    ]) {
      await store.delete(key);
    }
  }

  for (const ip of await wipeMachineIps(store, machine)) erasedIps.add(ip);
  for (const ip of await wipeConcurrencyMachine(store, machine)) erasedIps.add(ip);
  await scrubMachineFromClones(store, machine, erasedIps);

  const accountIds = new Set<string>();
  if (mappedLicId) {
    const mapped = allLicences.find(l => l.id === mappedLicId);
    if (mapped?.accountId) accountIds.add(mapped.accountId);
  }
  if (host?.licenceId) {
    const hostLic = allLicences.find(l => l.id === host.licenceId);
    if (hostLic?.accountId) accountIds.add(hostLic.accountId);
  }
  for (const lic of allLicences) {
    if (lic.machine === machine && lic.accountId) accountIds.add(lic.accountId);
  }
  for (const req of allRequests) {
    if (req.machine === machine && req.accountId) accountIds.add(req.accountId);
  }
  for (const order of allOrders) {
    if ((order.machine === machine || order.toMachine === machine) && order.accountId) accountIds.add(order.accountId);
  }

  await scrubLinkedAccountSignInIps(store, accountIds, erasedIps);
  return true;
}

/**
 * Erases all stored IP data associated with a licence (`clones/`, `update-checks/`, `limit-addresses/`,
 * `hosts.lastIp`, `setups.ip`, and matching `signInHistory` IPs). Clearing `clones/<id>` also clears its
 * passive sighting record and any clone flag, while keeping `licences/<id>`, revocation/`withdrawn` state,
 * `seen/`, `machine-licences/`, `account-licences/`, and orders intact. Returns false if not found.
 */
export async function deleteLicence(store: Store, licenceId: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{3,80}$/.test(licenceId)) return false;
  const record = (await store.get(`licences/${licenceId}`, { type: 'json' })) as LicenceRecord | null;
  if (!record) return false;

  const clone = (await store.get(`clones/${licenceId}`, { type: 'json' })) as CloneRecord | null;
  const erasedIps = new Set<string>();
  if (clone) {
    for (const s of [clone.firstRun, ...(clone.sightings ?? [])]) {
      if (s.ip) erasedIps.add(s.ip);
      if (s.ipHash) erasedIps.add(s.ipHash);
    }
  }

  const accountIds = new Set<string>();
  if (record.accountId) accountIds.add(record.accountId);
  if (record.requestId) {
    const req = (await store.get(`requests/${record.requestId}`, { type: 'json' })) as RequestRecord | null;
    if (req?.accountId) accountIds.add(req.accountId);
  }

  await store.delete(`clones/${licenceId}`);

  const { blobs: updateBlobs } = await store.list({ prefix: `update-checks/${licenceId}/` });
  for (const blob of updateBlobs) {
    const uc = (await store.get(blob.key, { type: 'json' })) as { ip?: string } | null;
    if (uc?.ip) erasedIps.add(uc.ip);
    await store.delete(blob.key);
  }

  const hosts = await listJson<HostRecord>(store, 'hosts/');
  for (const host of hosts) {
    if (host.licenceId !== licenceId && (!record.machine || host.machine !== record.machine)) continue;
    if (host.lastIp) erasedIps.add(host.lastIp);
    await mutate<HostRecord | null, void>(store, `hosts/${host.machine}`, async (cur) => {
      if (!cur || (cur.licenceId !== licenceId && (!record.machine || cur.machine !== record.machine))) return { keep: undefined };
      if (!cur.lastIp && !cur.lastNetHash) return { keep: undefined };
      const { lastIp: _droppedIp, lastNetHash: _droppedNet, ...rest } = cur;
      return { next: rest, result: undefined };
    });
    await mutate<SetupRecord | null, void>(store, `setups/${host.machine}`, async (cur) => {
      if (!cur || (!cur.ip && !cur.netHash)) return { keep: undefined };
      if (cur.ip) erasedIps.add(cur.ip);
      const { netHash: _droppedNet, ...rest } = cur;
      return { next: { ...rest, ip: '' }, result: undefined };
    });
  }
  if (record.machine) {
    await mutate<SetupRecord | null, void>(store, `setups/${record.machine}`, async (cur) => {
      if (!cur || (!cur.ip && !cur.netHash)) return { keep: undefined };
      if (cur.ip) erasedIps.add(cur.ip);
      const { netHash: _droppedNet, ...rest } = cur;
      return { next: { ...rest, ip: '' }, result: undefined };
    });
  }

  for (const ip of await pruneAddressSightings(store, { licenceId })) erasedIps.add(ip);
  for (const ip of await wipeConcurrencyLicenceIps(store, licenceId)) erasedIps.add(ip);
  await scrubLinkedAccountSignInIps(store, accountIds, erasedIps);
  return true;
}

/**
 * Erases IP data held across licences, hosts, setups, clones, limit-addresses, and update-checks
 * associated with a deleted Hub account while preserving licence records, revocations, `seen/`,
 * `machine-licences/`, `account-licences/`, and non-IP trial tombstones.
 */
export async function wipeAccountHostIps(store: Store, accountId: string): Promise<void> {
  const [linked, hostLinked, allLicences, allRequests, allOrders, allHostLinks, allSetups] = await Promise.all([
    store.get(`account-licences/${accountId}`, { type: 'json' }) as Promise<{ licenceIds?: string[] } | null>,
    store.get(`account-host-links/${accountId}`, { type: 'json' }) as Promise<{ machines?: string[] } | null>,
    listJson<LicenceRecord>(store, 'licences/'),
    listJson<RequestRecord>(store, 'requests/'),
    listJson<ShopOrderLite>(store, 'shop-orders/'),
    listJson<{ machine?: string; legacyMachine?: string | null; accountId?: string | null }>(store, 'host-links/'),
    listJson<SetupRecord>(store, 'setups/'),
  ]);

  const licenceIds = new Set<string>(linked?.licenceIds ?? []);
  const machines = new Set<string>(
    Array.isArray(hostLinked?.machines) ? hostLinked.machines.map((m) => String(m).toLowerCase()) : [],
  );
  for (const lic of allLicences) {
    if (lic.accountId === accountId || licenceIds.has(lic.id)) {
      licenceIds.add(lic.id);
      if (lic.machine) machines.add(lic.machine.toLowerCase());
    }
  }
  for (const req of allRequests) {
    if (req.accountId === accountId) {
      if (req.machine) machines.add(req.machine.toLowerCase());
      if (req.licenceId) licenceIds.add(req.licenceId);
    }
  }
  for (const order of allOrders) {
    if (order.accountId === accountId) {
      if (order.machine) machines.add(order.machine.toLowerCase());
      if (order.toMachine) machines.add(order.toMachine.toLowerCase());
    }
  }
  for (const link of allHostLinks) {
    if (link.accountId === accountId) {
      if (link.machine) machines.add(link.machine.toLowerCase());
      if (link.legacyMachine) machines.add(link.legacyMachine.toLowerCase());
    }
  }
  for (const setup of allSetups) {
    if (setup.accountId === accountId && setup.machine) {
      machines.add(setup.machine.toLowerCase());
    }
  }

  const hosts = await listJson<HostRecord>(store, 'hosts/');
  for (const host of hosts) {
    if (
      host.accountId === accountId ||
      (host.licenceId && licenceIds.has(host.licenceId))
    ) {
      machines.add(host.machine.toLowerCase());
    }
  }

  for (const licId of licenceIds) {
    await deleteLicence(store, licId);
  }

  const wipedIps = new Set<string>();
  for (const machine of machines) {
    await mutate<HostRecord | null, void>(store, `hosts/${machine}`, async (cur) => {
      if (!cur || (!cur.lastIp && !cur.lastNetHash)) return { keep: undefined };
      const { lastIp: _droppedIp, lastNetHash: _droppedNet, ...rest } = cur;
      return { next: rest, result: undefined };
    });
    await mutate<SetupRecord | null, void>(store, `setups/${machine}`, async (cur) => {
      if (!cur || (!cur.ip && !cur.netHash)) return { keep: undefined };
      const { netHash: _droppedNet, ...rest } = cur;
      return { next: { ...rest, ip: '' }, result: undefined };
    });
    await wipeMachineIps(store, machine);
    await wipeConcurrencyMachine(store, machine);
    await scrubMachineFromClones(store, machine, wipedIps);
  }
}
