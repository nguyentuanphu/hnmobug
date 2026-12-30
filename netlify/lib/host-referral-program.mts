// HUB-111-HOST-REFERRAL-PROGRAM:
// Hub-controlled Host Referral Exclusive-Unlock Engine (referral:host-program, DEFAULT OFF).
// Enforces verified Google login, anti-self-referral (googleAccountId + machineId + monthly subnet HMAC),
// 3-day / 6h online + >= 1 real human login qualification (bots excluded), 10/month cap,
// 2-way exclusive unlock milestones (1/3/5/10 + 14-day welcome trial), clawback on abuse/unlink,
// and non-blocking redacted owner alert hook via download-analytics-and-owner-alerts.mts.

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { sydneyDay } from './day.mts';
import {
  dispatchOwnerAlert,
  type AlertFetchFn,
  type OwnerAlertDispatchResult,
  type OwnerAlertsConfig,
} from './download-analytics-and-owner-alerts.mts';
import { FEATURE_POLICY_DOMAIN } from './features.mts';

export const REFERRAL_PROGRAM_FEATURE_ID = 'referral:host-program';
export const REFERRAL_POLICY_DOMAIN = FEATURE_POLICY_DOMAIN;
export const DEFAULT_MIN_DISTINCT_ONLINE_DAYS = 3;
export const DEFAULT_MIN_CUMULATIVE_ONLINE_HOURS = 6;
export const DEFAULT_QUALIFICATION_WINDOW_DAYS = 14;
export const DEFAULT_MIN_REAL_HUMAN_LOGINS = 1;
export const DEFAULT_MONTHLY_QUALIFICATION_CAP = 10;
export const WELCOME_TRIAL_DAYS = 14;

const REFERRAL_CODE_RE = /^[A-Z0-9]{6,16}$/;
const HEX16_MACHINE_ID_RE = /^[0-9a-f]{16}$/;

export type ReferralUnlockFeatureId =
  | 'custom-branding'
  | 'classic-plus15-transparent-effect'
  | 'exclusive-hd-visual-pack'
  | 'engagement:daily-quests-pass'
  | 'engagement:off-store'
  | 'engagement:weekly-rankings'
  | 'hub-pro-ai-gm-assistant'
  | 'cosmetic-transmog-wardrobe'
  | 'free-cap-25-players-2-seasons'
  | 'verified-host-venue-eligibility'
  | 'early-access-upcoming-seasons'
  | 'branded-mobile-testflight-access'
  | 'priority-1on1-support'
  | 'homepage-spotlight';

export type ReferralMilestoneTierId =
  | 'tier_1_brand_and_hd'
  | 'tier_3_engagement_early_access'
  | 'tier_5_ai_transmog_scale'
  | 'tier_10_founding_partner';

export interface ReferralMilestoneTier {
  tierId: ReferralMilestoneTierId;
  requiredQualifiedHosts: 1 | 3 | 5 | 10;
  badgeCode: string;
  title: { en: string; vi: string };
  unlocks: readonly ReferralUnlockFeatureId[];
  raisedFreePlayerCap?: 25;
  raisedFreeSeasonCap?: 2;
  zeroGameplayStatChange: true;
}

export const REFERRAL_MILESTONE_LADDER: readonly ReferralMilestoneTier[] = [
  {
    tierId: 'tier_1_brand_and_hd',
    requiredQualifiedHosts: 1,
    badgeCode: 'brand_hd_host',
    title: { en: 'Brand & HD Visual Pack', vi: 'Gói Thương Hiệu & Hình Ảnh HD' },
    unlocks: [
      'custom-branding',
      'classic-plus15-transparent-effect',
      'exclusive-hd-visual-pack',
    ],
    zeroGameplayStatChange: true,
  },
  {
    tierId: 'tier_3_engagement_early_access',
    requiredQualifiedHosts: 3,
    badgeCode: 'engagement_pioneer',
    title: { en: 'Engagement Pack Early Access', vi: 'Quyền Trải Nghiệm Sớm Gói Tương Tác' },
    unlocks: [
      'engagement:daily-quests-pass',
      'engagement:off-store',
      'engagement:weekly-rankings',
    ],
    zeroGameplayStatChange: true,
  },
  {
    tierId: 'tier_5_ai_transmog_scale',
    requiredQualifiedHosts: 5,
    badgeCode: 'ai_scale_host',
    title: { en: 'AI GM + Transmog + 25-Player Free Cap', vi: 'AI GM + Transmog + Giới Hạn 25 Người' },
    unlocks: [
      'hub-pro-ai-gm-assistant',
      'cosmetic-transmog-wardrobe',
      'free-cap-25-players-2-seasons',
      'verified-host-venue-eligibility',
    ],
    raisedFreePlayerCap: 25,
    raisedFreeSeasonCap: 2,
    zeroGameplayStatChange: true,
  },
  {
    tierId: 'tier_10_founding_partner',
    requiredQualifiedHosts: 10,
    badgeCode: 'founding_partner',
    title: { en: 'Founding Partner', vi: 'Đối Tác Sáng Lập' },
    unlocks: [
      'early-access-upcoming-seasons',
      'branded-mobile-testflight-access',
      'priority-1on1-support',
      'homepage-spotlight',
    ],
    zeroGameplayStatChange: true,
  },
] as const;

