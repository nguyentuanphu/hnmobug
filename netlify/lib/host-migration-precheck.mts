// HUB-110-HOST-MIGRATION-PRECHECK: Pure TS Hub Host-Machine Migration & Key-Rebind
// Validator (PC <-> VPS): validates signed migration intent, revokes old host fingerprint
// on new host bind, preserves Stripe subscription & realm entitlements, prevents duplicate
// active hosts sharing one licence key, and rolls back cleanly if new host handshake fails.
import type { HostBillingState } from './billing-invoice-guard.mts';
import type { RequestedRealmSpec } from './season-entitlement-matrix.mts';

const HOST_ID_RE = /^[0-9a-f]{16}$/;
const KEY_ID_RE = /^[0-9a-f]{16}$/;
export const MAX_MIGRATION_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface LicenceHostBindingState {
  licenceKeyId: string;
  activeHostIds: string[];
  revokedHostIds: string[];
  billing: HostBillingState;
  realms: RequestedRealmSpec[];
}

export interface SignedMigrationIntent {
  intentId: string;
  licenceKeyId: string;
  fromHostId: string;
  toHostId: string;
  issuedAtMs: number;
  expiresAtMs: number;
  signatureVerified: boolean;
  signatureKeyId: string | null;
}

export type HostMigrationResult =
  | {
      ok: true;
      status: 'migrated' | 'rolled_back';
      binding: LicenceHostBindingState;
      auditReason: string;
    }
  | {
      ok: false;
      error:
        | 'invalid_host_id'
        | 'same_host_noop'
        | 'unsigned_intent_rejected'
        | 'invalid_migration_window'
        | 'future_issued_at'
        | 'migration_token_expired'
        | 'licence_mismatch'
        | 'source_host_not_active'
        | 'duplicate_active_host';
    };

function normalizeHostId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return HOST_ID_RE.test(trimmed) ? trimmed : null;
}

export function executeHostMigration(params: {
  binding: LicenceHostBindingState;
  intent: SignedMigrationIntent;
  toHostHandshakeOk: boolean;
  now?: Date;
}): HostMigrationResult {
  const nowMs = (params.now ?? new Date()).getTime();
  const fromHostId = normalizeHostId(params.intent.fromHostId);
  const toHostId = normalizeHostId(params.intent.toHostId);

  if (!fromHostId || !toHostId) {
    return { ok: false, error: 'invalid_host_id' };
  }
  if (fromHostId === toHostId) {
    return { ok: false, error: 'same_host_noop' };
  }
  if (
    !params.intent.signatureVerified ||
    !params.intent.signatureKeyId ||
    !KEY_ID_RE.test(params.intent.signatureKeyId)
  ) {
    return { ok: false, error: 'unsigned_intent_rejected' };
  }
  if (
    !Number.isFinite(params.intent.issuedAtMs) ||
    !Number.isFinite(params.intent.expiresAtMs) ||
    params.intent.expiresAtMs <= params.intent.issuedAtMs
  ) {
    return { ok: false, error: 'invalid_migration_window' };
  }
  if (params.intent.issuedAtMs > nowMs + MAX_MIGRATION_CLOCK_SKEW_MS) {
    return { ok: false, error: 'future_issued_at' };
  }
  if (nowMs >= params.intent.expiresAtMs) {
    return { ok: false, error: 'migration_token_expired' };
  }
  if (params.intent.licenceKeyId !== params.binding.licenceKeyId) {
    return { ok: false, error: 'licence_mismatch' };
  }

  // Prevent two active hosts sharing one licence key simultaneously
  if (params.binding.activeHostIds.length > 1) {
    return { ok: false, error: 'duplicate_active_host' };
  }
  if (!params.binding.activeHostIds.includes(fromHostId)) {
    return { ok: false, error: 'source_host_not_active' };
  }
  if (params.binding.activeHostIds.includes(toHostId)) {
    return { ok: false, error: 'duplicate_active_host' };
  }

  // If new host fails handshake, roll back cleanly keeping fromHostId active & entitlements untouched
  if (!params.toHostHandshakeOk) {
    return {
      ok: true,
      status: 'rolled_back',
      binding: {
        ...params.binding,
        activeHostIds: [fromHostId],
      },
      auditReason: 'new_host_handshake_failed_rolled_back',
    };
  }

  const nextRevoked = params.binding.revokedHostIds.includes(fromHostId)
    ? [...params.binding.revokedHostIds]
    : [...params.binding.revokedHostIds, fromHostId];

  const nextBinding: LicenceHostBindingState = {
    licenceKeyId: params.binding.licenceKeyId,
    activeHostIds: [toHostId],
    revokedHostIds: nextRevoked,
    billing: {
      ...params.binding.billing,
      hostId: toHostId,
      preserveHostData: true,
    },
    realms: [...params.binding.realms],
  };

  return {
    ok: true,
    status: 'migrated',
    binding: nextBinding,
    auditReason: 'pc_vps_migration_bound_old_host_revoked',
  };
}
