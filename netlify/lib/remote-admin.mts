// RHA-AF-01 (i514): Outbound-Only Remote Hub <-> Host Admin Panel Command Queue & 30d Audit Log
// - Strict per-hostId / linked-account scoping (NEVER cross-host, NEVER Giftcode/CashShop/Revenue)
// - 5 safe v1 actions signed with Hub's shared Ed25519 key (TTL <= 120s, nonce replay protection)
// - 30-day audit log (queued -> acked -> succeeded/failed)
import { createPrivateKey, createPublicKey, randomBytes, sign as edSign, verify as edVerify } from 'node:crypto';
import { readAuthenticatedAccount } from './accounts.mts';
import { readHostLinkStatus, verifyHostLinkReceiptProof } from './host-links.mts';
import { ensureLicenceKey, json, type Store } from './hub.mts';
import { keyIdOf, privatePem } from './keys.mts';
import { mutate } from './ledger.mts';

export const RHA_CMD_SIGN_DOMAIN = 'HNMO-REMOTE-ADMIN-CMD-V1\n';
export const RHA_HOST_TOKEN_DOMAIN = 'HNMO-HOST-TOKEN-V1\n';
export const RHA_QUEUE_PREFIX = 'remote-admin/queues/';
export const RHA_AUDIT_PREFIX = 'remote-admin/audit/';
export const RHA_MAX_TTL_SECONDS = 120;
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
const EXCLUDED_SCOPE_RE = /(?:giftcode|gift_code|referral|cashshop|cash_shop|revenue|stripe|payos|billing|invoice)/i;

export interface SignedRemoteAdminCommand {
  schemaVersion: 1;
  domain: 'HNMO-REMOTE-ADMIN-CMD-V1';
  kid: string;
  signatureBase64Url: string;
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
  status: 'queued' | 'acked';
  actorAccountId: string;
  queuedAtUtc: string;
  ackedAtUtc: string | null;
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
}

interface HostQueueState {
  hostId: string;
  commands: RemoteAdminQueueItem[];
  consumedNonces: Record<string, string>; // nonce -> consumedAtUtc
}

interface HostAuditState {
  hostId: string;
  entries: RemoteAdminAuditEntry[];
}

export interface HostAuthTokenPayload {
  schemaVersion: 1;
  domain: 'HNMO-HOST-TOKEN-V1';
  hostId: string;
  accountId: string;
  issuedAtUtc: string;
  expiresAtUtc: string;
  nonce: string;
}

