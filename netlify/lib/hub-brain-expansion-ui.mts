// HBX-AD-01..03: Cloud Brand Studio UI (Tier 1), Public Server Directory (hnmo.au/servers, double fail-closed OFF),
// Mobile Host Remote Dashboard (hnmo.au/my-servers, 390x844), and Master 6-Tab Owner Switch Registry UI (0 HVR tab).

export type HbxLocale = 'en' | 'vi';

export interface CloudBrandStudioUiState {
  enabled: boolean; // DEFAULT OFF
  googleAuthenticated: boolean;
  referralTier: 0 | 1 | 2 | 3 | 4;
  qualifiedHostsCount: number;
  serverName?: string;
}

export interface PublicDirectoryServerEntry {
  slug: string;
  serverName: string;
  taglineEn?: string;
  taglineVi?: string;
  seasonCode: string;
  difficultyTag: 'easy' | 'medium' | 'hard';
  realPlayersOnline: number;
  maxPlayers?: number;
  directoryOptIn: boolean; // Per-host opt-in (must also be true alongside global switch)
  verifiedPartnerBadge: boolean;
  featured?: boolean;
  playOnWebUrl?: string | null;
  host?: string;
  port?: number;
}

export interface MobileHostRemoteServerItem {
  hostId: string;
  serverName: string;
  realmKey: string;
  onlinePlayers: number;
  status: 'online' | 'reloading' | 'offline';
  directoryOptIn?: boolean;
}

export interface MasterRegistrySwitchItem {
  key: string;
  defaultOff: boolean;
  lockedFalse?: boolean;
  labelEn: string;
  labelVi: string;
}

export interface MasterRegistryTabSpec {
  tabOrder: 1 | 2 | 3 | 4 | 5 | 6;
  tabId:
    | 'releases_rollout'
    | 'features_killswitches'
    | 'hub_studio_packs'
    | 'referrals_directory'
    | 'security_diagnostics'
    | 'billing_parked';
  titleEn: string;
  titleVi: string;
  switches: readonly MasterRegistrySwitchItem[];
}

