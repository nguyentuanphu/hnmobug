// HNMO 1.1.0 What's New / Feature Showcase (EN & VI) — feature-flagged DEFAULT OFF until 1.1.0 ships.

export type WhatsNewLocale = 'en' | 'vi';

export interface Release110FeatureCard {
  id:
    | 'hot_reload'
    | 'video_guides_30'
    | 'pre_seeded_setup_15s'
    | 'hd_visuals_plus15'
    | 'bots_and_ai'
    | 'one_click_presets'
    | 'macos_and_mobile';
  badgeEn: string;
  badgeVi: string;
  titleEn: string;
  titleVi: string;
  summaryEn: string;
  summaryVi: string;
}

export interface Release110WhatsNewConfig {
  enabled: boolean; // MANDATORY DEFAULT OFF until 1.1.0 ships
  releaseVersion?: '1.1.0';
}

export const DEFAULT_RELEASE_110_WHATS_NEW_CONFIG: Release110WhatsNewConfig = {
  enabled: false,
  releaseVersion: '1.1.0',
} as const;

export const RELEASE_110_WHATS_NEW_FEATURES: readonly Release110FeatureCard[] = [
  {
    id: 'hot_reload',
    badgeEn: 'Zero Downtime',
    badgeVi: 'Không gián đoạn',
    titleEn: 'Live Hot-Reload Configs',
    titleVi: 'Nạp cấu hình nóng (Hot-Reload)',
    summaryEn: 'Apply rates, drops, shops, and preset tweaks live without restarting your server.',
    summaryVi: 'Áp dụng tỉ lệ EXP, rớt đồ, shop và preset trực tiếp không cần khởi động lại server.',
  },
  {
    id: 'video_guides_30',
    badgeEn: '30 Clips',
    badgeVi: '30 Clip',
    titleEn: '30 Embedded Video Guides',
    titleVi: '30 Video Hướng dẫn trực quan',
    summaryEn: 'Short EN & VI walkthrough clips streaming on demand with written fallback steps.',
    summaryVi: 'Các clip ngắn song ngữ Anh/Việt phát theo yêu cầu kèm hướng dẫn từng bước.',
  },
  {
    id: 'pre_seeded_setup_15s',
    badgeEn: '15s Setup',
    badgeVi: 'Cài 15 giây',
    titleEn: '15s Pre-Seeded Setup',
    titleVi: 'Khởi tạo sẵn 15 giây',
    summaryEn: 'Unpack and launch in ~15 seconds with a pre-seeded database ready for first login.',
    summaryVi: 'Giải nén và khởi chạy trong ~15 giây với cơ sở dữ liệu đã tạo sẵn.',
  },
  {
    id: 'hd_visuals_plus15',
    badgeEn: 'HD +7..+15',
    badgeVi: 'Đồ họa HD +7..+15',
    titleEn: 'HD Visuals & +7..+15 Glow',
    titleVi: 'Đồ họa HD & Hiệu ứng +7..+15',
    summaryEn: 'Classic, Enhanced, and HD profiles with visual-only +7..+15 item glow (zero stat change).',
    summaryVi: 'Ba mức Classic, Enhanced, HD cùng hiệu ứng cường hóa +7..+15 chuẩn thị giác.',
  },
  {
    id: 'bots_and_ai',
    badgeEn: 'Bots & AI',
    badgeVi: 'Bot & AI',
    titleEn: 'Smart Bots & Offline AI Chat',
    titleVi: 'Bot thông minh & AI Chat Offline',
    summaryEn: 'Capacity-advised bots with Anti-KS yield and 100% free Offline Smart AI chat.',
    summaryVi: 'Bot theo ngưỡng phần cứng, nhường bãi Anti-KS và AI Chat Offline miễn phí 100%.',
  },
  {
    id: 'one_click_presets',
    badgeEn: '1-Click',
    badgeVi: '1-Click',
    titleEn: '1-Click Server & Shop Presets',
    titleVi: 'Bộ Preset Server & Shop 1-Click',
    summaryEn: 'Switch between Easy, Medium, and Hard (including Original +0 Shops) with instant undo.',
    summaryVi: 'Chuyển nhanh Easy, Medium, Hard (gồm Shop Original +0) kèm hoàn tác tức thì.',
  },
  {
    id: 'macos_and_mobile',
    badgeEn: 'Cross-Platform',
    badgeVi: 'Đa nền tảng',
    titleEn: 'macOS & Mobile Ready',
    titleVi: 'Hỗ trợ macOS & Di động',
    summaryEn: 'Native Apple Silicon & Intel macOS builds plus responsive 390x844 mobile browser play.',
    summaryVi: 'Hỗ trợ macOS Apple Silicon & Intel cùng giao diện chơi mượt trên điện thoại 390x844.',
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

/**
 * Renders the HNMO 1.1.0 What's New / Feature Showcase section in EN or VI.
 * MANDATORY DEFAULT OFF: returns '' whenever config.enabled !== true.
 */
export function renderRelease110WhatsNewSection(
  config: Release110WhatsNewConfig | null | undefined = DEFAULT_RELEASE_110_WHATS_NEW_CONFIG,
  locale: WhatsNewLocale = 'en',
  features: readonly Release110FeatureCard[] = RELEASE_110_WHATS_NEW_FEATURES,
): string {
  if (!config || config.enabled !== true) {
    return '';
  }

  const version = config.releaseVersion ?? '1.1.0';
  const heading =
    locale === 'vi'
      ? `Có gì mới ở HNMO ${version}`
      : `What's New in HNMO ${version}`;
  const subtitle =
    locale === 'vi'
      ? 'Các nâng cấp nổi bật giúp chủ server mở máy nhanh hơn và người chơi trải nghiệm mượt hơn.'
      : 'Key upgrades designed for faster host launches and smoother cross-platform play.';

  const cardsHtml = features
    .map((f) => {
      const badge = escapeHtml(locale === 'vi' ? f.badgeVi : f.badgeEn);
      const title = escapeHtml(locale === 'vi' ? f.titleVi : f.titleEn);
      const summary = escapeHtml(locale === 'vi' ? f.summaryVi : f.summaryEn);
      return `<article class="hnmo-whats-new-card" data-whats-new-id="${escapeHtml(f.id)}"><span class="hnmo-badge">${badge}</span><h3>${title}</h3><p>${summary}</p></article>`;
    })
    .join('');

  return `<section id="whats-new-110" class="hnmo-whats-new-section" lang="${locale}" aria-label="${escapeHtml(heading)}" style="overflow-x:hidden"><header><h2>${escapeHtml(heading)}</h2><p>${escapeHtml(subtitle)}</p></header><div class="hnmo-whats-new-grid">${cardsHtml}</div></section>`;
}
