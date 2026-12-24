// "This is my computer now" (/account?confirm=computer): the system was installed again or a part was replaced, so the
// server has another computer id or another key, and its licence is still written for the old one. The heartbeat notes
// such a computer here; the account that has the licence confirms it. A host can do that alone once in 90 days; another
// time in that period, or always when the owner's switch is on, the owner approves or refuses in the console.
//
// computer-confirm/<licence id> holds one record per licence. Every decision is one conditional write to it, so two
// presses or two computers at once have one result. The licence itself changes after that (rebindLicence, once per
// decision); when that was interrupted, the next press, look or heartbeat finishes it. The way back to a computer the
// licence left less than 90 days ago always goes through the owner.
import { createHash, randomUUID } from 'node:crypto';
import { sydneyDay } from './day.mts';
import { listJson, type HostRecord, type LicenceRecord, type SeenRecord, type SetupRecord, type Store } from './hub.mts';
import type { LicenceBootsRecord } from './licence-concurrency.mts';
import { mutate } from './ledger.mts';
import { cleanMachine } from './report.mts';
import { rebindLicence } from './shop.mts';

const DAY = 24 * 3600 * 1000;
/** A host confirms alone once in this many days. A refusal is remembered as long. */
export const SELF_CONFIRM_DAYS = 90;
/** Only a computer that reported the licence in the last this many days can be confirmed. */
export const WAITING_DAYS = 14;
const MAX_WAITING = 8;
const MAX_RETIRED = 50;
const MAX_REFUSED = 20;
const MAX_AUDIT = 200;

export const COMPUTER_CONFIRM_SETTING_KEY = 'config/computer-confirm';
export const COMPUTER_CONFIRM_AUDIT_KEY = 'audit/computer-confirm';
const PREFIX = 'computer-confirm/';

interface Computer { machine: string; pubKey: string }
interface Waiting extends Computer { first: string; last: string }
interface OpenRequest extends Computer { id: string; from: string; accountId: string; at: string }
interface Decision extends Computer { id: string; from: string; accountId: string; at: string; by: 'host' | 'owner'; ref: string | null; applied: boolean; revision?: number; deviceId?: string }

export interface ComputerConfirmRecord {
  licenceId: string;
  waiting: Waiting[];
  /** When the host last confirmed a computer alone. */
  selfAt: string | null;
  /** Waits for the owner's decision. */
  open: OpenRequest | null;
  /** The last confirmation. */
  done: Decision | null;
  refused: (Computer & { at: string })[];
  /** Computer ids this licence was moved away from. */
  retired: { machine: string; at: string }[];
}

export interface ComputerConfirmAuditEntry {
  /** One entry per decision and action, however often a step is repeated. */
  id: string;
  at: string;
  action: 'confirmed' | 'asked' | 'approved' | 'refused' | 'switch';
  by: 'host' | 'owner';
  licenceId?: string;
  accountId?: string;
  deviceId?: string;
  from?: string;
  to?: string;
  ownerOnly?: boolean;
}

const emptyRecord = (licenceId: string): ComputerConfirmRecord =>
  ({ licenceId, waiting: [], selfAt: null, open: null, done: null, refused: [], retired: [] });
const isSame = (a: Computer, b: Computer): boolean => a.machine === b.machine && a.pubKey === b.pubKey;
const within = (at: string | null | undefined, days: number, now: Date): boolean => !!at && now.getTime() - Date.parse(at) < days * DAY;

export async function readComputerConfirm(store: Store, licenceId: string): Promise<ComputerConfirmRecord | null> {
  return (await store.get(PREFIX + licenceId, { type: 'json', consistency: 'strong' })) as ComputerConfirmRecord | null;
}

/** Whether the licence was moved away from this computer id. */
export const isRetiredComputer = (record: ComputerConfirmRecord | null, machine: string | null): boolean =>
  !!machine && !!record?.retired.some((r) => r.machine === machine);

