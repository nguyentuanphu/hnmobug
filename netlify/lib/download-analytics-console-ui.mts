// Hub Owner Console UI (EN + VI): Download Analytics Card & Owner Instant Alerts Status Badge (1.1.1).

export type ConsoleUiLocale = 'en' | 'vi';

export interface DownloadCounterBucket {
  downloads: number;
  byArtifact: { server: number; client: number };
  byOs: { windows: number; macos: number; linux: number };
  byVersion: Record<string, number>;
}

export interface TopVersionRow {
  version: string;
  total: number;
  today: number;
}

export interface DownloadAnalyticsCardViewModel {
  schemaVersion: 1;
  todayDay: string;
  updatedAt: string;
  total: DownloadCounterBucket;
  today: DownloadCounterBucket;
  topVersions: TopVersionRow[];
}

export interface OwnerAlertsConfigPublic {
  defaultOff: true;
  hasAnyChannel: boolean;
  discordWebhookConfigured: boolean;
  discordWebhookOriginRedacted: string | null;
  telegramConfigured: boolean;
  telegramChatIdMasked: string | null;
  telegramApiBaseUrl?: string;
  timeoutMs?: number;
}

const SAFE_ORIGIN_RE = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/;
const MASKED_CHAT_ID_RE = /^(?:\*+|[0-9*-]{1,16})$/;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeOriginOnly(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (SAFE_ORIGIN_RE.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && parsed.hostname) {
      return `${parsed.protocol}//${parsed.host}`;
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

function safeMaskedChatId(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (MASKED_CHAT_ID_RE.test(trimmed)) return trimmed;
  return '****';
}

function intOrZero(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

export function renderOwnerInstantAlertsBadge(
  config: OwnerAlertsConfigPublic | null | undefined,
  locale: ConsoleUiLocale,
): string {
  const discordOn = Boolean(config?.discordWebhookConfigured);
  const telegramOn = Boolean(config?.telegramConfigured);
  const anyOn = Boolean(config?.hasAnyChannel && (discordOn || telegramOn));

  const title = locale === 'vi' ? 'Cảnh báo tức thì cho Owner' : 'Owner Instant Alerts';
  const statusLabel = anyOn
    ? locale === 'vi'
      ? 'Đang bật'
      : 'Configured'
    : locale === 'vi'
      ? 'Đang tắt (Mặc định Tắt)'
      : 'Off (Default Off)';

  const safeOrigin = discordOn ? safeOriginOnly(config?.discordWebhookOriginRedacted) : null;
  const safeChatId = telegramOn ? safeMaskedChatId(config?.telegramChatIdMasked) : null;

  const discordText = discordOn
    ? `Discord: ${locale === 'vi' ? 'Đã cấu hình' : 'Configured'}${safeOrigin ? ` (${safeOrigin})` : ''}`
    : `Discord: ${locale === 'vi' ? 'Tắt' : 'Off'}`;

  const telegramText = telegramOn
    ? `Telegram: ${locale === 'vi' ? 'Đã cấu hình' : 'Configured'}${safeChatId ? ` (${safeChatId})` : ''}`
    : `Telegram: ${locale === 'vi' ? 'Tắt' : 'Off'}`;

  return `<div class="hnmo-owner-alerts-badge" lang="${locale}" data-alerts-active="${anyOn ? 'true' : 'false'}"><strong>${escapeHtml(title)}:</strong> <span class="hnmo-alerts-status">${escapeHtml(statusLabel)}</span> · <span class="hnmo-alerts-discord">${escapeHtml(discordText)}</span> · <span class="hnmo-alerts-telegram">${escapeHtml(telegramText)}</span></div>`;
}

export function renderDownloadAnalyticsCard(
  card: DownloadAnalyticsCardViewModel | null | undefined,
  locale: ConsoleUiLocale,
): string {
  const heading = locale === 'vi' ? 'Thống kê lượt tải xuống' : 'Download Analytics';
  if (!card || card.schemaVersion !== 1) {
    const emptyMsg =
      locale === 'vi' ? 'Chưa có dữ liệu lượt tải.' : 'No download analytics available yet.';
    return `<section class="hnmo-download-analytics-card" lang="${locale}"><h3>${escapeHtml(heading)}</h3><p class="hnmo-analytics-empty">${escapeHtml(emptyMsg)}</p></section>`;
  }

  const totalLabel = locale === 'vi' ? 'Tổng cộng' : 'Total';
  const todayLabel = locale === 'vi' ? `Hôm nay (${card.todayDay})` : `Today (${card.todayDay})`;
  const serverLabel = locale === 'vi' ? 'Máy chủ (Server)' : 'Server';
  const clientLabel = locale === 'vi' ? 'Client' : 'Client';

  const totalDownloads = intOrZero(card.total.downloads);
  const todayDownloads = intOrZero(card.today.downloads);

  const summaryHtml = `<div class="hnmo-analytics-kpis">
    <div data-kpi="total"><span>${escapeHtml(totalLabel)}</span><strong>${totalDownloads}</strong><small>${escapeHtml(serverLabel)}: ${intOrZero(card.total.byArtifact.server)} · ${escapeHtml(clientLabel)}: ${intOrZero(card.total.byArtifact.client)}</small></div>
    <div data-kpi="today"><span>${escapeHtml(todayLabel)}</span><strong>${todayDownloads}</strong><small>${escapeHtml(serverLabel)}: ${intOrZero(card.today.byArtifact.server)} · ${escapeHtml(clientLabel)}: ${intOrZero(card.today.byArtifact.client)}</small></div>
  </div>`;

  const osHeading = locale === 'vi' ? 'Theo hệ điều hành (Tổng / Hôm nay)' : 'By OS (Total / Today)';
  const osHtml = `<div class="hnmo-analytics-os"><h4>${escapeHtml(osHeading)}</h4><ul>
    <li data-os="windows">Windows: ${intOrZero(card.total.byOs.windows)} / ${intOrZero(card.today.byOs.windows)}</li>
    <li data-os="macos">macOS: ${intOrZero(card.total.byOs.macos)} / ${intOrZero(card.today.byOs.macos)}</li>
    <li data-os="linux">Linux: ${intOrZero(card.total.byOs.linux)} / ${intOrZero(card.today.byOs.linux)}</li>
  </ul></div>`;

  const versionsHeading = locale === 'vi' ? 'Phiên bản tải nhiều' : 'Top Versions';
  const versionsBody =
    card.topVersions.length === 0
      ? `<p class="hnmo-analytics-empty-versions">${escapeHtml(locale === 'vi' ? 'Chưa có lượt tải theo phiên bản.' : 'No version breakdown yet.')}</p>`
      : `<table><thead><tr><th>${escapeHtml(locale === 'vi' ? 'Phiên bản' : 'Version')}</th><th>${escapeHtml(totalLabel)}</th><th>${escapeHtml(locale === 'vi' ? 'Hôm nay' : 'Today')}</th></tr></thead><tbody>${card.topVersions
          .slice(0, 10)
          .map(
            (v) =>
              `<tr><td>${escapeHtml(v.version)}</td><td>${intOrZero(v.total)}</td><td>${intOrZero(v.today)}</td></tr>`,
          )
          .join('')}</tbody></table>`;

  return `<section class="hnmo-download-analytics-card" lang="${locale}"><header><h3>${escapeHtml(heading)}</h3><small>${escapeHtml(card.updatedAt)}</small></header>${summaryHtml}${osHtml}<div class="hnmo-analytics-versions"><h4>${escapeHtml(versionsHeading)}</h4>${versionsBody}</div></section>`;
}

export function renderOwnerAnalyticsAndAlertsPanel(options: {
  card?: DownloadAnalyticsCardViewModel | null;
  alertsConfig?: OwnerAlertsConfigPublic | null;
  locale: ConsoleUiLocale;
}): {
  analyticsCardHtml: string;
  alertsBadgeHtml: string;
  html: string;
} {
  const analyticsCardHtml = renderDownloadAnalyticsCard(options.card, options.locale);
  const alertsBadgeHtml = renderOwnerInstantAlertsBadge(options.alertsConfig, options.locale);
  return {
    analyticsCardHtml,
    alertsBadgeHtml,
    html: `<div class="hnmo-owner-analytics-panel" lang="${options.locale}">${alertsBadgeHtml}${analyticsCardHtml}</div>`,
  };
}
