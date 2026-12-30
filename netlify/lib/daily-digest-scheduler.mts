// HUB-W3-DAILY-DIGEST-SCHEDULER:
// Deterministic Daily Owner Digest Builder summarizing today's downloads by OS/artifact,
// new hosts, qualified referrals, and active servers, ready to dispatch via Discord Webhook
// or Telegram Bot (opt-in, default OFF, fail-open, redacted secrets).

import { sydneyDay } from './day.mts';
import {
  buildDownloadAnalyticsCardViewModel,
  dispatchOwnerAlert,
  type AlertFetchFn,
  type DispatchOwnerAlertOptions,
  type DownloadAnalyticsState,
  type OwnerAlertDispatchResult,
  type OwnerAlertsConfig,
} from './download-analytics-and-owner-alerts.mts';
import type { ReferralAttributionRecord } from './host-referral-program.mts';

export interface Wave3DailyDigestInput {
  at?: Date;
  analyticsState: DownloadAnalyticsState | null | undefined;
  newHostsToday: number;
  activeServersCount: number;
  referralRecords?: readonly ReferralAttributionRecord[];
}

export interface Wave3DailyDigestSummary {
  day: string;
  downloadsToday: number;
  downloadsTotal: number;
  byArtifactToday: { server: number; client: number };
  byOsToday: { windows: number; macos: number; linux: number };
  newHostsToday: number;
  qualifiedReferralsToday: number;
  qualifiedReferralsTotal: number;
  activeServersCount: number;
  message: { title: string; lines: string[] };
}

export function buildWave3DailyOwnerDigest(
  input: Wave3DailyDigestInput,
): Wave3DailyDigestSummary {
  const at = input.at ?? new Date();
  const day = sydneyDay(at);
  const card = buildDownloadAnalyticsCardViewModel(input.analyticsState, at);

  const referrals = input.referralRecords ?? [];
  let qualifiedReferralsTotal = 0;
  let qualifiedReferralsToday = 0;
  for (const r of referrals) {
    if (r.status !== 'qualified') continue;
    qualifiedReferralsTotal += 1;
    if (r.qualifiedAtUtc && sydneyDay(new Date(r.qualifiedAtUtc)) === day) {
      qualifiedReferralsToday += 1;
    }
  }

  const newHostsToday = Math.max(0, Math.floor(input.newHostsToday));
  const activeServersCount = Math.max(0, Math.floor(input.activeServersCount));

  const lines = [
    `Day (Sydney): ${day}`,
    `Downloads today: ${card.today.downloads} (total: ${card.total.downloads})`,
    `By artifact today: server=${card.today.byArtifact.server}, client=${card.today.byArtifact.client}`,
    `By OS today: windows=${card.today.byOs.windows}, macos=${card.today.byOs.macos}, linux=${card.today.byOs.linux}`,
    `New hosts today: ${newHostsToday}`,
    `Qualified referrals today: ${qualifiedReferralsToday} (total: ${qualifiedReferralsTotal})`,
    `Active servers: ${activeServersCount}`,
  ];

  return {
    day,
    downloadsToday: card.today.downloads,
    downloadsTotal: card.total.downloads,
    byArtifactToday: { ...card.today.byArtifact },
    byOsToday: { ...card.today.byOs },
    newHostsToday,
    qualifiedReferralsToday,
    qualifiedReferralsTotal,
    activeServersCount,
    message: {
      title: `HNMO Hub — Daily Owner Digest (${day})`,
      lines,
    },
  };
}

export async function runDailyOwnerDigestDispatch(params: {
  alertsConfig: OwnerAlertsConfig;
  digestInput: Wave3DailyDigestInput;
  fetchFn?: AlertFetchFn;
  dispatchOpts?: DispatchOwnerAlertOptions;
}): Promise<{
  digest: Wave3DailyDigestSummary;
  dispatchResult: OwnerAlertDispatchResult;
}> {
  const digest = buildWave3DailyOwnerDigest(params.digestInput);
  const dispatchResult = await dispatchOwnerAlert(
    params.alertsConfig,
    digest.message,
    params.fetchFn,
    {
      ...params.dispatchOpts,
      dedupKey: params.dispatchOpts?.dedupKey ?? `wave3-daily-digest:${digest.day}`,
    },
  );
  return { digest, dispatchResult };
}
