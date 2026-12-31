// The owner's sign-in to the console: Google for one allowed account, short sessions, a fresh confirmation ("step-up")
// before important actions, and a record of them. The password path is in console-password.mts and can be removed there.
//
// Settings (README, "The owner's sign-in"):
//   OWNER_GOOGLE_SUB        the number of the one Google account which may sign in. Missing or not a number: Google is off.
//   CONSOLE_PASSWORD_LOGIN  "off" ends the password; empty or "on" keeps it. Any other word counts as "off".
// With neither set the console signs in as before (password, 30-day sessions); the step-up is needed in every case.
// With either set, sessions are short, and a session or confirmation carries a keyed hash of what it was given for
// (the Google account, or the password), so changing or removing that ends it.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { googleTokenErrorCode, hubSiteOrigin, verifyGoogleIdTokenWithMatcher } from './accounts.mts';
import { cookie, cookies, keyedHash, sign, unsign, SESSION_DAYS, TRUST_DAYS } from './auth.mts';
import { consoleCredentials, type Device, type Store } from './hub.mts';
import { safeEqualUtf8 } from './hvr-auth.mts';
import { mutate } from './ledger.mts';
import { notifyOwnerSignIn } from './notify.mts';

export type OwnerMethod = 'google' | 'password';

/** A short session ends after this long without the console being used, and in any case after OWNER_SESSION_MAX_MS. */
export const OWNER_SESSION_IDLE_MS = 60 * 60_000;
export const OWNER_SESSION_MAX_MS = 8 * 3600_000;
export const STEP_UP_MS = 5 * 60_000;
/** How long ago the owner may have typed their Google password for a step-up. */
export const STEP_UP_AUTH_AGE_SEC = 5 * 60;
const CLOCK_SKEW_SEC = 60;
export const TRANSACTION_MS = 10 * 60_000;

export const STEP_UP_COOKIE = 'hnmo_stepup';
export const TRANSACTION_COOKIE = 'hnmo_owner_tx';
export const CALLBACK_PATH = '/api/owner-auth/callback';
const STATE_PREFIX = 'owner-auth-state/';
const ENDED_PREFIX = 'owner-auth-ended/';

type Env = NodeJS.ProcessEnv;

export interface OwnerSettings {
  /** Google sign-in works only when all three are there. */
  google: { sub: string; clientId: string; clientSecret: string } | null;
  passwordOn: boolean;
  /** One of the settings above is used: short sessions, and the code from the app at every password sign-in. */
  strict: boolean;
  /** The password may be set for the first time (with Google used, only when the owner asked for the password). */
  passwordSetup: boolean;
}

export function ownerSettings(env: Env = process.env): OwnerSettings {
  const sub = (env.OWNER_GOOGLE_SUB ?? '').trim();
  const mode = (env.CONSOLE_PASSWORD_LOGIN ?? '').trim().toLowerCase();
  const clientId = (env.GOOGLE_CLIENT_ID ?? '').trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET ?? '').trim();
  const passwordOn = mode === '' || mode === 'on';
  return {
    google: /^\d{10,40}$/.test(sub) && clientId && clientSecret ? { sub, clientId, clientSecret } : null,
    passwordOn,
    strict: sub !== '' || mode !== '',
    passwordSetup: mode === 'on' || (mode === '' && sub === ''),
  };
}

export interface Session {
  k?: 'session';
  exp: number;
  /** The browser (devices/<id>); removing it ends its sessions. */
  d: string;
  /** The session's own id; missing in cookies from before the step-up. */
  sid?: string;
  /** The rest is only in short sessions: how it was made, what it depends on, and when it ends whatever happens. */
  m?: OwnerMethod;
  b?: string;
  max?: number;
}
interface StepUp { k: 'step-up'; exp: number; d: string; s: string; m: OwnerMethod; b: string }
interface Trust { k?: 'device'; exp: number; d: string }

export const sessionId = (session: Session): string =>
  session.sid ?? `old-${createHash('sha256').update(`${session.d}|${session.exp}`).digest('hex').slice(0, 40)}`;