export interface SignedHostAuthToken {
  kid: string;
  signatureBase64Url: string;
  payload: HostAuthTokenPayload;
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

export function signHostAuthToken(params: {
  hostId: string;
  accountId: string;
  privateKeyPem: string;
  publicKeyPem: string;
  ttlSeconds?: number;
  now?: Date;
}): string {
  const now = params.now ?? new Date();
  const ttl = Math.max(30, Math.min(3600, Math.floor(params.ttlSeconds ?? 300)));
  const payload: HostAuthTokenPayload = {
    schemaVersion: 1,
    domain: 'HNMO-HOST-TOKEN-V1',
    hostId: params.hostId.trim().toLowerCase(),
    accountId: params.accountId.trim(),
    issuedAtUtc: now.toISOString(),
    expiresAtUtc: new Date(now.getTime() + ttl * 1000).toISOString(),
    nonce: randomBytes(8).toString('hex'),
  };
  const bytes = Buffer.concat([Buffer.from(RHA_HOST_TOKEN_DOMAIN, 'utf8'), Buffer.from(canonicalJson(payload), 'utf8')]);
  const signatureBase64Url = edSign(null, bytes, createPrivateKey(params.privateKeyPem)).toString('base64url');
  const envelope: SignedHostAuthToken = {
    kid: keyIdOf(params.publicKeyPem),
    signatureBase64Url,
    payload,
  };
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
}

export async function issueHostBearerToken(
  req: Request,
  store: Store,
  body: Record<string, unknown>,
  now = new Date(),
): Promise<
  | { ok: true; hostId: string; hostToken: string; expiresAtUtc: string; kid: string }
  | { ok: false; response: Response }
> {
  const hostId = typeof body.hostId === 'string' ? body.hostId.trim().toLowerCase() : '';
  if (!HOST_ID_RE.test(hostId)) {
    return { ok: false, response: json({ error: 'invalid_host_id' }, 400) };
  }

  let accountId: string | null = null;
  if (req.headers.get('authorization')?.trim()) {
    const owner = await verifyHostOwnerAccount(req, store, hostId, now);
    if (!owner.ok) return owner;
    accountId = owner.accountId;
  } else if (body.hostLink !== undefined) {
    const proof = await verifyHostLinkReceiptProof(store, hostId, body.hostLink);
    if (!proof.valid) {
      return { ok: false, response: json({ error: 'invalid_host_link' }, 403) };
    }
    const link = await readHostLinkStatus(store, hostId);
    if (!link.active || !link.accountId) {
      return { ok: false, response: json({ error: 'host_link_inactive' }, 403) };
    }
    accountId = link.accountId;
  } else {
    return { ok: false, response: json({ error: 'host_auth_required' }, 401) };
  }

  const key = await ensureLicenceKey(store);
  const ttlSeconds = 3600;
  const hostToken = signHostAuthToken({
    hostId,
    accountId,
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    ttlSeconds,
    now,
  });
  return {
    ok: true,
    hostId,
    hostToken,
    expiresAtUtc: new Date(now.getTime() + ttlSeconds * 1000).toISOString(),
    kid: keyIdOf(key.publicPem),
  };
}

export async function verifyHostBearerToken(
  req: Request,
  store: Store,
  now = new Date(),
): Promise<{ ok: true; hostId: string; accountId: string } | { ok: false; response: Response }> {
  const auth = req.headers.get('authorization')?.trim() || '';
  const rawToken = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!rawToken) {
    return { ok: false, response: json({ error: 'missing_host_bearer_token' }, 401) };
  }

  let parsed: SignedHostAuthToken | null = null;
  try {
    const jsonStr = rawToken.startsWith('{') ? rawToken : Buffer.from(rawToken, 'base64url').toString('utf8');
    parsed = JSON.parse(jsonStr) as SignedHostAuthToken;
  } catch {
    parsed = null;
  }
  if (!parsed || !parsed.payload || typeof parsed.signatureBase64Url !== 'string') {
    return { ok: false, response: json({ error: 'invalid_host_token' }, 401) };
  }

  const hostId = typeof parsed.payload.hostId === 'string' ? parsed.payload.hostId.trim().toLowerCase() : '';
  if (!HOST_ID_RE.test(hostId) || parsed.payload.domain !== 'HNMO-HOST-TOKEN-V1') {
    return { ok: false, response: json({ error: 'invalid_host_token_payload' }, 401) };
  }

  const expMs = Date.parse(parsed.payload.expiresAtUtc);
  if (!Number.isFinite(expMs) || expMs <= now.getTime()) {
    return { ok: false, response: json({ error: 'host_token_expired' }, 401) };
  }

  const key = await ensureLicenceKey(store);
  const expectedKid = keyIdOf(key.publicPem);
  if (parsed.kid !== expectedKid) {
    return { ok: false, response: json({ error: 'host_token_kid_mismatch' }, 401) };
  }

  const bytes = Buffer.concat([Buffer.from(RHA_HOST_TOKEN_DOMAIN, 'utf8'), Buffer.from(canonicalJson(parsed.payload), 'utf8')]);
  const sigOk = edVerify(null, bytes, createPublicKey(key.publicPem), Buffer.from(parsed.signatureBase64Url, 'base64url'));
  if (!sigOk) {
    return { ok: false, response: json({ error: 'invalid_host_token_signature' }, 401) };
  }

  const link = await readHostLinkStatus(store, hostId);
  if (!link.active || !link.accountId || link.accountId !== parsed.payload.accountId) {
    return { ok: false, response: json({ error: 'host_link_inactive_or_mismatch' }, 403) };
  }

  return { ok: true, hostId, accountId: link.accountId };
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

