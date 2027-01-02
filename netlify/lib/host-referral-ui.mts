// Host Referral Progress & Exclusive-Unlock Milestone Ladder UI Card (EN + VI, DEFAULT OFF).

export type ReferralUiLocale = 'en' | 'vi';

export type ReferralTierId =
  | 'tier_1_brand_and_hd'
  | 'tier_3_engagement_early_access'
  | 'tier_5_ai_transmog_scale'
  | 'tier_10_founding_partner';

export interface ReferralMilestoneTier {
  tierId: ReferralTierId;
  requiredQualifiedHosts: 1 | 3 | 5 | 10;
  titleEn: string;
  titleVi: string;
  summaryEn: string;
  summaryVi: string;
}

export interface ReferralProgressItem {
  attributionId: string;
  hostLabel: string;
  status: 'pending_link' | 'observing' | 'pending_review' | 'qualified' | 'expired' | 'rejected' | 'revoked';
  distinctDaysCount: number;
  minDistinctOnlineDays: number;
}

export interface HostReferralUiState {
  featureId: 'referral:host-program';
  enabled: boolean; // MANDATORY DEFAULT OFF
  policyValid?: boolean;
  referralCode: string; // ^[A-Z0-9]{6,16}$
  qualifiedHostsCount: number;
  attributions?: readonly ReferralProgressItem[];
}

export const HOST_REFERRAL_MILESTONE_LADDER: readonly ReferralMilestoneTier[] = [
  {
    tierId: 'tier_5_ai_transmog_scale',
    requiredQualifiedHosts: 5,
    titleEn: '5 Hosts · Advanced Auto Play',
    titleVi: '5 Host · Tự động chơi nâng cao',
    summaryEn: 'Unlocks Advanced Auto Play (90-day validity).',
    summaryVi: 'Mở khóa Tự động chơi nâng cao (hiệu lực 90 ngày).',
  },
] as const;

const REFERRAL_CODE_RE = /^[A-Z0-9]{6,16}$/;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildHostReferralLink(referralCode: string): string | null {
  if (!REFERRAL_CODE_RE.test(referralCode)) return null;
  return `https://hnmo.au/?ref=${referralCode}`;
}

/**
 * Renders the Host Referral Progress & Exclusive-Unlock Milestone Ladder (1 / 3 / 5 / 10 Hosts) card.
 * MANDATORY DEFAULT OFF: returns '' when referral:host-program is false or policyValid === false.
 */
export function renderHostReferralCard(
  state: HostReferralUiState | null | undefined,
  locale: ReferralUiLocale,
): string {
  if (!state || state.featureId !== 'referral:host-program' || state.enabled !== true || state.policyValid === false) {
    return '';
  }

  const refUrl = buildHostReferralLink(state.referralCode);
  if (!refUrl) {
    return '';
  }

  const qualifiedCount = Math.max(0, Math.floor(state.qualifiedHostsCount));
  const heading =
    locale === 'vi'
      ? 'Chương trình Giới thiệu Host & Mốc Mở khóa Độc quyền'
      : 'Host Referral Progress & Exclusive-Unlock Milestone Ladder';
  const copyLabel = locale === 'vi' ? 'Sao chép liên kết' : 'Copy link';
  const linkLabel = locale === 'vi' ? 'Liên kết giới thiệu của bạn' : 'Your referral link';
  const qualifiedLabel =
    locale === 'vi' ? `Host đủ điều kiện: ${qualifiedCount}` : `Qualified Hosts: ${qualifiedCount}`;

  const ladderHtml = HOST_REFERRAL_MILESTONE_LADDER.map((tier) => {
    const unlocked = qualifiedCount >= tier.requiredQualifiedHosts;
    const title = escapeHtml(locale === 'vi' ? tier.titleVi : tier.titleEn);
    const summary = escapeHtml(locale === 'vi' ? tier.summaryVi : tier.summaryEn);
    const badge = unlocked
      ? locale === 'vi'
        ? 'Đã mở'
        : 'Unlocked'
      : `${Math.min(qualifiedCount, tier.requiredQualifiedHosts)}/${tier.requiredQualifiedHosts}`;
    return `<li data-tier-id="${tier.tierId}" data-unlocked="${unlocked ? 'true' : 'false'}"><strong>${title}</strong> <span class="hnmo-tier-badge">${escapeHtml(badge)}</span><p>${summary}</p></li>`;
  }).join('');

  const attributions = state.attributions ?? [];
  const progressTitle = locale === 'vi' ? 'Tiến độ xác minh Host' : 'Host Qualification Progress';
  const progressHtml =
    attributions.length === 0
      ? `<p class="hnmo-referral-empty">${escapeHtml(locale === 'vi' ? 'Chưa có lượt giới thiệu nào.' : 'No referrals tracked yet.')}</p>`
      : `<ul class="hnmo-referral-progress">${attributions
          .map((a) => {
            const minDays = Math.max(3, Math.floor(a.minDistinctOnlineDays || 3));
            const curDays = Math.max(0, Math.min(minDays, Math.floor(a.distinctDaysCount)));
            const dayProgress = locale === 'vi' ? `ngày ${curDays}/${minDays}` : `day ${curDays}/${minDays}`;
            return `<li data-attribution-id="${escapeHtml(a.attributionId)}" data-status="${escapeHtml(a.status)}"><span>${escapeHtml(a.hostLabel)}</span> · <em>${escapeHtml(dayProgress)}</em> · <small>${escapeHtml(a.status)}</small></li>`;
          })
          .join('')}</ul>`;

  return `<section class="hnmo-host-referral-card" lang="${locale}"><header><h3>${escapeHtml(heading)}</h3><span class="hnmo-referral-count">${escapeHtml(qualifiedLabel)}</span></header><div class="hnmo-referral-link-box"><label>${escapeHtml(linkLabel)}</label><input type="text" readonly aria-label="${escapeHtml(linkLabel)}" value="${escapeHtml(refUrl)}" style="min-height:44px" /><button type="button" data-copy-ref="${escapeHtml(refUrl)}" style="min-height:44px;min-width:44px">${escapeHtml(copyLabel)}</button></div><ol class="hnmo-referral-ladder">${ladderHtml}</ol><div class="hnmo-referral-attributions"><h4>${escapeHtml(progressTitle)}</h4>${progressHtml}</div></section>`;
}
