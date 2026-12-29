// HUB-110-SEASON-ENTITLEMENT-MATRIX: Pure TS Hub Multi-Season Plan & Realm-Quota Evaluator
// for 1.1.0 (Classic, S2, S6.3, S9, Arena) + dynamic PG16 connection-pool budget advisory.

export type HubPlanTier = 'Free' | 'Starter' | 'Pro' | 'Enterprise';
export type SeasonModule = 'Classic' | 'S2' | 'S6.3' | 'S9' | 'Arena';

export interface PlanEntitlementSpec {
  tier: HubPlanTier;
  maxConcurrentRealms: number;
  allowedSeasons: readonly SeasonModule[];
  features: {
    remoteAdminProxy: boolean;
    canaryChannel: boolean;
  };
}

export const HUB_PLAN_ENTITLEMENT_MATRIX: Record<HubPlanTier, PlanEntitlementSpec> = {
  Free: {
    tier: 'Free',
    maxConcurrentRealms: 1,
    allowedSeasons: ['Classic', 'S6.3'],
    features: {
      remoteAdminProxy: false,
      canaryChannel: false,
    },
  },
  Starter: {
    tier: 'Starter',
    maxConcurrentRealms: 2,
    allowedSeasons: ['Classic', 'S2', 'S6.3'],
    features: {
      remoteAdminProxy: false,
      canaryChannel: false,
    },
  },
  Pro: {
    tier: 'Pro',
    maxConcurrentRealms: 5,
    allowedSeasons: ['Classic', 'S2', 'S6.3', 'S9', 'Arena'],
    features: {
      remoteAdminProxy: true,
      canaryChannel: true,
    },
  },
  Enterprise: {
    tier: 'Enterprise',
    maxConcurrentRealms: 16,
    allowedSeasons: ['Classic', 'S2', 'S6.3', 'S9', 'Arena'],
    features: {
      remoteAdminProxy: true,
      canaryChannel: true,
    },
  },
};

export interface Pg16PoolAdvisory {
  realmCount: number;
  highRealmCountWarning: boolean;
  recommendedMaxPoolSizePerRealm: number;
  totalEstimatedConnections: number;
  advisoryEn: string | null;
  advisoryVi: string | null;
}

export interface RequestedRealmSpec {
  id: string;
  season: SeasonModule;
}

export type SeasonEntitlementEvaluation =
  | {
      ok: true;
      tier: HubPlanTier;
      realmCount: number;
      features: PlanEntitlementSpec['features'];
      pg16PoolAdvisory: Pg16PoolAdvisory;
    }
  | {
      ok: false;
      error: 'unknown_plan_tier' | 'empty_realms' | 'realm_quota_exceeded' | 'season_not_entitled';
      tier: HubPlanTier | string;
      disallowedSeason?: SeasonModule;
      maxConcurrentRealms?: number;
      requestedRealms?: number;
    };

const DEFAULT_PG16_CONNECTION_BUDGET = 80;
const HIGH_REALM_WARNING_THRESHOLD = 5;

export function computePg16PoolAdvisory(
  realmCount: number,
  maxConnectionBudget = DEFAULT_PG16_CONNECTION_BUDGET,
): Pg16PoolAdvisory {
  const safeCount = Math.max(1, Math.floor(realmCount));
  const highRealmCountWarning = safeCount >= HIGH_REALM_WARNING_THRESHOLD;
  const perRealm = Math.max(4, Math.min(20, Math.floor(maxConnectionBudget / safeCount)));
  const totalEstimatedConnections = perRealm * safeCount;

  return {
    realmCount: safeCount,
    highRealmCountWarning,
    recommendedMaxPoolSizePerRealm: perRealm,
    totalEstimatedConnections,
    advisoryEn: highRealmCountWarning
      ? `Running ${safeCount} concurrent realms: clamp PostgreSQL 16 Max Pool Size to <= ${perRealm} per realm (~${totalEstimatedConnections} total connections) to avoid exhausting max_connections.`
      : null,
    advisoryVi: highRealmCountWarning
      ? `Đang chạy ${safeCount} máy chủ đồng thời: giới hạn PostgreSQL 16 Max Pool Size <= ${perRealm} mỗi máy chủ (~${totalEstimatedConnections} kết nối) để tránh hết max_connections.`
      : null,
  };
}

export function evaluateSeasonEntitlement(
  tier: HubPlanTier,
  realms: readonly RequestedRealmSpec[],
): SeasonEntitlementEvaluation {
  const spec = HUB_PLAN_ENTITLEMENT_MATRIX[tier];
  if (!spec) {
    return { ok: false, error: 'unknown_plan_tier', tier };
  }
  if (!Array.isArray(realms) || realms.length === 0) {
    return { ok: false, error: 'empty_realms', tier };
  }
  if (realms.length > spec.maxConcurrentRealms) {
    return {
      ok: false,
      error: 'realm_quota_exceeded',
      tier,
      maxConcurrentRealms: spec.maxConcurrentRealms,
      requestedRealms: realms.length,
    };
  }

  for (const realm of realms) {
    if (!spec.allowedSeasons.includes(realm.season)) {
      return {
        ok: false,
        error: 'season_not_entitled',
        tier,
        disallowedSeason: realm.season,
      };
    }
  }

  return {
    ok: true,
    tier,
    realmCount: realms.length,
    features: spec.features,
    pg16PoolAdvisory: computePg16PoolAdvisory(realms.length),
  };
}