/** What a session or confirmation depends on now; null when that way to sign in is off. */
export async function dependsOn(store: Store, method: unknown, settings = ownerSettings()): Promise<string | null> {
  if (method === 'google') return settings.google ? keyedHash('owner-google', settings.google.sub) : null;
  if (method !== 'password' || !settings.passwordOn) return null;
  const credentials = await consoleCredentials(store);
  return keyedHash('owner-password', `${credentials?.passwordHash ?? ''}|${credentials?.totpSecret ?? ''}`);
}

const stillValid = async (store: Store, method: unknown, given: unknown, settings: OwnerSettings): Promise<boolean> => {
  const now = await dependsOn(store, method, settings);
  return now !== null && typeof given === 'string' && safeEqualUtf8(given, now);
};

export async function signedIn(req: Request, store: Store, now = Date.now()): Promise<Session | null> {
  const session = unsign<Session>(cookies(req).hnmo_session);
  if (!session || (session.k !== undefined && session.k !== 'session') || typeof session.d !== 'string' || !(session.exp >= now)) return null;
  const settings = ownerSettings();
  if (session.max !== undefined) {
    if (!(session.max >= now) || !(await stillValid(store, session.m, session.b, settings))) return null;
  } else if (settings.strict) {
    return null; // a 30-day session from before the settings: sign in again
  }
  const [device, ended] = await Promise.all([store.get(`devices/${session.d}`), store.get(ENDED_PREFIX + sessionId(session))]);
  return device && !ended ? session : null;
}

export async function trustedDevice(req: Request, store: Store, now = Date.now()): Promise<string | null> {
  const trust = unsign<Trust>(cookies(req).hnmo_device);
  if (!trust || (trust.k !== undefined && trust.k !== 'device') || typeof trust.d !== 'string' || !(trust.exp >= now)) return null;
  return (await store.get(`devices/${trust.d}`)) ? trust.d : null;
}

const sessionCookie = (session: Session, base: string, now: number): string =>
  cookie('hnmo_session', sign(session), base, Math.max(0, Math.floor((session.exp - now) / 1000)));

/** The cookies of a new sign-in: the browser's trust and the session. */
export async function signInCookies(store: Store, method: OwnerMethod, device: string, base: string, now = Date.now()): Promise<string[]> {
  const settings = ownerSettings();
  const session: Session = { k: 'session', exp: now + SESSION_DAYS * 86_400_000, d: device, sid: randomUUID() };
  if (settings.strict || method === 'google') {
    const b = await dependsOn(store, method, settings);
    if (!b) throw new Error('this way to sign in is off');
    Object.assign(session, { exp: now + OWNER_SESSION_IDLE_MS, m: method, b, max: now + OWNER_SESSION_MAX_MS });
  }
  return [
    cookie('hnmo_device', sign({ k: 'device', exp: now + TRUST_DAYS * 86_400_000, d: device } satisfies Trust), base, TRUST_DAYS * 86_400),
    sessionCookie(session, base, now),
  ];
}

/** The renewed cookie of a session in use, or null when it needs none. A short session never goes past its `max`. */
export function renewedSession(session: Session, base: string, now = Date.now()): string | null {
  if (session.max !== undefined) {
    const exp = Math.min(now + OWNER_SESSION_IDLE_MS, session.max);
    return exp - session.exp < 5 * 60_000 ? null : sessionCookie({ ...session, exp }, base, now);
  }
  if (session.exp - now >= (SESSION_DAYS - 1) * 86_400_000) return null;
  return sessionCookie({ ...session, k: 'session', sid: sessionId(session), exp: now + SESSION_DAYS * 86_400_000 }, base, now);
}

/** Signing out ends the session itself, not only this browser's cookie. */
export async function endSession(store: Store, session: Session): Promise<void> {
  await store.setJSON(ENDED_PREFIX + sessionId(session), { expiresAt: new Date(session.max ?? Date.now() + SESSION_DAYS * 86_400_000).toISOString() });
}

