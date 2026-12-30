// Hub Owner Console 6-Tab Clean Layout (1.1.1, EN + VI) — zero dropped controls.
import {
  renderDownloadAnalyticsCard,
  renderOwnerInstantAlertsBadge,
  type DownloadAnalyticsCardViewModel,
  type OwnerAlertsConfigPublic,
} from './download-analytics-console-ui.mts';
import { renderHostReferralCard, type HostReferralUiState } from './host-referral-ui.mts';

export type ConsoleLocale = 'en' | 'vi';

export type HubConsoleTabId =
  | 'overview_hosts'
  | 'feature_switches'
  | 'billing_licenses'
  | 'releases_packs'
  | 'community_alerts'
  | 'support_security';

export interface HubConsoleControlItem {
  id: string;
  labelEn: string;
  labelVi: string;
  kind: 'card' | 'toggle' | 'table' | 'action' | 'status';
  defaultOff?: boolean;
}

export interface HubConsoleCollapsibleGroup {
  groupId: string;
  titleEn: string;
  titleVi: string;
  defaultOpen: boolean;
  controls: readonly HubConsoleControlItem[];
}

export interface HubConsoleTabSpec {
  id: HubConsoleTabId;
  order: 1 | 2 | 3 | 4 | 5 | 6;
  titleEn: string;
  titleVi: string;
  groups: readonly HubConsoleCollapsibleGroup[];
}