export const REFERRED_WELCOME_BONUS = {
  trialDays: WELCOME_TRIAL_DAYS,
  autoChargeOnExpiry: false as const,
  unlocks: [
    'custom-branding',
    'classic-plus15-transparent-effect',
    'exclusive-hd-visual-pack',
  ] as readonly ReferralUnlockFeatureId[],
  title: {
    en: '14-Day Welcome Exclusive Unlock',
    vi: 'Mở Khóa Độc Quyền Chào Mừng 14 Ngày',
  },
};

export type ReferralStatus =
  | 'pending_link'
  | 'observing'
  | 'pending_review'
  | 'qualified'
  | 'expired'
  | 'rejected'
  | 'revoked';

export type ReferralRevocationReason =
  | 'self_referral'
  | 'duplicate_machine'
  | 'unverified_google'
  | 'account_unlinked'
  | 'abuse_suspended'
  | 'monthly_cap_exceeded'
  | 'window_expired';

export interface HostReferralProgramConfig {
  featureId: typeof REFERRAL_PROGRAM_FEATURE_ID;
  policyDomain: typeof REFERRAL_POLICY_DOMAIN;
  defaultEnabled: false;
  enabled: boolean;
  failClosedWhenPolicyInvalid: true;
  revision: number;
  requireVerifiedGoogleLogin: true;
  minDistinctOnlineDays: number;
  minCumulativeOnlineHours: number;
  qualificationWindowDays: number;
  minRealHumanLogins: number;
  excludeBots: true;
  monthlyQualificationCap: number;
  subnetCollisionAction: 'pending_review' | 'reject';
}

export interface ReferralAttributionRecord {
  attributionId: string;
  referralCode: string;
  referrerGoogleIdHash: string;
  referredGoogleIdHash: string;
  referrerMachineId: string;
  referredMachineId: string;
  subnetHashMonthly: string;
  status: ReferralStatus;
  observedSydneyDays: string[];
  distinctDaysCount: number;
  cumulativeOnlineHours: number;
  realHumanLoginCount: number;
  createdAtUtc: string;
  windowEndsAtUtc: string;
  qualifiedAtUtc: string | null;
  revocationReason: ReferralRevocationReason | null;
}

export interface HostReferralRewardsSummary {
  qualifiedCount: number;
  unlockedTiers: ReferralMilestoneTierId[];
  unlockedFeatures: ReferralUnlockFeatureId[];
  raisedFreePlayerCap: 10 | 25;
  raisedFreeSeasonCap: 1 | 2;
}

export type ReferralOperationResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      error:
        | 'referral_program_disabled'
        | 'invalid_referral_code'
        | 'invalid_machine_id'
        | 'unverified_google'
        | 'self_referral'
        | 'duplicate_machine'
        | 'subnet_collision_rejected'
        | 'monthly_cap_exceeded'
        | 'attribution_not_found'
        | 'invalid_state_transition';
    };

export function defaultHostReferralProgramConfig(): HostReferralProgramConfig {
  return {
    featureId: REFERRAL_PROGRAM_FEATURE_ID,
    policyDomain: REFERRAL_POLICY_DOMAIN,
    defaultEnabled: false,
    enabled: false,
    failClosedWhenPolicyInvalid: true,
    revision: 0,
    requireVerifiedGoogleLogin: true,
    minDistinctOnlineDays: DEFAULT_MIN_DISTINCT_ONLINE_DAYS,
    minCumulativeOnlineHours: DEFAULT_MIN_CUMULATIVE_ONLINE_HOURS,
    qualificationWindowDays: DEFAULT_QUALIFICATION_WINDOW_DAYS,
    minRealHumanLogins: DEFAULT_MIN_REAL_HUMAN_LOGINS,
    excludeBots: true,
    monthlyQualificationCap: DEFAULT_MONTHLY_QUALIFICATION_CAP,
    subnetCollisionAction: 'pending_review',
  };
}

