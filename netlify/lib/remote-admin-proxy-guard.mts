// HUB-110-REMOTE-ADMIN-PROXY-GUARD: Pure TS Hub -> Host Remote Admin Panel Proxy
// Security & Consent Guard (distinct from HVR): enforces explicit host opt-in, time-bounded
// consent tokens (default 30m TTL, instant host revocation), strict route allowlist,
// tunnel-online fail-closed check, and full per-action audit trail.
import { randomUUID } from 'node:crypto';

export const DEFAULT_REMOTE_ADMIN_TTL_MS = 30 * 60 * 1000;
const MACHINE_ID_RE = /^[0-9a-f]{16}$/;
const MAX_AUDIT_ENTRIES = 500;

export const ALLOWED_REMOTE_ADMIN_ROUTES = [
  '/api/admin/status',
  '/api/admin/realms',
  '/api/admin/players',
  '/api/admin/maintenance',
  '/api/admin/logs/recent',
] as const;

const BLOCKED_ROUTE_SEGMENTS_RE = /(?:^|\/)(?:\.\.|fs|filesystem|files|secrets?|env|export|keys?|tokens?|backup|restore|shell|exec)(?:\/|$)/i;

export interface RemoteAdminHostState {
  hostId: string;
  remoteAdminEnabled: boolean;
  tunnelOnline: boolean;
  revokedEpoch: number;
}

export interface RemoteAdminConsentToken {
  tokenId: string;
  hostId: string;
  actor: string;
  issuedAtMs: number;
  expiresAtMs: number;
  revokedEpoch: number;
  revoked: boolean;
}

export interface RemoteAdminProxyAuditEntry {
  timestamp: string;
  actor: string;
  hostId: string;
  route: string;
  status: 'allowed' | 'denied';
  reason: string;
}

export type RemoteAdminProxyDecision =
  | {
      ok: true;
      status: 200;
      route: string;
      auditEntry: RemoteAdminProxyAuditEntry;
    }
  | {
      ok: false;
      status: 403 | 401 | 503;
      error:
        | 'invalid_host_id'
        | 'remote_admin_opt_out'
        | 'tunnel_offline'
        | 'consent_expired'
        | 'consent_revoked'
        | 'host_mismatch'
        | 'route_blocked';
      auditEntry: RemoteAdminProxyAuditEntry;
    };

export function normalizeRemoteAdminHostId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return MACHINE_ID_RE.test(trimmed) ? trimmed : null;
}

export function normalizeRemoteAdminRoute(rawRoute: unknown): string | null {
  if (typeof rawRoute !== 'string') return null;
  const trimmed = rawRoute.trim();
  if (!trimmed.startsWith('/')) return null;
  const pathOnly = trimmed.split('?')[0].split('#')[0];
  if (BLOCKED_ROUTE_SEGMENTS_RE.test(pathOnly)) return null;
  if (!(ALLOWED_REMOTE_ADMIN_ROUTES as readonly string[]).includes(pathOnly)) {
    return null;
  }
  return pathOnly;
}

export function issueRemoteAdminConsentToken(
  host: RemoteAdminHostState,
  actor: string,
  ttlMs = DEFAULT_REMOTE_ADMIN_TTL_MS,
  now = new Date(),
): RemoteAdminConsentToken | null {
  const hostId = normalizeRemoteAdminHostId(host.hostId);
  if (!hostId || !host.remoteAdminEnabled || !host.tunnelOnline) return null;
  const boundedTtl = Math.max(1000, Math.min(ttlMs, DEFAULT_REMOTE_ADMIN_TTL_MS));
  const issuedAtMs = now.getTime();
  return {
    tokenId: randomUUID(),
    hostId,
    actor: actor.trim() || 'support',
    issuedAtMs,
    expiresAtMs: issuedAtMs + boundedTtl,
    revokedEpoch: host.revokedEpoch,
    revoked: false,
  };
}

/** Instantly revoke a single consent token or bump host revokedEpoch to invalidate all tokens. */
export function revokeHostRemoteAdminConsent(
  host: RemoteAdminHostState,
  token?: RemoteAdminConsentToken,
): { host: RemoteAdminHostState; token?: RemoteAdminConsentToken } {
  return {
    host: {
      ...host,
      revokedEpoch: host.revokedEpoch + 1,
    },
    token: token ? { ...token, revoked: true } : undefined,
  };
}

export function evaluateRemoteAdminProxyRequest(params: {
  host: RemoteAdminHostState;
  token: RemoteAdminConsentToken | null;
  route: unknown;
  auditLog?: RemoteAdminProxyAuditEntry[];
  now?: Date;
}): RemoteAdminProxyDecision {
  const now = params.now ?? new Date();
  const timestamp = now.toISOString();
  const hostId = normalizeRemoteAdminHostId(params.host.hostId) ?? 'invalid';
  const actor = params.token?.actor ?? 'unknown';
  const rawRoute = typeof params.route === 'string' ? params.route : '';

  const deny = (
    status: 401 | 403 | 503,
    error: Extract<RemoteAdminProxyDecision, { ok: false }>['error'],
  ): RemoteAdminProxyDecision => {
    const auditEntry: RemoteAdminProxyAuditEntry = {
      timestamp,
      actor,
      hostId,
      route: rawRoute,
      status: 'denied',
      reason: error,
    };
    if (params.auditLog) {
      params.auditLog.push(auditEntry);
      if (params.auditLog.length > MAX_AUDIT_ENTRIES) {
        params.auditLog.splice(0, params.auditLog.length - MAX_AUDIT_ENTRIES);
      }
    }
    return { ok: false, status, error, auditEntry };
  };

  if (hostId === 'invalid') {
    return deny(403, 'invalid_host_id');
  }
  if (!params.host.remoteAdminEnabled) {
    return deny(403, 'remote_admin_opt_out');
  }
  if (!params.host.tunnelOnline) {
    return deny(503, 'tunnel_offline');
  }
  if (!params.token || params.token.revoked || params.token.revokedEpoch !== params.host.revokedEpoch) {
    return deny(401, 'consent_revoked');
  }
  if (params.token.hostId !== hostId) {
    return deny(403, 'host_mismatch');
  }
  if (now.getTime() >= params.token.expiresAtMs) {
    return deny(401, 'consent_expired');
  }

  const normalizedRoute = normalizeRemoteAdminRoute(params.route);
  if (!normalizedRoute) {
    return deny(403, 'route_blocked');
  }

  const auditEntry: RemoteAdminProxyAuditEntry = {
    timestamp,
    actor,
    hostId,
    route: normalizedRoute,
    status: 'allowed',
    reason: 'ok',
  };
  if (params.auditLog) {
    params.auditLog.push(auditEntry);
    if (params.auditLog.length > MAX_AUDIT_ENTRIES) {
      params.auditLog.splice(0, params.auditLog.length - MAX_AUDIT_ENTRIES);
    }
  }
  return { ok: true, status: 200, route: normalizedRoute, auditEntry };
}
