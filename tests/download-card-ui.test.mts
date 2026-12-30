import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderMacOsDownloadCard } from '../netlify/lib/download-card-ui.mts';

describe('Download Card & Mobile/macOS Polish (EN & VI)', () => {
  it('renders Apple Silicon & Intel download buttons + SHA-256 checksums when macos_available=true', () => {
    const armSha = 'a'.repeat(64);
    const intelSha = 'b'.repeat(64);

    const enHtml = renderMacOsDownloadCard(
      {
        macos_available: true,
        version: '1.1.0',
        appleSiliconSha256: armSha,
        intelSha256: intelSha,
      },
      'en',
    );
    const viHtml = renderMacOsDownloadCard(
      {
        macos_available: true,
        version: '1.1.0',
        appleSiliconSha256: armSha,
        intelSha256: intelSha,
      },
      'vi',
    );

    assert.ok(enHtml.includes('data-macos-available="true"'));
    assert.ok(enHtml.includes('Download macOS (Apple Silicon)'));
    assert.ok(enHtml.includes('Download macOS (Intel)'));
    assert.ok(enHtml.includes('SHA-256 Checksums'));
    assert.ok(enHtml.includes(armSha));
    assert.ok(enHtml.includes(intelSha));
    assert.ok(enHtml.includes('min-height:44px'));

    assert.ok(viHtml.includes('Tải macOS (Apple Silicon)'));
    assert.ok(viHtml.includes('Tải macOS (Intel)'));
    assert.ok(viHtml.includes('Mã kiểm tra SHA-256'));
  });

  it('hides macOS download buttons and renders EN/VI notice when macos_available=false', () => {
    const offEn = renderMacOsDownloadCard({ macos_available: false, macosComingSoon: true }, 'en');
    const offVi = renderMacOsDownloadCard({ macos_available: false, macosComingSoon: true }, 'vi');
    assert.ok(offEn.includes('data-macos-available="false"'));
    assert.equal(offEn.includes('/download?os=macos'), false);
    assert.ok(offEn.includes('macOS version coming soon'));
    assert.ok(offVi.includes('Phiên bản macOS sẽ sớm ra mắt'));
  });

  it('public/downloads/index.html includes Apple Silicon & Intel macOS buttons and checksums slot', () => {
    const html = readFileSync(join(process.cwd(), 'public', 'downloads', 'index.html'), 'utf8');
    assert.ok(html.includes('data-macos-arch="arm64"'));
    assert.ok(html.includes('data-macos-arch="x64"'));
    assert.ok(html.includes('data-macos-checksums'));
    assert.ok(html.includes('Download macOS (Apple Silicon)'));
    assert.ok(html.includes('Tải macOS (Apple Silicon)'));
  });
});
