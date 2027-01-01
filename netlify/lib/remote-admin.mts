// RHA-AF-01 (i514): Outbound-Only Remote Hub <-> Host Admin Panel Command Queue & 30d Audit Log
// - Strict per-hostId / linked-account scoping (NEVER cross-host, NEVER Giftcode/CashShop/Revenue)
// - 5 safe v1 actions signed with Hub's shared Ed25519 key (TTL <= 120s, nonce replay protection)
// - 30-day audit log (queued -> acked -> succeeded/failed)
import { createPrivateKey, randomBytes, sign as edSign } from 'node:crypto';
import { passesAccountCsrf, readAuthenticatedAccount } from './accounts.mts';
import { isLinkedTo, readHostLink, readHostLinkStatus } from './host-links.mts';
import { ensureLicenceKey, json, type Store } from './hub.mts';
import { keyIdOf, privatePem } from './keys.mts';
import { mutate } from './ledger.mts';
import { cleanFolder } from './limits.mts';
import { claimMachine } from './server-sessions.mts';

export const RHA_CMD_SIGN_DOMAIN = 'HNMO-REMOTE-ADMIN-CMD-V1\n';
export const RHA_QUEUE_PREFIX = 'remote-admin/queues/';
export const RHA_AUDIT_PREFIX = 'remote-admin/audit/';
export const RHA_MAX_TTL_SECONDS = 120;
/** How long a command waits for its server, which asks every 5 minutes while nothing happens. The signed time starts at the handover. */
export const RHA_WAIT_SECONDS = 360;
export const RHA_AUDIT_RETENTION_DAYS = 30;
export const RHA_AUDIT_RETENTION_MS = RHA_AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const RHA_MAX_QUEUE_DEPTH = 32;
export const RHA_MAX_AUDIT_ENTRIES = 500;

export const RHA_ALLOWED_ACTIONS = [
  'status_telemetry',
  'global_notice',
  'event_toggle',
  'player_moderation',
  'safe_restart',
] as const;
export type RhaAction = (typeof RHA_ALLOWED_ACTIONS)[number];

export type RhaCommandStatus = 'queued' | 'acked' | 'succeeded' | 'failed';

const HOST_ID_RE = /^[0-9a-f]{16}$/;
const REALM_RE = /^[a-z0-9]{1,16}$/;
const EXCLUDED_SCOPE_RE = /(?:giftcode|gift_code|referral|cashshop|cash_shop|revenue|stripe|payos|billing|invoice)/i;

export interface SignedRemoteAdminCommand {
  schemaVersion: 1;
  domain: 'HNMO-REMOTE-ADMIN-CMD-V1';
  kid: string;
  signatureBase64Url: string;
  /** Exactly the text which is signed (after the domain): the server checks and reads this one. */
  signedText: string;
  payload: {
    commandId: string;
    hostId: string;
    action: RhaAction;
    params: Record<string, string | number | boolean>;
    nonce: string;
    ttlSeconds: number;
    issuedAtUtc: string;
    expiresAtUtc: string;
  };
}

export interface RemoteAdminQueueItem {
  envelope: SignedRemoteAdminCommand;
  actorAccountId: string;
  queuedAtUtc: string;
  waitsUntilUtc: string;
  /** The server programs (folder and season) which got it, each once, and those which answered. */
  handedTo: string[];
  answeredBy: string[];
}

export interface RemoteAdminAnswer {
  status: 'succeeded' | 'failed';
  completedAtUtc: string;
  result?: Record<string, string | number | boolean | null>;
  error?: string | null;
}

export interface RemoteAdminAuditEntry {
  commandId: string;
  hostId: string;
  action: RhaAction;
  nonce: string;
  actorAccountId: string;
  status: RhaCommandStatus;
  queuedAtUtc: string;
  ackedAtUtc: string | null;
  completedAtUtc: string | null;
  result?: Record<string, string | number | boolean | null>;
  error?: string | null;
  /** Each season's own answer. The command succeeded when one of them did it: a player is in one season only. */
  answers?: Record<string, RemoteAdminAnswer>;
}