/** The heartbeat notes a computer that proved its key and the licence file, but isn't the one the licence is for. */
export async function noteWaitingComputer(store: Store, licenceId: string, computer: Computer, now: Date): Promise<void> {
  const at = now.toISOString();
  await mutate<ComputerConfirmRecord, void>(store, PREFIX + licenceId, async (stored) => {
    const record = stored ?? emptyRecord(licenceId);
    const first = record.waiting.find((w) => isSame(w, computer))?.first ?? at;
    const others = record.waiting.filter((w) => !isSame(w, computer) && within(w.last, WAITING_DAYS, now));
    return { next: { ...record, waiting: [{ ...computer, first, last: at }, ...others].slice(0, MAX_WAITING) }, result: undefined };
  });
}

// ---------- the owner's switch and the audit ----------

export async function readOwnerOnly(store: Store): Promise<boolean> {
  const saved = (await store.get(COMPUTER_CONFIRM_SETTING_KEY, { type: 'json', consistency: 'strong' })) as { ownerOnly?: boolean } | null;
  return saved?.ownerOnly === true;
}

export async function saveOwnerOnly(store: Store, ownerOnly: boolean, deviceId: string, now = new Date()): Promise<void> {
  const at = now.toISOString();
  await store.setJSON(COMPUTER_CONFIRM_SETTING_KEY, { ownerOnly, at });
  await audit(store, { id: randomUUID(), at, action: 'switch', by: 'owner', deviceId, ownerOnly });
}

async function audit(store: Store, entry: ComputerConfirmAuditEntry): Promise<void> {
  await mutate<ComputerConfirmAuditEntry[], void>(store, COMPUTER_CONFIRM_AUDIT_KEY, async (stored) => {
    const list = Array.isArray(stored) ? stored : [];
    if (list.some((e) => e.id === entry.id && e.action === entry.action)) return { keep: undefined };
    return { next: [entry, ...list].slice(0, MAX_AUDIT), result: undefined };
  });
}

// ---------- the licence and its computers ----------

const readLicence = async (store: Store, id: string): Promise<LicenceRecord | null> =>
  (await store.get(`licences/${id}`, { type: 'json', consistency: 'strong' })) as LicenceRecord | null;

const isInForce = (licence: LicenceRecord, now: Date): boolean =>
  !licence.revoked && (!licence.expires || licence.expires >= sydneyDay(now));

/** The licences of an account: written for it, or (without an account in the licence) in its own list. */
async function licencesOf(store: Store, accountId: string): Promise<LicenceRecord[]> {
  const linked = (await store.get(`account-licences/${accountId}`, { type: 'json', consistency: 'strong' })) as { licenceIds?: string[] } | null;
  const records = await Promise.all((linked?.licenceIds ?? []).map((id) => readLicence(store, id)));
  return records.filter((r): r is LicenceRecord => !!r && (!r.accountId || r.accountId === accountId));
}

/** Names this computer on the page until the licence changes; it says nothing about the computer itself. */
const refOf = (licence: LicenceRecord, computer: Computer): string =>
  createHash('sha256').update(['computer-confirm', licence.id, licence.revision ?? 0, computer.machine, computer.pubKey].join('\n')).digest('hex').slice(0, 32);

/** The computers of a licence that can be confirmed now. */
function waitingNow(licence: LicenceRecord, record: ComputerConfirmRecord | null, boots: LicenceBootsRecord | null, now: Date): Waiting[] {
  const bound = cleanMachine(licence.machine);
  if (!record || !bound || !isInForce(licence, now)) return [];
  return record.waiting.filter((w) => {
    if (!within(w.last, WAITING_DAYS, now)) return false;
    if (w.machine !== bound) return true;
    // The same computer with a new key: not while the computer still reports with the key it had.
    const pin = licence.clientPubKeySpki?.[bound];
    return !!pin && pin !== w.pubKey && !(boots?.boots ?? []).some((b) => b.machine === bound && b.lastSeenUtc > w.first);
  });
}

/** Whether the owner decides about this computer: the switch is on, the host confirmed alone lately, or the licence left it lately. */
const needsOwner = (record: ComputerConfirmRecord | null, machine: string, ownerOnly: boolean, now: Date): boolean =>
  ownerOnly || within(record?.selfAt, SELF_CONFIRM_DAYS, now) || !!record?.retired.some((r) => r.machine === machine && within(r.at, SELF_CONFIRM_DAYS, now));

