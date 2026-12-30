// The sessions of linked servers. Each belongs to one HNMO folder of one computer (a plan can allow several) and serves only
// that one. `server-sessions/<machine>` lists them, so that a new sign-in of a folder or unlinking the computer can end the
// older ones without reading every session.
import {
  ACCOUNT_ABSOLUTE_DAYS,
  ACCOUNT_SESSION_DAYS,
  createSession,
  readAccountToken,
  signAccountValue,
  type AccountSession,
  type AuthenticatedAccount,
} from './accounts.mts';
import type { Store } from './hub.mts';
import { mutate, TransientError } from './ledger.mts';

const SESSION_MS = ACCOUNT_SESSION_DAYS * 86_400_000;

/** More than the folders a plan can have (MAX_FOLDERS, 50). */
export const SERVER_SESSIONS_PER_MACHINE = 64;

interface ServerSessionEntry {
  id: string;
  folder: string | null;
  createdAt: string;
  used: boolean;
}

interface ServerSessions {
  /** The account of the last unlinking, and when that was: its older sessions can't take this computer any more. */
  accountId: string | null;
  since: string | null;
  /** In the order of their sign-ins. */
  entries: ServerSessionEntry[];
}

const EMPTY: ServerSessions = { accountId: null, since: null, entries: [] };

const listKey = (machine: string): string => `server-sessions/${machine}`;
const sessionKey = (id: string): string => `account-sessions/${id}`;

/** Marks sessions of the computer as ended (only those of `accountId`, when given), then takes them off its list. */
async function endListed(store: Store, machine: string, ids: string[], now: Date, accountId?: string): Promise<void> {
  const gone: string[] = [];
  for (const id of ids) {
    const done = await mutate<AccountSession, boolean>(store, sessionKey(id), async current => {
      if (!current || current.endedAt || (current.machine && current.machine !== machine)) return { keep: true };
      if (accountId && current.accountId !== accountId) return { keep: false };
      return { next: { ...current, machine, endedAt: now.toISOString() }, result: true };
    });
    if (done) gone.push(id);
  }
  if (!gone.length) return;
  await mutate<ServerSessions, void>(store, listKey(machine), async current =>
    current ? { next: { ...current, entries: current.entries.filter(entry => !gone.includes(entry.id)) }, result: undefined } : { keep: undefined });
}

/** Keeps the list short: ends first what is gone anyway, then what was never used, then what was used longest ago. */
async function endSurplus(store: Store, machine: string, entries: ServerSessionEntry[], keep: string, now: Date): Promise<void> {
  const surplus = entries.length - SERVER_SESSIONS_PER_MACHINE;
  if (surplus <= 0) return;
  const others = await Promise.all(entries.filter(entry => entry.id !== keep).map(async entry => {
    const session = (await store.get(sessionKey(entry.id), { type: 'json' })) as AccountSession | null;
    const isGone = !session || session.endedAt || Date.parse(session.expiresAt) <= now.getTime();
    return { id: entry.id, rank: isGone ? 0 : entry.used ? 2 : 1, last: session?.lastSeenAt ?? '' };
  }));
  others.sort((a, b) => a.rank - b.rank || (a.last < b.last ? -1 : a.last > b.last ? 1 : 0));
  await endListed(store, machine, others.slice(0, surplus).map(other => other.id), now);
}

/** Signs a server in after its computer was linked to the account. The folder's older session ends when this one is first used. */
export async function createServerSession(
  store: Store,
  input: { accountId: string; machine: string; folder?: string | null; clientType: 'desktop' | 'mobile' | 'server'; ip: string },
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ session: AccountSession; bearerToken: string }> {
  const { accountId, machine } = input;
  const folder = input.folder || undefined;
  const { session, bearerToken } = await createSession(store, accountId, input.clientType, input.ip, now, env, { machine, folder });
  const entries = await mutate<ServerSessions, ServerSessionEntry[]>(store, listKey(machine), async current => {
    const list = current ?? EMPTY;
    const next = [...list.entries, { id: session.id, folder: folder ?? null, createdAt: session.createdAt, used: false }];
    return { next: { ...list, entries: next }, result: next };
  });
  await endSurplus(store, machine, entries, session.id, now);
  return { session, bearerToken };
}

/** Ends the account's sessions of a computer. `unlinked`: it was unlinked just now, so no older session may take it again. */
export async function endServerSessions(store: Store, machine: string, accountId: string, unlinked: boolean, now = new Date()): Promise<void> {
  const ids = await mutate<ServerSessions, string[]>(store, listKey(machine), async current => {
    const entries = current?.entries ?? [];
    const listed = entries.map(entry => entry.id);
    return unlinked ? { next: { accountId, since: now.toISOString(), entries }, result: listed } : { keep: listed };
  });
  await endListed(store, machine, ids, now, accountId);
}

/** Whether the session belongs to another computer, or to another of its folders, than the request names. */
export const isForOtherServer = (session: AccountSession, machine: string | null, folder = ''): boolean =>
  Boolean((session.machine && session.machine !== machine) || (session.folder && folder && session.folder !== folder));

export type MachineClaim = 'ok' | 'other-machine' | 'other-folder' | 'ended';