interface HostQueueState {
  hostId: string;
  commands: RemoteAdminQueueItem[];
}

interface HostAuditState {
  hostId: string;
  entries: RemoteAdminAuditEntry[];
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

function hasExcludedScope(value: unknown, depth = 0): boolean {
  if (depth > 5 || value === null || value === undefined) return false;
  if (typeof value === 'string') return EXCLUDED_SCOPE_RE.test(value);
  if (Array.isArray(value)) return value.some((v) => hasExcludedScope(v, depth + 1));
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (EXCLUDED_SCOPE_RE.test(k) || hasExcludedScope(v, depth + 1)) return true;
    }
  }
  return false;
}

export interface HostServerIdentity {
  hostId: string;
  accountId: string;
  realm: string;
  /** This program among the ones of the computer: its folder and its season. */
  program: string;
}

/**
 * The server which asks: it signs in with the account sign-in it got when it was linked, which belongs to one folder of one
 * computer. A browser's sign-in is not a server.
 */
export async function verifyHostServer(
  req: Request,
  store: Store,
  body: Record<string, unknown>,
  now = new Date(),
): Promise<{ ok: true; server: HostServerIdentity } | { ok: false; response: Response }> {
  const refuse = (error: string, status: number) => ({ ok: false as const, response: json({ error }, status, { 'Cache-Control': 'no-store' }) });
  const auth = await readAuthenticatedAccount(req, store, now);
  if (!auth || !auth.bearer || auth.session.clientType === 'web') return refuse('sign-in-required', 401);

  const hostId = typeof body.machine === 'string' ? body.machine.trim().toLowerCase() : '';
  const realm = typeof body.realm === 'string' ? body.realm.trim().toLowerCase() : '';
  if (!HOST_ID_RE.test(hostId) || !REALM_RE.test(realm)) return refuse('invalid_host_id', 400);

  const folder = cleanFolder(body.folder);
  const linked = isLinkedTo(await readHostLink(store, hostId), auth.account.id);
  const claim = await claimMachine(store, auth, hostId, folder, linked, now);
  if (claim === 'ended') return refuse('sign-in-required', 401);
  if (claim !== 'ok') return refuse(claim, 403);
  if (!linked) return refuse('not-linked', 409);
  return { ok: true, server: { hostId, accountId: auth.account.id, realm, program: `${folder}:${realm}` } };
}

export async function verifyHostOwnerAccount(
  req: Request,
  store: Store,
  rawHostId: string,
  now = new Date(),
): Promise<{ ok: true; hostId: string; accountId: string } | { ok: false; response: Response }> {
  const hostId = typeof rawHostId === 'string' ? rawHostId.trim().toLowerCase() : '';
  if (!HOST_ID_RE.test(hostId)) {
    return { ok: false, response: json({ error: 'invalid_host_id' }, 400) };
  }

  // A person in the browser only: the sign-in kept on one of the servers must not control the account's other ones.
  if (req.method !== 'GET' && !passesAccountCsrf(req)) {
    return { ok: false, response: json({ error: 'csrf' }, 403) };
  }
  const auth = await readAuthenticatedAccount(req, store, now);
  if (!auth || auth.session.clientType !== 'web') {
    return { ok: false, response: json({ error: 'unauthorized' }, 401) };
  }

  const link = await readHostLinkStatus(store, hostId);
  if (!link.active || !link.accountId || link.accountId !== auth.account.id) {
    return { ok: false, response: json({ error: 'cross_host_forbidden' }, 403) };
  }

  return { ok: true, hostId, accountId: auth.account.id };
}

