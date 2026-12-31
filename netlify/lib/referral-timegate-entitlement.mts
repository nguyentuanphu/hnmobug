// HUB-110-W5-REFERRAL-TIMEGATE-API:
// Referral Time-Gate Anti-Abuse Engine & 4-Tier Entitlement API (ALL DEFAULT OFF).
// Lifecycle: Installed -> Verifying -> Qualified (with Revoked / Expired fail-closed states).
// Tiers 1 & 4: permanent (unless revoked); Tier 2: 30-day expiry; Tier 3: 90-day expiry.
// Signed with Ed25519 (HNMO-REFERRAL-ENTITLEMENT-V1) for offline server verification.

import { createHash, verify as edVerify } from 'node:crypto';
import { sydneyDay } from './day.mts';
import type { Store } from './hub.mts';
import { signPayload } from './keys.mts';
import { mutate } from './ledger.mts';
import type { HmbFeatureKey } from './owner-switch-registry.mts';
import {
  DEFAULT_MIN_CUMULATIVE_ONLINE_HOURS,
  DEFAULT_MIN_DISTINCT_ONLINE_DAYS,
  DEFAULT_MIN_REAL_HUMAN_LOGINS,
  DEFAULT_MONTHLY_QUALIFICATION_CAP,
  DEFAULT_QUALIFICATION_WINDOW_DAYS,
  REFERRAL_MILESTONE_LADDER,
  REFERRAL_PROGRAM_FEATURE_ID,
  type ReferralUnlockFeatureId,
} from './host-referral-program.mts';

export const REFERRAL_ENTITLEMENT_DOMAIN = 'HNMO-REFERRAL-ENTITLEMENT-V1\n';
export const REFERRAL_TIMEGATE_CONFIG_KEY = 'config/referral-timegate-v1';
export const REFERRAL_TIMEGATE_RECORDS_KEY = 'referral/timegate-records-v1';

const HEX16_RE = /^[0-9a-f]{16}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export type TimeGateLifecycleStage =
  | 'Installed'
  | 'Verifying'
  | 'Qualified'
  | 'Revoked'
  | 'Expired';

export type ReferralTierNumber = 1 | 2 | 3 | 4;
export type TierExpiryPolicy = 'permanent' | '30d' | '90d';

export interface ReferralTierDefinition {
  tier: ReferralTierNumber;
  requiredQualifiedHosts: 1 | 3 | 5 | 10;
  expiryPolicy: TierExpiryPolicy;
  ttlDays: number | null;
  features: readonly ReferralUnlockFeatureId[];
}

export const REFERRAL_4TIER_DEFINITIONS: readonly ReferralTierDefinition[] = [
  {
    tier: 1,
    requiredQualifiedHosts: 1,
    expiryPolicy: 'permanent',
    ttlDays: null,
    features: REFERRAL_MILESTONE_LADDER[0].unlocks,
  },
  {
    tier: 2,
    requiredQualifiedHosts: 3,
    expiryPolicy: '30d',
    ttlDays: 30,
    features: REFERRAL_MILESTONE_LADDER[1].unlocks,
  },
  {
    tier: 3,
    requiredQualifiedHosts: 5,
    expiryPolicy: '90d',
    ttlDays: 90,
    features: REFERRAL_MILESTONE_LADDER[2].unlocks,
  },
  {
    tier: 4,
    requiredQualifiedHosts: 10,
    expiryPolicy: 'permanent',
    ttlDays: null,
    features: REFERRAL_MILESTONE_LADDER[3].unlocks,
  },
] as const;

export interface ReferralTimeGateConfig {
  featureId: typeof REFERRAL_PROGRAM_FEATURE_ID;
  enabled: boolean;
  minDistinctDays: number;
  minActiveUptimeHours: number;
  minRealHumanLogins: number;
  qualificationWindowDays: number;
  monthlyCap: number;
  revokedReferrerHashes: string[];
  revokedMachineIds: string[];
  revision: number;
  updatedAtUtc: string;
}

