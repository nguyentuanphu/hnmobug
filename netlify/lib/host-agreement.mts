// The host agreement (owner, 24 Dec 2026): every host accepts it when creating the server's admin account. The server
// keeps the acceptance and sends it here; each one is stored once, is never changed and is never deleted, also not when
// the account or the computer is erased. A record holds only what the evidence needs: no e-mail address, name or IP.
import { accountEmail, type AccountRecord } from './accounts.mts';
import { HOST_LINK_PREFIX, type HostLinkRecord } from './host-links.mts';
import { listJson, type HostRecord, type SetupRecord, type Store } from './hub.mts';
import { csvCell, sydneyTimestamp } from './licence-orders.mts';
import { mutate } from './ledger.mts';

export const HOST_AGREEMENT_PREFIX = 'host-agreements/';
/** host-agreement-latest/<machine>/<account>: which accounts accepted on a computer, readable from the list of keys alone. */
export const AGREEMENT_LATEST_PREFIX = 'host-agreement-latest/';
export const MAX_ACCEPTANCES = 20;

/** SHA-256 of every approved wording, docs/host-agreement/<version>.<language>.txt. Add new versions, never remove one. */
export const HOST_AGREEMENT_WORDINGS: Record<string, Record<AgreementLanguage, string>> = {
  '2026-12-24': {
    en: '7fccd7d3dc2c4a47b0133516e3b6764a52676cc88792d0b43d3bc470d8b779f1',
    vi: '5f37174efca18f71e9fbc2808e7d3595603c319acdbc426a8c7309ea87e4b076',
  },
};

export type AgreementLanguage = 'en' | 'vi';
const VIAS = ['google', 'offline', 'command-line', 'update'] as const;
export type AgreementVia = (typeof VIAS)[number];

export interface Acceptance {
  id: string;
  acceptedAt: string;
  version: string;
  language: AgreementLanguage;
  textHash: string;
  via: AgreementVia;
  /** Whether the host opened the text before the tick; missing: not known (sent by an older server). */
  opened?: boolean;
}

/** Not stored: the id as it was sent (null when there is none) and the field that is wrong, or why else. */
export interface Refusal { id: string | null; reason: string }

export interface AcceptanceRecord extends Acceptance {
  accountId: string;
  machine: string;
  /** The Hub's clock; acceptedAt is the clock of the host's computer. */
  receivedAt: string;
  /** Whether version, language and hash are a wording the Hub knew when it received this. */
  known: boolean;
}

/** The newest acceptance, copied onto the host link so the console needs no extra read for each host. */
export type AgreementSummary = Pick<AcceptanceRecord, 'accountId' | 'acceptedAt' | 'receivedAt' | 'version' | 'language' | 'via' | 'opened' | 'known'>;

const knownWording = (a: Acceptance): boolean =>
  Object.hasOwn(HOST_AGREEMENT_WORDINGS, a.version) && HOST_AGREEMENT_WORDINGS[a.version][a.language] === a.textHash;

function cleanTime(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,7})?Z$/.test(value)) return null;
  const ms = Date.parse(value);
  // 31 February and the like are moved to another day instead of refused by some parsers.
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19) ? value : null;
}

/** Fields the Hub does not know are ignored, so a later server version works with it. */
function readAcceptance(value: unknown): Acceptance | string {
  if (!value || typeof value !== 'object') return 'entry';
  const { id, acceptedAt, version, language, textHash, via, opened } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return 'id';
  const at = cleanTime(acceptedAt);
  if (!at) return 'acceptedAt';
  if (typeof version !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/.test(version)) return 'version';
  if (language !== 'en' && language !== 'vi') return 'language';
  if (typeof textHash !== 'string' || !/^[0-9a-f]{64}$/i.test(textHash)) return 'textHash';
  if (!VIAS.includes(via as AgreementVia)) return 'via';
  if (opened !== undefined && opened !== null && typeof opened !== 'boolean') return 'opened';
  return { id: id.toLowerCase(), acceptedAt: at, version, language, textHash: textHash.toLowerCase(), via: via as AgreementVia,
    ...(typeof opened === 'boolean' ? { opened } : {}) };
}

/** The good entries, and the refused ones with a reason; null when it is not a list at all. */
export function readAcceptances(value: unknown): { good: Acceptance[]; refused: Refusal[] } | null {
  if (!Array.isArray(value)) return null;
  const good: Acceptance[] = [], refused: Refusal[] = [];
  value.forEach((entry, i) => {
    const read = i < MAX_ACCEPTANCES ? readAcceptance(entry) : 'too-many';
    if (typeof read !== 'string') return good.push(read);
    const id = (entry as { id?: unknown } | null)?.id;
    refused.push({ id: typeof id === 'string' ? id.slice(0, 64) : null, reason: read });
  });
  return { good, refused };
}

