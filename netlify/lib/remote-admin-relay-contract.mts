// HUB-110-REMOTE-ADMIN-RELAY-CONTRACT: Hub-side Outbound-Only Remote Admin Relay
// Session & Command Queue (host polls outbound over HTTPS — zero Tailscale/port-forward).
// Enforces owner-approved command allowlist, per-command TTL & idempotencyKey,
// immediate session revoke, and 30-day audit retention alignment.
import { randomUUID } from 'node:crypto';

export const RELAY_AUDIT_RETENTION_DAYS = 30;
export const RELAY_AUDIT_RETENTION_MS = RELAY_AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const DEFAULT_RELAY_COMMAND_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_RELAY_SESSION_TTL_MS = 30 * 60 * 1000;
export const MAX_RELAY_QUEUE_DEPTH = 32;

const HOST_ID_RE = /^[0-9a-f]{16}$/;

export const ALLOWED_RELAY_COMMANDS = [
  'status.get',
  'realm.list',
  'maintenance.set',
  'logs.tail',
  'backup.trigger',
] as const;

export type AllowedRelayCommandType = (typeof ALLOWED_RELAY_COMMANDS)[number];

export interface RelayCommandRecord {
  commandId: string;
  idempotencyKey: string;
  commandType: AllowedRelayCommandType;
  params: Record<string, string | number | boolean>;
  createdAtMs: number;
  expiresAtMs: number;
  status: 'queued' | 'dispatched' | 'acked' | 'expired';
}

export interface RelayAuditRecord {
  timestampMs: number;
  timestamp: string;
  sessionId: string;
  hostId: string;
  actor: string;
  action: 'session.created' | 'session.revoked' | 'command.queued' | 'command.polled' | 'command.denied';
  commandType?: string;
  commandId?: string;
  reason: string;
}

export interface OutboundRelayInstantRevoke {
  hostCanRevokeOffline: true;
  hubPerHostSwitchOffHidesUi: true;
  bumpsConsentRevision: true;
  revokedAtUtc: string | null;
}

export interface OutboundRelaySession {
  sessionId: string;
  hostId: string;
  actor: string;
  outboundHttpsOnly: true;
  auditRetentionDays: 30;
  hubUnreachableBehavior: 'fail-closed-local-server-continues';
  consentRevision: number;
  instantRevoke: OutboundRelayInstantRevoke;
  createdAtMs: number;
  expiresAtMs: number;
  revoked: boolean;
  queue: RelayCommandRecord[];
  audit: RelayAuditRecord[];
}

export type EnqueueRelayResult =
  | { ok: true; deduplicated: boolean; command: RelayCommandRecord; session: OutboundRelaySession }
  | {
      ok: false;
      status: 400 | 401 | 403 | 429;
      error:
        | 'session_revoked'
        | 'session_expired'
        | 'command_not_allowlisted'
        | 'invalid_idempotency_key'
        | 'queue_full';
    };

export type PollRelayResult =
  | { ok: true; commands: RelayCommandRecord[]; session: OutboundRelaySession }
  | { ok: false; status: 401 | 403; error: 'session_revoked' | 'session_expired' | 'host_mismatch' };

function pruneAuditTrail(audit: readonly RelayAuditRecord[], nowMs: number): RelayAuditRecord[] {
  const cutoff = nowMs - RELAY_AUDIT_RETENTION_MS;
  return audit.filter((entry) => entry.timestampMs >= cutoff);
}

export function createOutboundRelaySession(
  rawHostId: string,
  actor: string,
  ttlMs = DEFAULT_RELAY_SESSION_TTL_MS,
  now = new Date(),
): OutboundRelaySession | null {
  const hostId = typeof rawHostId === 'string' ? rawHostId.trim().toLowerCase() : '';
  if (!HOST_ID_RE.test(hostId)) return null;
  const nowMs = now.getTime();
  const boundedTtl = Math.max(1000, Math.min(ttlMs, DEFAULT_RELAY_SESSION_TTL_MS));
  const sessionId = randomUUID();
  return {
    sessionId,
    hostId,
    actor: actor.trim() || 'owner',
    outboundHttpsOnly: true,
    auditRetentionDays: 30,
    hubUnreachableBehavior: 'fail-closed-local-server-continues',
    consentRevision: 1,
    instantRevoke: {
      hostCanRevokeOffline: true,
      hubPerHostSwitchOffHidesUi: true,
      bumpsConsentRevision: true,
      revokedAtUtc: null,
    },
    createdAtMs: nowMs,
    expiresAtMs: nowMs + boundedTtl,
    revoked: false,
    queue: [],
    audit: [
      {
        timestampMs: nowMs,
        timestamp: now.toISOString(),
        sessionId,
        hostId,
        actor: actor.trim() || 'owner',
        action: 'session.created',
        reason: 'ok',
      },
    ],
  };
}