/** A browser signed in: its record is made or brought up to date. Returns the id, and whether it is new. */
export async function rememberDevice(store: Store, known: string | null, userAgent: string, now = new Date()): Promise<{ id: string; isNew: boolean }> {
  const record = known ? (await store.get(`devices/${known}`, { type: 'json' })) as Device | null : null;
  if (record) {
    await store.setJSON(`devices/${record.id}`, { ...record, lastSeen: now.toISOString() });
    return { id: record.id, isNew: false };
  }
  const id = randomUUID();
  await store.setJSON(`devices/${id}`, { id, name: userAgent.trim().slice(0, 160) || 'browser', added: now.toISOString(), lastSeen: now.toISOString() } satisfies Device);
  return { id, isNew: true };
}

// --- Step-up ---------------------------------------------------------------------------------------------------------

export async function stepUpCookie(store: Store, method: OwnerMethod, device: string, session: string, base: string, now = Date.now()): Promise<string> {
  const b = await dependsOn(store, method);
  if (!b) throw new Error('this way to confirm is off');
  return cookie(STEP_UP_COOKIE, sign({ k: 'step-up', exp: now + STEP_UP_MS, d: device, s: session, m: method, b } satisfies StepUp), base, STEP_UP_MS / 1000);
}

/** Whether the owner confirmed in the last minutes, in this very session and browser. */
export async function hasStepUp(req: Request, store: Store, session: Session, now = Date.now()): Promise<boolean> {
  const proof = unsign<StepUp>(cookies(req)[STEP_UP_COOKIE]);
  if (!proof || proof.k !== 'step-up' || !(proof.exp >= now) || proof.exp > now + STEP_UP_MS + 1000) return false;
  if (proof.d !== session.d || proof.s !== sessionId(session)) return false;
  return stillValid(store, proof.m, proof.b, ownerSettings());
}

// --- Google ----------------------------------------------------------------------------------------------------------

interface Transaction {
  purpose: 'sign-in' | 'step-up';
  /** The browser which started, by the hash of the secret in its cookie. */
  browser: string;
  /** The allowed account at the start; a change in between refuses. */
  owner: string;
  device: string | null;
  session: string | null;
  expiresAt: string;
}

// The console's cookies are SameSite=Strict, so the browser does not send them when it comes back from Google. This one
// is Lax, lives ten minutes, is only sent to the callback, and only says which browser started.
const transactionCookie = (value: string, seconds: number): string =>
  `${TRANSACTION_COOKIE}=${encodeURIComponent(value)}; Path=${CALLBACK_PATH}; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;

// PKCE verifier and nonce come from the state and the browser's secret, so neither is stored.
const verifierOf = (state: string, secret: string) => keyedHash('owner-pkce', `${state}|${secret}`);
const nonceOf = (state: string, secret: string) => keyedHash('owner-nonce', `${state}|${secret}`);

/** Starts a sign-in (`session` null) or a step-up with Google: the address to go to and the cookie of this browser. */
export async function startGoogle(
  req: Request,
  store: Store,
  device: string | null,
  session: Session | null,
  now = Date.now(),
): Promise<{ url: string; cookie: string } | null> {
  const { google } = ownerSettings();
  if (!google) return null;
  const state = randomBytes(24).toString('base64url');
  const secret = randomBytes(32).toString('base64url');
  const record: Transaction = {
    purpose: session ? 'step-up' : 'sign-in',
    browser: keyedHash('owner-browser', secret),
    owner: keyedHash('owner-google', google.sub),
    device,
    session: session ? sessionId(session) : null,
    expiresAt: new Date(now + TRANSACTION_MS).toISOString(),
  };
  await store.setJSON(STATE_PREFIX + state, record, { onlyIfNew: true });
  const query = new URLSearchParams({
    client_id: google.clientId,
    redirect_uri: hubSiteOrigin(req) + CALLBACK_PATH,
    response_type: 'code',
    scope: 'openid email',
    state,
    nonce: nonceOf(state, secret),
    code_challenge: createHash('sha256').update(verifierOf(state, secret)).digest('base64url'),
    code_challenge_method: 'S256',
    prompt: 'select_account',
    // Asks for a fresh sign-in, and for `auth_time` in the answer. Whether Google did it is checked, not assumed.
    ...(session ? { max_age: '0', claims: JSON.stringify({ id_token: { auth_time: { essential: true } } }) } : {}),
  });
  return {
    url: `https://accounts.google.com/o/oauth2/v2/auth?${query}`,
    cookie: transactionCookie(sign({ k: 'owner-tx', s: state, b: secret, exp: now + TRANSACTION_MS }), TRANSACTION_MS / 1000),
  };
}

