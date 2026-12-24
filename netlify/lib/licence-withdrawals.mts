// The signed list of withdrawn licences in the answer to a weekly report. A computer gets only the licences it has
// reported itself: the one it runs on now and those from before, so a licence that is put back later stays withdrawn.
// Every list says how things stand at its own moment and gets a higher revision than the one before. The revision is a
// time in milliseconds: it also grows when a server folder moves to another computer, where another list goes on.
import { licenceKey, type LicenceRecord, type Store } from './hub.mts';
import { privatePem, signPayload, type StoredKey } from './keys.mts';
import { mutate } from './ledger.mts';
import { cleanMachine } from './report.mts';

export const WITHDRAWN_DOMAIN = 'HNMO-LICENCE-WITHDRAWN-V1\n';
/** Licences remembered per computer: withdrawn ones are kept before others. It also bounds the reads of one report. */
export const MAX_KNOWN_LICENCES = 30;

export interface WithdrawalClaims { v: 1; revision: number; issued: string; withdrawn: string[] }
export interface SignedWithdrawals { payload: string; signature: string }

/** withdrawals/<machine>: the licences this computer reported, and which of them were withdrawn at the last report. */
export interface WithdrawalRecord { machine: string; revision: number; licences: string[]; withdrawn: string[] }

const withdrawalsKey = (machine: string): string => `withdrawals/${machine}`;

/**
 * Whether a licence is withdrawn completely. Withdrawn paid extras are not: the signed heartbeat tells those. A licence
 * the hub no longer has stays as it was, because deleting it doesn't give it back.
 */
async function isWithdrawnCompletely(store: Store, id: string, before: boolean): Promise<boolean> {
  const [record, mark] = await Promise.all([
    store.get(`licences/${id}`, { type: 'json', consistency: 'strong' }) as Promise<LicenceRecord | null>,
    store.get(`withdrawn/${id}`, { consistency: 'strong' }),
  ]);
  if (mark) return true;
  return record ? Boolean(record.revoked) && record.revokedScope !== 'extras' : before;
}

export interface WithdrawalInput {
  machine: string;
  /** The licence in the report; its signature was checked. */
  licenceId: string;
  /** The licence in this computer's report before, if any. */
  previousLicenceId?: string | null;
  /** The computer's old id, only when the licence proves it: its list goes on under the new id. */
  legacyMachine?: string | null;
}

/** Makes the computer's next list. The licences are read again on every try, so a higher revision is never older news. */
export async function nextWithdrawals(store: Store, input: WithdrawalInput, clock: () => number = Date.now): Promise<WithdrawalClaims> {
  return mutate<WithdrawalRecord, WithdrawalClaims>(store, withdrawalsKey(input.machine), async (current) => {
    // The time is taken before the licences are read: a heartbeat that confirms a licence later than this counts more.
    const at = clock();
    const before = current ?? (input.legacyMachine
      ? (await store.get(withdrawalsKey(input.legacyMachine), { type: 'json', consistency: 'strong' })) as WithdrawalRecord | null
      : null);
    const known = [...new Set([input.licenceId, input.previousLicenceId, ...(before?.licences ?? [])].filter((id): id is string => !!id))];
    const states = await Promise.all(known.map((id) => isWithdrawnCompletely(store, id, before?.withdrawn.includes(id) ?? false)));
    const isWithdrawn = new Map(known.map((id, i) => [id, states[i]]));
    const others = known.filter((id) => id !== input.licenceId);
    const licences = [input.licenceId, ...others.filter((id) => isWithdrawn.get(id)), ...others.filter((id) => !isWithdrawn.get(id))].slice(0, MAX_KNOWN_LICENCES);
    const withdrawn = licences.filter((id) => isWithdrawn.get(id)).sort();
    const revision = Math.max((before?.revision ?? 0) + 1, at);
    return {
      next: { machine: input.machine, revision, licences, withdrawn },
      result: { v: 1, revision, issued: new Date(at).toISOString(), withdrawn },
    };
  });
}

export function signWithdrawals(claims: WithdrawalClaims, key: StoredKey): SignedWithdrawals {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8');
  return { payload: payload.toString('base64'), signature: signPayload(WITHDRAWN_DOMAIN, payload, privatePem(key)) };
}

/**
 * The signed list for a report, or null: without a licence, with one of another computer, without the licence key (it is
 * never made here) or when the storage fails. The weekly report goes on without it.
 */
export async function withdrawalsForReport(
  store: Store,
  licence: { valid: boolean; id?: string | null; machine?: string | null },
  issued: Pick<LicenceRecord, 'machine'> | null,
  input: { machine: string; claimedLegacy: string | null; provenLegacy: string | null; previousLicenceId?: string | null },
): Promise<SignedWithdrawals | null> {
  if (!licence.valid || !licence.id) return null;
  const bound = cleanMachine(licence.machine);
  if (bound && bound !== input.machine && bound !== input.claimedLegacy && cleanMachine(issued?.machine) !== input.machine) return null;
  try {
    const key = await licenceKey(store);
    if (!key) return null;
    privatePem(key); // Without the site's setting it can't be opened: end here, before anything is written.
    return signWithdrawals(await nextWithdrawals(store, {
      machine: input.machine,
      licenceId: licence.id,
      previousLicenceId: input.previousLicenceId,
      legacyMachine: input.provenLegacy,
    }), key);
  } catch {
    console.warn('weekly: the list of withdrawn licences could not be signed');
    return null;
  }
}