export interface ReferralTimeGateRecord {
  attributionId: string;
  referrerGoogleIdHash: string;
  referredGoogleIdHash: string;
  referrerMachineId: string;
  referredMachineId: string;
  stage: TimeGateLifecycleStage;
  observedSydneyDays: string[];
  activeUptimeHours: number;
  realHumanLogins: number;
  installedAtUtc: string;
  windowEndsAtUtc: string;
  qualifiedAtUtc: string | null;
  revocationReason: string | null;
}

export interface TierEntitlementGrant {
  tier: ReferralTierNumber;
  enabled: boolean;
  expiryPolicy: TierExpiryPolicy;
  grantedAtUtc: string | null;
  expiresAtUtc: string | null;
  features: ReferralUnlockFeatureId[];
}

export const DEFAULT_HMB_REFERRAL_LADDER: Partial<Record<ReferralTierNumber, readonly HmbFeatureKey[]>> = {
  1: [],
  2: [], // Tier 2 (3 hosts): Map Studio only (never replace or add unapproved HMB switches)
  3: ['autoplay_human_loop'], // Tier 3 (5 hosts): AutoPlay unlocked at 5 qualified hosts
  4: [],
};

export interface ReferralEntitlementPayload {
  schemaVersion: 1;
  featureId: typeof REFERRAL_PROGRAM_FEATURE_ID;
  machineId: string;
  programEnabled: boolean;
  revoked: boolean;
  qualifiedCount: number;
  tiers: TierEntitlementGrant[];
  activeFeatures: ReferralUnlockFeatureId[];
  hmbUnlocks?: HmbFeatureKey[];
  issuedAtUtc: string;
}

export interface SignedReferralEntitlementEnvelope {
  payload: ReferralEntitlementPayload;
  signatureBase64: string;
}

export function defaultReferralTimeGateConfig(): ReferralTimeGateConfig {
  return {
    featureId: REFERRAL_PROGRAM_FEATURE_ID,
    enabled: false, // DEFAULT OFF
    minDistinctDays: DEFAULT_MIN_DISTINCT_ONLINE_DAYS,
    minActiveUptimeHours: DEFAULT_MIN_CUMULATIVE_ONLINE_HOURS,
    minRealHumanLogins: DEFAULT_MIN_REAL_HUMAN_LOGINS,
    qualificationWindowDays: DEFAULT_QUALIFICATION_WINDOW_DAYS,
    monthlyCap: DEFAULT_MONTHLY_QUALIFICATION_CAP,
    revokedReferrerHashes: [],
    revokedMachineIds: [],
    revision: 0,
    updatedAtUtc: new Date(0).toISOString(),
  };
}

export function installReferralTimeGate(params: {
  config: ReferralTimeGateConfig;
  existingRecords: readonly ReferralTimeGateRecord[];
  attributionId: string;
  referrerGoogleIdHash: string;
  referredGoogleIdHash: string;
  referrerGoogleVerified: boolean;
  referredGoogleVerified: boolean;
  referrerMachineId: string;
  referredMachineId: string;
  now?: Date;
}):
  | { ok: true; record: ReferralTimeGateRecord }
  | {
      ok: false;
      error:
        | 'referral_program_disabled'
        | 'unverified_google'
        | 'invalid_machine_id'
        | 'self_referral'
        | 'duplicate_machine'
        | 'referrer_revoked';
    } {
  if (!params.config.enabled) {
    return { ok: false, error: 'referral_program_disabled' };
  }
  if (!params.referrerGoogleVerified || !params.referredGoogleVerified) {
    return { ok: false, error: 'unverified_google' };
  }

  const refMachine = params.referrerMachineId.trim().toLowerCase();
  const newMachine = params.referredMachineId.trim().toLowerCase();
  if (!HEX16_RE.test(refMachine) || !HEX16_RE.test(newMachine)) {
    return { ok: false, error: 'invalid_machine_id' };
  }

  if (
    params.referrerGoogleIdHash === params.referredGoogleIdHash ||
    refMachine === newMachine
  ) {
    return { ok: false, error: 'self_referral' };
  }

  if (
    params.config.revokedReferrerHashes.includes(params.referrerGoogleIdHash) ||
    params.config.revokedMachineIds.includes(refMachine) ||
    params.config.revokedMachineIds.includes(newMachine)
  ) {
    return { ok: false, error: 'referrer_revoked' };
  }

  if (
    params.existingRecords.some(
      (r) =>
        r.referredMachineId === newMachine &&
        r.stage !== 'Revoked' &&
        r.stage !== 'Expired',
    )
  ) {
    return { ok: false, error: 'duplicate_machine' };
  }

  const now = params.now ?? new Date();
  const windowEnds = new Date(
    now.getTime() + params.config.qualificationWindowDays * DAY_MS,
  );

  return {
    ok: true,
    record: {
      attributionId: params.attributionId,
      referrerGoogleIdHash: params.referrerGoogleIdHash,
      referredGoogleIdHash: params.referredGoogleIdHash,
      referrerMachineId: refMachine,
      referredMachineId: newMachine,
      stage: 'Installed',
      observedSydneyDays: [],
      activeUptimeHours: 0,
      realHumanLogins: 0,
      installedAtUtc: now.toISOString(),
      windowEndsAtUtc: windowEnds.toISOString(),
      qualifiedAtUtc: null,
      revocationReason: null,
    },
  };
}