export type GoogleOutcome =
  | { ok: true; purpose: Transaction['purpose']; device: string | null; session: string | null }
  /** `known`: a browser which had started came back, so it is worth a line in the record. */
  | { ok: false; reason: string; known: boolean; purpose?: Transaction['purpose']; device?: string | null };

/** Google sent the browser back: every check must pass, and the state works once. */
export async function finishGoogle(req: Request, store: Store, send: typeof fetch = fetch, now = Date.now()): Promise<GoogleOutcome> {
  const query = new URL(req.url).searchParams;
  const state = query.get('state') ?? '';
  const tx = unsign<{ k?: string; s?: string; b?: string; exp?: number }>(cookies(req)[TRANSACTION_COOKIE]);
  if (!/^[A-Za-z0-9_-]{32}$/.test(state) || tx?.k !== 'owner-tx' || typeof tx.b !== 'string' || !(Number(tx.exp) >= now)
    || !safeEqualUtf8(String(tx.s), state)) return { ok: false, reason: 'state', known: false };

  // Used up before anything else, so that the same answer can't be played twice.
  const record = await mutate<Transaction & { used?: true }, Transaction | null>(store, STATE_PREFIX + state, async (current) =>
    !current || current.used || !(Date.parse(current.expiresAt) >= now) ? { keep: null } : { next: { ...current, used: true }, result: current });
  if (!record || !safeEqualUtf8(record.browser, keyedHash('owner-browser', tx.b))) return { ok: false, reason: 'state', known: false };
  const { purpose, device } = record;
  const refuse = (reason: string): GoogleOutcome => ({ ok: false, reason, known: true, purpose, device });

  const { google } = ownerSettings();
  if (!google || !safeEqualUtf8(record.owner, keyedHash('owner-google', google.sub))) return refuse('changed');
  if (query.has('error')) return refuse('cancelled');
  const code = query.get('code') ?? '';
  if (!code || code.length > 2048) return refuse('code');

  let idToken: unknown;
  try {
    const res = await send('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: google.clientId,
        client_secret: google.clientSecret,
        code,
        code_verifier: verifierOf(state, tx.b),
        grant_type: 'authorization_code',
        redirect_uri: hubSiteOrigin(req) + CALLBACK_PATH,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.warn(`[owner-auth] google token exchange failed: http ${res.status} ${await googleTokenErrorCode(res)}`);
      return refuse('exchange');
    }
    idToken = ((await res.json()) as { id_token?: unknown }).id_token;
  } catch {
    return refuse('exchange');
  }

  const nonce = nonceOf(state, tx.b);
  const claims = await verifyGoogleIdTokenWithMatcher(idToken, google.clientId, (raw) => safeEqualUtf8(raw, nonce), send, new Date(now));
  if (!claims) return refuse('id-token');
  // The account's number decides, never the e-mail. Compared as keyed hashes: same length, constant time.
  if (!safeEqualUtf8(keyedHash('owner-google', claims.sub), record.owner)) return refuse('wrong-account');
  if (purpose === 'step-up') {
    const age = claims.authTime === undefined ? NaN : now / 1000 - claims.authTime;
    if (!(age <= STEP_UP_AUTH_AGE_SEC && age >= -CLOCK_SKEW_SEC)) return refuse(Number.isNaN(age) ? 'no-auth-time' : 'old-auth-time');
  }
  return { ok: true, purpose, device, session: record.session };
}

export const clearTransaction = (): string => transactionCookie('', 0);

// --- The record ------------------------------------------------------------------------------------------------------

export interface OwnerAuditEntry {
  id: string;
  at: string;
  event: 'sign-in' | 'sign-in-refused' | 'step-up' | 'step-up-refused' | 'action';
  method?: OwnerMethod;
  device?: string;
  /** Why it was refused, as a word. */
  reason?: string;
  newDevice?: true;
  /** The action, what it was about (a version, a licence or a computer), and the answer's status when it was done. */
  action?: string;
  target?: string;
  status?: number;
}

