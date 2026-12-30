// Public Hub Video Guides (30 clips) UI renderer (EN & VI) consuming /api/guides-manifest (schemaVersion: 2).
import {
  DEFAULT_GUIDES_MANIFEST,
  GUIDES_MANIFEST_SCHEMA_VERSION,
  isAllowedGuideMediaUrl,
  type GuideEntry,
  type GuidesManifest,
} from './guides-manifest.mts';

export type VideoGuidesLocale = 'en' | 'vi';

const FORBIDDEN_CODE_HOST_RE = /(?:github\.com|github\.io|githubusercontent\.com|gitlab\.com|bitbucket\.org)/i;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function renderVideoGuidesBannerLink(
  locale: VideoGuidesLocale,
  clipCount = 30,
  href = '/setup.html#video-guides',
): string {
  const safeHref = href.startsWith('/') && !FORBIDDEN_CODE_HOST_RE.test(href) ? href : '/setup.html#video-guides';
  const count = Math.max(0, Math.floor(clipCount));
  const label =
    locale === 'vi'
      ? `Video Hướng dẫn (${count} clip)`
      : `Video Guides (${count} clips)`;
  const desc =
    locale === 'vi'
      ? 'Xem nhanh từng bước cài đặt, thương hiệu, tỉ lệ, cửa hàng, bot AI và sao lưu.'
      : 'Short step-by-step clips covering setup, branding, rates, shops, bots, and backups.';

  return `<aside class="hnmo-video-guides-banner" lang="${locale}" aria-label="${escapeHtml(label)}"><a class="button secondary" href="${escapeHtml(safeHref)}" style="min-height:44px">${escapeHtml(label)}</a><span>${escapeHtml(desc)}</span></aside>`;
}

/**
 * Renders the public Video Guides (30 clips) section in EN or VI from `/api/guides-manifest` (schemaVersion 2).
 * Enforces allowed media origins and zero GitHub/GitLab/Bitbucket links; videos load only on explicit click.
 */
export function renderPublicVideoGuidesSection(
  manifest: GuidesManifest | null | undefined = DEFAULT_GUIDES_MANIFEST,
  locale: VideoGuidesLocale = 'en',
  options: { activeCategoryId?: string } = {},
): string {
  if (!manifest || manifest.schemaVersion !== GUIDES_MANIFEST_SCHEMA_VERSION) {
    const errText =
      locale === 'vi'
        ? 'Danh sách Video Hướng dẫn tạm thời chưa sẵn sàng.'
        : 'Video Guides manifest is temporarily unavailable.';
    return `<section id="video-guides" class="hnmo-video-guides" lang="${locale}"><p class="hnmo-guides-empty">${escapeHtml(errText)}</p></section>`;
  }

  const enabledGuides = manifest.guides
    .filter((g) => g.enabled === true)
    .sort((a, b) => a.order - b.order || a.guideId.localeCompare(b.guideId));

  const heading =
    locale === 'vi'
      ? `Video Hướng dẫn (${enabledGuides.length} clip)`
      : `Video Guides (${enabledGuides.length} clips)`;
  const subtitle =
    locale === 'vi'
      ? 'Video chỉ phát khi bạn bấm xem — tải trực tiếp từ CDN HNMO hoặc hướng dẫn từng bước bên dưới.'
      : 'Clips stream only when you click play — zero package bloat, with written fallback steps below.';

  const categories = [...manifest.categories].sort((a, b) => a.order - b.order);
  const categoriesHtml = categories
    .map((cat) => {
      if (options.activeCategoryId && options.activeCategoryId !== cat.categoryId) {
        return '';
      }
      const catTitle = escapeHtml(locale === 'vi' ? cat.title.vi : cat.title.en);
      const items = enabledGuides.filter((g) => g.categoryId === cat.categoryId);
      if (items.length === 0) return '';

      const cardsHtml = items.map((g) => renderGuideCard(g, locale)).join('');
      return `<div class="hnmo-guide-category" data-category-id="${escapeHtml(cat.categoryId)}"><h3>${catTitle}</h3><div class="hnmo-guide-grid">${cardsHtml}</div></div>`;
    })
    .filter(Boolean)
    .join('');

  return `<section id="video-guides" class="hnmo-video-guides" lang="${locale}" aria-label="${escapeHtml(heading)}" data-manifest-endpoint="/api/guides-manifest"><header><h2>${escapeHtml(heading)}</h2><p>${escapeHtml(subtitle)}</p></header>${categoriesHtml}</section>`;
}

function renderGuideCard(guide: GuideEntry, locale: VideoGuidesLocale): string {
  const title = escapeHtml(locale === 'vi' ? guide.title.vi : guide.title.en);
  const summary = escapeHtml(locale === 'vi' ? guide.summary.vi : guide.summary.en);
  const duration = formatDuration(guide.durationSeconds);
  const src = locale === 'vi' ? guide.videoSources.vi : guide.videoSources.en;

  const safeMediaUrl =
    src && isAllowedGuideMediaUrl(src.url) && !FORBIDDEN_CODE_HOST_RE.test(src.url) ? src.url : null;
  const playLabel = locale === 'vi' ? `Xem clip (${duration})` : `Watch clip (${duration})`;
  const playHtml = safeMediaUrl
    ? `<button type="button" class="button secondary" data-guide-play="${escapeHtml(guide.guideId)}" data-video-src="${escapeHtml(safeMediaUrl)}" style="min-height:44px;min-width:44px">${escapeHtml(playLabel)}</button>`
    : '';

  const steps = (locale === 'vi' ? guide.fallbackSteps.vi : guide.fallbackSteps.en)
    .filter((s) => !FORBIDDEN_CODE_HOST_RE.test(s))
    .map((s) => `<li>${escapeHtml(s)}</li>`)
    .join('');
  const stepsSummary = locale === 'vi' ? 'Các bước thực hiện' : 'Written steps';
  const stepsHtml = steps
    ? `<details class="hnmo-guide-steps"><summary style="min-height:44px;display:flex;align-items:center;cursor:pointer">${escapeHtml(stepsSummary)}</summary><ol>${steps}</ol></details>`
    : '';

  return `<article class="hnmo-guide-card" data-guide-id="${escapeHtml(guide.guideId)}"><h4>${title}</h4><p>${summary}</p>${playHtml}${stepsHtml}</article>`;
}