export const MASTER_6TAB_OWNER_SWITCH_REGISTRY: readonly MasterRegistryTabSpec[] = [
  {
    tabOrder: 1,
    tabId: 'releases_rollout',
    titleEn: 'Releases & Rollout',
    titleVi: 'Phát hành & Triển khai',
    switches: [
      { key: 'hub-canary-rollout', defaultOff: false, labelEn: 'Canary Rollout', labelVi: 'Phát hành thử cho một số host' },
      { key: 'communityLinks.masterEnabled', defaultOff: true, labelEn: 'Community Links (Discord/Zalo)', labelVi: 'Liên kết Cộng đồng' },
      { key: 'guides-manifest', defaultOff: false, labelEn: 'Video Guides (30 clips)', labelVi: 'Video Hướng dẫn (30 clip)' },
    ],
  },
  {
    tabOrder: 2,
    tabId: 'features_killswitches',
    titleEn: 'Features & Kill-Switches',
    titleVi: 'Tính năng & Công tắc Ngắt',
    switches: [
      { key: 'remote-admin', defaultOff: true, labelEn: 'Outbound Remote Admin Relay', labelVi: 'Remote Admin Relay' },
      { key: 'hub-brain:mobile-host-dashboard', defaultOff: true, labelEn: 'Mobile Host Remote Dashboard', labelVi: 'Bảng điều khiển Host Di động' },
      { key: 'crossHostArena', defaultOff: true, labelEn: 'Cross-Host Arena (4-Layer Gate)', labelVi: 'Đấu trường Giao Lưu Liên Host' },
      { key: 'botsPresets.hub_pro_ai_gm_assistant', defaultOff: true, labelEn: 'Hub Pro AI GM Assistant', labelVi: 'Trợ lý AI GM Hub Pro' },
      { key: 'inspect_equipment', defaultOff: true, labelEn: 'Equipment Inspect', labelVi: 'Xem trang bị' },
      { key: 'events_table_reminders', defaultOff: true, labelEn: 'Events Table & Reminders', labelVi: 'Bảng & Nhắc lịch Sự kiện' },
      { key: 'autoplay_human_loop', defaultOff: true, labelEn: 'Human-Like AutoPlay Loop', labelVi: 'AutoPlay Giống Người (7 Tính năng)' },
      { key: 'smart_bots_v2', defaultOff: true, labelEn: 'Smart Bots v2 (Yield & Cycle)', labelVi: 'Bot Thông minh v2 (Nhường Bãi)' },
      { key: 'mobile_afk_companion', defaultOff: true, labelEn: 'Mobile AFK Companion', labelVi: 'Trợ lý AFK Di động' },
      { key: 'classic_097d_quirks', defaultOff: true, labelEn: 'Classic 0.97d Nostalgia / Quirks', labelVi: 'Tùy chỉnh Hoài cổ Classic 0.97d' },
      { key: 's6_s9_quirks_and_rules', defaultOff: true, labelEn: 'S6.3 / S9 Quirks & Custom Rules', labelVi: 'Luật Tùy chỉnh & Hoài cổ S6.3 / S9' },
      { key: 'fun_lucky_dupe_mode', defaultOff: true, labelEn: 'Fun / Lucky x2 Mode & [Fun/Clone]', labelVi: 'Chế độ Vui / May mắn x2 & [Vui/Bản sao]' },
      { key: 'public_item_trail', defaultOff: true, labelEn: 'Public Item Trail (Soi Server)', labelVi: 'Soi Server / Tra cứu Vật phẩm' },
    ],
  },
  {
    tabOrder: 3,
    tabId: 'hub_studio_packs',
    titleEn: 'Hub Studio & Content Packs',
    titleVi: 'Hub Studio & Gói Nội dung',
    switches: [
      { key: 'map-studio:enabled', defaultOff: true, labelEn: 'HNMO Map Studio (Tier 2)', labelVi: 'HNMO Map Studio (Bậc 2)' },
      { key: 'hub-brain:cloud-brand-studio', defaultOff: true, labelEn: 'Cloud Brand Studio (Tier 1)', labelVi: 'Cloud Brand Studio (Bậc 1)' },
      { key: 'hub-brain:preset-library', defaultOff: true, labelEn: 'Hub Preset Library', labelVi: 'Thư viện Preset Hub' },
    ],
  },
  {
    tabOrder: 4,
    tabId: 'referrals_directory',
    titleEn: 'Referrals, Engagement & Public Directory',
    titleVi: 'Giới thiệu, Tương tác & Danh bạ Công khai',
    switches: [
      { key: 'referral:host-program', defaultOff: true, labelEn: 'Host Referral Program', labelVi: 'Chương trình Giới thiệu Host' },
      { key: 'hub-brain:public-directory', defaultOff: true, labelEn: 'Public Server Directory (hnmo.au/servers)', labelVi: 'Danh bạ Server Công khai' },
      { key: 'engagement:daily-quests-pass', defaultOff: true, labelEn: 'Daily Quests & Free Pass', labelVi: 'Nhiệm vụ ngày & Pass miễn phí' },
    ],
  },
  {
    tabOrder: 5,
    tabId: 'security_diagnostics',
    titleEn: 'Security, Privacy, Alerts & Diagnostics',
    titleVi: 'Bảo mật, Riêng tư, Cảnh báo & Chẩn đoán',
    switches: [
      { key: 'hub-brain:anticheat-reputation-feed', defaultOff: true, labelEn: 'Anti-Cheat Reputation Feed', labelVi: 'Nguồn Tín hiệu Chống Gian lận' },
      { key: 'hubBrainV2.worldHeatmapTelemetry', defaultOff: true, labelEn: 'World Heatmap Telemetry', labelVi: 'Thống kê Bản đồ Thế giới' },
      { key: 'ownerAlerts', defaultOff: true, labelEn: 'Owner Instant Alerts', labelVi: 'Cảnh báo tức thì Owner' },
    ],
  },
  {
    tabOrder: 6,
    tabId: 'billing_parked',
    titleEn: 'Billing & Parked Gates',
    titleVi: 'Thanh toán & Cổng Tạm khóa',
    switches: [
      { key: 'stripeEnabled', defaultOff: true, labelEn: 'Stripe Checkout (Off by Default)', labelVi: 'Thanh toán Stripe (Mặc định Tắt)' },
      { key: 'enforceFeatureGates', defaultOff: true, lockedFalse: true, labelEn: 'Enforce Paid Feature Gates (Locked FALSE)', labelVi: 'Khóa Tính năng Trả phí (Luôn FALSE)' },
      { key: 'EMAIL_SIGN_IN', defaultOff: true, lockedFalse: true, labelEn: 'Email OTP Sign-In (Locked FALSE · Google Only)', labelVi: 'Đăng nhập Email OTP (Luôn FALSE · Chỉ Google)' },
    ],
  },
] as const;