// Refused tries have a list of their own: a stranger can fill that one, never push the owner's entries out.
const AUDIT_KEY = 'audit/owner-console';
const REFUSED_KEY = 'audit/owner-console-refused';
const AUDIT_MAX = 500;
const REFUSED_MAX = 100;

/** Writes one line. No tokens, e-mail, address or account number. A failure is logged and changes nothing else. */
export async function ownerAudit(store: Store, entry: Omit<OwnerAuditEntry, 'id' | 'at'>): Promise<string> {
  const line: OwnerAuditEntry = { id: randomUUID(), at: new Date().toISOString(), ...entry };
  const refused = entry.event === 'sign-in-refused';
  try {
    await mutate<OwnerAuditEntry[], null>(store, refused ? REFUSED_KEY : AUDIT_KEY, async (list) =>
      ({ next: [line, ...(Array.isArray(list) ? list : [])].slice(0, refused ? REFUSED_MAX : AUDIT_MAX), result: null }));
  } catch (err) {
    console.error('owner-audit', err instanceof Error ? err.name : 'failed');
  }
  return line.id;
}

/** The action is done: its line gets the status. */
export async function ownerAuditDone(store: Store, id: string, status: number): Promise<void> {
  try {
    await mutate<OwnerAuditEntry[], null>(store, AUDIT_KEY, async (list) => Array.isArray(list) && list.some((e) => e.id === id)
      ? { next: list.map((e) => (e.id === id ? { ...e, status } : e)), result: null }
      : { keep: null });
  } catch (err) {
    console.error('owner-audit', err instanceof Error ? err.name : 'failed');
  }
}

export async function listOwnerAudit(store: Store, max = 100): Promise<OwnerAuditEntry[]> {
  const lists = await Promise.all([AUDIT_KEY, REFUSED_KEY].map(async (key) => {
    const list = (await store.get(key, { type: 'json' })) as OwnerAuditEntry[] | null;
    return Array.isArray(list) ? list : [];
  }));
  return lists.flat().sort((a, b) => b.at.localeCompare(a.at)).slice(0, max);
}

/** What an action was about, for the record: a version, licence, computer or key; never what was typed freely. */
export function auditTarget(body: Record<string, unknown>): string | undefined {
  const parts = ['tag', 'licence', 'machine', 'order', 'accountId', 'purpose', 'season', 'id', 'action', 'decision', 'kind']
    .map((key) => body[key])
    .filter((v): v is string => typeof v === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(v));
  if (Array.isArray(body.machines)) parts.push(`${body.machines.length} machines`);
  return parts.length ? parts.join(' ') : undefined;
}

/** A sign-in was refused: one line, and an alert within its limits. */
export async function signInRefused(store: Store, method: OwnerMethod, reason: string, device?: string | null): Promise<void> {
  await ownerAudit(store, { event: 'sign-in-refused', method, reason, ...(device ? { device } : {}) });
  await notifyOwnerSignIn(store, 'refused');
}

/** A sign-in worked: one line, and an alert when the browser is new. */
export async function signInDone(store: Store, method: OwnerMethod, device: { id: string; isNew: boolean }): Promise<void> {
  await ownerAudit(store, { event: 'sign-in', method, device: device.id, ...(device.isNew ? { newDevice: true as const } : {}) });
  if (device.isNew) await notifyOwnerSignIn(store, 'new-device');
}

/** Old transactions and ended sessions go (daily job). */
export async function cleanupOwnerAuth(store: Store, now = new Date()): Promise<number> {
  let removed = 0;
  for (const prefix of [STATE_PREFIX, ENDED_PREFIX]) {
    const { blobs } = await store.list({ prefix });
    for (const blob of blobs) {
      const record = (await store.get(blob.key, { type: 'json' })) as { expiresAt?: string } | null;
      if (record?.expiresAt && Date.parse(record.expiresAt) >= now.getTime()) continue;
      await store.delete(blob.key);
      removed++;
    }
  }
  return removed;
}
