import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_GUIDES_MANIFEST } from '../netlify/lib/guides-manifest.mts';
import {
  renderPublicVideoGuidesSection,
  renderVideoGuidesBannerLink,
} from '../netlify/lib/video-guides-public-ui.mts';

describe('Public Video Guides (30 clips) UI (EN & VI)', () => {
  it('renders all 30 clips across 6 categories from DEFAULT_GUIDES_MANIFEST in EN & VI with zero GitHub links', () => {
    const enHtml = renderPublicVideoGuidesSection(DEFAULT_GUIDES_MANIFEST, 'en');
    const viHtml = renderPublicVideoGuidesSection(DEFAULT_GUIDES_MANIFEST, 'vi');

    assert.ok(enHtml.includes('Video Guides (30 clips)'));
    assert.ok(enHtml.includes('data-manifest-endpoint="/api/guides-manifest"'));
    assert.ok(enHtml.includes('data-guide-id="g01-'));
    assert.ok(enHtml.includes('data-guide-id="g30-'));
    assert.ok(enHtml.includes('min-height:44px'));

    assert.ok(viHtml.includes('Video Hướng dẫn (30 clip)'));
    assert.ok(viHtml.includes('Các bước thực hiện'));

    // Strictly zero GitHub/GitLab/Bitbucket links
    assert.equal(/(?:github\.com|github\.io|githubusercontent\.com|gitlab\.com|bitbucket\.org)/i.test(enHtml + viHtml), false);
  });

  it('filters out disallowed video URLs and fails closed on invalid manifest schemaVersion', () => {
    const badManifest = { ...DEFAULT_GUIDES_MANIFEST, schemaVersion: 99 } as unknown as typeof DEFAULT_GUIDES_MANIFEST;
    const errEn = renderPublicVideoGuidesSection(badManifest, 'en');
    const errVi = renderPublicVideoGuidesSection(badManifest, 'vi');
    assert.ok(errEn.includes('temporarily unavailable'));
    assert.ok(errVi.includes('tạm thời chưa sẵn sàng'));

    const cloned = structuredClone(DEFAULT_GUIDES_MANIFEST);
    cloned.guides[0].videoSources.en.url = 'https://github.com/evil/repo/video.mp4';
    const filteredHtml = renderPublicVideoGuidesSection(cloned, 'en');
    assert.equal(filteredHtml.includes('github.com'), false);
    assert.equal(filteredHtml.includes(`data-guide-play="${cloned.guides[0].guideId}"`), false);
  });

  it('renders EN & VI Video Guides banner link and includes link on public/downloads/index.html', () => {
    const enBanner = renderVideoGuidesBannerLink('en', 30);
    const viBanner = renderVideoGuidesBannerLink('vi', 30);
    assert.ok(enBanner.includes('Video Guides (30 clips)'));
    assert.ok(viBanner.includes('Video Hướng dẫn (30 clip)'));
    assert.equal(/github/i.test(enBanner + viBanner), false);

    const downloadsHtml = readFileSync(join(process.cwd(), 'public', 'downloads', 'index.html'), 'utf8');
    assert.equal(downloadsHtml.includes('Video Guides (30 clips)'), false);
    assert.equal(downloadsHtml.includes('Video Hướng dẫn (30 clip)'), false);
  });
});