export function accumulateReferralUptime(params: {
  config: ReferralTimeGateConfig;
  records: readonly ReferralTimeGateRecord[];
  attributionId: string;
  uptimeHoursDelta: number;
  realHumanLoginsDelta: number;
  isBotTraffic?: boolean;
  now?: Date;
}):
  | { ok: true; record: ReferralTimeGateRecord }
  | {
      ok: false;
      error:
        | 'referral_program_disabled'
        | 'attribution_not_found'
        | 'invalid_stage_transition';
    } {
  if (!params.config.enabled) {
    return { ok: false, error: 'referral_program_disabled' };
  }
  const current = params.records.find((r) => r.attributionId === params.attributionId);
  if (!current) {
    return { ok: false, error: 'attribution_not_found' };
  }
  if (current.stage === 'Revoked' || current.stage === 'Expired') {
    return { ok: false, error: 'invalid_stage_transition' };
  }

  const now = params.now ?? new Date();
  if (current.stage !== 'Qualified' && now.getTime() > Date.parse(current.windowEndsAtUtc)) {
    return {
      ok: true,
      record: {
        ...current,
        stage: 'Expired',
        revocationReason: 'window_expired',
      },
    };
  }

  const day = sydneyDay(now);
  const days = current.observedSydneyDays.includes(day)
    ? current.observedSydneyDays
    : [...current.observedSydneyDays, day];

  const hoursAdded = Math.max(0, Number.isFinite(params.uptimeHoursDelta) ? params.uptimeHoursDelta : 0);
  const humansAdded = params.isBotTraffic
    ? 0
    : Math.max(0, Math.floor(Number.isFinite(params.realHumanLoginsDelta) ? params.realHumanLoginsDelta : 0));

  const nextHours = Number((current.activeUptimeHours + hoursAdded).toFixed(3));
  const nextHumans = current.realHumanLogins + humansAdded;

  let nextStage: TimeGateLifecycleStage = current.stage;
  let qualifiedAtUtc = current.qualifiedAtUtc;

  if (current.stage === 'Installed') {
    nextStage = 'Verifying';
  }

  if (
    nextStage === 'Verifying' &&
    days.length >= params.config.minDistinctDays &&
    nextHours >= params.config.minActiveUptimeHours &&
    nextHumans >= params.config.minRealHumanLogins
  ) {
    const month = day.slice(0, 7);
    const monthlyQualified = params.records.filter(
      (r) =>
        r.referrerGoogleIdHash === current.referrerGoogleIdHash &&
        r.stage === 'Qualified' &&
        r.qualifiedAtUtc !== null &&
        sydneyDay(new Date(r.qualifiedAtUtc)).slice(0, 7) === month,
    ).length;

    if (monthlyQualified < params.config.monthlyCap) {
      nextStage = 'Qualified';
      qualifiedAtUtc = now.toISOString();
    }
  }

  return {
    ok: true,
    record: {
      ...current,
      stage: nextStage,
      observedSydneyDays: days,
      activeUptimeHours: nextHours,
      realHumanLogins: nextHumans,
      qualifiedAtUtc,
    },
  };
}

