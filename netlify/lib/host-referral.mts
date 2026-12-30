// MS-AF-01: Host Referral v2 Ladder (1/3/5/10), Clamped Uptime Time-Gate (block clock-jump spoofing),
// Permanent vs Periodic (30/90d) Validity, Lease Cap (<= 30d capped by rewardExpiresAtUtc),
// map-studio:enabled + 5 custom:* switches (ALL DEFAULT OFF), and Instant Revoke.

import { sydneyDay } from './day.mts';
import { REFERRAL_PROGRAM_FEATURE_ID } from './host-referral-program.mts';

export const DEFAULT_V2_MIN_DISTINCT_DAYS = 3;
export const DEFAULT_V2_MIN_CUMULATIVE_HOURS = 24;
export const DEFAULT_V2_QUALIFICATION_WINDOW_DAYS = 14;
export const DEFAULT_V2_MIN_REAL_HUMAN_LOGINS = 1;
export const DEFAULT_V2_MONTHLY_CAP = 10;
export const DEFAULT_SIGNED_PACK_LEASE_TTL_DAYS = 30;
export const MAX_SIGNED_PACK_LEASE_TTL_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
const HEX16_RE = /^[0-9a-f]{16}$/;

export const MS_STUDIO_AND_CUSTOM_SWITCHES = [
  'map-studio:enabled',
  'custom:titles-and-crest-glow',
  'custom:shader-tint-reskin',
  'custom:monster-invasion-builder',
  'custom:map-weather-festival',
  'custom:rank-badge-and-rings',
] as const;

export type StudioOrCustomSwitchId = (typeof MS_STUDIO_AND_CUSTOM_SWITCHES)[number];

export type ReferralV2TierId =
  | 'none'
  | 'tier_1_custom_branding'
  | 'tier_2_map_studio'
  | 'tier_3_custom_modules'
  | 'tier_4_verified_partner';

export type RewardValidityMode = 'permanent' | 'periodic';

export interface HostReferralV2Config {
  masterSwitch: typeof REFERRAL_PROGRAM_FEATURE_ID;
  enabled: boolean; // DEFAULT OFF
  minDistinctOnlineDays: number;
  minCumulativeOnlineHours: number;
  qualificationWindowDays: number;
  minRealHumanLogins: number;
  monthlyQualificationCap: number;
  rewardValidityMode: RewardValidityMode;
  periodicDurationDays: 30 | 90;
  signedPackLeaseTtlDays: number;
  revokedHosts: string[];
}

export interface ReferralV2Attribution {
  attributionId: string;
  referrerGoogleIdHash: string;
  referredGoogleIdHash: string;
  referrerMachineId: string;
  referredMachineId: string;
  stage: 'installed' | 'verifying' | 'pending_review' | 'qualified' | 'expired' | 'revoked';
  observedSydneyDays: string[];
  uptimeHours: number;
  realHumanLogins: number;
  lastHeartbeatAtUtc: string;
  installedAtUtc: string;
  windowEndsAtUtc: string;
  qualifiedAtUtc: string | null;
  revocationReason: string | null;
}

export interface HostReferralV2Projection {
  schemaVersion: 2;
  masterSwitch: typeof REFERRAL_PROGRAM_FEATURE_ID;
  enabled: boolean;
  hostId: string;
  qualifiedCount: number;
  currentTier: ReferralV2TierId;
  rewardValidityMode: RewardValidityMode;
  periodicDurationDays: 30 | 90;
  rewardExpiresAtUtc: string | null;
  signedPackLeaseExpiresAtUtc: string | null;
  unlockedSwitches: Record<
    | 'custom-branding'
    | StudioOrCustomSwitchId
    | 'verified-partner-badge'
    | 'featured-hub-listing'
    | 'cross-host-arena-priority',
    boolean
  >;
}