/**
 * Whether the request's session may speak for this computer and folder ('' when the request names none). Its first use ends
 * the older sessions of the folder. A session from before sessions had a computer or a folder gets them at the first use,
 * once, when the computer is linked to its account (`linked`). A browser's session has neither.
 */
export async function claimMachine(
  store: Store,
  { session }: AuthenticatedAccount,
  machine: string,
  folder: string,
  linked: boolean,
  now = new Date(),
): Promise<MachineClaim> {
  if (session.clientType === 'web') return 'ok';
  if (session.machine && session.machine !== machine) return 'other-machine';
  if (isForOtherServer(session, machine, folder)) return 'other-folder';
  if (!session.machine && !linked) return 'ok';
  if (session.machine && session.usedAt && (session.folder || !folder)) return 'ok';

  // The list first: what stops after it is simply done again at the next use, a session missing there could not be ended.
  const listed = await mutate<ServerSessions, { claim: MachineClaim; older: string[]; entries: ServerSessionEntry[] }>(store, listKey(machine), async current => {
    const list = current ?? EMPTY;
    const refuse = (claim: MachineClaim) => ({ keep: { claim, older: [], entries: [] } });
    const known = list.entries.find(entry => entry.id === session.id);
    if (!known && session.machine) return refuse('ended');
    if (!known && list.since && list.accountId === session.accountId && session.createdAt < list.since) return refuse('ended');
    if (known?.folder && folder && known.folder !== folder) return refuse('other-folder');

    const own: ServerSessionEntry = { id: session.id, folder: known?.folder ?? (folder || null), createdAt: session.createdAt, used: true };
    const entries = list.entries.map(entry => (entry === known ? own : entry));
    if (!known) {
      const after = entries.findIndex(entry => entry.createdAt > session.createdAt);
      entries.splice(after < 0 ? entries.length : after, 0, own);
    }
    const place = entries.indexOf(own);
    const sameFolder = (entry: ServerSessionEntry): boolean => own.folder !== null && entry.folder === own.folder;
    if (entries.some((entry, i) => i > place && entry.used && sameFolder(entry))) return refuse('ended');
    return { next: { ...list, entries }, result: { claim: 'ok', older: entries.filter((entry, i) => i < place && sameFolder(entry)).map(entry => entry.id), entries } };
  });
  if (listed.claim === 'ended') await endListed(store, machine, [session.id], now);
  if (listed.claim !== 'ok') return listed.claim;
  await endListed(store, machine, listed.older, now);

  const claim = await mutate<AccountSession, MachineClaim>(store, sessionKey(session.id), async current => {
    if (!current || current.endedAt) return { keep: 'ended' };
    if (current.machine && current.machine !== machine) return { keep: 'other-machine' };
    if (isForOtherServer(current, machine, folder)) return { keep: 'other-folder' };
    const ownFolder = current.folder ?? folder;
    return {
      next: { ...current, machine, ...(ownFolder ? { folder: ownFolder } : {}), usedAt: current.usedAt ?? now.toISOString(), lastSeenAt: now.toISOString() },
      result: 'ok',
    };
  });
  if (claim === 'ok') await endSurplus(store, machine, listed.entries.filter(entry => !listed.older.includes(entry.id)), session.id, now);
  return claim;
}

/**
 * A new token for a server whose own token is in the second half of its time; the session goes on for another
 * ACCOUNT_SESSION_DAYS with it. It goes by the token that was sent, not by the session: a server that never got the last
 * answer, or asked twice at once, gets a working one too. Null while the first half runs, for a browser's session, and when
 * the session was ended meanwhile.
 */
export async function renewSession(
  store: Store,
  auth: AuthenticatedAccount,
  machine: string,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const isFresh = (exp: number): boolean => exp - now.getTime() >= SESSION_MS / 2;
  if (!auth.bearer || auth.session.clientType === 'web' || isFresh(auth.tokenExp)) return null;
  try {
    const absCapMs = Date.parse(auth.session.createdAt) + ACCOUNT_ABSOLUTE_DAYS * 86_400_000;
    const exp = await mutate<AccountSession, number | null>(store, sessionKey(auth.session.id), async current => {
      if (!current || current.endedAt || current.accountId !== auth.session.accountId || current.machine !== machine) return { keep: null };
      const nowMs = now.getTime();
      const end = Date.parse(current.expiresAt);
      if (end <= nowMs || nowMs >= absCapMs) return { keep: null };
      if (isFresh(end)) return { keep: end };
      const next = Math.min(nowMs + SESSION_MS, absCapMs);
      if (next <= end) return { keep: null };
      return { next: { ...current, expiresAt: new Date(next).toISOString(), lastSeenAt: now.toISOString() }, result: next };
    });
    return exp === null ? null : signAccountValue({ sid: auth.session.id, aid: auth.session.accountId, exp }, env);
  } catch (error) {
    // The rest of the answer still counts; the server asks again within the hour.
    if (error instanceof TransientError) return null;
    throw error;
  }
}

/** The account of a request whose session for this computer was ended here, so that its server can be told the link is gone. */
export async function endedSessionAccount(req: Request, store: Store, machine: string, now = new Date()): Promise<string | null> {
  const token = readAccountToken(req, now);
  if (!token) return null;
  const session = (await store.get(sessionKey(token.sid), { type: 'json' })) as AccountSession | null;
  return session?.endedAt && session.machine === machine && session.accountId === token.aid ? session.accountId : null;
}