  const auth = await readAuthenticatedAccount(req, store, now);
  if (!auth) {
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

  const signingBytes = Buffer.concat([
    Buffer.from(RHA_CMD_SIGN_DOMAIN, 'utf8'),
    Buffer.from(canonicalJson(payload), 'utf8'),
  ]);
  const signatureBase64Url = edSign(null, signingBytes, createPrivateKey(privatePem(key))).toString('base64url');
  const envelope: SignedRemoteAdminCommand = {
    schemaVersion: 1,
    domain: 'HNMO-REMOTE-ADMIN-CMD-V1',
    kid: keyIdOf(key.publicPem),
    signatureBase64Url,
    payload,
  };

  const queueRes = await mutate<HostQueueState, { ok: true } | { ok: false; status: 429; error: string }>(
    store,
    `${RHA_QUEUE_PREFIX}${input.hostId}`,
    async (current) => {
      const nowMs = now.getTime();
      const active = (current?.commands ?? []).filter((c) => Date.parse(c.envelope.payload.expiresAtUtc) > nowMs);
      if (active.length >= RHA_MAX_QUEUE_DEPTH) {
        return { keep: { ok: false, status: 429, error: 'queue_full' } };
      }
      const next: HostQueueState = {
        hostId: input.hostId,
        commands: [
          ...active,
          {
            envelope,
            status: 'queued',
            actorAccountId: input.accountId,
            queuedAtUtc: nowIso,
            ackedAtUtc: null,
          },
        ],
        consumedNonces: current?.consumedNonces ?? {},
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

export async function pollRemoteAdminCommands(
  store: Store,
  hostId: string,
  now = new Date(),
): Promise<SignedRemoteAdminCommand[]> {
  const nowIso = now.toISOString();
  const nowMs = now.getTime();

  const polled = await mutate<HostQueueState, SignedRemoteAdminCommand[]>(
    store,
    `${RHA_QUEUE_PREFIX}${hostId}`,
    async (current) => {
      if (!current) return { keep: [] };
      const active = current.commands.filter((c) => Date.parse(c.envelope.payload.expiresAtUtc) > nowMs);
      const toSend: SignedRemoteAdminCommand[] = [];
      const updated = active.map((item) => {
        if (item.status === 'queued') {
          toSend.push(item.envelope);
          return { ...item, status: 'acked' as const, ackedAtUtc: nowIso };
        }
        return item;
      });
      return {
        next: { ...current, commands: updated },
        result: toSend,
      };
    },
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
    hostId: string;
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

  const queueRes = await mutate<HostQueueState, { ok: true } | { ok: false; status: 404 | 409; error: string }>(
    store,
    `${RHA_QUEUE_PREFIX}${input.hostId}`,
    async (current) => {
      if (!current) return { keep: { ok: false, status: 404, error: 'command_not_found' } };
      if (current.consumedNonces[input.nonce]) {
        return { keep: { ok: false, status: 409, error: 'nonce_replayed' } };
      }
      const idx = current.commands.findIndex(
        (c) => c.envelope.payload.commandId === input.commandId && c.envelope.payload.nonce === input.nonce,
      );
      if (idx === -1) {
        return { keep: { ok: false, status: 404, error: 'command_not_found' } };
      }
      const remaining = current.commands.filter((_, i) => i !== idx);
      return {
        next: {
          hostId: input.hostId,
          commands: remaining,
          consumedNonces: { ...current.consumedNonces, [input.nonce]: nowIso },
        },
        result: { ok: true },
      };
    },
  );

  if (!queueRes.ok) return queueRes;

  const updatedEntry = await mutate<HostAuditState, RemoteAdminAuditEntry | null>(
    store,
    `${RHA_AUDIT_PREFIX}${input.hostId}`,
    async (current) => {
      let found: RemoteAdminAuditEntry | null = null;
      const pruned = pruneAuditEntries(current?.entries ?? [], nowMs).map((e) => {
        if (e.commandId === input.commandId) {
          found = {
            ...e,
            status: input.status,
            ackedAtUtc: e.ackedAtUtc ?? nowIso,
            completedAtUtc: nowIso,
            ...(input.result ? { result: input.result } : {}),
            ...(input.error ? { error: input.error } : {}),
          };
          return found;
        }
        return e;
      });
      return { next: { hostId: input.hostId, entries: pruned }, result: found };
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