export function defaultHostReferralV2Config(): HostReferralV2Config {
  return {
    masterSwitch: REFERRAL_PROGRAM_FEATURE_ID,
    enabled: false, // DEFAULT OFF
    minDistinctOnlineDays: DEFAULT_V2_MIN_DISTINCT_DAYS,
    minCumulativeOnlineHours: DEFAULT_V2_MIN_CUMULATIVE_HOURS,
    qualificationWindowDays: DEFAULT_V2_QUALIFICATION_WINDOW_DAYS,
    minRealHumanLogins: DEFAULT_V2_MIN_REAL_HUMAN_LOGINS,
    monthlyQualificationCap: DEFAULT_V2_MONTHLY_CAP,
    rewardValidityMode: 'permanent',
    periodicDurationDays: 90,
    signedPackLeaseTtlDays: DEFAULT_SIGNED_PACK_LEASE_TTL_DAYS,
    revokedHosts: [],
  };
}

/**
 * Clamps reported uptime delta by real elapsed UTC delta since last heartbeat
 * so forward clock-jump spoofing cannot inflate cumulative online hours.
 */
export function recordClampedUptimeHeartbeat(params: {
  config: HostReferralV2Config;
  record: ReferralV2Attribution;
  reportedHoursDelta: number;
  realHumanLoginsDelta: number;
  isBotTraffic?: boolean;
  now?: Date;
}): ReferralV2Attribution {
  const { config, record } = params;
  if (!config.enabled || record.stage === 'revoked' || record.stage === 'expired') {
    return record;
  }

  const now = params.now ?? new Date();
  if (record.stage !== 'qualified' && now.getTime() > Date.parse(record.windowEndsAtUtc)) {
    return {
      ...record,
      stage: 'expired',
      revocationReason: 'window_expired',
    };
  }

  const elapsedRealHours = Math.max(
    0,
    (now.getTime() - Date.parse(record.lastHeartbeatAtUtc)) / (60 * 60 * 1000),
  );
  const safeReported = Math.max(0, Number.isFinite(params.reportedHoursDelta) ? params.reportedHoursDelta : 0);
  const clampedDelta = Math.min(safeReported, elapsedRealHours);

  const day = sydneyDay(now);
  const days = record.observedSydneyDays.includes(day)
    ? record.observedSydneyDays
    : [...record.observedSydneyDays, day];

  const humansAdded = params.isBotTraffic
    ? 0
    : Math.max(0, Math.floor(Number.isFinite(params.realHumanLoginsDelta) ? params.realHumanLoginsDelta : 0));

  const nextHours = Number((record.uptimeHours + clampedDelta).toFixed(3));
  const nextHumans = record.realHumanLogins + humansAdded;

  let nextStage = record.stage === 'installed' ? 'verifying' : record.stage;
  let qualifiedAtUtc = record.qualifiedAtUtc;

  if (
    nextStage === 'verifying' &&
    days.length >= config.minDistinctOnlineDays &&
    nextHours >= config.minCumulativeOnlineHours &&
    nextHumans >= config.minRealHumanLogins
  ) {
    nextStage = 'qualified';
    qualifiedAtUtc = now.toISOString();
  }

  return {
    ...record,
    stage: nextStage,
    observedSydneyDays: days,
    uptimeHours: nextHours,
    realHumanLogins: nextHumans,
    lastHeartbeatAtUtc: now.toISOString(),
    qualifiedAtUtc,
  };
}

export function computeSignedPackLeaseExpiryUtc(params: {
  now: Date;
  leaseTtlDays: number;
  rewardExpiresAtUtc: string | null;
}): string {
  const clampedTtl = Math.max(1, Math.min(MAX_SIGNED_PACK_LEASE_TTL_DAYS, Math.floor(params.leaseTtlDays)));
  const leaseEndMs = params.now.getTime() + clampedTtl * DAY_MS;
  if (params.rewardExpiresAtUtc) {
    const rewardEndMs = Date.parse(params.rewardExpiresAtUtc);
    return new Date(Math.min(leaseEndMs, rewardEndMs)).toISOString();
  }
  return new Date(leaseEndMs).toISOString();
}