export function validateRhaParams(
  action: RhaAction,
  rawParams: unknown,
): { ok: true; params: Record<string, string | number | boolean> } | { ok: false; status: 400 | 422; error: string } {
  if (hasExcludedScope(rawParams)) {
    return { ok: false, status: 422, error: 'excluded_scope_rejected' };
  }
  const p = (rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams) ? rawParams : {}) as Record<string, unknown>;

  if (action === 'status_telemetry') {
    return { ok: true, params: {} };
  }
  if (action === 'global_notice') {
    const message = typeof p.message === 'string' ? p.message.trim() : '';
    if (!message || message.length > 240) return { ok: false, status: 400, error: 'invalid_notice_message' };
    return { ok: true, params: { message } };
  }
  if (action === 'event_toggle') {
    const eventId = typeof p.eventId === 'string' ? p.eventId.trim() : '';
    if (!/^[A-Za-z0-9._-]{1,48}$/.test(eventId) || typeof p.enabled !== 'boolean') {
      return { ok: false, status: 400, error: 'invalid_event_toggle_params' };
    }
    return { ok: true, params: { eventId, enabled: p.enabled } };
  }
  if (action === 'player_moderation') {
    const op = typeof p.op === 'string' ? p.op.trim().toLowerCase() : '';
    const target = typeof p.target === 'string' ? p.target.trim() : '';
    if ((op !== 'kick' && op !== 'ban' && op !== 'unban') || !/^[A-Za-z0-9_-]{1,32}$/.test(target)) {
      return { ok: false, status: 400, error: 'invalid_player_moderation_params' };
    }
    const reason = typeof p.reason === 'string' ? p.reason.trim().slice(0, 160) : '';
    return { ok: true, params: reason ? { op, target, reason } : { op, target } };
  }
  if (action === 'safe_restart') {
    const graceRaw = p.graceSeconds === undefined ? 30 : Number(p.graceSeconds);
    if (!Number.isInteger(graceRaw) || graceRaw < 0 || graceRaw > 300) {
      return { ok: false, status: 400, error: 'invalid_grace_seconds' };
    }
    return { ok: true, params: { graceSeconds: graceRaw } };
  }
  return { ok: false, status: 400, error: 'invalid_action' };
}

function pruneAuditEntries(entries: RemoteAdminAuditEntry[], nowMs: number): RemoteAdminAuditEntry[] {
  const cutoff = nowMs - RHA_AUDIT_RETENTION_MS;
  return entries
    .filter((e) => {
      const ts = Date.parse(e.queuedAtUtc);
      return Number.isFinite(ts) && ts >= cutoff;
    })
    .slice(-RHA_MAX_AUDIT_ENTRIES);
}

function signCommand(payload: SignedRemoteAdminCommand['payload'], key: Awaited<ReturnType<typeof ensureLicenceKey>>): SignedRemoteAdminCommand {
  const signedText = canonicalJson(payload);
  const bytes = Buffer.from(RHA_CMD_SIGN_DOMAIN + signedText, 'utf8');
  return {
    schemaVersion: 1,
    domain: 'HNMO-REMOTE-ADMIN-CMD-V1',
    kid: keyIdOf(key.publicPem),
    signatureBase64Url: edSign(null, bytes, createPrivateKey(privatePem(key))).toString('base64url'),
    signedText,
    payload,
  };
}

const isWaiting = (item: RemoteAdminQueueItem, nowMs: number): boolean => Date.parse(item.waitsUntilUtc) > nowMs;

/** Past the last moment at which a program that got it may still answer. */
const isExpired = (item: RemoteAdminQueueItem, nowMs: number): boolean =>
  Date.parse(item.waitsUntilUtc) + (RHA_MAX_TTL_SECONDS + RHA_WAIT_SECONDS) * 1000 <= nowMs;

