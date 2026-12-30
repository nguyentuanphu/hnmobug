// Hub Website (hnmo.au) 1.1.0 preview components: Feature Highlights, Community Links (Discord/Zalo), and Cross-Host Arena Leaderboard Card (DEFAULT OFF).

export type WebsiteLocale = 'en' | 'vi';
export type CommunityLinkKind = 'discord' | 'zalo' | 'official-site' | 'support';
export type CommunitySurfaceId = 'launcher' | 'admin-panel' | 'web-portal';

export interface CommunityLinkEntry {
  id: string;
  kind: CommunityLinkKind;
  enabled: boolean;
  url: string;
  label: { en: string; vi: string };
  surfaces: CommunitySurfaceId[];
  order: number;
  updatedAtUtc: string;
  revision: number;
  openExternally?: boolean;
}

export interface HubCommunityLinksConfig {
  schemaVersion: 1;
  masterEnabled: boolean;
  revision: number;
  updatedAtUtc: string;
  offlineFallbackMaxAgeDays: number;
  supportedLocales: ['en', 'vi'];
  links: CommunityLinkEntry[];
}

export interface CrossHostLeaderboardEntry {
  rank: number;
  renderedLabel: string; // e.g. "BladeKnight01 [VN-HOST1]"
  realmKind: 's6' | 's9' | 'arena' | 'classic';
  bracketPool: 'modern_open' | 'classic_only';
  wins: number;
  points: number;
}

export interface CrossHostArenaPreviewState {
  enabled: boolean; // MUST default to false per cross-host-venue-policy.schema.json
  hubMasterGateState?: 'off' | 'pilot' | 'on';
  seasonLabel?: string;
  entries: CrossHostLeaderboardEntry[];
}

export interface FeatureHighlightItem {
  id: string;
  badgeEn: string;
  badgeVi: string;
  titleEn: string;
  titleVi: string;
  summaryEn: string;
  summaryVi: string;
}

export const DEFAULT_110_FEATURE_HIGHLIGHTS: readonly FeatureHighlightItem[] = [
  {
    id: 'signed-packs',
    badgeEn: 'Verified',
    badgeVi: 'Đã xác thực',
    titleEn: 'Signed Preset & HD Visual Packs',
    titleVi: 'Gói Preset & Hình ảnh HD có chữ ký',
    summaryEn: 'Ed25519-verified packs with key rotation and fail-closed integrity checks.',
    summaryVi: 'Gói cấu hình và hình ảnh xác thực Ed25519, xoay khóa an toàn và kiểm tra toàn vẹn.',
  },
  {
    id: 'world-heatmap',
    badgeEn: 'Privacy-First',
    badgeVi: 'Bảo vệ riêng tư',
    titleEn: 'Anonymous World Activity Heatmap',
    titleVi: 'Bản đồ hoạt động ẩn danh',
    summaryEn: 'Coarse region telemetry with k-anonymity folding. No raw IPs stored.',
    summaryVi: 'Thống kê vùng thô với ẩn danh k-anonymity. Không lưu IP thô.',
  },
  {
    id: 'cross-host-arena',
    badgeEn: 'Opt-In',
    badgeVi: 'Tự chọn',
    titleEn: 'Cross-Host Giao Luu Arena',
    titleVi: 'Đấu trường Giao Lưu Liên Host',
    summaryEn: 'Read-only one-way exhibition passports with zero write-back to origin servers.',
    summaryVi: 'Hộ chiếu thi đấu chỉ đọc một chiều, không ghi ngược về máy chủ gốc.',
  },
] as const;

