// HUB-110-CANARY-ROLLOUT-GUARD: Pure TS Live-Testing (Canary) -> Patch -> Full Publish
// rollout guard with strict 16-hex host allowlist isolation, signed SHA-256 promotion gate,
// instant rollbackToPreviousStable preserving canary telemetry, and SHA-256 hash-chained audit trail.
import { createHash } from 'node:crypto';
import { isValidLowerSha256 } from './manifest-integrity.mts';
import { parseStrictSemver } from './version-compat.mts';

const MACHINE_ID_RE = /^[0-9a-f]{16}$/;
const KEY_ID_RE = /^[0-9a-f]{16}$/;
const GENESIS_HASH = '0'.repeat(64);
const MAX_TELEMETRY_SAMPLES = 500;

export interface CanaryChannelManifest {
  version: string;
  manifestSha256: string;
  signatureVerified: boolean;
  signatureKeyId: string | null;
  releasedAt: string;
}

export interface CanaryTelemetrySample {
  machineId: string;
  version: string;
  reportedAt: string;
  healthy: boolean;
  note?: string;
}

export type CanaryGuardAuditAction =
  | 'canary-published'
  | 'canary-patched'
  | 'promoted-to-stable'
  | 'rolled-back';

export interface CanaryGuardAuditEvent {
  timestamp: string;
  action: CanaryGuardAuditAction;
  actor: string;
  version: string;
  previousStableVersion: string | null;
  manifestSha256: string;
  reason: string | null;
  prevHash: string;
  entryHash: string;
}

export interface CanaryRolloutGuardState {
  allowlistedHostIds: string[];
  canary: CanaryChannelManifest | null;
  stable: CanaryChannelManifest;
  previousStable: CanaryChannelManifest | null;
  telemetry: CanaryTelemetrySample[];
  auditTrail: CanaryGuardAuditEvent[];
}

export type GuardOperationResult =
  | { ok: true; state: CanaryRolloutGuardState }
  | {
      ok: false;
      error:
        | 'invalid_semver'
        | 'invalid_manifest_sha256'
        | 'unsigned_manifest_rejected'
        | 'no_canary_staged'
        | 'sha256_mismatch'
        | 'no_previous_stable';
    };

function normalizeMachineId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  return MACHINE_ID_RE.test(normalized) ? normalized : null;
}

function normalizeAllowlist(ids: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const id of ids) {
    const clean = normalizeMachineId(id);
    if (clean) unique.add(clean);
  }
  return Array.from(unique);
}

