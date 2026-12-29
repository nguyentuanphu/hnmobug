// Hub Owner/Host active-session metadata & revoke-all-sessions guard (zero raw tokens or raw IPs).
import { createHash } from 'node:crypto';

export type SessionScope = 'owner' | 'host';

export const MAX_ACTIVE_SESSIONS = 10;

export interface SessionDeviceEntry {
  sessionHash: string;
  scope: SessionScope;
  principalId: string;
  userAgentSummary: string;
  issuedAt: string;
  lastSeenAt: string;
  credentialEpoch: number;
}

export interface SessionRegistryState {
  credentialEpoch: number;
  sessions: SessionDeviceEntry[];
}

export function hashSessionId(rawSessionId: string): string {
  return createHash('sha256').update(`hnmo-session-audit|${rawSessionId}`, 'utf8').digest('hex');
}

export function summarizeUserAgent(rawUa: unknown): string {
  if (typeof rawUa !== 'string') return 'unknown';
  const cleaned = rawUa.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned ? cleaned.slice(0, 80) : 'unknown';
}

export function createEmptySessionRegistry(credentialEpoch = 1): SessionRegistryState {
  return { credentialEpoch, sessions: [] };
}

/** Registers or refreshes a session without storing raw tokens or raw IPs, capping at MAX_ACTIVE_SESSIONS. */
export function registerActiveSession(
  state: SessionRegistryState,
  input: { rawSessionId: string; scope: SessionScope; principalId: string; userAgent?: unknown; now?: Date },
): SessionRegistryState {
  const nowIso = (input.now ?? new Date()).toISOString();
  const sHash = hashSessionId(input.rawSessionId);
  const existing = state.sessions.find((s) => s.sessionHash === sHash && s.scope === input.scope);
  const filtered = state.sessions.filter((s) => !(s.sessionHash === sHash && s.scope === input.scope));

  const nextEntry: SessionDeviceEntry = {
    sessionHash: sHash,
    scope: input.scope,
    principalId: input.principalId,
    userAgentSummary: summarizeUserAgent(input.userAgent),
    issuedAt: existing?.issuedAt ?? nowIso,
    lastSeenAt: nowIso,
    credentialEpoch: state.credentialEpoch,
  };

  const combined = [...filtered, nextEntry];
  if (combined.length > MAX_ACTIVE_SESSIONS) {
    combined.sort((a, b) => Date.parse(a.lastSeenAt) - Date.parse(b.lastSeenAt));
    combined.splice(0, combined.length - MAX_ACTIVE_SESSIONS);
  }
  return { credentialEpoch: state.credentialEpoch, sessions: combined };
}

/** Checks whether a session is active and matches the current credentialEpoch & scope. */
export function isSessionActive(
  state: SessionRegistryState,
  rawSessionId: string,
  scope: SessionScope,
): boolean {
  const sHash = hashSessionId(rawSessionId);
  return state.sessions.some(
    (s) => s.sessionHash === sHash && s.scope === scope && s.credentialEpoch === state.credentialEpoch,
  );
}

/** Revokes a single session within `scope` (cross-scope sessions remain isolated). */
export function revokeSingleSession(
  state: SessionRegistryState,
  rawSessionId: string,
  scope: SessionScope,
): SessionRegistryState {
  const sHash = hashSessionId(rawSessionId);
  return {
    credentialEpoch: state.credentialEpoch,
    sessions: state.sessions.filter((s) => !(s.sessionHash === sHash && s.scope === scope)),
  };
}

/** Revokes all other sessions in `scope` while preserving the current session (and other scopes). */
export function revokeAllOtherSessions(
  state: SessionRegistryState,
  keepRawSessionId: string,
  scope: SessionScope,
): SessionRegistryState {
  const keepHash = hashSessionId(keepRawSessionId);
  return {
    credentialEpoch: state.credentialEpoch,
    sessions: state.sessions.filter((s) => s.scope !== scope || s.sessionHash === keepHash),
  };
}

/** Immediately invalidates all sessions in the registry on password, OAuth binding, or role change. */
export function rotateCredentialEpoch(state: SessionRegistryState): SessionRegistryState {
  return {
    credentialEpoch: state.credentialEpoch + 1,
    sessions: [],
  };
}

export const sessionDeviceAuditGuard = {
  hashSessionId,
  summarizeUserAgent,
  createEmptySessionRegistry,
  registerActiveSession,
  isSessionActive,
  revokeSingleSession,
  revokeAllOtherSessions,
  rotateCredentialEpoch,
};