// A computer whose clock runs ahead must not keep an old acceptance on top for ever.
const order = (a: Pick<AcceptanceRecord, 'acceptedAt' | 'receivedAt'>): number => Math.min(Date.parse(a.acceptedAt), Date.parse(a.receivedAt));

/**
 * Stores each acceptance once. Answers the ids that are stored for this account and computer; an id that is already
 * used by another account or computer is left out, without saying why.
 */
export async function storeAcceptances(
  store: Store,
  owner: { accountId: string; machine: string },
  acceptances: Acceptance[],
  now = new Date(),
): Promise<string[]> {
  const receivedAt = now.toISOString();
  const kept = new Map<string, AcceptanceRecord>();
  await Promise.all(acceptances.map(async (a) => {
    const key = HOST_AGREEMENT_PREFIX + a.id;
    const record: AcceptanceRecord = { ...a, ...owner, receivedAt, known: knownWording(a) };
    const written = await store.setJSON(key, record, { onlyIfNew: true });
    const stored = written.modified === false ? (await store.get(key, { type: 'json' })) as AcceptanceRecord | null : record;
    if (stored?.accountId === owner.accountId && stored.machine === owner.machine) kept.set(a.id, stored);
  }));

  // Also after a repeated sending: it repairs the summary if the first one stopped half-way.
  const newest = [...kept.values()].sort((a, b) => order(b) - order(a))[0];
  if (newest) {
    const { accountId, acceptedAt, version, language, via, opened, known } = newest;
    const agreement: AgreementSummary = { accountId, acceptedAt, receivedAt: newest.receivedAt, version, language, via, ...(opened === undefined ? {} : { opened }), known };
    await mutate<AgreementSummary, void>(store, `${AGREEMENT_LATEST_PREFIX}${owner.machine}/${accountId}`, async (last) =>
      last && order(last) >= order(agreement) ? { keep: undefined } : { next: agreement, result: undefined });
    await mutate<HostLinkRecord, void>(store, HOST_LINK_PREFIX + owner.machine, async (link) => {
      if (!link || link.accountId !== accountId) return { keep: undefined };
      if (link.agreement?.accountId === accountId && order(link.agreement) >= order(agreement)) return { keep: undefined };
      return { next: { ...link, agreement }, result: undefined };
    });
  }
  return [...new Set(acceptances.map((a) => a.id))].filter((id) => kept.has(id));
}

/** For the console list: which accounts accepted on each computer, from one listing without reading a record. */
export async function accountsThatAccepted(store: Store): Promise<Map<string, Set<string>>> {
  const accounts = new Map<string, Set<string>>();
  for (const { key } of (await store.list({ prefix: AGREEMENT_LATEST_PREFIX })).blobs) {
    const [machine, accountId] = key.slice(AGREEMENT_LATEST_PREFIX.length).split('/');
    accounts.set(machine, (accounts.get(machine) ?? new Set()).add(accountId));
  }
  return accounts;
}

/** Every acceptance ever received, newest first, for the owner's own records. */
export async function hostAgreementsCsv(store: Store): Promise<{ csv: string; count: number }> {
  const [records, accounts, hosts, setups] = await Promise.all([
    listJson<AcceptanceRecord>(store, HOST_AGREEMENT_PREFIX, Infinity),
    listJson<AccountRecord>(store, 'accounts/', Infinity),
    listJson<HostRecord>(store, 'hosts/', Infinity),
    listJson<SetupRecord>(store, 'setups/', Infinity),
  ]);
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const names = new Map(setups.map((s) => [s.machine, s.game?.name ?? '']));
  for (const h of hosts) if (h.latest?.game?.name) names.set(h.machine, h.latest.game.name);
  const emailOf = (id: string): string => {
    const account = accountById.get(id);
    return !account || account.deletedAt ? '(account deleted)' : accountEmail(account);
  };
  const header = ['Account e-mail', 'Server name', 'Accepted (UTC, clock of the host)', 'Accepted (Australia/Sydney)',
    'Received by the Hub (UTC)', 'Received by the Hub (Australia/Sydney)', 'Version', 'Language', 'How it was accepted', 'Opened the text first',
    'SHA-256 of the text', 'Wording known to the Hub', 'Account ID', 'Server ID', 'Acceptance ID'];
  const rows = records.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.id.localeCompare(b.id)).map((r) => [
    emailOf(r.accountId), names.get(r.machine) ?? '', r.acceptedAt, sydneyTimestamp(r.acceptedAt),
    r.receivedAt, sydneyTimestamp(r.receivedAt), r.version, r.language, r.via,
    r.opened === undefined ? 'unknown' : r.opened ? 'yes' : 'no', r.textHash, r.known ? 'yes' : 'no', r.accountId, r.machine, r.id]);
  // The mark at the start lets spreadsheets read Vietnamese names.
  return { csv: '\ufeff' + [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n', count: rows.length };
}