const SAFE_PUBLIC_HTTPS_RE = /^https:\/\/(?!localhost(?::|\/|$))(?!127\.0\.0\.1)(?!192\.168\.)(?!10\.)[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[^\s<>"']*)?$/i;
const FORBIDDEN_CODE_HOST_RE = /(?:github\.com|github\.io|gitlab\.com|bitbucket\.org)/i;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 1. Cloud Brand Studio UI (Tier 1, DEFAULT OFF) */
export function renderCloudBrandStudioUi(
  state: CloudBrandStudioUiState | null | undefined,
  locale: HbxLocale = 'en',
): string {
  if (!state || state.enabled !== true) return '';
  if (!state.googleAuthenticated) {
    return `<section class="hnmo-brand-studio-locked" lang="${locale}" data-gate="auth_required"><p>${escapeHtml(locale === 'vi' ? 'Vui lòng đăng nhập Google để mở Cloud Brand Studio.' : 'Sign in with Google to access Cloud Brand Studio.')}</p></section>`;
  }
  if (state.referralTier < 1) {
    return `<section class="hnmo-brand-studio-locked" lang="${locale}" data-gate="tier_1_required"><p>${escapeHtml(locale === 'vi' ? `Cần Referral Bậc 1 (1 host đủ điều kiện). Hiện tại: ${state.qualifiedHostsCount}/1.` : `Requires Referral Tier 1 (1 qualified host). Progress: ${state.qualifiedHostsCount}/1.`)}</p></section>`;
  }
  const heading = locale === 'vi' ? 'Cloud Brand Studio (Giới thiệu Bậc 1)' : 'Cloud Brand Studio (Referral Tier 1)';
  const rules =
    locale === 'vi'
      ? 'Chỉ nhận PNG, WebP, ICO (tối đa 2 MB, xóa EXIF, logo <= 512x512, nền <= 1920x1080). Ký HNMO-BRAND-PACK-V1.'
      : 'Accepts PNG, WebP, ICO only (<= 2 MB total, EXIF stripped, logo <= 512x512, bg <= 1920x1080). Signed under HNMO-BRAND-PACK-V1.';
  return `<section class="hnmo-cloud-brand-studio" lang="${locale}" data-domain="HNMO-BRAND-PACK-V1"><h2>${escapeHtml(heading)}</h2><p>${escapeHtml(rules)}</p><button type="button" data-action="upload-brand-pack" style="min-height:44px">${escapeHtml(locale === 'vi' ? 'Tải lên & Ký Gói Thương hiệu' : 'Upload & Sign Brand Pack')}</button></section>`;
}

const SAFE_JOIN_HOST_RE = /^[A-Za-z0-9.-]{1,253}$/;

export function buildSafeClientJoinUri(host?: string, port?: number, code?: string): string | null {
  const cleanHost = typeof host === 'string' ? host.trim() : '';
  if (!cleanHost || cleanHost.startsWith('-') || !SAFE_JOIN_HOST_RE.test(cleanHost)) return null;
  const cleanPort = typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 44406;
  const params = new URLSearchParams({ host: cleanHost, port: String(cleanPort) });
  if (typeof code === 'string' && /^[a-z0-9-]{2,32}$/i.test(code.trim())) {
    params.set('code', code.trim());
  }
  return `hnmo://join?${params.toString()}`;
}

/** 2. Public Server Directory (hnmo.au/servers, double fail-closed OFF) */
export function renderPublicServerDirectoryPage(
  options: {
    globalDirectoryEnabled: boolean;
    servers: readonly PublicDirectoryServerEntry[];
  },
  locale: HbxLocale = 'en',
): string {
  if (options.globalDirectoryEnabled !== true) {
    return '';
  }
  const visible = options.servers.filter((s) => s.directoryOptIn === true);
  const heading = locale === 'vi' ? 'Danh bạ Server Công khai (hnmo.au/servers)' : 'Public Server Directory (hnmo.au/servers)';
  if (visible.length === 0) {
    return `<section class="hnmo-public-directory" lang="${locale}"><h2>${escapeHtml(heading)}</h2><p class="hnmo-directory-empty">${escapeHtml(locale === 'vi' ? 'Chưa có server nào bật hiển thị công khai.' : 'No servers have opted into the public directory yet.')}</p></section>`;
  }

  const cards = visible
    .map((s) => {
      const name = escapeHtml(s.serverName.slice(0, 40));
      const taglineRaw = locale === 'vi' ? s.taglineVi : s.taglineEn;
      const taglineHtml = taglineRaw ? `<p>${escapeHtml(taglineRaw.slice(0, 80))}</p>` : '';
      const badgeHtml = s.verifiedPartnerBadge
        ? `<span class="hnmo-partner-badge">${escapeHtml(locale === 'vi' ? 'Đối tác Xác minh' : 'Verified Partner')}</span>`
        : '';
      const playHref =
        s.playOnWebUrl && SAFE_PUBLIC_HTTPS_RE.test(s.playOnWebUrl) && !FORBIDDEN_CODE_HOST_RE.test(s.playOnWebUrl)
          ? `<a class="button primary" href="${escapeHtml(s.playOnWebUrl)}" rel="noopener noreferrer" style="min-height:44px;display:inline-flex;align-items:center">${escapeHtml(locale === 'vi' ? 'Chơi trên Web' : 'Play on Web')}</a>`
          : '';
      const joinUri = buildSafeClientJoinUri(s.host, s.port, s.slug);
      const clientHref = joinUri
        ? `<a class="button secondary" href="${escapeHtml(joinUri)}" style="min-height:44px;display:inline-flex;align-items:center">${escapeHtml(locale === 'vi' ? 'Mở bằng Client' : 'Open in Client')}</a>`
        : '';
      const actionsHtml = playHref || clientHref
        ? `<div class="hnmo-directory-actions" style="display:flex;flex-wrap:wrap;gap:.5rem;margin-top:auto;padding-top:.75rem">${playHref}${clientHref}</div>`
        : '';
      return `<article class="hnmo-directory-card" data-slug="${escapeHtml(s.slug)}" style="display:flex;flex-direction:column;height:100%;padding:14px;border:1px solid #273452;border-radius:10px;background:#0f172a"><h3 style="margin:0 0 6px">${name}</h3>${badgeHtml ? `<div style="margin-bottom:6px">${badgeHtml}</div>` : ''}${taglineHtml}<small style="display:block;margin-bottom:4px">${escapeHtml(s.seasonCode)} · ${escapeHtml(s.difficultyTag)} · ${Math.max(0, Math.floor(s.realPlayersOnline))} online</small>${actionsHtml}</article>`;
    })
    .join('');

  return `<section class="hnmo-public-directory" lang="${locale}" aria-label="${escapeHtml(heading)}" style="max-width:100%;overflow-x:hidden"><h2>${escapeHtml(heading)}</h2><div class="hnmo-directory-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr));gap:.75rem">${cards}</div></section>`;
}

/** 3. Mobile Host Remote Dashboard (hnmo.au/my-servers, 390x844) */
export function renderMobileHostRemoteDashboard(
  options: {
    enabled: boolean; // DEFAULT OFF
    googleAuthenticated: boolean;
    servers: readonly MobileHostRemoteServerItem[];
  },
  locale: HbxLocale = 'en',
): string {
  if (options.enabled !== true || !options.googleAuthenticated) {
    return '';
  }
  const heading = locale === 'vi' ? 'Quản lý Server từ xa (hnmo.au/my-servers)' : 'Mobile Host Remote Dashboard (hnmo.au/my-servers)';
  const dirLabel = locale === 'vi' ? 'Hiển thị trên Danh bạ Server Công khai (tùy chọn)' : 'List in Public Server Directory (opt-in)';
  const cards = options.servers
    .map((srv) => {
      const checkedAttr = srv.directoryOptIn === true ? ' checked' : '';
      const dirToggle = `<label class="hnmo-host-dir-toggle" style="display:flex;align-items:center;gap:.5rem;min-height:44px;margin:.35rem 0"><input type="checkbox" data-remote-toggle="public-directory" data-host-id="${escapeHtml(srv.hostId)}"${checkedAttr}><span>${escapeHtml(dirLabel)}</span></label>`;
      return `<article class="hnmo-mobile-host-card" data-host-id="${escapeHtml(srv.hostId)}" style="max-width:100%"><h3>${escapeHtml(srv.serverName)}</h3><p>${escapeHtml(srv.realmKey)} · ${escapeHtml(srv.status)} · ${Math.max(0, Math.floor(srv.onlinePlayers))} online</p>${dirToggle}<div class="hnmo-mobile-actions" style="display:flex;flex-wrap:wrap;gap:.5rem"><button type="button" data-remote-action="reload-configs" style="min-height:44px;min-width:44px">${escapeHtml(locale === 'vi' ? 'Nạp lại Cấu hình' : 'Reload Configs')}</button><button type="button" data-remote-action="backup-now" style="min-height:44px;min-width:44px">${escapeHtml(locale === 'vi' ? 'Sao lưu ngay' : 'Backup Now')}</button></div></article>`;
    })
    .join('');
  return `<section class="hnmo-mobile-host-dashboard" lang="${locale}" aria-label="${escapeHtml(heading)}" style="max-width:390px;overflow-x:hidden"><h2>${escapeHtml(heading)}</h2>${cards}</section>`;
}

/** 4. Master 6-Tab Owner Switch Registry UI (locks enforceFeatureGates=false, EMAIL_SIGN_IN=false, 0 HVR tab) */
export function renderMaster6TabOwnerSwitchRegistryUi(locale: HbxLocale = 'en'): string {
  const nav = MASTER_6TAB_OWNER_SWITCH_REGISTRY.map(
    (tab) => {
      const selected = tab.tabOrder === 1;
      const tabStyle = selected
        ? 'min-height:44px;white-space:nowrap;padding:8px 14px;border-radius:8px;border:1px solid #38bdf8;background:#0284c7;color:#ffffff;font-weight:700;cursor:pointer'
        : 'min-height:44px;white-space:nowrap;padding:8px 14px;border-radius:8px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-weight:500;cursor:pointer';
      return `<button type="button" role="tab" id="reg-tab-${tab.tabId}" aria-controls="reg-panel-${tab.tabId}" aria-selected="${selected ? 'true' : 'false'}" tabindex="${selected ? '0' : '-1'}" style="${tabStyle}">${tab.tabOrder}. ${escapeHtml(locale === 'vi' ? tab.titleVi : tab.titleEn)}</button>`;
    },
  ).join('');

  const panels = MASTER_6TAB_OWNER_SWITCH_REGISTRY.map((tab) => {
    const items = tab.switches
      .map((sw) => {
        const label = escapeHtml(locale === 'vi' ? sw.labelVi : sw.labelEn);
        const lockedAttr = sw.lockedFalse ? ' data-locked-false="true"' : '';
        return `<li data-switch-key="${escapeHtml(sw.key)}" data-default-off="${sw.defaultOff ? 'true' : 'false'}"${lockedAttr}>${label}</li>`;
      })
      .join('');
    return `<section role="tabpanel" id="reg-panel-${tab.tabId}" aria-labelledby="reg-tab-${tab.tabId}" tabindex="0"${tab.tabOrder === 1 ? '' : ' hidden'}><h3>${escapeHtml(locale === 'vi' ? tab.titleVi : tab.titleEn)}</h3><ul>${items}</ul></section>`;
  }).join('');

  return `<div class="hnmo-master-switch-registry" lang="${locale}"><nav role="tablist" aria-label="${escapeHtml(locale === 'vi' ? 'Đăng ký Công tắc Owner 6 Tab' : 'Master 6-Tab Owner Switch Registry')}" style="display:flex;flex-wrap:wrap;gap:.5rem">${nav}</nav>${panels}</div>`;
}