const readBoots = async (store: Store, licenceId: string): Promise<LicenceBootsRecord | null> =>
  (await store.get(`licence-boots/${licenceId}`, { type: 'json', consistency: 'strong' })) as LicenceBootsRecord | null;

// ---------- the page ----------

export interface ComputerView { name: string | null; lastSeen: string | null }
export interface WaitingView extends ComputerView { ref: string; same: boolean; returning: boolean; asksOwner: boolean; state: 'ready' | 'owner' | 'refused' }
export interface ConfirmView {
  licensee: string;
  expires: string | null;
  /** Confirming a new computer now asks the owner. */
  asksOwner: boolean;
  current: ComputerView;
  waiting: WaitingView[];
  /** The last confirmation, while it is news. */
  done: (ComputerView & { at: string }) | null;
}

async function describe(store: Store, machine: string): Promise<ComputerView> {
  const [host, setup] = await Promise.all([
    store.get(`hosts/${machine}`, { type: 'json' }) as Promise<HostRecord | null>,
    store.get(`setups/${machine}`, { type: 'json' }) as Promise<SetupRecord | null>,
  ]);
  return { name: host?.latest?.game?.name || setup?.game?.name || null, lastSeen: host?.lastSeen ?? setup?.at ?? null };
}
const later = (a: string | null, b: string | null | undefined): string | null => (b && (!a || b > a) ? b : a);

/** What the page shows: the account's licences in force, with the computer each is for and those that wait. No ids. */
export async function confirmViews(store: Store, accountId: string, now = new Date()): Promise<ConfirmView[]> {
  const ownerOnly = await readOwnerOnly(store);
  const views = await Promise.all((await licencesOf(store, accountId)).map(async (found): Promise<ConfirmView | null> => {
    let licence = found;
    let record = await readComputerConfirm(store, licence.id);
    if (record?.done && !record.done.applied) {
      await finish(store, licence.id, now);
      [licence, record] = [(await readLicence(store, licence.id)) ?? licence, await readComputerConfirm(store, licence.id)];
    }
    const bound = cleanMachine(licence.machine);
    if (!bound || !isInForce(licence, now)) return null;
    const boots = await readBoots(store, licence.id);
    const current = await describe(store, bound);
    for (const boot of boots?.boots ?? []) if (boot.machine === bound) current.lastSeen = later(current.lastSeen, boot.lastSeenUtc);
    const waiting = await Promise.all(waitingNow(licence, record, boots, now).map(async (w): Promise<WaitingView> => ({
      ref: refOf(licence, w),
      name: (await describe(store, w.machine)).name,
      lastSeen: w.last,
      same: w.machine === bound,
      returning: isRetiredComputer(record, w.machine),
      asksOwner: needsOwner(record, w.machine, ownerOnly, now),
      state: record!.open && isSame(record!.open, w) ? 'owner'
        : record!.refused.some((r) => isSame(r, w) && within(r.at, SELF_CONFIRM_DAYS, now)) ? 'refused' : 'ready',
    })));
    const done = record?.done?.applied && record.done.machine === bound && within(record.done.at, WAITING_DAYS, now) ? record.done : null;
    return {
      licensee: licence.licensee,
      expires: licence.expires,
      asksOwner: ownerOnly || within(record?.selfAt, SELF_CONFIRM_DAYS, now),
      current,
      waiting,
      done: done ? { ...current, at: done.at } : null,
    };
  }));
  return views.filter((v): v is ConfirmView => v !== null);
}

// ---------- decisions ----------

/** `changed`: the page is out of date (another computer was confirmed, or the licence changed); look again. */
export type ConfirmResult = 'done' | 'owner' | 'refused' | 'changed';