export function toggleReferralProgramSwitch(
  config: ReferralTimeGateConfig,
  enabled: boolean,
  now: Date = new Date(),
): ReferralTimeGateConfig {
  return {
    ...config,
    enabled,
    revision: config.revision + 1,
    updatedAtUtc: now.toISOString(),
  };
}

export function revokeReferralEntitlementInstant(params: {
  config: ReferralTimeGateConfig;
  records: readonly ReferralTimeGateRecord[];
  referrerGoogleIdHash?: string;
  machineId?: string;
  reason: string;
  now?: Date;
}): { config: ReferralTimeGateConfig; records: ReferralTimeGateRecord[] } {
  const now = params.now ?? new Date();
  const revHashes = new Set(params.config.revokedReferrerHashes);
  const revMachines = new Set(params.config.revokedMachineIds);
  if (params.referrerGoogleIdHash) revHashes.add(params.referrerGoogleIdHash);
  if (params.machineId) revMachines.add(params.machineId.trim().toLowerCase());

  const nextConfig: ReferralTimeGateConfig = {
    ...params.config,
    revokedReferrerHashes: [...revHashes],
    revokedMachineIds: [...revMachines],
    revision: params.config.revision + 1,
    updatedAtUtc: now.toISOString(),
  };

  const nextRecords = params.records.map((r) => {
    const matchHash = params.referrerGoogleIdHash && r.referrerGoogleIdHash === params.referrerGoogleIdHash;
    const matchMachine =
      params.machineId &&
      (r.referrerMachineId === params.machineId.trim().toLowerCase() ||
        r.referredMachineId === params.machineId.trim().toLowerCase());
    if (matchHash || matchMachine) {
      return {
        ...r,
        stage: 'Revoked' as const,
        qualifiedAtUtc: null,
        revocationReason: params.reason,
      };
    }
    return r;
  });

  return { config: nextConfig, records: nextRecords };
}

