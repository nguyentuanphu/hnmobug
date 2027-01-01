// Netlify Function: Hub Host Account Portal & Claim Linking (tracker i122).
// Serves: GET /account, GET /account/claim, GET /api/account/me, POST /api/account/link-server,
// GET /account?confirm=computer with GET/POST /api/account/confirm-computer, POST /api/account/trial-claim, GET /api/account/licence/:id, DELETE /api/account/me.
import { createHash } from 'node:crypto';
import { HOST_POLICY_SECONDS, hostPolicy } from './host-policy.mts';
import {
  ACCOUNT_COOKIE,
  ACCOUNT_SESSION_DAYS,
  ACCOUNT_SIGNED_IN_COOKIE,
  RECENT_AUTH_WINDOW_MS,
  accountEmail,
  accountSignedInHintCookie,
  appendAccountCookies,
  hubSiteOrigin,
  issueAccountClaimToken,
  maskEmail,
  openAccountText,
  passesAccountCsrf,
  readAuthenticatedAccount,
  sanitizeNextPath,
  type AccountRecord,
  type AccountSession,
  type AuthenticatedAccount,
} from '../lib/accounts.mts';
import { cookies } from '../lib/auth.mts';
import { sydneyDay } from '../lib/day.mts';
import { accountPortalPage, claimServerPage, confirmComputerPage, type InitialPortalAccount } from '../lib/account-pages.mts';
import { confirmComputer, confirmViews } from '../lib/computer-confirm.mts';
import { consumeStepUpToken, issueStepUpToken, type HubMachineMoveRequest } from '../lib/step-up.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import { mutate, TransientError } from '../lib/ledger.mts';
import { deleteAccountDownloads } from '../lib/gated-downloads.mts';
import { clientIp, countOnce, hub, json, type LicenceRecord, type RequestRecord, type Store } from '../lib/hub.mts';
import {
  isLinkedTo,
  issueAccountHostLinkReceipt,
  readHostLink,
  readMachineOwnerHint,
  refreshHostLinkReceipt,
  revokeLinksForAccount,
  unlinkHostLink,
} from '../lib/host-links.mts';
import { readAcceptances, storeAcceptances } from '../lib/host-agreement.mts';
import { cleanFolder, wipeAccountHostIps } from '../lib/limits.mts';
import { cleanMachine } from '../lib/report.mts';
import { upsertReferralLinkRecord } from '../lib/referral-timegate-entitlement.mts';
import { notifyOwnerNewHost, resolveOwnerAlertsConfig } from '../lib/download-analytics-and-owner-alerts.mts';
import { claimMachine, endedSessionAccount, isForOtherServer, renewSession } from '../lib/server-sessions.mts';
import { licenceForLinkedHost } from '../lib/shop.mts';
import { turnstileSiteKey, verifyTurnstile } from '../lib/turnstile.mts';

const html = (body: string, status = 200, extraHeaders?: HeadersInit) => {
  const headers = new Headers(extraHeaders);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Robots-Tag', 'noindex');
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(body, { status, headers });
};

const CONFIRM_COMPUTER_PATH = '/account?confirm=computer';

/** Owner, 20 Dec 2026: self-service Hub account deletion is off (Support handles requests). Tests turn it on with HNMO_ACCOUNT_SELF_DELETE=1. */
const selfDeleteEnabled = (): boolean => process.env.HNMO_ACCOUNT_SELF_DELETE === '1';

/** Enough for a server that asks again every hour; records are never deleted, so a broken one must not fill the store. */
const AGREEMENT_SENDS_PER_DAY = 48;
/** Refuses a session which belongs to another computer or folder or was ended; null: it may speak for this one. */
async function refusedFor(store: Store, auth: AuthenticatedAccount, machine: string, folder: unknown, now: Date): Promise<Response | null> {
  const claim = await claimMachine(store, auth, machine, cleanFolder(folder), isLinkedTo(await readHostLink(store, machine), auth.account.id), now);
  if (claim === 'other-machine' || claim === 'other-folder') return json({ error: claim }, 403);
  return claim === 'ended' ? json({ error: 'sign-in-required' }, 401) : null;
}

/**
 * The answer to a request without a sign-in: 401, but a server whose session ended because its computer was unlinked is told
 * exactly that (the link's revision), since it drops its local link only then.
 */