export async function confirmComputer(store: Store, accountId: string, ref: string, now = new Date()): Promise<ConfirmResult> {
  const at = now.toISOString();
  for (const licence of await licencesOf(store, accountId)) {
    const [record, boots] = await Promise.all([readComputerConfirm(store, licence.id), readBoots(store, licence.id)]);
    if (record?.done?.ref === ref) return (await finish(store, licence.id, now)) ? 'done' : 'changed';
    if (record?.done && !record.done.applied) {
      // A decision that was interrupted comes first. This press is done with it when it was for the same computer.
      const isSameChoice = refOf(licence, record.done) === ref;
      const finished = await finish(store, licence.id, now);
      if (isSameChoice) return finished ? 'done' : 'changed';
      continue;
    }
    const chosen = waitingNow(licence, record, boots, now).find((w) => refOf(licence, w) === ref);
    if (!chosen) continue;
    const from = cleanMachine(licence.machine)!;
    const computer: Computer = { machine: chosen.machine, pubKey: chosen.pubKey };
    const ownerOnly = await readOwnerOnly(store);
    const id = randomUUID();
    const result = await mutate<ComputerConfirmRecord, ConfirmResult>(store, PREFIX + licence.id, async (stored) => {
      const cur = stored ?? emptyRecord(licence.id);
      if (cur.done?.ref === ref) return { keep: 'done' };
      // Another decision came first: this press was for a page that no longer holds.
      if (cur.done && (!cur.done.applied || (cur.done.revision ?? 0) > (licence.revision ?? 0))) return { keep: 'changed' };
      if (!cur.waiting.some((w) => isSame(w, computer))) return { keep: 'changed' };
      if (cur.refused.some((r) => isSame(r, computer) && within(r.at, SELF_CONFIRM_DAYS, now))) return { keep: 'refused' };
      if (cur.open) return { keep: isSame(cur.open, computer) ? 'owner' : 'changed' };
      if (needsOwner(cur, computer.machine, ownerOnly, now)) {
        return { next: { ...cur, open: { ...computer, id, from, accountId, at } }, result: 'owner' };
      }
      return { next: { ...cur, selfAt: at, done: { ...computer, id, from, accountId, at, by: 'host', ref, applied: false } }, result: 'done' };
    });
    if (result === 'owner') {
      const open = (await readComputerConfirm(store, licence.id))?.open;
      if (open) await audit(store, { id: open.id, at: open.at, action: 'asked', by: 'host', licenceId: licence.id, accountId: open.accountId, from: open.from, to: open.machine });
    }
    if (result !== 'done') return result;
    return (await finish(store, licence.id, now)) ? 'done' : 'changed';
  }
  return 'changed';
}

/** The owner's answer in the console. `gone`: nothing waits under this id any more, or the licence changed meanwhile. */
export async function decideComputer(store: Store, input: { licenceId: string; id: string; approve: boolean; deviceId: string }, now = new Date()): Promise<'approved' | 'refused' | 'gone'> {
  const { licenceId, id, approve, deviceId } = input;
  const at = now.toISOString();
  const request = await mutate<ComputerConfirmRecord, Omit<OpenRequest, 'at'> | null>(store, PREFIX + licenceId, async (cur) => {
    // Approved before, perhaps interrupted then: this press finishes it.
    if (approve && cur?.done?.by === 'owner' && cur.done.id === id) return { keep: cur.done };
    if (!cur?.open || cur.open.id !== id) return { keep: null };
    const { machine, pubKey, from, accountId } = cur.open;
    const next: ComputerConfirmRecord = approve
      ? { ...cur, open: null, done: { machine, pubKey, id, from, accountId, at, by: 'owner', ref: null, applied: false, deviceId } }
      : { ...cur, open: null, refused: [{ machine, pubKey, at }, ...cur.refused].slice(0, MAX_REFUSED) };
    return { next, result: cur.open };
  });
  if (!request) return 'gone';
  if (approve) return (await finish(store, licenceId, now)) ? 'approved' : 'gone';
  await audit(store, { id, at, action: 'refused', by: 'owner', licenceId, accountId: request.accountId, deviceId, from: request.from, to: request.machine });
  return 'refused';
}

