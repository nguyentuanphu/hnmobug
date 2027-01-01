// Hub 4-Tier Exclusive Prize Ladder & Real-Time Referral Time-Gate Progress UI (EN + VI, ALL DEFAULT OFF).

export type TimeGateLocale = 'en' | 'vi';
export type ReferralGrantDuration = 'permanent' | '30d' | '90d';
export type ReferralHostLiveState = 'installed' | 'verifying' | 'qualified' | 'revoked';

export interface ReferralPrizeTier {
  tier: 1 | 2 | 3 | 4;
  tierId:
    | 'tier_1_custom_branding'
    | 'tier_2_map_studio'
    | 'tier_3_custom_boss_modules'
    | 'tier_4_verified_partner_featured';
  requiredHosts: 1 | 3 | 5 | 10;
  defaultOff: true;
  titleEn: string;
  titleVi: string;
  summaryEn: string;
  summaryVi: string;
}

export const EXCLUSIVE_4_TIER_PRIZE_LADDER: readonly ReferralPrizeTier[] = [
  {
    tier: 1,
    tierId: 'tier_1_custom_branding',
    requiredHosts: 1,
    defaultOff: true,
    titleEn: 'Tier 1 · Custom Branding',
    titleVi: 'Bậc 1 · Thương hiệu Tùy chỉnh (Custom Branding)',
    summaryEn: 'Unlock custom server banner, accent theme, and brand tagline.',
    summaryVi: 'Mở khóa banner, màu chủ đạo và khẩu hiệu thương hiệu riêng.',
  },
  {
    tier: 2,
    tierId: 'tier_2_map_studio',
    requiredHosts: 3,
    defaultOff: true,
    titleEn: 'Tier 2 · HNMO Map Studio (Chảo lửa & Swap Object)',
    titleVi: 'Bậc 2 · HNMO Map Studio (Chảo lửa & Swap Object)',
    summaryEn: 'Unlock HNMO Map Studio (Chảo lửa & Swap Object) + Mobile AFK Companion (mobile_afk_companion).',
    summaryVi: 'Mở khóa HNMO Map Studio (Chảo lửa & Swap Object) + Trợ lý AFK Di động (mobile_afk_companion).',
  },
  {
    tier: 3,
    tierId: 'tier_3_custom_boss_modules',
    requiredHosts: 5,
    defaultOff: true,
    titleEn: 'Tier 3 · Custom Boss/Invasion + 5 Custom Modules',
    titleVi: 'Bậc 3 · Custom Boss/Invasion + 5 Custom Modules',
    summaryEn: 'Unlock Custom Boss/Invasion, 5 Custom Modules, Human-Like AutoPlay (autoplay_human_loop), Smart Bots v2 (smart_bots_v2), AI GM Assistant, Transmog Wardrobe & 25-player / 2-season free cap (90-day validity).',
    summaryVi: 'Mở khóa Custom Boss/Invasion, 5 Custom Modules, AutoPlay Giống Người (autoplay_human_loop), Bot Thông minh v2 (smart_bots_v2), Trợ lý AI GM, Tủ đồ Transmog & giới hạn miễn phí 25 người / 2 season (hiệu lực 90 ngày).',
  },
  {
    tier: 4,
    tierId: 'tier_4_verified_partner_featured',
    requiredHosts: 10,
    defaultOff: true,
    titleEn: 'Tier 4 · Verified Partner Badge & Featured Listing',
    titleVi: 'Bậc 4 · Huy hiệu Đối tác Xác minh & Hiển thị Nổi bật',
    summaryEn: 'Unlock Verified Partner Badge and Featured Directory Listing.',
    summaryVi: 'Mở khóa Huy hiệu Đối tác Xác minh và vị trí Hiển thị Nổi bật.',
  },
] as const;

export interface InvitedHostTimeGateRecord {
  attributionId: string;
  hostLabel: string;
  liveState: ReferralHostLiveState;
  activeDays: number;
  requiredDays?: number; // default 3
  uptimeHours: number;
  requiredUptimeHours?: number; // default 24
  grantDuration: ReferralGrantDuration;
  expiresAtUtc?: string | null;
}

export interface ReferralTimeGateUiState {
  enabled: boolean; // MANDATORY DEFAULT OFF
  qualifiedHostsCount: number;
  hosts: readonly InvitedHostTimeGateRecord[];
  isOwnerConsole?: boolean;
  nowMs?: number;
}

export const DEFAULT_REFERRAL_TIMEGATE_UI_STATE: ReferralTimeGateUiState = {
  enabled: false,
  qualifiedHostsCount: 0,
  hosts: [],
  isOwnerConsole: false,
} as const;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatTimeGateStateLabel(host: InvitedHostTimeGateRecord, locale: TimeGateLocale): string {
  const reqDays = Math.max(1, Math.floor(host.requiredDays ?? 3));
  const curDays = Math.max(0, Math.min(reqDays, Math.floor(host.activeDays)));
  const reqHours = Math.max(1, Math.floor(host.requiredUptimeHours ?? 24));
  const curHours = Math.max(0, Math.min(reqHours, Math.floor(host.uptimeHours)));

  if (host.liveState === 'installed') {
    return locale === 'vi' ? 'Đã cài đặt (Installed)' : 'Installed';
  }
  if (host.liveState === 'verifying') {
    return locale === 'vi'
      ? `Đang xác minh: ${curDays}/${reqDays} ngày hoạt động, ${curHours}/${reqHours}h uptime`
      : `Verifying: ${curDays}/${reqDays} active days, ${curHours}/${reqHours}h uptime`;
  }
  if (host.liveState === 'qualified') {
    return locale === 'vi' ? 'Đủ điều kiện ✓' : 'Qualified ✓';
  }
  return locale === 'vi' ? 'Đã thu hồi (Revoked)' : 'Revoked';
}