function computeGuardAuditHash(entry: Omit<CanaryGuardAuditEvent, 'entryHash'>): string {
  const canonical = JSON.stringify({
    timestamp: entry.timestamp,
    action: entry.action,
    actor: entry.actor,
    version: entry.version,
    previousStableVersion: entry.previousStableVersion,
    manifestSha256: entry.manifestSha256,
    reason: entry.reason,
    prevHash: entry.prevHash,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

function appendGuardAudit(
  trail: readonly CanaryGuardAuditEvent[],
  event: Omit<CanaryGuardAuditEvent, 'prevHash' | 'entryHash'>,
): CanaryGuardAuditEvent[] {
  const prevHash = trail.length > 0 ? trail[trail.length - 1].entryHash : GENESIS_HASH;
  const fullWithoutHash = { ...event, prevHash };
  const entryHash = computeGuardAuditHash(fullWithoutHash);
  return [...trail, { ...fullWithoutHash, entryHash }];
}

function validateSignedManifest(manifest: CanaryChannelManifest): GuardOperationResult | null {
  if (!parseStrictSemver(manifest.version)) {
    return { ok: false, error: 'invalid_semver' };
  }
  if (!isValidLowerSha256(manifest.manifestSha256)) {
    return { ok: false, error: 'invalid_manifest_sha256' };
  }
  if (!manifest.signatureVerified || !manifest.signatureKeyId || !KEY_ID_RE.test(manifest.signatureKeyId)) {
    return { ok: false, error: 'unsigned_manifest_rejected' };
  }
  return null;
}

export function createCanaryRolloutGuardState(params: {
  initialStable: CanaryChannelManifest;
  allowlistedHostIds: readonly string[];
}): CanaryRolloutGuardState {
  const invalid = validateSignedManifest(params.initialStable);
  if (invalid && !invalid.ok) {
    throw new Error(`Invalid initial stable manifest: ${invalid.error}`);
  }
  return {
    allowlistedHostIds: normalizeAllowlist(params.allowlistedHostIds),
    canary: null,
    stable: { ...params.initialStable },
    previousStable: null,
    telemetry: [],
    auditTrail: [],
  };
}

/** Enforces explicit host allowlist for canary channel; non-allowlisted hosts always receive stable. */
export function resolveChannelManifestForHost(
  state: CanaryRolloutGuardState,
  rawMachineId: unknown,
): { channel: 'canary' | 'stable'; manifest: CanaryChannelManifest } {
  const machineId = normalizeMachineId(rawMachineId);
  if (machineId && state.canary && state.allowlistedHostIds.includes(machineId)) {
    return { channel: 'canary', manifest: state.canary };
  }
  return { channel: 'stable', manifest: state.stable };
}

/** Stage an initial canary or apply a hotfix patch directly onto the canary channel. */
export function stageOrPatchCanary(
  state: CanaryRolloutGuardState,
  nextCanary: CanaryChannelManifest,
  actor: string,
  reason: string | null = null,
  now = new Date(),
): GuardOperationResult {
  const invalid = validateSignedManifest(nextCanary);
  if (invalid) return invalid;

  const action: CanaryGuardAuditAction = state.canary ? 'canary-patched' : 'canary-published';
  const auditTrail = appendGuardAudit(state.auditTrail, {
    timestamp: now.toISOString(),
    action,
    actor,
    version: nextCanary.version,
    previousStableVersion: state.stable.version,
    manifestSha256: nextCanary.manifestSha256,
    reason,
  });

  return {
    ok: true,
    state: {
      ...state,
      canary: { ...nextCanary },
      auditTrail,
    },
  };
}

/** Validate signed manifest SHA-256 and promote canary -> stable while preserving telemetry. */
export function promoteCanaryToStable(
  state: CanaryRolloutGuardState,
  expectedManifestSha256: string,
  actor: string,
  now = new Date(),
): GuardOperationResult {
  if (!state.canary) {
    return { ok: false, error: 'no_canary_staged' };
  }
  const invalid = validateSignedManifest(state.canary);
  if (invalid) return invalid;

  if (!isValidLowerSha256(expectedManifestSha256) || state.canary.manifestSha256 !== expectedManifestSha256) {
    return { ok: false, error: 'sha256_mismatch' };
  }

  const auditTrail = appendGuardAudit(state.auditTrail, {
    timestamp: now.toISOString(),
    action: 'promoted-to-stable',
    actor,
    version: state.canary.version,
    previousStableVersion: state.stable.version,
    manifestSha256: state.canary.manifestSha256,
    reason: null,
  });

  return {
    ok: true,
    state: {
      ...state,
      previousStable: state.stable,
      stable: state.canary,
      canary: null,
      auditTrail,
    },
  };
}

/** Instant rollback to previousStable without deleting canary telemetry. */
export function rollbackToPreviousStable(
  state: CanaryRolloutGuardState,
  actor: string,
  reason: string,
  now = new Date(),
): GuardOperationResult {
  if (!state.previousStable) {
    return { ok: false, error: 'no_previous_stable' };
  }

  const restored = state.previousStable;
  const auditTrail = appendGuardAudit(state.auditTrail, {
    timestamp: now.toISOString(),
    action: 'rolled-back',
    actor,
    version: restored.version,
    previousStableVersion: state.stable.version,
    manifestSha256: restored.manifestSha256,
    reason,
  });

  return {
    ok: true,
    state: {
      ...state,
      stable: restored,
      previousStable: null,
      auditTrail,
    },
  };
}

export function recordCanaryTelemetry(
  state: CanaryRolloutGuardState,
  sample: CanaryTelemetrySample,
): CanaryRolloutGuardState {
  const nextTelemetry = [...state.telemetry, sample].slice(-MAX_TELEMETRY_SAMPLES);
  return { ...state, telemetry: nextTelemetry };
}

export function verifyCanaryGuardAuditChain(trail: readonly CanaryGuardAuditEvent[]): boolean {
  let prevHash = GENESIS_HASH;
  for (const entry of trail) {
    if (entry.prevHash !== prevHash) return false;
    const expected = computeGuardAuditHash({
      timestamp: entry.timestamp,
      action: entry.action,
      actor: entry.actor,
      version: entry.version,
      previousStableVersion: entry.previousStableVersion,
      manifestSha256: entry.manifestSha256,
      reason: entry.reason,
      prevHash: entry.prevHash,
    });
    if (entry.entryHash !== expected) return false;
    prevHash = entry.entryHash;
  }
  return true;
}