export async function enqueueRemoteAdminCommand(
  store: Store,
  input: {
    hostId: string;
    accountId: string;
    action: RhaAction;
    params: Record<string, string | number | boolean>;
    ttlSeconds?: number;
  },
  now = new Date(),
): Promise<{ ok: true; envelope: SignedRemoteAdminCommand } | { ok: false; status: 400 | 429; error: string }> {
  const ttl = input.ttlSeconds === undefined ? RHA_MAX_TTL_SECONDS : Number(input.ttlSeconds);
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > RHA_MAX_TTL_SECONDS) {
    return { ok: false, status: 400, error: 'invalid_ttl_seconds' };
  }

  const key = await ensureLicenceKey(store);
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + ttl * 1000).toISOString();
  const commandId = `rha_${randomBytes(8).toString('hex')}`;
  const nonce = randomBytes(12).toString('hex');

  const payload: SignedRemoteAdminCommand['payload'] = {
    commandId,
    hostId: input.hostId,
    action: input.action,
    params: input.params,
    nonce,
    ttlSeconds: ttl,
    issuedAtUtc: nowIso,
    expiresAtUtc: expiresIso,
  };

  const envelope = signCommand(payload, key);

  const queueRes = await mutate<HostQueueState, { ok: true } | { ok: false; status: 429; error: string }>(
    store,
    `${RHA_QUEUE_PREFIX}${input.hostId}`,
    async (current) => {
      const nowMs = now.getTime();
      const active = (current?.commands ?? []).filter((c) => !isExpired(c, nowMs));
      if (active.filter((c) => isWaiting(c, nowMs)).length >= RHA_MAX_QUEUE_DEPTH) {
        return { keep: { ok: false, status: 429, error: 'queue_full' } };
      }
      const next: HostQueueState = {
        hostId: input.hostId,
        commands: [
          ...active,
          {
            envelope,
            actorAccountId: input.accountId,
            queuedAtUtc: nowIso,
            waitsUntilUtc: new Date(now.getTime() + RHA_WAIT_SECONDS * 1000).toISOString(),
            handedTo: [],
            answeredBy: [],
          },
        ],
      };
      return { next, result: { ok: true } };
    },
  );

  if (!queueRes.ok) return queueRes;

  await mutate<HostAuditState, void>(store, `${RHA_AUDIT_PREFIX}${input.hostId}`, async (current) => {
    const pruned = pruneAuditEntries(current?.entries ?? [], now.getTime());
    pruned.push({
      commandId,
      hostId: input.hostId,
      action: input.action,
      nonce,
      actorAccountId: input.accountId,
      status: 'queued',
      queuedAtUtc: nowIso,
      ackedAtUtc: null,
      completedAtUtc: null,
    });
    return { next: { hostId: input.hostId, entries: pruned }, result: undefined };
  });

  return { ok: true, envelope };
}

/** The commands this season's program didn't get yet, each signed anew: its short time to live starts now. */
export async function pollRemoteAdminCommands(
  store: Store,
  server: Pick<HostServerIdentity, 'hostId' | 'program'>,
  now = new Date(),
): Promise<SignedRemoteAdminCommand[]> {
  const { hostId, program } = server;
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const isNew = (item: RemoteAdminQueueItem): boolean => isWaiting(item, nowMs) && !item.handedTo.includes(program);

  const taken = await mutate<HostQueueState, SignedRemoteAdminCommand['payload'][]>(store, `${RHA_QUEUE_PREFIX}${hostId}`, async (current) => {
    const fresh = (current?.commands ?? []).filter(isNew);
    if (!current || fresh.length === 0) return { keep: [] };
    return {
      next: {
        ...current,
        commands: current.commands
          .filter((item) => !isExpired(item, nowMs))
          .map((item) => (isNew(item) ? { ...item, handedTo: [...item.handedTo, program] } : item)),
      },
      result: fresh.map((item) => item.envelope.payload),
    };
  });
  if (taken.length === 0) return [];

  const key = await ensureLicenceKey(store);
  const polled = taken.map((payload) =>
    signCommand({ ...payload, issuedAtUtc: nowIso, expiresAtUtc: new Date(nowMs + payload.ttlSeconds * 1000).toISOString() }, key),
  );

  if (polled.length > 0) {
    const ackIds = new Set(polled.map((e) => e.payload.commandId));
    await mutate<HostAuditState, void>(store, `${RHA_AUDIT_PREFIX}${hostId}`, async (current) => {
      const pruned = pruneAuditEntries(current?.entries ?? [], nowMs).map((e) =>
        ackIds.has(e.commandId) && e.status === 'queued' ? { ...e, status: 'acked' as const, ackedAtUtc: nowIso } : e,
      );
      return { next: { hostId, entries: pruned }, result: undefined };
    });
  }

  return polled;
}

