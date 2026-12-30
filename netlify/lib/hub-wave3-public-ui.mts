// Wave 3 Public Hub UI (EN + VI): Custom Server Branding Preview + Đại Sứ HNMO Partner Badge (Task A)
// and Public Cross-Host Arena Leaderboard Table (Task B, DEFAULT OFF fail-closed).

export type Wave3PublicLocale = 'en' | 'vi';
export type PartnerBadgeTier = 'none' | 'ambassador' | 'founding_partner';
export type CrossHostLeaderboardCategory = 'top_pk' | 'chaos_castle' | 'world_boss';

export interface PublicServerBrandingCardInput {
  slug: string;
  serverName: string;
  hostTag: string;
  realmKind: 's6' | 's9' | 'arena' | 'classic';
  onlinePlayers: number;
  isVerified: boolean;
  partnerBadge: PartnerBadgeTier;
  brandTaglineEn?: string;
  brandTaglineVi?: string;
  brandAccentHex?: string;
}

export interface CrossHostLeaderboardRow {
  rank: number;
  displayName: string;
  hostTag: string;
  category: CrossHostLeaderboardCategory;
  score: number;
  detailEn?: string;
  detailVi?: string;
}

export interface CrossHostLeaderboardTableState {
  enabled: boolean; // MANDATORY DEFAULT OFF
  hubMasterGateState?: 'off' | 'pilot' | 'on';
  activeCategory?: CrossHostLeaderboardCategory;
  rows: readonly CrossHostLeaderboardRow[];
}

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeAccentHex(raw: string | undefined): string {
  return raw && HEX_COLOR_RE.test(raw) ? raw : '#2563EB';
}

export function formatPartnerBadgeLabel(tier: PartnerBadgeTier, locale: Wave3PublicLocale): string | null {
  if (tier === 'ambassador') {
    return locale === 'vi' ? 'Đại Sứ HNMO' : 'Đại Sứ HNMO (Partner)';
  }
  if (tier === 'founding_partner') {
    return locale === 'vi' ? 'Đại Sứ HNMO · Đối tác Sáng lập' : 'Đại Sứ HNMO · Founding Partner';
  }
  return null;
}

/** Task A: Renders a single Custom Server Branding Preview card with optional Đại Sứ HNMO Partner Badge. */
export function renderPublicServerBrandingCard(
  item: PublicServerBrandingCardInput,
  locale: Wave3PublicLocale,
): string {
  const accent = safeAccentHex(item.brandAccentHex);
  const partnerLabel = formatPartnerBadgeLabel(item.partnerBadge, locale);
  const partnerHtml = partnerLabel
    ? `<span class="hnmo-partner-badge" data-partner-tier="${escapeHtml(item.partnerBadge)}">${escapeHtml(partnerLabel)}</span>`
    : '';
  const verifiedHtml = item.isVerified
    ? `<span class="hnmo-verified-badge">${escapeHtml(locale === 'vi' ? 'Đã xác minh' : 'Verified')}</span>`
    : '';
  const tagline = locale === 'vi' ? item.brandTaglineVi : item.brandTaglineEn;
  const taglineHtml = tagline ? `<p class="hnmo-brand-tagline">${escapeHtml(tagline)}</p>` : '';
  const playersText =
    locale === 'vi'
      ? `${Math.max(0, Math.floor(item.onlinePlayers))} đang chơi`
      : `${Math.max(0, Math.floor(item.onlinePlayers))} online`;

  return `<article class="hnmo-server-brand-card" data-slug="${escapeHtml(item.slug)}" style="border-left:4px solid ${accent}"><header class="hnmo-brand-header"><h3>${escapeHtml(item.serverName)} <span class="hnmo-host-tag">[${escapeHtml(item.hostTag)}]</span></h3><div class="hnmo-brand-badges">${verifiedHtml}${partnerHtml}</div></header>${taglineHtml}<footer class="hnmo-brand-meta"><span>${escapeHtml(item.realmKind.toUpperCase())}</span> · <span>${escapeHtml(playersText)}</span></footer></article>`;
}

/** Task A: Renders the public Hub Server Directory & Showcase Branding Preview section (mobile-safe 390x844). */
export function renderPublicServerDirectoryShowcase(
  items: readonly PublicServerBrandingCardInput[],
  locale: Wave3PublicLocale,
): string {
  const heading =
    locale === 'vi'
      ? 'Danh bạ Máy chủ & Thương hiệu Đối tác HNMO'
      : 'HNMO Server Directory & Partner Branding Showcase';
  const emptyText =
    locale === 'vi' ? 'Chưa có máy chủ nào được liệt kê.' : 'No public servers listed yet.';
  const bodyHtml =
    items.length === 0
      ? `<p class="hnmo-directory-empty">${escapeHtml(emptyText)}</p>`
      : `<div class="hnmo-directory-grid">${items.map((item) => renderPublicServerBrandingCard(item, locale)).join('')}</div>`;

  return `<section class="hnmo-public-branding-showcase" lang="${locale}" aria-label="${escapeHtml(heading)}"><h2>${escapeHtml(heading)}</h2>${bodyHtml}</section>`;
}