export const HUB_CONSOLE_6_TABS: readonly HubConsoleTabSpec[] = [
  {
    id: 'overview_hosts',
    order: 1,
    titleEn: 'Overview & Hosts',
    titleVi: 'Tổng quan & Máy chủ',
    groups: [
      {
        groupId: 'overview_metrics',
        titleEn: 'Hub Telemetry & Hosts',
        titleVi: 'Thống kê & Danh sách Host',
        defaultOpen: true,
        controls: [
          { id: 'download_analytics_card', labelEn: 'Download Analytics Card', labelVi: 'Thẻ Thống kê Tải xuống', kind: 'card' },
          { id: 'world_heatmap', labelEn: 'World Heatmap (k-anonymous)', labelVi: 'Bản đồ Hoạt động Thế giới', kind: 'card' },
          {
            id: 'host_server_list',
            labelEn: 'Host/Server List (Verified/Slug, Status, Downgrade Warnings)',
            labelVi: 'Danh sách Host/Server (Verified/Slug, Trạng thái, Cảnh báo hạ cấp)',
            kind: 'table',
          },
        ],
      },
    ],
  },
  {
    id: 'feature_switches',
    order: 2,
    titleEn: 'Feature Switches ("The Brain")',
    titleVi: 'Công tắc Tính năng ("The Brain")',
    groups: [
      {
        groupId: 'core_feature_policy',
        titleEn: 'Core Feature Policy',
        titleVi: 'Chính sách Tính năng Cốt lõi',
        defaultOpen: true,
        controls: [
          { id: 'core_autoplay', labelEn: 'AutoPlay', labelVi: 'AutoPlay', kind: 'toggle' },
          { id: 'core_vip', labelEn: 'VIP', labelVi: 'VIP', kind: 'toggle' },
          { id: 'core_cashshop', labelEn: 'CashShop', labelVi: 'CashShop', kind: 'toggle' },
          { id: 'core_bots', labelEn: 'Bots', labelVi: 'Bot', kind: 'toggle' },
          { id: 'core_seasons', labelEn: 'Seasons', labelVi: 'Mùa giải (Seasons)', kind: 'toggle' },
        ],
      },
      {
        groupId: 'cross_host_arena',
        titleEn: 'Cross-Host Arena (Master + 7 Events)',
        titleVi: 'Đấu trường Giao Lưu Liên Host (Master + 7 Sự kiện)',
        defaultOpen: false,
        controls: [
          { id: 'cross_host_master', labelEn: 'Cross-Host Arena Master Toggle', labelVi: 'Công tắc tổng Đấu trường Liên Host', kind: 'toggle', defaultOff: true },
          { id: 'cross_host_event_1v1_duel', labelEn: '1v1 Duel', labelVi: 'Đấu tay đôi 1v1', kind: 'toggle', defaultOff: true },
          { id: 'cross_host_event_free_pk', labelEn: 'Free PK Arena', labelVi: 'Đấu trường Free PK', kind: 'toggle', defaultOff: true },
          { id: 'cross_host_event_chaos_castle', labelEn: 'Chaos Castle', labelVi: 'Chaos Castle', kind: 'toggle', defaultOff: true },
          { id: 'cross_host_event_blood_castle', labelEn: 'Blood Castle', labelVi: 'Blood Castle', kind: 'toggle', defaultOff: true },
          { id: 'cross_host_event_devil_square', labelEn: 'Devil Square', labelVi: 'Devil Square', kind: 'toggle', defaultOff: true },
          { id: 'cross_host_event_world_bosses', labelEn: 'World Bosses (Kundun/Selupan/Erohim)', labelVi: 'Boss Thế giới (Kundun/Selupan/Erohim)', kind: 'toggle', defaultOff: true },
          { id: 'cross_host_event_team_pvp_gw', labelEn: '3v3 / 5v5 Team PvP & Friendly Guild War', labelVi: 'Team PvP 3v3 / 5v5 & Guild War giao hữu', kind: 'toggle', defaultOff: true },
        ],
      },
      {
        groupId: 'part_a_engagement_suite',
        titleEn: 'Part A Engagement Suite (3 Toggles)',
        titleVi: 'Bộ Tương tác Phần A (3 Công tắc)',
        defaultOpen: false,
        controls: [
          { id: 'part_a_daily_rewards', labelEn: 'Daily Login & Streak Rewards', labelVi: 'Điểm danh & Quà chuỗi ngày', kind: 'toggle' },
          { id: 'part_a_achievements', labelEn: 'Achievements & Milestones', labelVi: 'Thành tựu & Cột mốc', kind: 'toggle' },
          { id: 'part_a_seasonal_quests', labelEn: 'Seasonal Quests & Pass', labelVi: 'Nhiệm vụ Mùa giải & Pass', kind: 'toggle' },
        ],
      },
      {
        groupId: 'host_referral_program',
        titleEn: 'Host Referral Program',
        titleVi: 'Chương trình Giới thiệu Host',
        defaultOpen: false,
        controls: [
          { id: 'host_referral_master', labelEn: 'Host Referral Program Master Toggle', labelVi: 'Công tắc tổng Giới thiệu Host', kind: 'toggle', defaultOff: true },
        ],
      },
      {
        groupId: 'ai_transmog_classic_visuals',
        titleEn: 'AI GM, Transmog & Classic 0.97d',
        titleVi: 'AI GM, Transmog & Classic 0.97d',
        defaultOpen: false,
        controls: [
          { id: 'ai_gm_assistant', labelEn: 'Hub Pro AI GM Assistant', labelVi: 'Trợ lý AI GM Hub Pro', kind: 'toggle', defaultOff: true },
          { id: 'transmog_system', labelEn: 'Transmog System', labelVi: 'Hệ thống Transmog', kind: 'toggle' },
          { id: 'classic_097d_plus15_transparent', labelEn: 'Classic 0.97d +15 Transparent', labelVi: 'Classic 0.97d +15 Trong suốt', kind: 'toggle' },
        ],
      },
    ],
  },
  {
    id: 'billing_licenses',
    order: 3,
    titleEn: 'Billing & Licenses',
    titleVi: 'Thanh toán & Giấy phép',
    groups: [
      {
        groupId: 'billing_controls',
        titleEn: 'Stripe, Invoices & Plans',
        titleVi: 'Stripe, Hóa đơn & Gói cước',
        defaultOpen: true,
        controls: [
          { id: 'stripe_live_test_toggle', labelEn: 'Stripe Live / Test Mode Toggle', labelVi: 'Chuyển chế độ Stripe Live / Test', kind: 'toggle' },
          { id: 'invoices_ledger', labelEn: 'Invoices & Payment History', labelVi: 'Hóa đơn & Lịch sử thanh toán', kind: 'table' },
          { id: 'billing_invoice_guard', labelEn: 'Billing Invoice Guard', labelVi: 'Bảo vệ Hóa đơn Thanh toán', kind: 'status' },
          { id: 'plans_free_pro_paid', labelEn: 'Free / Pro / Paid Plans', labelVi: 'Gói Free / Pro / Trả phí', kind: 'table' },
          { id: 'manual_licenses', labelEn: 'Manual License Issuance & Revoke', labelVi: 'Cấp & Thu hồi Giấy phép Thủ công', kind: 'action' },
        ],
      },
    ],
  },
  {
    id: 'releases_packs',
    order: 4,
    titleEn: 'Releases & Packs',
    titleVi: 'Phiên bản & Gói nội dung',
    groups: [
      {
        groupId: 'release_pack_controls',
        titleEn: 'Releases, Canary & Signed Packs',
        titleVi: 'Phát hành, Canary & Gói có chữ ký',
        defaultOpen: true,
        controls: [
          { id: 'release_versions', labelEn: 'Release Versions (1.0.9 / 1.1.0 / macOS / Mobile)', labelVi: 'Phiên bản (1.0.9 / 1.1.0 / macOS / Mobile)', kind: 'table' },
          { id: 'canary_tester_rollout', labelEn: 'Canary Tester Rollout', labelVi: 'Phát hành thử nghiệm Canary', kind: 'toggle' },
          { id: 'signed_packs', labelEn: 'Signed Preset / HD / Seasonal Packs', labelVi: 'Gói Preset / HD / Mùa giải có chữ ký', kind: 'table' },
        ],
      },
    ],
  },
  {
    id: 'community_alerts',
    order: 5,
    titleEn: 'Community & Alerts',
    titleVi: 'Cộng đồng & Cảnh báo',
    groups: [
      {
        groupId: 'community_alert_controls',
        titleEn: 'Community Links, Instant Alerts & Showcase',
        titleVi: 'Liên kết Cộng đồng, Cảnh báo & Trang chủ',
        defaultOpen: true,
        controls: [
          { id: 'community_links_discord_zalo', labelEn: 'Discord / Zalo Community Links', labelVi: 'Liên kết Cộng đồng Discord / Zalo', kind: 'action' },
          { id: 'owner_instant_alerts', labelEn: 'Owner Instant Alerts (Discord / Telegram Status)', labelVi: 'Cảnh báo tức thì Owner (Discord / Telegram)', kind: 'status' },
          { id: 'homepage_showcase', labelEn: 'Homepage 1.1.0 Showcase', labelVi: 'Giới thiệu Tính năng Trang chủ', kind: 'toggle' },
        ],
      },
    ],
  },
  {
    id: 'support_security',
    order: 6,
    titleEn: 'Support & Security',
    titleVi: 'Hỗ trợ & Bảo mật',
    groups: [
      {
        groupId: 'security_audit_controls',
        titleEn: 'Relay, HVR, Bans & Key Rotation',
        titleVi: 'Relay, HVR, Khóa tài khoản & Xoay khóa',
        defaultOpen: true,
        controls: [
          { id: 'remote_admin_relay_30d', labelEn: 'Remote Admin Relay (30d Audit)', labelVi: 'Remote Admin Relay (Audit 30 ngày)', kind: 'table' },
          { id: 'hvr_dktx', labelEn: 'HVR (dktx) Support Diagnostics', labelVi: 'Chẩn đoán Hỗ trợ HVR (dktx)', kind: 'action' },
          { id: 'google_account_ban_list', labelEn: 'Google Account Ban List', labelVi: 'Danh sách Khóa tài khoản Google', kind: 'table' },
          { id: 'ed25519_kid_rotation', labelEn: 'Ed25519 Key-ID (kid) Rotation', labelVi: 'Xoay khóa Ed25519 (kid)', kind: 'action' },
          { id: 'audit_logs', labelEn: 'Owner Audit Logs', labelVi: 'Nhật ký Audit Owner', kind: 'table' },
        ],
      },
    ],
  },
] as const;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderHubConsole6TabLayout(options: {
  locale: ConsoleLocale;
  activeTab?: HubConsoleTabId;
  analyticsCard?: DownloadAnalyticsCardViewModel | null;
  alertsConfig?: OwnerAlertsConfigPublic | null;
  referralState?: HostReferralUiState | null;
}): string {
  const activeTab = options.activeTab ?? 'overview_hosts';
  const tablistLabel =
    options.locale === 'vi' ? 'Các mục Bảng điều khiển Hub Owner' : 'Hub Owner Console sections';
  const navHtml = HUB_CONSOLE_6_TABS.map((tab) => {
    const title = escapeHtml(options.locale === 'vi' ? tab.titleVi : tab.titleEn);
    const isActive = tab.id === activeTab;
    return `<button type="button" role="tab" id="tab-${tab.id}" data-tab-id="${tab.id}" aria-controls="panel-${tab.id}" aria-selected="${isActive ? 'true' : 'false'}" tabindex="${isActive ? '0' : '-1'}" style="min-height:44px;white-space:nowrap">${tab.order}. ${title}</button>`;
  }).join('');

  const panelsHtml = HUB_CONSOLE_6_TABS.map((tab) => {
    const title = escapeHtml(options.locale === 'vi' ? tab.titleVi : tab.titleEn);
    const isActive = tab.id === activeTab;
    const groupsHtml = tab.groups
      .map((grp) => {
        const grpTitle = escapeHtml(options.locale === 'vi' ? grp.titleVi : grp.titleEn);
        const controlsHtml = grp.controls
          .map((ctrl) => {
            const label = escapeHtml(options.locale === 'vi' ? ctrl.labelVi : ctrl.labelEn);
            const defaultBadge = ctrl.defaultOff
              ? ` <span class="hnmo-default-off">${escapeHtml(options.locale === 'vi' ? '(Mặc định Tắt)' : '(Default Off)')}</span>`
              : '';
            return `<li data-control-id="${ctrl.id}" data-control-kind="${ctrl.kind}">${label}${defaultBadge}</li>`;
          })
          .join('');
        return `<details class="hnmo-console-group" data-group-id="${grp.groupId}"${grp.defaultOpen ? ' open' : ''}><summary style="min-height:44px;display:flex;align-items:center;cursor:pointer">${grpTitle}</summary><ul>${controlsHtml}</ul></details>`;
      })
      .join('');

    const extraWidgets =
      tab.id === 'overview_hosts'
        ? `${options.analyticsCard !== undefined ? renderDownloadAnalyticsCard(options.analyticsCard, options.locale) : ''}${options.referralState !== undefined ? renderHostReferralCard(options.referralState, options.locale) : ''}`
        : tab.id === 'community_alerts' && options.alertsConfig !== undefined
          ? renderOwnerInstantAlertsBadge(options.alertsConfig, options.locale)
          : '';

    return `<section role="tabpanel" id="panel-${tab.id}" data-tab-panel="${tab.id}" aria-labelledby="tab-${tab.id}" tabindex="0"${isActive ? '' : ' hidden'}><h2>${title}</h2>${extraWidgets}${groupsHtml}</section>`;
  }).join('');

  return `<div class="hnmo-hub-console-6tab" lang="${options.locale}"><nav role="tablist" aria-label="${escapeHtml(tablistLabel)}" style="display:flex;gap:.5rem;overflow-x:auto;-webkit-overflow-scrolling:touch">${navHtml}</nav><div class="hnmo-console-panels">${panelsHtml}</div></div>`;
}