async function signInRequired(req: Request, store: Store, machineRaw: unknown, now: Date, status: 200 | 409): Promise<Response> {
  const machine = cleanMachine(machineRaw);
  const accountId = machine ? await endedSessionAccount(req, store, machine, now) : null;
  const link = machine && accountId ? await readHostLink(store, machine) : null;
  if (!machine || !accountId || isLinkedTo(link, accountId)) return json({ error: 'sign-in-required' }, 401);
  const rev = link?.rev ?? 0;
  return status === 200 ? json({ linked: false, machine, rev }) : json({ error: 'not-linked', linked: false, rev }, 409);
}

async function machineInBody(req: Request): Promise<unknown> {
  const raw = await req.text();
  if (raw.length > 20_000) return null;
  try {
    return (JSON.parse(raw) as { machine?: unknown } | null)?.machine;
  } catch {
    return null;
  }
}

async function tryBindReferralFromPortal(
  store: Store,
  auth: AuthenticatedAccount,
  machine: string,
  body: Record<string, unknown>,
  now: Date,
): Promise<{ ok: true; record?: unknown } | { ok: false; error: string } | null> {
  let referrerMachine = cleanMachine(body.referrerMachineId);
  if (!referrerMachine && typeof body.referralCode === 'string') {
    const code = body.referralCode.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (code) {
      const dirEntry = (await store.get(`directory-codes/${code}`, { type: 'json' })) as { machine?: string } | null;
      referrerMachine = cleanMachine(dirEntry?.machine);
    }
  }
  if (!referrerMachine) return null;
  const referrerLink = await readHostLink(store, referrerMachine);
  const referrerAccount =
    referrerLink?.accountId && referrerLink.active !== false && !referrerLink.disabled && !referrerLink.deleted
      ? ((await store.get(`accounts/${referrerLink.accountId}`, { type: 'json' })) as AccountRecord | null)
      : null;
  const referrerGoogleVerified = Boolean(
    referrerAccount && (referrerAccount.googleSubHash || referrerAccount.verifiedMethods?.includes('google')),
  );
  const referredGoogleVerified = Boolean(
    auth.account.googleSubHash || auth.account.verifiedMethods?.includes('google'),
  );
  const referrerGoogleIdHash = createHash('sha256')
    .update(referrerLink?.accountId ?? referrerMachine)
    .digest('hex')
    .slice(0, 16);
  const referredGoogleIdHash = createHash('sha256')
    .update(auth.account.id)
    .digest('hex')
    .slice(0, 16);
  return upsertReferralLinkRecord(store, {
    referrerMachineId: referrerMachine,
    referredMachineId: machine,
    referrerGoogleIdHash,
    referredGoogleIdHash,
    referrerGoogleVerified,
    referredGoogleVerified,
    now,
  });
}