/**
 * Carries out the last confirmation: the licence is written for the new computer, the old one is retired. Safe to repeat.
 * False when the licence changed in between (withdrawn, over, or for another computer by now): then nothing was confirmed.
 */
export async function finish(store: Store, licenceId: string, now = new Date()): Promise<boolean> {
  const done = (await readComputerConfirm(store, licenceId))?.done;
  if (!done) return false;
  if (done.applied) return true;
  const licence = await rebindLicence(store, { licenceId, decision: done.id, from: done.from, machine: done.machine, pubKey: done.pubKey, accountId: done.accountId }, now);
  if (licence) {
    await forgetOldComputer(store, licenceId, done.from);
    await audit(store, {
      id: done.id, at: done.at, action: done.by === 'host' ? 'confirmed' : 'approved', by: done.by, licenceId, accountId: done.accountId,
      ...(done.deviceId ? { deviceId: done.deviceId } : {}), from: done.from, to: done.machine,
    });
  }
  const moved = done.from !== done.machine;
  await mutate<ComputerConfirmRecord, void>(store, PREFIX + licenceId, async (cur) => {
    if (!cur?.done || cur.done.id !== done.id || cur.done.applied) return { keep: undefined };
    if (!licence) return { next: { ...cur, done: null, selfAt: done.by === 'host' && cur.selfAt === done.at ? null : cur.selfAt }, result: undefined };
    const retired = moved ? [{ machine: done.from, at: done.at }, ...cur.retired.filter((r) => r.machine !== done.from && r.machine !== done.machine)] : cur.retired;
    return {
      next: {
        ...cur,
        done: { ...cur.done, applied: true, revision: licence.revision ?? 0 },
        open: null,
        waiting: cur.waiting.filter((w) => w.machine !== done.machine),
        retired: retired.slice(0, MAX_RETIRED),
      },
      result: undefined,
    };
  });
  return !!licence;
}

/** The old computer no longer counts as a second place where the licence runs. */
async function forgetOldComputer(store: Store, licenceId: string, machine: string): Promise<void> {
  await mutate<LicenceBootsRecord, void>(store, `licence-boots/${licenceId}`, async (cur) => {
    if (!cur?.boots.some((b) => b.machine === machine)) return { keep: undefined };
    const boots = cur.boots.filter((b) => b.machine !== machine);
    const concurrentFlag = boots.length > cur.allowedConcurrentBoots;
    return { next: { ...cur, boots, observedConcurrentBoots: boots.length, concurrentFlag, concurrentFlaggedAt: concurrentFlag ? cur.concurrentFlaggedAt : null }, result: undefined };
  });
  await mutate<SeenRecord, void>(store, `seen/${licenceId}`, async (cur) => {
    if (!cur?.computers.some((c) => c.machine === machine)) return { keep: undefined };
    return { next: { ...cur, computers: cur.computers.filter((c) => c.machine !== machine) }, result: undefined };
  });
}

// ---------- the console ----------

export interface ConsoleConfirmView {
  ownerOnly: boolean;
  open: { licence: string; id: string; at: string; from: string; to: string; accountId: string; lastSelfAt: string | null; returning: boolean }[];
  audit: ComputerConfirmAuditEntry[];
}

export async function consoleConfirmView(store: Store): Promise<ConsoleConfirmView> {
  const [ownerOnly, records, log] = await Promise.all([
    readOwnerOnly(store),
    listJson<ComputerConfirmRecord>(store, PREFIX),
    store.get(COMPUTER_CONFIRM_AUDIT_KEY, { type: 'json' }) as Promise<ComputerConfirmAuditEntry[] | null>,
  ]);
  const open = records.flatMap((r) => (r.open
    ? [{ licence: r.licenceId, id: r.open.id, at: r.open.at, from: r.open.from, to: r.open.machine, accountId: r.open.accountId, lastSelfAt: r.selfAt, returning: isRetiredComputer(r, r.open.machine) }] : []));
  return { ownerOnly, open: open.sort((a, b) => a.at.localeCompare(b.at)), audit: (log ?? []).slice(0, 20) };
}
