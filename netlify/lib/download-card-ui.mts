// Hub Download Card renderer (EN + VI) supporting macos_available: true (Apple Silicon + Intel + SHA-256 checksums).

export type DownloadCardLocale = 'en' | 'vi';

export interface MacOsDownloadCardInput {
  macos_available: boolean;
  version?: string;
  appleSiliconHref?: string;
  intelHref?: string;
  appleSiliconSha256?: string;
  intelSha256?: string;
  macosComingSoon?: boolean;
  macosMessage?: string;
}

const SHA256_RE = /^[0-9a-f]{64}$/i;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeDownloadHref(raw: string | undefined, fallback: string): string {
  if (!raw || !raw.startsWith('/download')) return fallback;
  return raw;
}

function safeSha256(raw: string | undefined): string | null {
  return raw && SHA256_RE.test(raw.trim()) ? raw.trim().toLowerCase() : null;
}

/**
 * Renders the macOS Download Card in EN or VI.
 * When `macos_available === true`, renders Apple Silicon & Intel download buttons + SHA-256 checksums.
 * When `macos_available === false`, hides download buttons and renders a localized status notice.
 */
export function renderMacOsDownloadCard(
  input: MacOsDownloadCardInput,
  locale: DownloadCardLocale,
): string {
  const versionHtml = input.version
    ? `<span class="hnmo-download-version">${escapeHtml(input.version)}</span>`
    : '';

  if (input.macos_available !== true) {
    const notice = input.macosComingSoon
      ? locale === 'vi'
        ? `Phiên bản macOS sẽ sớm ra mắt${input.macosMessage ? ` (${input.macosMessage})` : ''}.`
        : `${input.macosMessage || 'macOS version coming soon'}.`
      : locale === 'vi'
        ? 'Tải gói macOS tạm thời đang tạm dừng.'
        : 'macOS download is temporarily unavailable.';
    return `<article class="hnmo-download-card" data-download-card="macos" data-macos-available="false" lang="${locale}"><header><h3>macOS</h3>${versionHtml}<p class="download-spec">Apple Silicon · Intel · .zip</p></header><p class="download-status-note">${escapeHtml(notice)}</p></article>`;
  }

  const armHref = safeDownloadHref(input.appleSiliconHref, '/download?os=macos');
  const intelHref = safeDownloadHref(input.intelHref, '/download?os=macos-intel');
  const armSha = safeSha256(input.appleSiliconSha256);
  const intelSha = safeSha256(input.intelSha256);

  const armLabel = locale === 'vi' ? 'Tải macOS (Apple Silicon)' : 'Download macOS (Apple Silicon)';
  const intelLabel = locale === 'vi' ? 'Tải macOS (Intel)' : 'Download macOS (Intel)';
  const checksumHeading = locale === 'vi' ? 'Mã kiểm tra SHA-256' : 'SHA-256 Checksums';

  const checksumRows = [
    armSha ? `<li data-checksum-arch="arm64">Apple Silicon: <code>${escapeHtml(armSha)}</code></li>` : '',
    intelSha ? `<li data-checksum-arch="x64">Intel: <code>${escapeHtml(intelSha)}</code></li>` : '',
  ]
    .filter(Boolean)
    .join('');

  const checksumsHtml = checksumRows
    ? `<div class="hnmo-macos-checksums"><h4>${escapeHtml(checksumHeading)}</h4><ul>${checksumRows}</ul></div>`
    : '';

  return `<article class="hnmo-download-card" data-download-card="macos" data-macos-available="true" lang="${locale}"><header><h3>macOS</h3>${versionHtml}<p class="download-spec">Apple Silicon · Intel · .zip</p></header><div class="actions" style="display:flex;flex-wrap:wrap;gap:.5rem"><a class="button primary" href="${escapeHtml(armHref)}" data-macos-arch="arm64" style="min-height:44px">${escapeHtml(armLabel)}</a><a class="button secondary" href="${escapeHtml(intelHref)}" data-macos-arch="x64" style="min-height:44px">${escapeHtml(intelLabel)}</a></div>${checksumsHtml}</article>`;
}

export interface All7DownloadSwitches {
  windows_server_available: boolean;
  windows_client_available: boolean;
  linux_server_available: boolean;
  macos_server_available: boolean;
  macos_client_available: boolean;
  ios_available: boolean;
  android_available: boolean;
}

export function resolveAll7DownloadSwitches(
  latest?: Partial<All7DownloadSwitches & { macos_available?: boolean }> | null,
  status?: { windows?: boolean; client?: boolean; linux?: boolean; macos?: boolean } | null,
): All7DownloadSwitches {
  const l = latest ?? {};
  const s = status ?? {};
  return {
    windows_server_available: l.windows_server_available ?? s.windows ?? true,
    windows_client_available: l.windows_client_available ?? s.client ?? true,
    linux_server_available: l.linux_server_available ?? s.linux ?? true,
    macos_server_available: l.macos_server_available ?? l.macos_available ?? s.macos ?? true,
    macos_client_available: l.macos_client_available ?? false,
    ios_available: l.ios_available ?? false,
    android_available: l.android_available ?? false,
  };
}

export function renderMobileComingSoonCard(
  platform: 'ios' | 'android' | 'macos-client',
  available: boolean,
  locale: DownloadCardLocale,
  href?: string,
): string {
  const titles = {
    ios: 'iOS (iPhone / iPad)',
    android: 'Android',
    'macos-client': locale === 'vi' ? 'Game cho macOS (.dmg)' : 'Desktop Client (macOS)',
  };
  const comingSoonText = locale === 'vi' ? 'Sắp ra mắt' : 'Coming soon';
  const webTip = platform === 'macos-client'
    ? (locale === 'vi' ? 'Trong lúc chờ, bạn có thể chơi ngay trên trình duyệt.' : 'Meanwhile, play right in your browser.')
    : (locale === 'vi' ? 'Trong lúc chờ, bạn đã có thể chơi ngay trên Safari / Chrome Web Game!' : 'Meanwhile, you can already play via Safari / Chrome Web Game!');
  const downloadLabel = locale === 'vi' ? `Tải ${titles[platform]}` : `Download ${titles[platform]}`;
  const actionHtml = available && href
    ? `<a class="button primary" href="${escapeHtml(href)}" style="min-height:44px">${escapeHtml(downloadLabel)}</a>`
    : `<span class="hnmo-coming-soon-badge" style="display:inline-flex;align-items:center;min-height:44px;padding:0 12px;border-radius:8px;font-weight:700">${escapeHtml(comingSoonText)}</span>`;
  return `<article class="hnmo-download-card" data-download-card="${platform}" data-available="${available ? 'true' : 'false'}" lang="${locale}"><h3>${escapeHtml(titles[platform])}</h3><p>${escapeHtml(webTip)}</p>${actionHtml}</article>`;
}