export default async (req: Request, context: { ip?: string } = {}) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  const now = new Date();
  const origin = hubSiteOrigin(req);
  const hostname = new URL(origin).hostname;
  const ip = clientIp(req, context);
  const googleEnabled = Boolean((process.env.GOOGLE_CLIENT_ID || '').trim() && (process.env.GOOGLE_CLIENT_SECRET || '').trim());

  if (path === '/account' && req.method === 'GET') {
    // The admin panel sends a host here when the server's computer changed (a new installation, a new part).
    if (url.searchParams.get('confirm') === 'computer') {
      const auth = await readAuthenticatedAccount(req, store, now);
      if (!auth) return html(accountPortalPage({ turnstileSiteKey: turnstileSiteKey(), googleEnabled, nextPath: CONFIRM_COMPUTER_PATH, initialAccount: { signedIn: false, account: null } }));
      const email = auth.account.emailSealed ? openAccountText(auth.account.emailSealed) : '';
      return html(confirmComputerPage({ maskedEmail: email ? maskEmail(email) : '' }));
    }
    const nextPath = sanitizeNextPath(url.searchParams.get('next')) ?? undefined;
    const reqCookies = cookies(req);
    const hasSessionCookie = Boolean(reqCookies[ACCOUNT_COOKIE]);
    const hasHint = reqCookies[ACCOUNT_SIGNED_IN_COOKIE] === '1';
    const auth = hasSessionCookie ? await readAuthenticatedAccount(req, store, now) : null;
    const initialAccount: InitialPortalAccount = auth
      ? {
          signedIn: true,
          account: {
            id: auth.account.id,
            maskedEmail: (() => {
              const emailText = auth.account.emailSealed ? openAccountText(auth.account.emailSealed) : '';
              return emailText ? maskEmail(emailText) : '***';
            })(),
            authMethods: auth.account.verifiedMethods,
          },
        }
      : { signedIn: false, account: null };
    const headers = new Headers();
    if (auth && !hasHint) headers.append('Set-Cookie', accountSignedInHintCookie(true, ACCOUNT_SESSION_DAYS * 86400, origin));
    else if (!auth && (hasSessionCookie || hasHint)) {
      appendAccountCookies(headers, '', 0, origin);
    }
    return html(accountPortalPage({ turnstileSiteKey: turnstileSiteKey(), googleEnabled, nextPath, initialAccount }), 200, headers);
  }

  if (path === '/account/claim' && req.method === 'GET') {
    const auth = await readAuthenticatedAccount(req, store, now);
    const machine = cleanMachine(url.searchParams.get('machine')) ?? '';
    const folder = cleanFolder(url.searchParams.get('folder') ?? '');
    const requestId = (url.searchParams.get('request') || '').trim().slice(0, 60);
    const email = auth?.account.emailSealed ? openAccountText(auth.account.emailSealed) : '';
    return html(claimServerPage({
      machine,
      folder,
      requestId,
      signedIn: Boolean(auth),
      maskedEmail: email ? maskEmail(email) : undefined,
    }));
  }

  if (path === '/api/account/me' && req.method === 'GET') {
    const reqCookies = cookies(req);
    const hasSessionCookie = Boolean(reqCookies[ACCOUNT_COOKIE]);
    const hasHint = reqCookies[ACCOUNT_SIGNED_IN_COOKIE] === '1';
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) {
      if (hasSessionCookie || hasHint) {
        const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        appendAccountCookies(headers, '', 0, origin);
        return new Response(JSON.stringify({ signedIn: false, account: null, licences: [] }), { status: 200, headers });
      }
      return json({ signedIn: false, account: null, licences: [] });
    }

    const { account } = auth;
    const emailText = account.emailSealed ? openAccountText(account.emailSealed) : '';
    const trialRecord = (await store.get(`trials-accounts/${account.id}`, { type: 'json' })) as { at?: string } | null;
    const linked = (await store.get(`account-licences/${account.id}`, { type: 'json' })) as { licenceIds?: string[] } | null;
    const licences = [];
    const linkedMachines = new Set<string>();
    for (const lid of linked?.licenceIds ?? []) {
      const rec = (await store.get(`licences/${lid}`, { type: 'json' })) as LicenceRecord | null;
      if (rec) {
        if (rec.machine) linkedMachines.add(rec.machine.toLowerCase());
        licences.push({
          id: rec.id,
          licensee: rec.licensee,
          maxPlayers: rec.maxPlayers,
          expires: rec.expires,
          machine: rec.machine,
          revoked: Boolean(rec.revoked),
        });
      }
    }
    const accountHostIndex = (await store.get(`account-host-links/${account.id}`, { type: 'json' })) as { machines?: string[] } | null;
    for (const m of accountHostIndex?.machines ?? []) {
      const hl = await readHostLink(store, m);
      if (hl && hl.accountId === account.id && hl.active !== false && !hl.disabled && !hl.deleted && !hl.revokedAt && hl.machine) {
        linkedMachines.add(hl.machine.toLowerCase());
      }
    }
    const hostLinks = await store.list({ prefix: 'host-links/' });
    for (const b of hostLinks.blobs) {
      const hl = (await store.get(b.key, { type: 'json' })) as {
        accountId?: string;
        machine?: string;
        active?: boolean;
        disabled?: boolean;
        deleted?: boolean;
        revokedAt?: string;
      } | null;
      if (hl && hl.accountId === account.id && hl.active !== false && !hl.disabled && !hl.deleted && !hl.revokedAt && hl.machine) {
        linkedMachines.add(hl.machine.toLowerCase());
      }
    }
    const linkedHosts: Array<{
      hostId: string;
      serverName: string;
      status: 'online' | 'offline';
      playerCount: number;
      cpuPercent: number;
      ramMb: number;
      uptimeSeconds: number;
      activeSeasons: string[];
    }> = [];
    const nowMs = now.getTime();
    for (const m of linkedMachines) {
      const h = (await store.get(`hosts/${m}`, { type: 'json' })) as {
        machine?: string;
        lastSeenAt?: string;
        latest?: {
          game?: { name?: string; players?: number; cpuPercent?: number; ramMb?: number; uptimeSeconds?: number; seasons?: string[] };
          seasons?: string[];
        };
      } | null;
      const lastMs = h?.lastSeenAt ? Date.parse(h.lastSeenAt) : NaN;
      const isOnline = Number.isFinite(lastMs) && nowMs - lastMs <= 15 * 60_000;
      linkedHosts.push({
        hostId: m,
        serverName: h?.latest?.game?.name?.trim() || m,
        status: isOnline ? 'online' : 'offline',
        playerCount: Number(h?.latest?.game?.players ?? 0),
        cpuPercent: Number(h?.latest?.game?.cpuPercent ?? 0),
        ramMb: Number(h?.latest?.game?.ramMb ?? 0),
        uptimeSeconds: Number(h?.latest?.game?.uptimeSeconds ?? 0),
        activeSeasons: Array.isArray(h?.latest?.game?.seasons)
          ? h.latest.game.seasons
          : Array.isArray(h?.latest?.seasons) ? h.latest.seasons : ['s6'],
      });
    }
    const mePayload = {
      signedIn: true,
      account: {
        id: account.id,
        maskedEmail: emailText ? maskEmail(emailText) : '***',
        displayName: account.displayName,
        authMethods: account.verifiedMethods,
        trialEligible: !trialRecord,
        trialUsedAt: trialRecord?.at ?? null,
      },
      licences,
      linkedHosts,
    };
    if (!hasHint) {
      return json(mePayload, 200, { 'Set-Cookie': accountSignedInHintCookie(true, ACCOUNT_SESSION_DAYS * 86400, origin) });
    }
    return json(mePayload);
  }

  if (path === '/api/account/step-up' && req.method === 'POST') {
    if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return json({ error: 'sign-in-required' }, 401);
    const raw = await req.text();
    if (raw.length > 8192) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown> | null;
    try {
      body = JSON.parse(raw) as Record<string, unknown> | null;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }
    const purpose = body?.purpose ?? 'machine-move';
    if (purpose !== 'machine-move') return json({ error: 'unsupported-purpose' }, 400);
    const ref = typeof body?.ref === 'string' ? body.ref : '';
    if (!/^[0-9a-f]{32}$/.test(ref)) return json({ error: 'ref-required' }, 400);
    const limit = await consumeRateLimit(store, `step-up/${auth.account.id}`, 20, 3600_000, now);
    if (!limit.allowed) return json({ error: 'rate-limited', retryAfterSeconds: limit.retryAfterSeconds }, 429);
    const issued = await issueStepUpToken(store, auth, ref, now);
    if (!issued.ok) {
      return json({ error: issued.error }, issued.error === 'recent-auth-required' ? 403 : 400);
    }
    return json({ ok: true, stepUpToken: issued.stepUpToken, expiresAt: issued.expiresAt });
  }

  if (path === '/api/account/confirm-computer' && (req.method === 'GET' || req.method === 'POST')) {
    if (req.method === 'POST' && !passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return json({ error: 'sign-in-required' }, 401);
    try {
      let result: string | undefined;
      if (req.method === 'POST') {
        const raw = await req.text();
        if (raw.length > 8192) return json({ error: 'too-big' }, 413);
        let body: Partial<HubMachineMoveRequest> | null;
        try {
          body = JSON.parse(raw) as Partial<HubMachineMoveRequest> | null;
        } catch {
          return json({ error: 'invalid-json' }, 400);
        }
        const ref = typeof body?.ref === 'string' ? body.ref : '';
        if (!/^[0-9a-f]{32}$/.test(ref)) return json({ error: 'ref-required' }, 400);
        const limit = await consumeRateLimit(store, `confirm-computer/${auth.account.id}`, 20, 3600_000, now);
        if (!limit.allowed) return json({ error: 'rate-limited', retryAfterSeconds: limit.retryAfterSeconds }, 429, { 'Retry-After': String(limit.retryAfterSeconds) });
        const stepUp = await consumeStepUpToken(store, auth.account.id, body?.stepUpToken, ref, now);
        if (!stepUp.ok) {
          return json({ error: stepUp.reason === 'step-up-required' ? 'step-up-required' : 'step-up-invalid', reason: stepUp.reason }, 403);
        }
        result = await confirmComputer(store, auth.account.id, ref, now);
      }
      return json({ ok: true, ...(result ? { result } : {}), licences: await confirmViews(store, auth.account.id, now) });
    } catch (err) {
      if (err instanceof TransientError) return json({ error: 'busy', retryAfterSeconds: 5 }, 503);
      throw err;
    }
  }

  if (path === '/api/account/host-link' && req.method === 'GET') {
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return signInRequired(req, store, url.searchParams.get('machine'), now, 200);
    const machine = cleanMachine(url.searchParams.get('machine'));
    if (!machine) return json({ error: 'machine-required' }, 400);
    const refused = await refusedFor(store, auth, machine, url.searchParams.get('folder'), now);
    if (refused) return refused;
    const rec = await readHostLink(store, machine);
    const linked = isLinkedTo(rec, auth.account.id);
    return json({
      linked,
      machine,
      rev: rec?.rev ?? 0,
      ...(linked ? { accountId: rec!.accountId, linkedAt: rec!.createdAt, updatedAt: rec!.updatedAt } : {}),
    });
  }

  if (path === '/api/account/host-link/refresh' && req.method === 'POST') {
    if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return signInRequired(req, store, await machineInBody(req), now, 409);
    const raw = await req.text();
    if (raw.length > 8192) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown>;
    try {
      body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }
    const machine = cleanMachine(body.machine);
    if (!machine) return json({ error: 'machine-required' }, 400);
    const refused = await refusedFor(store, auth, machine, body.folder, now);
    if (refused) return refused;
    const legacyMachine = body.legacyMachine !== undefined ? cleanMachine(body.legacyMachine) : undefined;
    const folder = body.folder !== undefined ? (cleanFolder(body.folder) || null) : undefined;
    const nonce = typeof body.nonce === 'string' && /^[A-Za-z0-9._~-]{8,128}$/.test(body.nonce) ? body.nonce : undefined;
    const refreshed = await refreshHostLinkReceipt(store, { account: auth.account, machine, legacyMachine, folder, nonce, now });
    if (refreshed.status === 'key-unavailable') {
      return json({ error: 'host-link-unavailable' }, 503);
    }
    if (refreshed.status === 'disabled') {
      return json({ error: 'account-disabled', linked: false, rev: refreshed.rev }, 403);
    }
    if (refreshed.status !== 'ok') {
      return json({ error: 'not-linked', linked: false, rev: refreshed.rev }, 409);
    }
    return json({ ok: true, hostLink: refreshed.hostLink });
  }

  // A linked server fetches its own licence, new or changed, without a request (1.0.9).
  if (path === '/api/account/host-licence' && req.method === 'POST') {
    if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return signInRequired(req, store, await machineInBody(req), now, 409);
    const raw = await req.text();
    if (raw.length > 20_000) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown>;
    try {
      body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }
    const machine = cleanMachine(body?.machine);
    if (!machine) return json({ error: 'machine-required' }, 400);
    const refused = await refusedFor(store, auth, machine, body.folder, now);
    if (refused) return refused;
    if (!isLinkedTo(await readHostLink(store, machine), auth.account.id)) return json({ error: 'not-linked' }, 409);
    const have = typeof body.haveId === 'string' && Number.isSafeInteger(body.haveRevision)
      ? { id: body.haveId, revision: body.haveRevision as number } : null;
    const answer = await licenceForLinkedHost(store, { machine, accountId: auth.account.id }, have, now);
    // The server keeps the new token, so its sign-in never ends while it asks at least every second week.
    const accountToken = await renewSession(store, auth, machine, now);
    // The console's switches come with it, so that one question brings both; the licence never waits for them.
    const featurePolicy = await hostPolicy(store, machine, cleanMachine(body.legacyMachine), now).catch(() => null);
    return json({ ok: true, ...answer, ...(accountToken ? { accountToken } : {}), ...(featurePolicy ? { featurePolicy } : {}), retryAfterSeconds: HOST_POLICY_SECONDS });
  }

  // A linked server hands in the evidence that its host accepted the host agreement (1.0.9).
  if (path === '/api/account/host-agreement' && req.method === 'POST') {
    if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return json({ error: 'sign-in-required' }, 401);
    const raw = await req.text();
    if (raw.length > 20_000) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown>;
    try {
      body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }
    const machine = cleanMachine(body?.machine);
    if (!machine) return json({ error: 'machine-required' }, 400);
    const wrongServer = await refusedFor(store, auth, machine, body.folder, now);
    if (wrongServer) return wrongServer;
    const read = readAcceptances(body.acceptances);
    if (!read) return json({ error: 'invalid-acceptances' }, 400);
    const link = await readHostLink(store, machine);
    if (!link || !link.active || link.disabled || link.deleted || link.accountId !== auth.account.id) return json({ error: 'not-linked' }, 409);
    if (!(await countOnce(store, `limits/${sydneyDay()}/host-agreement/m-${machine}`, AGREEMENT_SENDS_PER_DAY))) return json({ error: 'limit' }, 429);
    const stored = await storeAcceptances(store, { accountId: auth.account.id, machine }, read.good, now);
    // An id in use elsewhere gets the neutral reason: nothing is said about whose it is.
    const refused = [...read.refused, ...new Set(read.good.map((a) => a.id))].map((r) => typeof r === 'string' ? { id: r, reason: 'not-accepted' } : r);
    return json({ ok: true, stored, refused: refused.filter((r) => !stored.includes(r.id?.toLowerCase() ?? '')) });
  }

  if (path === '/api/account/unlink-server' && req.method === 'POST') {
    if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return json({ error: 'sign-in-required' }, 401);
    const raw = await req.text();
    if (raw.length > 8192) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown>;
    try {
      body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }
    const machine = cleanMachine(body.machine);
    if (!machine) return json({ error: 'machine-required' }, 400);
    const refused = await refusedFor(store, auth, machine, body.folder, now);
    if (refused) return refused;
    const outcome = await unlinkHostLink(store, auth.account.id, machine, now);
    if (outcome.forbidden) return json({ error: 'forbidden' }, 403);
    if (outcome.disabled) return json({ error: 'account-disabled' }, 403);
    return json({ ok: true, unlinked: outcome.unlinked, rev: outcome.rev });
  }

  if ((path === '/api/account/link-server' || path === '/api/account/trial-claim') && req.method === 'POST') {
    if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return json({ error: 'sign-in-required' }, 401);

    const raw = await req.text();
    if (raw.length > 8192) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }

    if (path === '/api/account/trial-claim') {
      const turnstile = await verifyTurnstile(store, body.turnstileToken, 'trial_claim', hostname, ip, now);
      if (!turnstile.ok) return json({ error: 'bot-check-failed' }, 403);
    }

    const machine = cleanMachine(body.machine);
    const folder = cleanFolder(body.folder);
    const requestId = typeof body.request === 'string' && /^[A-Za-z0-9_-]{4,60}$/.test(body.request.trim())
      ? body.request.trim() : null;
    if (!machine || !folder) return json({ error: 'machine-and-folder-required' }, 400);
    const refused = await refusedFor(store, auth, machine, body.folder, now);
    if (refused) return refused;

    if (requestId) {
      // What is paid with this request goes to its account: the first account stays, and a computer linked to another one is left alone.
      const link = await readHostLink(store, machine);
      const isOthers = !!link && link.active && !link.disabled && !link.deleted && link.accountId !== auth.account.id;
      if (!isOthers) {
        await mutate<RequestRecord, void>(store, `requests/${requestId}`, async cur =>
          cur && cur.machine === machine && cur.status === 'open' && (!cur.accountId || cur.accountId === auth.account.id)
            ? { next: { ...cur, accountId: auth.account.id, folder }, result: undefined } : { keep: undefined });
      }
    }

    const accountClaim = await issueAccountClaimToken(store, auth.account, machine, folder, requestId, now);
    if (path === '/api/account/link-server') {
      const legacyMachine = cleanMachine(body.legacyMachine);
      const hadPriorLink = Boolean(await readHostLink(store, machine));
      const issued = await issueAccountHostLinkReceipt(store, { account: auth.account, machine, legacyMachine, folder, now });
      if (!issued.ok) {
        if (issued.reason === 'account-disabled') return json({ error: 'account-disabled' }, 403);
        if (issued.reason === 'machine-owned' && body.requireHostLink === true) {
          const hint = await readMachineOwnerHint(store, machine, auth.account.id);
          return json({ error: 'machine-owned', ...(hint ?? {}) }, 403);
        }
        if (issued.reason === 'key-unavailable' && body.requireHostLink === true) {
          return json({ error: 'host-link-unavailable' }, 503);
        }
        return json({ ok: true, accountClaim });
      }
      const referralResult = await tryBindReferralFromPortal(store, auth, machine, body, now).catch(() => null);
      if (!hadPriorLink) {
        await notifyOwnerNewHost(resolveOwnerAlertsConfig(process.env), {
          hostName: folder || machine,
          email: accountEmail(auth.account) ?? undefined,
          region: typeof body.region === 'string' && body.region.trim() ? body.region.trim().slice(0, 16) : 'ZZ',
          hostId: machine,
          at: now.toISOString(),
        }).catch(() => null);
      }
      return json({ ok: true, accountClaim, hostLink: issued.hostLink, ...(referralResult ? { referral: referralResult } : {}) });
    }
    return json({ ok: true, accountClaim });
  }

  if (path === '/api/account/referral-claim' && req.method === 'POST') {
    if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return json({ error: 'sign-in-required' }, 401);
    const raw = await req.text();
    if (raw.length > 4096) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }
    const machine = cleanMachine(body.machine);
    if (!machine) return json({ error: 'machine-required' }, 400);
    const link = await readHostLink(store, machine);
    if (!isLinkedTo(link, auth.account.id)) return json({ error: 'not-linked' }, 403);
    const referralResult = await tryBindReferralFromPortal(store, auth, machine, body, now);
    if (!referralResult) return json({ error: 'referrer-required' }, 400);
    if (!referralResult.ok) return json({ error: referralResult.error }, 400);
    return json({ ok: true, referral: referralResult.record });
  }

  if (path.startsWith('/api/account/licence/') && req.method === 'GET') {
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return json({ error: 'sign-in-required' }, 401);
    const id = decodeURIComponent(path.slice('/api/account/licence/'.length));
    const linked = (await store.get(`account-licences/${auth.account.id}`, { type: 'json' })) as { licenceIds?: string[] } | null;
    if (!linked?.licenceIds?.includes(id)) return json({ error: 'not-found' }, 404);
    const rec = (await store.get(`licences/${id}`, { type: 'json' })) as LicenceRecord | null;
    if (!rec) return json({ error: 'not-found' }, 404);
    if (rec.machine && isForOtherServer(auth.session, rec.machine)) return json({ error: 'other-machine' }, 403);
    return new Response(rec.file, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="license.hnmo"',
        'Cache-Control': 'no-store',
      },
    });
  }

  if (path === '/api/account/me' && req.method === 'DELETE') {
    // Owner, 20 Dec 2026: hosts cannot delete their Hub account themselves; deletion is by request via Support.
    if (!selfDeleteEnabled()) return json({ error: 'self-delete-disabled' }, 403);
    if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store, now);
    if (!auth) return json({ error: 'sign-in-required' }, 401);

    const raw = await req.text();
    let body: { confirm?: string } = {};
    try {
      body = raw ? JSON.parse(raw) as { confirm?: string } : {};
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }
    if (body.confirm !== 'DELETE') return json({ error: 'confirm-required' }, 400);

    // Require recent sign-in (< 15 min) for irreversible PII deletion.
    if (now.getTime() - Date.parse(auth.session.createdAt) > RECENT_AUTH_WINDOW_MS) {
      return json({ error: 'recent-auth-required' }, 403);
    }

    const { account } = auth;
    await wipeAccountHostIps(store, account.id);
    await deleteAccountDownloads(store, account.id);
    await store.delete(`accounts-by-email/${account.emailHash}`);
    if (account.googleSubHash) await store.delete(`accounts-by-google/${account.googleSubHash}`);

    const deletedAt = now.toISOString();
    const deleted: AccountRecord = {
      ...account,
      emailSealed: null,
      displayName: null,
      signInHistory: [],
      deletedAt,
    };
    await store.setJSON(`accounts/${account.id}`, deleted);
    // host-agreements/ stays on purpose: evidence, with only the account's number (see deleteHostAccount).

    const { blobs } = await store.list({ prefix: 'account-sessions/' });
    for (const blob of blobs) {
      const s = (await store.get(blob.key, { type: 'json' })) as AccountSession | null;
      if (s?.accountId === account.id) await store.delete(blob.key);
    }
    await revokeLinksForAccount(store, account.id, deletedAt, true);
    const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    appendAccountCookies(headers, '', 0, origin);
    return new Response(JSON.stringify({ ok: true, deletedAt: deleted.deletedAt }), { status: 200, headers });
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/account', '/account/*', '/api/account/*'] };
