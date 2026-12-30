// Fail-closed Hub Owner SuperAdmin vs Host Account role-boundary guards.
import { canonicalEmail } from './accounts.mts';
import { json } from './hub.mts';

export type HubPrincipalRole = 'owner' | 'host';

export interface OwnerSessionContext {
  role: 'owner';
  deviceId: string;
  trusted: boolean;
  exp: number;
}

export interface HostSessionContext {
  role: 'host';
  accountId: string;
  canonicalEmail: string;
  exp: number;
}

export type RoleGuardResult<T> =
  | { ok: true; principal: T }
  | { ok: false; status: 401 | 403; error: string; response: Response };

/**
 * Normalizes an email address using canonical Gmail dot/plus-alias folding
 * for identity matching, without ever granting Owner privileges.
 */
export function normalizeCanonicalEmailForRole(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || !trimmed.includes('@')) return null;
  return canonicalEmail(trimmed);
}

/**
 * Fail-closed guard for Hub Owner SuperAdmin operations (`/api/admin/*`, console controls,
 * billing overrides, host suspension, signing/release actions).
 * Rejects Host sessions (even when sharing the same email), missing/tampered role claims,
 * expired sessions, untrusted devices, and missing `X-Console: 1` CSRF headers.
 */
export function assertHubOwnerSession(
  session: unknown,
  options: { requireTrusted?: boolean; req?: Request; nowMs?: number } = {},
): RoleGuardResult<OwnerSessionContext> {
  const nowMs = options.nowMs ?? Date.now();
  if (!session || typeof session !== 'object') {
    return { ok: false, status: 401, error: 'owner_auth_required', response: json({ error: 'owner_auth_required' }, 401) };
  }
  const s = session as Partial<OwnerSessionContext> & { role?: unknown };
  if (s.role !== 'owner' || typeof s.deviceId !== 'string' || !s.deviceId.trim()) {
    return { ok: false, status: 403, error: 'owner_role_required', response: json({ error: 'owner_role_required' }, 403) };
  }
  if (typeof s.exp !== 'number' || !Number.isFinite(s.exp) || s.exp <= nowMs) {
    return { ok: false, status: 401, error: 'owner_session_expired', response: json({ error: 'owner_session_expired' }, 401) };
  }
  if ((options.requireTrusted ?? true) && s.trusted !== true) {
    return { ok: false, status: 403, error: 'untrusted_device', response: json({ error: 'untrusted_device' }, 403) };
  }
  if (options.req && options.req.headers.get('x-console') !== '1') {
    return { ok: false, status: 403, error: 'csrf_header_required', response: json({ error: 'csrf_header_required' }, 403) };
  }
  return {
    ok: true,
    principal: { role: 'owner', deviceId: s.deviceId, trusted: Boolean(s.trusted), exp: s.exp },
  };
}

/**
 * Fail-closed guard for Host Account operations (`/account/*`, host server linking).
 * Rejects Owner-only or missing/tampered role claims and expired sessions.
 */
export function assertHostSession(
  session: unknown,
  options: { nowMs?: number } = {},
): RoleGuardResult<HostSessionContext> {
  const nowMs = options.nowMs ?? Date.now();
  if (!session || typeof session !== 'object') {
    return { ok: false, status: 401, error: 'host_auth_required', response: json({ error: 'host_auth_required' }, 401) };
  }
  const s = session as Partial<HostSessionContext> & { role?: unknown };
  if (s.role !== 'host' || typeof s.accountId !== 'string' || !s.accountId.trim()) {
    return { ok: false, status: 403, error: 'host_role_required', response: json({ error: 'host_role_required' }, 403) };
  }
  if (typeof s.exp !== 'number' || !Number.isFinite(s.exp) || s.exp <= nowMs) {
    return { ok: false, status: 401, error: 'host_session_expired', response: json({ error: 'host_session_expired' }, 401) };
  }
  const email = normalizeCanonicalEmailForRole(s.canonicalEmail);
  if (!email) {
    return { ok: false, status: 403, error: 'host_role_required', response: json({ error: 'host_role_required' }, 403) };
  }
  return {
    ok: true,
    principal: { role: 'host', accountId: s.accountId, canonicalEmail: email, exp: s.exp },
  };
}