export function evaluateReferralTierEntitlements(params: {
  config: ReferralTimeGateConfig;
  records: readonly ReferralTimeGateRecord[];
  machineId: string;
  referrerGoogleIdHash?: string;
  hubBlocked?: boolean;
  hmbPrizeLadder?: Partial<Record<ReferralTierNumber, readonly HmbFeatureKey[]>>;
  now?: Date;
}): ReferralEntitlementPayload {
  const now = params.now ?? new Date();
  const cleanMachine = params.machineId.trim().toLowerCase();
  const isRevoked =
    params.hubBlocked === true ||
    params.config.revokedMachineIds.includes(cleanMachine) ||
    Boolean(
      params.referrerGoogleIdHash &&
        params.config.revokedReferrerHashes.includes(params.referrerGoogleIdHash),
    );

  // Fail closed when program is OFF (DEFAULT OFF) or host/referrer is revoked or Hub-blocked
  if (!params.config.enabled || isRevoked || !HEX16_RE.test(cleanMachine)) {
    return {
      schemaVersion: 1,
      featureId: REFERRAL_PROGRAM_FEATURE_ID,
      machineId: cleanMachine,
      programEnabled: params.config.enabled,
      revoked: isRevoked,
      qualifiedCount: 0,
      tiers: REFERRAL_4TIER_DEFINITIONS.map((def) => ({
        tier: def.tier,
        enabled: false,
        expiryPolicy: def.expiryPolicy,
        grantedAtUtc: null,
        expiresAtUtc: null,
        features: [],
      })),
      activeFeatures: [],
      hmbUnlocks: [],
      issuedAtUtc: now.toISOString(),
    };
  }

  const qualifiedRecords = params.records
    .filter(
      (r) =>
        r.stage === 'Qualified' &&
        r.qualifiedAtUtc !== null &&
        (params.referrerGoogleIdHash
          ? r.referrerGoogleIdHash === params.referrerGoogleIdHash
          : r.referrerMachineId === cleanMachine),
    )
    .sort((a, b) => Date.parse(a.qualifiedAtUtc!) - Date.parse(b.qualifiedAtUtc!));

  const qualifiedCount = qualifiedRecords.length;
  const activeFeaturesSet = new Set<ReferralUnlockFeatureId>();

  const tiers: TierEntitlementGrant[] = REFERRAL_4TIER_DEFINITIONS.map((def) => {
    if (qualifiedCount < def.requiredQualifiedHosts) {
      return {
        tier: def.tier,
        enabled: false,
        expiryPolicy: def.expiryPolicy,
        grantedAtUtc: null,
        expiresAtUtc: null,
        features: [],
      };
    }

    const triggerRecord = qualifiedRecords[def.requiredQualifiedHosts - 1];
    const grantedAtMs = Date.parse(triggerRecord.qualifiedAtUtc!);
    const expiresAtMs = def.ttlDays === null ? null : grantedAtMs + def.ttlDays * DAY_MS;
    const isExpired = expiresAtMs !== null && now.getTime() > expiresAtMs;

    if (isExpired) {
      return {
        tier: def.tier,
        enabled: false,
        expiryPolicy: def.expiryPolicy,
        grantedAtUtc: new Date(grantedAtMs).toISOString(),
        expiresAtUtc: new Date(expiresAtMs).toISOString(),
        features: [],
      };
    }

    for (const f of def.features) activeFeaturesSet.add(f);
    return {
      tier: def.tier,
      enabled: true,
      expiryPolicy: def.expiryPolicy,
      grantedAtUtc: new Date(grantedAtMs).toISOString(),
      expiresAtUtc: expiresAtMs === null ? null : new Date(expiresAtMs).toISOString(),
      features: [...def.features],
    };
  });

  const hmbLadder = params.hmbPrizeLadder ?? DEFAULT_HMB_REFERRAL_LADDER;
  const hmbUnlocksSet = new Set<HmbFeatureKey>();
  for (const t of tiers) {
    if (t.enabled) {
      for (const h of hmbLadder[t.tier] ?? []) hmbUnlocksSet.add(h);
    }
  }

  return {
    schemaVersion: 1,
    featureId: REFERRAL_PROGRAM_FEATURE_ID,
    machineId: cleanMachine,
    programEnabled: true,
    revoked: false,
    qualifiedCount,
    tiers,
    activeFeatures: [...activeFeaturesSet],
    hmbUnlocks: [...hmbUnlocksSet],
    issuedAtUtc: now.toISOString(),
  };
}

export function signReferralEntitlement(
  payload: ReferralEntitlementPayload,
  privateKeyPem: string,
): SignedReferralEntitlementEnvelope {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const signatureBase64 = signPayload(REFERRAL_ENTITLEMENT_DOMAIN, bytes, privateKeyPem);
  return { payload, signatureBase64 };
}

export function verifyReferralEntitlement(
  envelope: SignedReferralEntitlementEnvelope,
  publicKeyPems: readonly string[],
): boolean {
  if (!envelope || typeof envelope !== 'object' || !envelope.payload || !envelope.signatureBase64) {
    return false;
  }
  const bytes = Buffer.concat([
    Buffer.from(REFERRAL_ENTITLEMENT_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(envelope.payload), 'utf8'),
  ]);
  const sig = Buffer.from(envelope.signatureBase64, 'base64');
  for (const pem of publicKeyPems) {
    try {
      if (edVerify(null, bytes, pem, sig)) return true;
    } catch {
      // try next PEM
    }
  }
  return false;
}