const CATEGORY_LABELS: Record<CrossHostLeaderboardCategory, { en: string; vi: string; metricEn: string; metricVi: string }> = {
  top_pk: { en: 'Top PK', vi: 'Top PK', metricEn: 'PK Kills', metricVi: 'Điểm PK' },
  chaos_castle: { en: 'Chaos Castle', vi: 'Chaos Castle', metricEn: 'CC Score', metricVi: 'Điểm CC' },
  world_boss: { en: 'World Boss', vi: 'Boss Thế Giới', metricEn: 'Boss Points', metricVi: 'Điểm Boss' },
};

/**
 * Task B: Renders the public Cross-Host Arena Leaderboard Table (Top PK / Chaos Castle / World Boss with [HostTag] attribution).
 * MANDATORY DEFAULT OFF: returns '' whenever enabled !== true or hubMasterGateState === 'off'.
 */
export function renderCrossHostArenaLeaderboardTable(
  state: CrossHostLeaderboardTableState | null | undefined,
  locale: Wave3PublicLocale,
): string {
  if (!state || state.enabled !== true || state.hubMasterGateState === 'off') {
    return '';
  }

  const activeCategory: CrossHostLeaderboardCategory = state.activeCategory ?? 'top_pk';
  const catMeta = CATEGORY_LABELS[activeCategory];
  const heading =
    locale === 'vi'
      ? 'Bảng xếp hạng Đấu trường Giao Lưu Liên Host'
      : 'Cross-Host Arena Leaderboard';
  const note =
    locale === 'vi'
      ? 'Chỉ hiển thị · Không ghi ngược về máy chủ gốc'
      : 'Display-only · Zero write-back to origin servers';

  const catTabsHtml = (Object.keys(CATEGORY_LABELS) as CrossHostLeaderboardCategory[])
    .map((cat) => {
      const label = escapeHtml(locale === 'vi' ? CATEGORY_LABELS[cat].vi : CATEGORY_LABELS[cat].en);
      const selected = cat === activeCategory;
      return `<button type="button" role="tab" data-leaderboard-category="${cat}" aria-selected="${selected ? 'true' : 'false'}" style="min-height:44px;min-width:44px">${label}</button>`;
    })
    .join('');

  const filteredRows = state.rows
    .filter((r) => r.category === activeCategory)
    .sort((a, b) => a.rank - b.rank || b.score - a.score)
    .slice(0, 20);

  const tableContent =
    filteredRows.length === 0
      ? `<p class="hnmo-leaderboard-empty">${escapeHtml(locale === 'vi' ? 'Chưa có dữ liệu cho hạng mục này.' : 'No rankings recorded for this category yet.')}</p>`
      : `<div class="hnmo-table-scroll" style="overflow-x:auto"><table role="table"><caption>${escapeHtml(locale === 'vi' ? catMeta.vi : catMeta.en)}</caption><thead><tr><th scope="col">#</th><th scope="col">${escapeHtml(locale === 'vi' ? 'Nhân vật [HostTag]' : 'Character [HostTag]')}</th><th scope="col">${escapeHtml(locale === 'vi' ? catMeta.metricVi : catMeta.metricEn)}</th></tr></thead><tbody>${filteredRows
          .map((r) => {
            const nameWithTag = `${r.displayName} [${r.hostTag}]`;
            const detail = locale === 'vi' ? r.detailVi : r.detailEn;
            const detailHtml = detail ? ` <small>(${escapeHtml(detail)})</small>` : '';
            return `<tr data-rank="${Math.max(1, Math.floor(r.rank))}"><td>#${Math.max(1, Math.floor(r.rank))}</td><td>${escapeHtml(nameWithTag)}${detailHtml}</td><td>${Math.max(0, Math.floor(r.score))}</td></tr>`;
          })
          .join('')}</tbody></table></div>`;

  return `<section class="hnmo-cross-host-leaderboard-ui" lang="${locale}" aria-label="${escapeHtml(heading)}"><header><h2>${escapeHtml(heading)}</h2><p class="hnmo-leaderboard-note">${escapeHtml(note)}</p></header><div role="tablist" aria-label="${escapeHtml(locale === 'vi' ? 'Hạng mục bảng xếp hạng' : 'Leaderboard categories')}">${catTabsHtml}</div>${tableContent}</section>`;
}