export async function ackRemoteAdminCommand(
  store: Store,
  input: {
    server: Pick<HostServerIdentity, 'hostId' | 'program' | 'realm'>;
    commandId: string;
    nonce: string;
    status: 'succeeded' | 'failed';
    result?: Record<string, string | number | boolean | null>;
    error?: string | null;
  },
  now = new Date(),
): Promise<{ ok: true; entry: RemoteAdminAuditEntry } | { ok: false; status: 404 | 409 | 422; error: string }> {
  if (hasExcludedScope(input.result) || hasExcludedScope(input.error)) {
    return { ok: false, status: 422, error: 'excluded_scope_rejected' };
  }

  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const { hostId, program, realm } = input.server;

  const queueRes = await mutate<HostQueueState, { ok: true } | { ok: false; status: 404 | 409; error: string }>(
    store,
    `${RHA_QUEUE_PREFIX}${hostId}`,
    async (current) => {
      const item = current?.commands.find(
        (c) => c.envelope.payload.commandId === input.commandId && c.envelope.payload.nonce === input.nonce,
      );
      if (!current || !item || !item.handedTo.includes(program)) {
        return { keep: { ok: false, status: 404, error: 'command_not_found' } };
      }
      if (item.answeredBy.includes(program)) {
        return { keep: { ok: false, status: 409, error: 'nonce_replayed' } };
      }
      return {
        next: {
          hostId,
          commands: current.commands.map((c) => (c === item ? { ...c, answeredBy: [...c.answeredBy, program] } : c)),
        },
        result: { ok: true },
      };
    },
  );

  if (!queueRes.ok) return queueRes;

  const updatedEntry = await mutate<HostAuditState, RemoteAdminAuditEntry | null>(
    store,
    `${RHA_AUDIT_PREFIX}${hostId}`,
    async (current) => {
      let found: RemoteAdminAuditEntry | null = null;
      const pruned = pruneAuditEntries(current?.entries ?? [], nowMs).map((e) => {
        if (e.commandId === input.commandId) {
          const answer: RemoteAdminAnswer = {
            status: input.status,
            completedAtUtc: nowIso,
            ...(input.result ? { result: input.result } : {}),
            ...(input.error ? { error: input.error } : {}),
          };
          const answers = { ...(e.answers ?? {}), [realm]: answer };
          // One season did it: a later "not found here" of another season doesn't undo that.
          const shown = e.status === 'succeeded' && input.status === 'failed' ? {} : answer;
          const { error: _earlier, ...rest } = e;
          found = { ...(input.status === 'succeeded' ? rest : e), ...shown, ackedAtUtc: e.ackedAtUtc ?? nowIso, answers };
          return found;
        }
        return e;
      });
      return { next: { hostId, entries: pruned }, result: found };
    },
  );

  if (!updatedEntry) {
    return { ok: false, status: 404, error: 'audit_entry_not_found' };
  }
  return { ok: true, entry: updatedEntry };
}

export async function readRemoteAdminAudit(
  store: Store,
  hostId: string,
  now = new Date(),
): Promise<RemoteAdminAuditEntry[]> {
  const state = (await store.get(`${RHA_AUDIT_PREFIX}${hostId}`, { type: 'json' })) as HostAuditState | null;
  if (!state || !Array.isArray(state.entries)) return [];
  return pruneAuditEntries(state.entries, now.getTime()).reverse();
}