const SAFE_HTTPS_URL_RE =
  /^https:\/\/[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+(:[0-9]{1,5})?(\/[^\s<>"']*)?$/;
const DISCORD_URL_RE =
  /^https:\/\/((discord\.gg\/[A-Za-z0-9-]+)|((www\.|ptb\.|canary\.)?discord\.com\/invite\/[A-Za-z0-9-]+))([?#][^\s<>"']*)?$/i;
const ZALO_URL_RE =
  /^https:\/\/(zalo\.me|(www\.|oa\.)?zaloapp\.com)\/[A-Za-z0-9._~/?=&%-]+$/i;
const FORBIDDEN_GITHUB_HOST_RE = /(github\.com|github\.io|githubusercontent\.com|gist\.github\.com|github\.dev|git\.io)/i;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isAllowedCommunityLinkUrl(kind: CommunityLinkKind, url: string): boolean {
  if (!SAFE_HTTPS_URL_RE.test(url)) return false;
  if (FORBIDDEN_GITHUB_HOST_RE.test(url)) return false;
  if (kind === 'discord') return DISCORD_URL_RE.test(url);
  if (kind === 'zalo') return ZALO_URL_RE.test(url);
  return true;
}

export function renderFeatureHighlightsSection(
  locale: WebsiteLocale,
  highlights: readonly FeatureHighlightItem[] = DEFAULT_110_FEATURE_HIGHLIGHTS,
): string {
  const heading = locale === 'vi' ? 'Tính năng nổi bật HNMO 1.1.0' : 'HNMO 1.1.0 Feature Highlights';
  const cards = highlights
    .map((item) => {
      const badge = escapeHtml(locale === 'vi' ? item.badgeVi : item.badgeEn);
      const title = escapeHtml(locale === 'vi' ? item.titleVi : item.titleEn);
      const summary = escapeHtml(locale === 'vi' ? item.summaryVi : item.summaryEn);
      return `<article class="hnmo-feature-card" data-feature-id="${escapeHtml(item.id)}"><span class="hnmo-badge">${badge}</span><h3>${title}</h3><p>${summary}</p></article>`;
    })
    .join('');
  return `<section class="hnmo-feature-highlights" lang="${locale}"><h2>${escapeHtml(heading)}</h2><div class="hnmo-feature-grid">${cards}</div></section>`;
}

export function renderCommunityLinksBanner(
  config: HubCommunityLinksConfig | null | undefined,
  locale: WebsiteLocale,
  surface: CommunitySurfaceId = 'web-portal',
): string {
  if (!config || config.schemaVersion !== 1 || config.masterEnabled !== true) {
    return '';
  }

  const visibleLinks = config.links
    .filter(
      (link) =>
        link.enabled === true &&
        link.surfaces.includes(surface) &&
        isAllowedCommunityLinkUrl(link.kind, link.url) &&
        !FORBIDDEN_GITHUB_HOST_RE.test(link.label.en) &&
        !FORBIDDEN_GITHUB_HOST_RE.test(link.label.vi),
    )
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

  if (visibleLinks.length === 0) {
    return '';
  }

  const title = locale === 'vi' ? 'Cộng đồng HNMO (Discord & Zalo)' : 'HNMO Community (Discord & Zalo)';
  const items = visibleLinks
    .map((link) => {
      const label = escapeHtml(locale === 'vi' ? link.label.vi : link.label.en);
      const rel = 'noopener noreferrer';
      const target = link.openExternally === false ? '' : ' target="_blank"';
      return `<a class="hnmo-community-link hnmo-community-${escapeHtml(link.kind)}" href="${escapeHtml(link.url)}" rel="${rel}"${target}>${label}</a>`;
    })
    .join('');

  return `<footer class="hnmo-community-banner" lang="${locale}"><span>${escapeHtml(title)}</span><nav>${items}</nav></footer>`;
}

/**
 * Renders the Cross-Host Arena Leaderboard Card.
 * MANDATORY DEFAULT OFF: returns '' whenever enabled !== true or hubMasterGateState === 'off'.
 */
export function renderCrossHostArenaLeaderboardCard(
  state: CrossHostArenaPreviewState | null | undefined,
  locale: WebsiteLocale,
): string {
  if (!state || state.enabled !== true || state.hubMasterGateState === 'off') {
    return '';
  }

  const title = locale === 'vi' ? 'Bảng xếp hạng Giao Lưu Liên Host' : 'Cross-Host Arena Leaderboard';
  const note =
    locale === 'vi'
      ? 'Chỉ hiển thị — không ghi ngược về máy chủ gốc'
      : 'Display-only — zero write-back to origin servers';
  const emptyMsg =
    locale === 'vi' ? 'Chưa có trận đấu liên host nào.' : 'No cross-host matches recorded yet.';

  const rowsHtml =
    state.entries.length === 0
      ? `<p class="hnmo-arena-empty">${escapeHtml(emptyMsg)}</p>`
      : `<ol class="hnmo-arena-list">${state.entries
          .slice(0, 20)
          .map((e) => {
            const label = escapeHtml(e.renderedLabel);
            const meta = escapeHtml(`${e.realmKind.toUpperCase()} · ${e.bracketPool}`);
            const scoreLabel = locale === 'vi' ? `${e.wins} thắng · ${e.points} điểm` : `${e.wins}W · ${e.points} pts`;
            return `<li data-rank="${e.rank}"><strong>#${e.rank} ${label}</strong> <span>${meta}</span> <em>${escapeHtml(scoreLabel)}</em></li>`;
          })
          .join('')}</ol>`;

  const seasonHtml = state.seasonLabel ? `<span class="hnmo-arena-season">${escapeHtml(state.seasonLabel)}</span>` : '';
  return `<section class="hnmo-cross-host-arena-card" lang="${locale}"><header><h3>${escapeHtml(title)}</h3>${seasonHtml}<small>${escapeHtml(note)}</small></header>${rowsHtml}</section>`;
}

export const CROSS_HOST_ARENA_DISCLAIMER = {
  en: {
    heading: 'Cross-Host Arena Fair-Play & Liability Disclaimer',
    points: [
      'Temporary read-only clone only: matches, PK, deaths, and consumables do not affect your origin character, and no items or Zen can be brought back to the origin server.',
      'Fair-play & anti-cheat: stats/gear may be equalized; tampering, Passport forgery, exploits, or harassment result in immediate suspension from Cross-Host venues.',
      'As-is community venue: default OFF and may be paused or ended at any time without compensation; HNMO is not liable for origin DB data, network latency, disconnects, or off-game trades/disputes.',
    ],
  },
  vi: {
    heading: 'Tuyên bố miễn trừ trách nhiệm & Công bằng Giao Lưu Liên Host',
    points: [
      'Bản sao tạm thời chỉ đọc: kết quả trận đấu, PK, tử vong hay vật phẩm tiêu hao không ảnh hưởng nhân vật gốc; không thể mang vật phẩm hay Zen quay về máy chủ gốc.',
      'Công bằng & chống gian lận: chỉ số/trang bị có thể được cân bằng (Equalized); mọi hành vi can thiệp, giả mạo Passport, lợi dụng lỗi hoặc quấy rối sẽ bị đình chỉ ngay khỏi đấu trường Liên Host.',
      'Tính năng cộng đồng thử nghiệm (as-is): mặc định TẮT, có thể tạm dừng hoặc kết thúc bất kỳ lúc nào không bồi thường; HNMO không chịu trách nhiệm về dữ liệu máy chủ gốc, độ trễ mạng, mất kết nối hay giao dịch/tranh chấp ngoài game.',
    ],
  },
} as const;

/**
 * Renders the EN/VI Cross-Host Arena Fair-Play & Liability Disclaimer.
 * MANDATORY DEFAULT OFF: returns '' whenever enabled !== true or hubMasterGateState === 'off'.
 */
export function renderCrossHostArenaDisclaimer(
  state: CrossHostArenaPreviewState | null | undefined,
  locale: WebsiteLocale,
): string {
  if (!state || state.enabled !== true || state.hubMasterGateState === 'off') {
    return '';
  }
  const copy = CROSS_HOST_ARENA_DISCLAIMER[locale];
  const items = copy.points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join('');
  return `<aside class="hnmo-cross-host-disclaimer" lang="${locale}"><h4>${escapeHtml(copy.heading)}</h4><ul>${items}</ul></aside>`;
}

export interface ServerPresetShowcaseItem {
  id: 'easy' | 'medium' | 'hard';
  recommended?: boolean;
  titleEn: string;
  titleVi: string;
  expRange: string;
  shopsLabelEn: string;
  shopsLabelVi: string;
  summaryEn: string;
  summaryVi: string;
}

export const SERVER_PRESET_SHOWCASE: readonly ServerPresetShowcaseItem[] = [
  {
    id: 'easy',
    titleEn: 'Easy / Fun',
    titleVi: 'Dễ / Giải trí (Easy)',
    expRange: '150x-300x',
    shopsLabelEn: 'Shops +7 w/ Luck & Options',
    shopsLabelVi: 'Shop +7 có Luck & Option',
    summaryEn: 'Starter +7 + 500k Zen, Chaos +10..+15 (85%->60%), AutoPlay Ultimate, Endgame Bots.',
    summaryVi: 'Khởi đầu +7 + 500k Zen, Chaos +10..+15 (85%->60%), AutoPlay Ultimate, Bot Endgame.',
  },
  {
    id: 'medium',
    recommended: true,
    titleEn: 'Medium / Balanced',
    titleVi: 'Trung bình / Cân bằng (Khuyên dùng)',
    expRange: '30x-50x',
    shopsLabelEn: 'Shops +3..+5 (No Jewels/Exl)',
    shopsLabelVi: 'Shop +3..+5 (Không Ngọc/Exl)',
    summaryEn: 'Starter +3 + 50k Zen, Chaos +10..+15 (70%->45%), AutoPlay Standard, Lively Bots.',
    summaryVi: 'Khởi đầu +3 + 50k Zen, Chaos +10..+15 (70%->45%), AutoPlay Standard, Bot Sống động.',
  },
  {
    id: 'hard',
    titleEn: 'Hard / Classic Grind',
    titleVi: 'Khó / Cày cuốc Cổ điển',
    expRange: '5x-15x',
    shopsLabelEn: 'Original +0 Shops',
    shopsLabelVi: 'Shop Original +0 (Chưa cộng)',
    summaryEn: 'Starter +0 + 5k Zen, Original +0 Shops, Chaos 55%->30%, AutoPlay Classic (OFF), Fresh Launch Bots.',
    summaryVi: 'Khởi đầu +0 + 5k Zen, Shop Original +0 (chưa cộng), Chaos 55%->30%, AutoPlay Classic (Tắt), Bot Mới mở.',
  },
] as const;

export function renderServerPresetShowcaseSection(
  locale: WebsiteLocale,
  presets: readonly ServerPresetShowcaseItem[] = SERVER_PRESET_SHOWCASE,
): string {
  const heading =
    locale === 'vi'
      ? 'Bộ Preset Máy Chủ 1-Click (Bao gồm Shop Original +0)'
      : '1-Click Server Presets Showcase (Includes Original +0 Shops)';
  const cards = presets
    .map((p) => {
      const title = escapeHtml(locale === 'vi' ? p.titleVi : p.titleEn);
      const shops = escapeHtml(locale === 'vi' ? p.shopsLabelVi : p.shopsLabelEn);
      const summary = escapeHtml(locale === 'vi' ? p.summaryVi : p.summaryEn);
      const recBadge = p.recommended
        ? `<span class="hnmo-preset-rec">${escapeHtml(locale === 'vi' ? 'Khuyên dùng' : 'Recommended')}</span>`
        : '';
      return `<article class="hnmo-preset-card" data-preset-id="${escapeHtml(p.id)}">${recBadge}<h3>${title}</h3><p class="hnmo-preset-meta">EXP ${escapeHtml(p.expRange)} · ${shops}</p><p>${summary}</p></article>`;
    })
    .join('');
  return `<section class="hnmo-preset-showcase" lang="${locale}"><h2>${escapeHtml(heading)}</h2><div class="hnmo-preset-grid">${cards}</div></section>`;
}

export function renderWebsite110PreviewSection(options: {
  locale: WebsiteLocale;
  communityLinks?: HubCommunityLinksConfig | null;
  crossHostArena?: CrossHostArenaPreviewState | null;
  highlights?: readonly FeatureHighlightItem[];
  presets?: readonly ServerPresetShowcaseItem[];
}): {
  featureHighlightsHtml: string;
  presetShowcaseHtml: string;
  communityBannerHtml: string;
  crossHostArenaCardHtml: string;
  crossHostDisclaimerHtml: string;
  html: string;
} {
  const featureHighlightsHtml = renderFeatureHighlightsSection(options.locale, options.highlights);
  const presetShowcaseHtml = renderServerPresetShowcaseSection(options.locale, options.presets);
  const communityBannerHtml = renderCommunityLinksBanner(options.communityLinks, options.locale, 'web-portal');
  const crossHostArenaCardHtml = renderCrossHostArenaLeaderboardCard(options.crossHostArena, options.locale);
  const crossHostDisclaimerHtml = renderCrossHostArenaDisclaimer(options.crossHostArena, options.locale);
  return {
    featureHighlightsHtml,
    presetShowcaseHtml,
    communityBannerHtml,
    crossHostArenaCardHtml,
    crossHostDisclaimerHtml,
    html: `${featureHighlightsHtml}${presetShowcaseHtml}${crossHostArenaCardHtml}${crossHostDisclaimerHtml}${communityBannerHtml}`,
  };
}