export function hashGoogleAccountId(googleAccountId: string, salt: string): string {
  return createHmac('sha256', salt).update(googleAccountId.trim()).digest('hex');
}

export function extractSubnetPrefix(ip: string): string {
  const trimmed = ip.trim();
  if (trimmed.includes('.')) {
    const parts = trimmed.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (trimmed.includes(':')) {
    const groups = trimmed.split(':').slice(0, 3);
    return `${groups.join(':')}::/48`;
  }
  return 'unknown';
}

export function hashMonthlySubnet(ip: string, monthlySalt: string, at: Date = new Date()): string {
  const monthKey = sydneyDay(at).slice(0, 7); // YYYY-MM
  const prefix = extractSubnetPrefix(ip);
  return createHmac('sha256', `${monthlySalt}:${monthKey}`).update(prefix).digest('hex');
}

function isProgramEnabled(config: HostReferralProgramConfig): boolean {
  return (
    config.featureId === REFERRAL_PROGRAM_FEATURE_ID &&
    config.policyDomain === REFERRAL_POLICY_DOMAIN &&
    config.enabled === true
  );
}

function sydneyMonthOf(isoUtc: string): string {
  return sydneyDay(new Date(isoUtc)).slice(0, 7);
}

function countMonthlyQualifiedForReferrer(
  records: readonly ReferralAttributionRecord[],
  referrerGoogleIdHash: string,
  targetMonth: string,
): number {
  return records.filter(
    (r) =>
      r.referrerGoogleIdHash === referrerGoogleIdHash &&
      r.status === 'qualified' &&
      r.qualifiedAtUtc !== null &&
      sydneyMonthOf(r.qualifiedAtUtc) === targetMonth,
  ).length;
}

export function bindReferralAttribution(params: {
  config: HostReferralProgramConfig;
  existingRecords: readonly ReferralAttributionRecord[];
  referralCode: string;
  referrerGoogleIdHash: string;
  referredGoogleIdHash: string;
  referrerGoogleVerified: boolean;
  referredGoogleVerified: boolean;
  referrerMachineId: string;
  referredMachineId: string;
  subnetHashMonthly: string;
  now?: Date;
}): ReferralOperationResult<{
  record: ReferralAttributionRecord;
  welcomeBonus: typeof REFERRED_WELCOME_BONUS;
}> {
  const { config } = params;
  if (!isProgramEnabled(config)) {
    return { ok: false, error: 'referral_program_disabled' };
  }
  if (!params.referrerGoogleVerified || !params.referredGoogleVerified) {
    return { ok: false, error: 'unverified_google' };
  }
  const code = params.referralCode.trim().toUpperCase();
  if (!REFERRAL_CODE_RE.test(code)) {
    return { ok: false, error: 'invalid_referral_code' };
  }
  const refMachine = params.referrerMachineId.trim().toLowerCase();
  const newMachine = params.referredMachineId.trim().toLowerCase();
  if (!HEX16_MACHINE_ID_RE.test(refMachine) || !HEX16_MACHINE_ID_RE.test(newMachine)) {
    return { ok: false, error: 'invalid_machine_id' };
  }

  // Anti-self-referral guard: distinct Google account + distinct machine ID
  if (
    params.referrerGoogleIdHash === params.referredGoogleIdHash ||
    refMachine === newMachine
  ) {
    return { ok: false, error: 'self_referral' };
  }

  // Duplicate machine guard: one referred machine cannot be claimed twice
  const duplicateMachine = params.existingRecords.some(
    (r) =>
      r.referredMachineId === newMachine &&
      r.status !== 'rejected' &&
      r.status !== 'expired',
  );
  if (duplicateMachine) {
    return { ok: false, error: 'duplicate_machine' };
  }

  const now = params.now ?? new Date();
  const targetMonth = sydneyDay(now).slice(0, 7);
  const monthlyQualified = countMonthlyQualifiedForReferrer(
    params.existingRecords,
    params.referrerGoogleIdHash,
    targetMonth,
  );
  if (monthlyQualified >= config.monthlyQualificationCap) {
    return { ok: false, error: 'monthly_cap_exceeded' };
  }

  // Subnet collision check for same referrer
  const subnetCollision = params.existingRecords.some(
    (r) =>
      r.referrerGoogleIdHash === params.referrerGoogleIdHash &&
      r.subnetHashMonthly === params.subnetHashMonthly &&
      r.status !== 'rejected',
  );
  if (subnetCollision && config.subnetCollisionAction === 'reject') {
    return { ok: false, error: 'subnet_collision_rejected' };
  }

  const windowEnds = new Date(
    now.getTime() + config.qualificationWindowDays * 24 * 60 * 60 * 1000,
  );
  const idSuffix = createHash('sha256')
    .update(`${code}:${newMachine}:${randomBytes(8).toString('hex')}`)
    .digest('hex')
    .slice(0, 16);

  const record: ReferralAttributionRecord = {
    attributionId: `ref_${idSuffix}`,
    referralCode: code,
    referrerGoogleIdHash: params.referrerGoogleIdHash,
    referredGoogleIdHash: params.referredGoogleIdHash,
    referrerMachineId: refMachine,
    referredMachineId: newMachine,
    subnetHashMonthly: params.subnetHashMonthly,
    status: subnetCollision ? 'pending_review' : 'observing',
    observedSydneyDays: [],
    distinctDaysCount: 0,
    cumulativeOnlineHours: 0,
    realHumanLoginCount: 0,
    createdAtUtc: now.toISOString(),
    windowEndsAtUtc: windowEnds.toISOString(),
    qualifiedAtUtc: null,
    revocationReason: null,
  };

  return {
    ok: true,
    value: {
      record,
      welcomeBonus: REFERRED_WELCOME_BONUS,
    },
  };
}

export async function recordReferralTelemetryHeartbeat(params: {
  config: HostReferralProgramConfig;
  records: readonly ReferralAttributionRecord[];
  attributionId: string;
  onlineHoursDelta: number;
  realHumanLoginsDelta: number;
  isBotTraffic?: boolean;
  now?: Date;
  alertsConfig?: OwnerAlertsConfig;
  alertFetchFn?: AlertFetchFn;
}): Promise<
  ReferralOperationResult<{
    record: ReferralAttributionRecord;
    newlyQualified: boolean;
    rewards: HostReferralRewardsSummary;
    alertResult?: OwnerAlertDispatchResult;
  }>
> {
  const { config } = params;
  if (!isProgramEnabled(config)) {
    return { ok: false, error: 'referral_program_disabled' };
  }

  const current = params.records.find((r) => r.attributionId === params.attributionId);
  if (!current) {
    return { ok: false, error: 'attribution_not_found' };
  }

  const now = params.now ?? new Date();
  if (current.status === 'rejected' || current.status === 'revoked' || current.status === 'expired') {
    return { ok: false, error: 'invalid_state_transition' };
  }

  if (current.status !== 'qualified' && now.getTime() > Date.parse(current.windowEndsAtUtc)) {
    const expired: ReferralAttributionRecord = {
      ...current,
      status: 'expired',
      revocationReason: 'window_expired',
    };
    return {
      ok: true,
      value: {
        record: expired,
        newlyQualified: false,
        rewards: computeHostReferralRewards(
          params.records.map((r) => (r.attributionId === expired.attributionId ? expired : r)),
          current.referrerGoogleIdHash,
        ),
      },
    };
  }

  const day = sydneyDay(now);
  const days = current.observedSydneyDays.includes(day)
    ? current.observedSydneyDays
    : [...current.observedSydneyDays, day];

  const safeHours = Math.max(0, Number.isFinite(params.onlineHoursDelta) ? params.onlineHoursDelta : 0);
  // Bots are strictly excluded from realHumanLoginCount
  const safeHumans = params.isBotTraffic
    ? 0
    : Math.max(0, Math.floor(Number.isFinite(params.realHumanLoginsDelta) ? params.realHumanLoginsDelta : 0));

  const updated: ReferralAttributionRecord = {
    ...current,
    observedSydneyDays: days,
    distinctDaysCount: days.length,
    cumulativeOnlineHours: Number((current.cumulativeOnlineHours + safeHours).toFixed(3)),
    realHumanLoginCount: current.realHumanLoginCount + safeHumans,
  };

  let newlyQualified = false;
  if (
    updated.status === 'observing' &&
    updated.distinctDaysCount >= config.minDistinctOnlineDays &&
    updated.cumulativeOnlineHours >= config.minCumulativeOnlineHours &&
    updated.realHumanLoginCount >= config.minRealHumanLogins
  ) {
    const month = sydneyDay(now).slice(0, 7);
    const monthlyCount = countMonthlyQualifiedForReferrer(
      params.records,
      updated.referrerGoogleIdHash,
      month,
    );
    if (monthlyCount >= config.monthlyQualificationCap) {
      updated.status = 'rejected';
      updated.revocationReason = 'monthly_cap_exceeded';
    } else {
      updated.status = 'qualified';
      updated.qualifiedAtUtc = now.toISOString();
      newlyQualified = true;
    }
  }

  const nextRecords = params.records.map((r) =>
    r.attributionId === updated.attributionId ? updated : r,
  );
  const rewards = computeHostReferralRewards(nextRecords, updated.referrerGoogleIdHash);

  let alertResult: OwnerAlertDispatchResult | undefined;
  if (newlyQualified && params.alertsConfig) {
    alertResult = await dispatchOwnerAlert(
      params.alertsConfig,
      {
        title: 'HNMO Hub — Referral Host Qualified',
        lines: [
          `Event: referral_host_qualified`,
          `Attribution: ${updated.attributionId}`,
          `Referred machine: ${updated.referredMachineId}`,
          `Qualified count: ${rewards.qualifiedCount}`,
          `Unlocked tiers: ${rewards.unlockedTiers.join(', ') || 'none'}`,
        ],
      },
      params.alertFetchFn,
      { dedupKey: `referral_host_qualified:${updated.attributionId}` },
    );
  }

  return {
    ok: true,
    value: {
      record: updated,
      newlyQualified,
      rewards,
      ...(alertResult ? { alertResult } : {}),
    },
  };
}

export function revokeReferralAttribution(params: {
  config: HostReferralProgramConfig;
  records: readonly ReferralAttributionRecord[];
  attributionId: string;
  reason: Extract<
    ReferralRevocationReason,
    'abuse_suspended' | 'account_unlinked' | 'self_referral'
  >;
}): ReferralOperationResult<{
  record: ReferralAttributionRecord;
  rewards: HostReferralRewardsSummary;
}> {
  if (!isProgramEnabled(params.config)) {
    return { ok: false, error: 'referral_program_disabled' };
  }
  const current = params.records.find((r) => r.attributionId === params.attributionId);
  if (!current) {
    return { ok: false, error: 'attribution_not_found' };
  }

  const revoked: ReferralAttributionRecord = {
    ...current,
    status: 'revoked',
    qualifiedAtUtc: null,
    revocationReason: params.reason,
  };
  const nextRecords = params.records.map((r) =>
    r.attributionId === revoked.attributionId ? revoked : r,
  );
  return {
    ok: true,
    value: {
      record: revoked,
      rewards: computeHostReferralRewards(nextRecords, revoked.referrerGoogleIdHash),
    },
  };
}

export function computeHostReferralRewards(
  records: readonly ReferralAttributionRecord[],
  referrerGoogleIdHash: string,
): HostReferralRewardsSummary {
  const qualifiedCount = records.filter(
    (r) => r.referrerGoogleIdHash === referrerGoogleIdHash && r.status === 'qualified',
  ).length;

  const unlockedTiers: ReferralMilestoneTierId[] = [];
  const featureSet = new Set<ReferralUnlockFeatureId>();
  let raisedFreePlayerCap: 10 | 25 = 10;
  let raisedFreeSeasonCap: 1 | 2 = 1;

  for (const tier of REFERRAL_MILESTONE_LADDER) {
    if (qualifiedCount >= tier.requiredQualifiedHosts) {
      unlockedTiers.push(tier.tierId);
      for (const f of tier.unlocks) featureSet.add(f);
      if (tier.raisedFreePlayerCap === 25) raisedFreePlayerCap = 25;
      if (tier.raisedFreeSeasonCap === 2) raisedFreeSeasonCap = 2;
    }
  }

  return {
    qualifiedCount,
    unlockedTiers,
    unlockedFeatures: [...featureSet],
    raisedFreePlayerCap,
    raisedFreeSeasonCap,
  };
}