export function formatGrantExpiryCountdown(
  grantDuration: ReferralGrantDuration,
  expiresAtUtc: string | null | undefined,
  locale: TimeGateLocale,
  nowMs = Date.now(),
): string {
  if (grantDuration === 'permanent') {
    return locale === 'vi' ? 'Vĩnh viễn' : 'Permanent';
  }
  const grantTag = grantDuration === '30d' ? '30d' : '90d';
  if (!expiresAtUtc) {
    return locale === 'vi' ? `Gói ${grantTag}` : `${grantTag} grant`;
  }
  const expMs = Date.parse(expiresAtUtc);
  if (!Number.isFinite(expMs)) {
    return locale === 'vi' ? `Gói ${grantTag}` : `${grantTag} grant`;
  }
  const remainingMs = expMs - nowMs;
  if (remainingMs <= 0) {
    return locale === 'vi' ? `Đã hết hạn (${grantTag})` : `Expired (${grantTag})`;
  }
  const daysLeft = Math.ceil(remainingMs / 86_400_000);
  return locale === 'vi'
    ? `Còn ${daysLeft} ngày (gói ${grantTag})`
    : `${daysLeft}d left (${grantTag} grant)`;
}

/**
 * Renders the 4-Tier Exclusive Prize Ladder + Real-Time Referral Time-Gate Progress UI.
 * MANDATORY DEFAULT OFF: returns '' whenever state.enabled !== true.
 */
export function renderReferralTimeGatePanel(
  state: ReferralTimeGateUiState | null | undefined = DEFAULT_REFERRAL_TIMEGATE_UI_STATE,
  locale: TimeGateLocale = 'en',
): string {
  if (!state || state.enabled !== true) {
    return '';
  }

  const nowMs = state.nowMs ?? Date.now();
  const qualifiedCount = Math.max(0, Math.floor(state.qualifiedHostsCount));
  const heading =
    locale === 'vi'
      ? 'Thang thưởng 4 Bậc & Tiến độ Thời gian Giới thiệu Host'
      : '4-Tier Exclusive Prize Ladder & Referral Time-Gate Progress';

  const ownerControlsHtml = state.isOwnerConsole
    ? `<div class="hnmo-owner-referral-controls"><button type="button" data-owner-action="toggle-program" data-current-enabled="true" style="min-height:44px;min-width:44px">${escapeHtml(locale === 'vi' ? 'Tắt tức thì Chương trình Giới thiệu' : 'Instant Toggle Off Referral Program')}</button></div>`
    : '';

  const ladderHtml = EXCLUSIVE_4_TIER_PRIZE_LADDER.map((tier) => {
    const unlocked = qualifiedCount >= tier.requiredHosts;
    const title = escapeHtml(locale === 'vi' ? tier.titleVi : tier.titleEn);
    const summary = escapeHtml(locale === 'vi' ? tier.summaryVi : tier.summaryEn);
    const statusBadge = unlocked
      ? locale === 'vi'
        ? 'Đã mở'
        : 'Unlocked'
      : `${Math.min(qualifiedCount, tier.requiredHosts)}/${tier.requiredHosts}`;
    return `<li data-tier="${tier.tier}" data-tier-id="${tier.tierId}" data-default-off="true" data-unlocked="${unlocked ? 'true' : 'false'}"><strong>${title}</strong> <span class="hnmo-tier-status">${escapeHtml(statusBadge)}</span><p>${summary}</p></li>`;
  }).join('');

  const hostsHtml =
    state.hosts.length === 0
      ? `<p class="hnmo-timegate-empty">${escapeHtml(locale === 'vi' ? 'Chưa có host được mời.' : 'No invited hosts yet.')}</p>`
      : `<ul class="hnmo-timegate-hosts">${state.hosts
          .map((h) => {
            const stateText = formatTimeGateStateLabel(h, locale);
            const expiryText = formatGrantExpiryCountdown(h.grantDuration, h.expiresAtUtc, locale, nowMs);
            const revokeBtn =
              state.isOwnerConsole && h.liveState !== 'revoked'
                ? ` <button type="button" data-owner-action="revoke-host" data-attribution-id="${escapeHtml(h.attributionId)}" style="min-height:44px;min-width:44px">${escapeHtml(locale === 'vi' ? 'Thu hồi ngay' : 'Instant Revoke')}</button>`
                : '';
            return `<li data-attribution-id="${escapeHtml(h.attributionId)}" data-live-state="${escapeHtml(h.liveState)}"><strong>${escapeHtml(h.hostLabel)}</strong> · <span class="hnmo-live-state">${escapeHtml(stateText)}</span> · <span class="hnmo-grant-expiry">${escapeHtml(expiryText)}</span>${revokeBtn}</li>`;
          })
          .join('')}</ul>`;

  return `<section class="hnmo-referral-timegate-panel" lang="${locale}" aria-label="${escapeHtml(heading)}"><header><h3>${escapeHtml(heading)}</h3>${ownerControlsHtml}</header><ol class="hnmo-4tier-ladder">${ladderHtml}</ol><div class="hnmo-timegate-progress">${hostsHtml}</div></section>`;
}