export function projectHostReferralV2(params: {
  config: HostReferralV2Config;
  records: readonly ReferralV2Attribution[];
  hostId: string;
  now?: Date;
}): HostReferralV2Projection {
  const now = params.now ?? new Date();
  const cleanHost = params.hostId.trim().toLowerCase();
  const isRevoked = params.config.revokedHosts.includes(cleanHost);

  const allOff: HostReferralV2Projection['unlockedSwitches'] = {
    'custom-branding': false,
    'map-studio:enabled': false,
    'custom:titles-and-crest-glow': false,
    'custom:shader-tint-reskin': false,
    'custom:monster-invasion-builder': false,
    'custom:map-weather-festival': false,
    'custom:rank-badge-and-rings': false,
    'verified-partner-badge': false,
    'featured-hub-listing': false,
    'cross-host-arena-priority': false,
  };

  if (!params.config.enabled || isRevoked || !HEX16_RE.test(cleanHost)) {
    return {
      schemaVersion: 2,
      masterSwitch: REFERRAL_PROGRAM_FEATURE_ID,
      enabled: false,
      hostId: cleanHost,
      qualifiedCount: 0,
      currentTier: 'none',
      rewardValidityMode: params.config.rewardValidityMode,
      periodicDurationDays: params.config.periodicDurationDays,
      rewardExpiresAtUtc: null,
      signedPackLeaseExpiresAtUtc: null,
      unlockedSwitches: allOff,
    };
  }

  const qualified = params.records
    .filter(
      (r) =>
        r.referrerMachineId === cleanHost &&
        r.stage === 'qualified' &&
        r.qualifiedAtUtc !== null,
    )
    .sort((a, b) => Date.parse(a.qualifiedAtUtc!) - Date.parse(b.qualifiedAtUtc!));

  const count = qualified.length;
  let currentTier: ReferralV2TierId = 'none';
  if (count >= 10) currentTier = 'tier_4_verified_partner';
  else if (count >= 5) currentTier = 'tier_3_custom_modules';
  else if (count >= 3) currentTier = 'tier_2_map_studio';
  else if (count >= 1) currentTier = 'tier_1_custom_branding';

  let rewardExpiresAtUtc: string | null = null;
  let expiredReward = false;
  if (count >= 1 && params.config.rewardValidityMode === 'periodic') {
    const latestQualifiedMs = Date.parse(qualified[qualified.length - 1].qualifiedAtUtc!);
    const expMs = latestQualifiedMs + params.config.periodicDurationDays * DAY_MS;
    rewardExpiresAtUtc = new Date(expMs).toISOString();
    expiredReward = now.getTime() > expMs;
  }

  if (count === 0 || expiredReward) {
    return {
      schemaVersion: 2,
      masterSwitch: REFERRAL_PROGRAM_FEATURE_ID,
      enabled: true,
      hostId: cleanHost,
      qualifiedCount: count,
      currentTier: expiredReward ? 'none' : currentTier,
      rewardValidityMode: params.config.rewardValidityMode,
      periodicDurationDays: params.config.periodicDurationDays,
      rewardExpiresAtUtc,
      signedPackLeaseExpiresAtUtc: null,
      unlockedSwitches: allOff,
    };
  }

  const unlocked = {
    ...allOff,
    'custom-branding': count >= 1,
    'map-studio:enabled': count >= 3,
    'custom:titles-and-crest-glow': count >= 5,
    'custom:shader-tint-reskin': count >= 5,
    'custom:monster-invasion-builder': count >= 5,
    'custom:map-weather-festival': count >= 5,
    'custom:rank-badge-and-rings': count >= 5,
    'verified-partner-badge': count >= 10,
    'featured-hub-listing': count >= 10,
    'cross-host-arena-priority': count >= 10,
  };

  const leaseExpires = computeSignedPackLeaseExpiryUtc({
    now,
    leaseTtlDays: params.config.signedPackLeaseTtlDays,
    rewardExpiresAtUtc,
  });

  return {
    schemaVersion: 2,
    masterSwitch: REFERRAL_PROGRAM_FEATURE_ID,
    enabled: true,
    hostId: cleanHost,
    qualifiedCount: count,
    currentTier,
    rewardValidityMode: params.config.rewardValidityMode,
    periodicDurationDays: params.config.periodicDurationDays,
    rewardExpiresAtUtc,
    signedPackLeaseExpiresAtUtc: leaseExpires,
    unlockedSwitches: unlocked,
  };
}
