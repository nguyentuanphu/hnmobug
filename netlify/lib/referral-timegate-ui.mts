// Hub Referral Steps & Time-Gate Progress UI (EN + VI, ALL DEFAULT OFF, single source of truth from referral-steps.mts).
import {
  DEFAULT_REFERRAL_STEPS,
  getReferralGiftLabel,
  type ReferralStep,
  type ReferralStepHistoryEntry,
} from './referral-steps.mts';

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
    tier: 3,
    tierId: 'tier_3_custom_boss_modules',
    requiredHosts: 5,
    defaultOff: true,
    titleEn: '5 Hosts · Advanced Auto Play',
    titleVi: '5 Host · Tự động chơi nâng cao',
    summaryEn: 'Unlock Advanced Auto Play (forever).',
    summaryVi: 'Mở khóa Tự động chơi nâng cao (vĩnh viễn).',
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
  state: (ReferralTimeGateUiState & { steps?: readonly ReferralStep[]; history?: readonly ReferralStepHistoryEntry[] }) | null | undefined = DEFAULT_REFERRAL_TIMEGATE_UI_STATE,
  locale: TimeGateLocale = 'en',
): string {
  if (!state || state.enabled !== true) {
    return '';
  }

  const nowMs = state.nowMs ?? Date.now();
  const qualifiedCount = Math.max(0, Math.floor(state.qualifiedHostsCount));
  const heading =
    locale === 'vi'
      ? 'Bậc thưởng & Tiến độ Thời gian Giới thiệu Host'
      : 'Referral Reward Steps & Time-Gate Progress';

  const ownerControlsHtml = state.isOwnerConsole
    ? `<div class="hnmo-owner-referral-controls"><button type="button" data-owner-action="toggle-program" data-current-enabled="true" style="min-height:44px;min-width:44px">${escapeHtml(locale === 'vi' ? 'Tắt tức thì Chương trình Giới thiệu' : 'Instant Toggle Off Referral Program')}</button> <button type="button" data-owner-action="step-add" style="min-height:44px;min-width:44px">${escapeHtml(locale === 'vi' ? 'Thêm bậc thưởng' : 'Add step')}</button></div>`
    : '';

  const activeSteps = state.steps && state.steps.length > 0 ? state.steps : DEFAULT_REFERRAL_STEPS;
  const ladderHtml = activeSteps.map((step) => {
    const unlocked = qualifiedCount >= step.requiredHosts;
    const giftLabel = escapeHtml(getReferralGiftLabel(step.gift, locale));
    const durLabel = step.durationDays === null
      ? (locale === 'vi' ? 'vĩnh viễn' : 'forever')
      : (locale === 'vi' ? `${step.durationDays} ngày` : `${step.durationDays} days`);
    const title = escapeHtml(
      locale === 'vi'
        ? `${step.requiredHosts} Host · ${giftLabel}`
        : `${step.requiredHosts} Hosts · ${giftLabel}`,
    );
    const summary = escapeHtml(
      locale === 'vi'
        ? `Mở khóa ${giftLabel} (${durLabel}).`
        : `Unlocks ${giftLabel} (${durLabel}).`,
    );
    const statusBadge = unlocked
      ? locale === 'vi'
        ? 'Đã mở'
        : 'Unlocked'
      : `${Math.min(qualifiedCount, step.requiredHosts)}/${step.requiredHosts}`;
    const stepBtns = state.isOwnerConsole
      ? ` <button type="button" data-owner-action="step-edit" data-step-id="${escapeHtml(step.id)}" style="min-height:44px;min-width:44px">${escapeHtml(locale === 'vi' ? 'Sửa' : 'Edit')}</button> <button type="button" data-owner-action="step-remove" data-step-id="${escapeHtml(step.id)}" style="min-height:44px;min-width:44px">${escapeHtml(locale === 'vi' ? 'Xóa' : 'Remove')}</button>`
      : '';
    return `<li data-tier="3" data-tier-id="tier_3_custom_boss_modules" data-step-id="${escapeHtml(step.id)}" data-default-off="true" data-unlocked="${unlocked ? 'true' : 'false'}"><strong>${title}</strong> <span class="hnmo-tier-status">${escapeHtml(statusBadge)}</span>${stepBtns}<p>${summary}</p></li>`;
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

/**
 * Renders the owner-console referral step editor form (hosts 1..1000, gift allowlist, duration/forever, save, history)
 * plus a confirmation question when removing a step that has history.
 */
export function renderReferralStepEditorForm(
  options: {
    step?: ReferralStep;
    history?: readonly ReferralStepHistoryEntry[];
    confirmDeleteStepId?: string | null;
  },
  locale: TimeGateLocale = 'en',
): string {
  const isVi = locale === 'vi';
  const step = options.step ?? DEFAULT_REFERRAL_STEPS[0];
  const history = options.history ?? [];
  const giftLabel = escapeHtml(getReferralGiftLabel(step.gift, locale));
  const durVal = step.durationDays === null ? '' : String(step.durationDays);
  const confirmHtml = options.confirmDeleteStepId
    ? `<div class="hnmo-step-delete-confirm" role="alertdialog" aria-modal="false" data-confirm-delete="${escapeHtml(options.confirmDeleteStepId)}">
        <p>${escapeHtml(isVi
          ? 'Bậc thưởng này đã có lịch sử thay đổi. Host đã nhận quà vẫn giữ nguyên phần quà. Bạn chắc chắn muốn xóa bậc này?'
          : 'This step has change history. Hosts who already earned it keep their gift. Are you sure you want to remove this step?')}</p>
        <button type="button" data-owner-action="step-remove-confirm">${escapeHtml(isVi ? 'Xác nhận xóa' : 'Confirm remove')}</button>
        <button type="button" data-owner-action="step-remove-cancel">${escapeHtml(isVi ? 'Giữ lại' : 'Keep step')}</button>
      </div>`
    : '';
  const formatHistoryAction = (action: ReferralStepHistoryEntry['action']): string => {
    if (isVi) return action === 'add' ? 'Thêm' : action === 'edit' ? 'Sửa' : 'Xóa';
    return action === 'add' ? 'Added' : action === 'edit' ? 'Edited' : 'Removed';
  };
  const formatSydneyTime = (iso: string): string => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Australia/Sydney',
        day: 'numeric',
        month: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(d);
      const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
      return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
    } catch {
      return iso;
    }
  };
  const formatActor = (by: string): string => (isVi && by.toLowerCase() === 'owner' ? 'chủ dự án' : by);
  const historyHtml = history.length === 0
    ? `<p class="hnmo-history-empty">${escapeHtml(isVi ? 'Chưa có lịch sử thay đổi.' : 'No changes recorded yet.')}</p>`
    : `<ul class="hnmo-step-history">${history.map((h) => {
        const gLabel = escapeHtml(getReferralGiftLabel(h.gift, locale));
        const dLabel = h.durationDays === null ? (isVi ? 'vĩnh viễn' : 'forever') : (isVi ? `${h.durationDays} ngày` : `${h.durationDays} days`);
        return `<li><strong>${escapeHtml(formatHistoryAction(h.action))}</strong> · ${h.requiredHosts} ${isVi ? 'host' : 'hosts'} · ${gLabel} (${dLabel}) · <span>${escapeHtml(formatActor(h.by))}</span> · <span>${escapeHtml(formatSydneyTime(h.atUtc))}</span></li>`;
      }).join('')}</ul>`;

  return `<section class="hnmo-step-editor" lang="${locale}">
    <h3>${escapeHtml(isVi ? 'Chỉnh bậc thưởng giới thiệu' : 'Edit referral reward step')}</h3>
    <form class="hnmo-step-form" data-step-id="${escapeHtml(step.id)}">
      <label>${escapeHtml(isVi ? 'Số lượng host (1–1000)' : 'Number of hosts (1–1000)')}
        <input type="number" name="requiredHosts" min="1" max="1000" value="${step.requiredHosts}" />
      </label>
      <label>${escapeHtml(isVi ? 'Phần quà (chỉ từ danh sách được phép)' : 'Gift (allowed list only)')}
        <select name="gift"><option value="${escapeHtml(step.gift)}" selected>${giftLabel}</option></select>
      </label>
      <label>${escapeHtml(isVi ? 'Thời hạn (ngày, để trống = vĩnh viễn)' : 'Duration (days, leave empty = forever)')}
        <input type="number" name="durationDays" min="1" max="3650" placeholder="${escapeHtml(isVi ? 'Vĩnh viễn' : 'Forever')}" value="${escapeHtml(durVal)}" />
      </label>
      <div class="hnmo-step-form-actions">
        <button type="submit" data-owner-action="step-save">${escapeHtml(isVi ? 'Lưu bậc thưởng' : 'Save step')}</button>
        <button type="button" data-owner-action="step-cancel">${escapeHtml(isVi ? 'Hủy' : 'Cancel')}</button>
      </div>
    </form>
    ${confirmHtml}
    <h4>${escapeHtml(isVi ? 'Lịch sử thay đổi' : 'Change history')}</h4>
    ${historyHtml}
  </section>`;
}