export function revokeRelaySession(
  session: OutboundRelaySession,
  actor: string,
  reason = 'revoked_by_owner_or_host',
  now = new Date(),
): OutboundRelaySession {
  const nowMs = now.getTime();
  const nextAudit = pruneAuditTrail(
    [
      ...session.audit,
      {
        timestampMs: nowMs,
        timestamp: now.toISOString(),
        sessionId: session.sessionId,
        hostId: session.hostId,
        actor,
        action: 'session.revoked',
        reason,
      },
    ],
    nowMs,
  );
  return {
    ...session,
    revoked: true,
    consentRevision: session.consentRevision + 1,
    instantRevoke: {
      ...session.instantRevoke,
      revokedAtUtc: now.toISOString(),
    },
    audit: nextAudit,
  };
}

export function enqueueRelayCommand(params: {
  session: OutboundRelaySession;
  commandType: string;
  idempotencyKey: string;
  commandParams?: Record<string, string | number | boolean>;
  ttlMs?: number;
  now?: Date;
}): EnqueueRelayResult {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();

  if (params.session.revoked) {
    return { ok: false, status: 401, error: 'session_revoked' };
  }
  if (nowMs >= params.session.expiresAtMs) {
    return { ok: false, status: 401, error: 'session_expired' };
  }
  if (!(ALLOWED_RELAY_COMMANDS as readonly string[]).includes(params.commandType)) {
    return { ok: false, status: 403, error: 'command_not_allowlisted' };
  }
  const idempotencyKey = typeof params.idempotencyKey === 'string' ? params.idempotencyKey.trim() : '';
  if (!idempotencyKey || idempotencyKey.length > 128) {
    return { ok: false, status: 400, error: 'invalid_idempotency_key' };
  }

  const existing = params.session.queue.find((c) => c.idempotencyKey === idempotencyKey);
  if (existing) {
    return { ok: true, deduplicated: true, command: existing, session: params.session };
  }

  const activeQueued = params.session.queue.filter(
    (c) => c.status === 'queued' && c.expiresAtMs > nowMs,
  );
  if (activeQueued.length >= MAX_RELAY_QUEUE_DEPTH) {
    return { ok: false, status: 429, error: 'queue_full' };
  }

  const ttlMs = Math.max(1000, Math.min(params.ttlMs ?? DEFAULT_RELAY_COMMAND_TTL_MS, DEFAULT_RELAY_COMMAND_TTL_MS));
  const command: RelayCommandRecord = {
    commandId: randomUUID(),
    idempotencyKey,
    commandType: params.commandType as AllowedRelayCommandType,
    params: params.commandParams ?? {},
    createdAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
    status: 'queued',
  };

  const nextAudit = pruneAuditTrail(
    [
      ...params.session.audit,
      {
        timestampMs: nowMs,
        timestamp: now.toISOString(),
        sessionId: params.session.sessionId,
        hostId: params.session.hostId,
        actor: params.session.actor,
        action: 'command.queued',
        commandType: command.commandType,
        commandId: command.commandId,
        reason: 'ok',
      },
    ],
    nowMs,
  );

  return {
    ok: true,
    deduplicated: false,
    command,
    session: {
      ...params.session,
      queue: [...params.session.queue, command],
      audit: nextAudit,
    },
  };
}

/** Host outbound HTTPS poll: delivers only non-expired queued commands and marks them dispatched. */
export function pollOutboundRelayCommands(params: {
  session: OutboundRelaySession;
  hostId: string;
  now?: Date;
}): PollRelayResult {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const hostId = typeof params.hostId === 'string' ? params.hostId.trim().toLowerCase() : '';

  if (hostId !== params.session.hostId) {
    return { ok: false, status: 403, error: 'host_mismatch' };
  }
  if (params.session.revoked) {
    return { ok: false, status: 401, error: 'session_revoked' };
  }
  if (nowMs >= params.session.expiresAtMs) {
    return { ok: false, status: 401, error: 'session_expired' };
  }

  const delivered: RelayCommandRecord[] = [];
  const nextQueue: RelayCommandRecord[] = params.session.queue.map((cmd) => {
    if (cmd.status !== 'queued') return cmd;
    if (nowMs >= cmd.expiresAtMs) {
      return { ...cmd, status: 'expired' };
    }
    const dispatched: RelayCommandRecord = { ...cmd, status: 'dispatched' };
    delivered.push(dispatched);
    return dispatched;
  });

  const nextAudit = pruneAuditTrail(
    [
      ...params.session.audit,
      {
        timestampMs: nowMs,
        timestamp: now.toISOString(),
        sessionId: params.session.sessionId,
        hostId: params.session.hostId,
        actor: `host:${hostId}`,
        action: 'command.polled',
        reason: `delivered=${delivered.length}`,
      },
    ],
    nowMs,
  );

  return {
    ok: true,
    commands: delivered,
    session: {
      ...params.session,
      queue: nextQueue,
      audit: nextAudit,
    },
  };
}