export async function readReferralTimeGateState(store: Store): Promise<{
  config: ReferralTimeGateConfig;
  records: ReferralTimeGateRecord[];
}> {
  const cfg = (await store.get(REFERRAL_TIMEGATE_CONFIG_KEY, {
    type: 'json',
  })) as ReferralTimeGateConfig | null;
  const recs = (await store.get(REFERRAL_TIMEGATE_RECORDS_KEY, {
    type: 'json',
  })) as ReferralTimeGateRecord[] | null;

  return {
    config: cfg ?? defaultReferralTimeGateConfig(),
    records: Array.isArray(recs) ? recs : [],
  };
}

export async function upsertReferralLinkRecord(
  store: Store,
  params: {
    referrerMachineId: string;
    referredMachineId: string;
    referrerGoogleIdHash: string;
    referredGoogleIdHash: string;
    referrerGoogleVerified?: boolean;
    referredGoogleVerified?: boolean;
    now?: Date;
  },
): Promise<{ ok: true; record: ReferralTimeGateRecord } | { ok: false; error: string }> {
  const cfg = (await store.get(REFERRAL_TIMEGATE_CONFIG_KEY, {
    type: 'json',
  })) as ReferralTimeGateConfig | null;
  const config = cfg ?? defaultReferralTimeGateConfig();
  const refMachine = params.referrerMachineId.trim().toLowerCase();
  const newMachine = params.referredMachineId.trim().toLowerCase();
  const attributionId = `ref_${createHash('sha256').update(`${refMachine}:${newMachine}`).digest('hex').slice(0, 16)}`;
  return mutate<ReferralTimeGateRecord[], { ok: true; record: ReferralTimeGateRecord } | { ok: false; error: string }>(
    store,
    REFERRAL_TIMEGATE_RECORDS_KEY,
    async (current) => {
      const records = Array.isArray(current) ? current : [];
      const res = installReferralTimeGate({
        config,
        existingRecords: records,
        attributionId,
        referrerGoogleIdHash: params.referrerGoogleIdHash,
        referredGoogleIdHash: params.referredGoogleIdHash,
        referrerGoogleVerified: params.referrerGoogleVerified === true,
        referredGoogleVerified: params.referredGoogleVerified === true,
        referrerMachineId: refMachine,
        referredMachineId: newMachine,
        now: params.now,
      });
      if (!res.ok) return { keep: res };
      return { next: [...records, res.record], result: { ok: true, record: res.record } };
    },
  );
}

export async function recordReferralHeartbeatUptime(
  store: Store,
  params: {
    machineId: string;
    uptimeHoursDelta: number;
    realHumanLoginsDelta: number;
    isBotTraffic?: boolean;
    now?: Date;
  },
): Promise<{ ok: boolean; updated: boolean; record?: ReferralTimeGateRecord }> {
  const cfg = (await store.get(REFERRAL_TIMEGATE_CONFIG_KEY, {
    type: 'json',
  })) as ReferralTimeGateConfig | null;
  const config = cfg ?? defaultReferralTimeGateConfig();
  if (!config.enabled) return { ok: false, updated: false };
  const cleanM = params.machineId.trim().toLowerCase();
  if (!HEX16_RE.test(cleanM)) return { ok: false, updated: false };
  return mutate<ReferralTimeGateRecord[], { ok: boolean; updated: boolean; record?: ReferralTimeGateRecord }>(
    store,
    REFERRAL_TIMEGATE_RECORDS_KEY,
    async (current) => {
      const records = Array.isArray(current) ? current : [];
      const idx = records.findIndex(
        (r) => r.referredMachineId === cleanM && (r.stage === 'Installed' || r.stage === 'Verifying'),
      );
      if (idx < 0) return { keep: { ok: true, updated: false } };
      const res = accumulateReferralUptime({
        config,
        records,
        attributionId: records[idx].attributionId,
        uptimeHoursDelta: params.uptimeHoursDelta,
        realHumanLoginsDelta: params.realHumanLoginsDelta,
        isBotTraffic: params.isBotTraffic,
        now: params.now,
      });
      if (!res.ok) return { keep: { ok: false, updated: false } };
      const nextRecords = [...records];
      nextRecords[idx] = res.record;
      return { next: nextRecords, result: { ok: true, updated: true, record: res.record } };
    },
  );
}
