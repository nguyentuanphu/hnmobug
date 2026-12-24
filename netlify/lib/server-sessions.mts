// The sessions of linked servers. Each belongs to one computer and serves only that one. `server-sessions/<machine>` lists
// them, so that a new sign-in of the computer or unlinking it can end the older ones without reading every session.
import {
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

interface ServerSessions {
  /** The account of the last sign-in or unlinking, and when that was: its older sessions can't take this computer any more. */
  accountId: string | null;
  since: string | null;
  /** In the order they came; a sign-in ends only those before its own, so two at once never end each other. */
  ids: string[];
}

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
    current ? { next: { ...current, ids: current.ids.filter(id => !gone.includes(id)) }, result: undefined } : { keep: undefined });
}

/** Signs a server in after its computer was linked to the account, and ends the computer's older sessions. */
export async function createServerSession(
  store: Store,
  input: { accountId: string; machine: string; clientType: 'desktop' | 'mobile' | 'server'; ip: string },
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ session: AccountSession; bearerToken: string }> {
  const { accountId, machine } = input;
  const { session, bearerToken } = await createSession(store, accountId, input.clientType, input.ip, now, env, machine);
  const older = await mutate<ServerSessions, string[]>(store, listKey(machine), async current => {
    const ids = current?.ids ?? [];
    return { next: { accountId, since: now.toISOString(), ids: [...ids, session.id] }, result: ids };
  });
  await endListed(store, machine, older, now);
  return { session, bearerToken };
}

/** Ends the account's sessions of a computer. `unlinked`: it was unlinked just now, so no older session may take it again. */
export async function endServerSessions(store: Store, machine: string, accountId: string, unlinked: boolean, now = new Date()): Promise<void> {
  const ids = await mutate<ServerSessions, string[]>(store, listKey(machine), async current => {
    const listed = current?.ids ?? [];
    return unlinked ? { next: { accountId, since: now.toISOString(), ids: listed }, result: listed } : { keep: listed };
  });
  await endListed(store, machine, ids, now, accountId);
}

/** Whether the session belongs to another computer than the one the request is about. */
export const isForOtherMachine = (session: AccountSession, machine: string | null): boolean =>
  Boolean(session.machine && session.machine !== machine);

/**
 * Whether the request's session may speak for this computer. A session from before sessions had a computer gets this one,
 * once, when the computer is linked to its account (`linked`). A browser's session has no computer of its own.
 */
export async function claimMachine(
  store: Store,
  { session }: AuthenticatedAccount,
  machine: string,
  linked: boolean,
  now = new Date(),
): Promise<'ok' | 'other-machine' | 'ended'> {
  if (session.clientType === 'web') return 'ok';
  if (session.machine) return session.machine === machine ? 'ok' : 'other-machine';
  if (!linked) return 'ok';

  // The list first: a session on it that has no computer yet is simply tried again, one missing there could not be ended.
  const listed = await mutate<ServerSessions, boolean>(store, listKey(machine), async current => {
    if (current?.since && current.accountId === session.accountId && session.createdAt < current.since) return { keep: false };
    const ids = current?.ids ?? [];
    if (ids.includes(session.id)) return { keep: true };
    return { next: { accountId: current?.accountId ?? null, since: current?.since ?? null, ids: [...ids, session.id] }, result: true };
  });
  if (!listed) {
    await endListed(store, machine, [session.id], now);
    return 'ended';
  }
  return mutate<AccountSession, 'ok' | 'other-machine' | 'ended'>(store, sessionKey(session.id), async current => {
    if (!current || current.endedAt) return { keep: 'ended' };
    if (current.machine) return { keep: current.machine === machine ? 'ok' : 'other-machine' };
    return { next: { ...current, machine }, result: 'ok' };
  });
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
    const exp = await mutate<AccountSession, number | null>(store, sessionKey(auth.session.id), async current => {
      if (!current || current.endedAt || current.accountId !== auth.session.accountId || current.machine !== machine) return { keep: null };
      const end = Date.parse(current.expiresAt);
      if (end <= now.getTime()) return { keep: null };
      if (isFresh(end)) return { keep: end };
      const next = now.getTime() + SESSION_MS;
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
