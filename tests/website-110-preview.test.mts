import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isAllowedCommunityLinkUrl,
  renderCommunityLinksBanner,
  renderCrossHostArenaLeaderboardCard,
  renderFeatureHighlightsSection,
  renderWebsite110PreviewSection,
  type CrossHostArenaPreviewState,
  type HubCommunityLinksConfig,
} from '../netlify/lib/website-110-preview.mts';

function makeCommunityConfig(overrides: Partial<HubCommunityLinksConfig> = {}): HubCommunityLinksConfig {
  return {
    schemaVersion: 1,
    masterEnabled: true,
    revision: 2,
    updatedAtUtc: '2026-12-30T00:00:00Z',
    offlineFallbackMaxAgeDays: 14,
    supportedLocales: ['en', 'vi'],
    links: [
      {
        id: 'zalo-vn',
        kind: 'zalo',
        enabled: true,
        url: 'https://zalo.me/g/hnmo-community',
        label: { en: 'Join Zalo Group', vi: 'Tham gia nhóm Zalo' },
        surfaces: ['web-portal', 'launcher'],
        order: 2,
        updatedAtUtc: '2026-12-30T00:00:00Z',
        revision: 2,
      },
      {
        id: 'discord-main',
        kind: 'discord',
        enabled: true,
        url: 'https://discord.gg/hnmo-official',
        label: { en: 'Join Discord', vi: 'Tham gia Discord' },
        surfaces: ['web-portal', 'admin-panel'],
        order: 1,
        updatedAtUtc: '2026-12-30T00:00:00Z',
        revision: 2,
      },
      {
        id: 'launcher-only',
        kind: 'support',
        enabled: true,
        url: 'https://hnmo.au/support',
        label: { en: 'Support', vi: 'Hỗ trợ' },
        surfaces: ['launcher'],
        order: 3,
        updatedAtUtc: '2026-12-30T00:00:00Z',
        revision: 2,
      },
    ],
    ...overrides,
  };
}

describe('Website 1.1.0 Preview (Feature Highlights, Community Links, Cross-Host Arena Card)', () => {
  it('renders EN and VI Feature Highlights with zero GitHub references', () => {
    const enHtml = renderFeatureHighlightsSection('en');
    const viHtml = renderFeatureHighlightsSection('vi');
    assert.ok(enHtml.includes('HNMO 1.1.0 Feature Highlights'));
    assert.ok(enHtml.includes('Signed Preset &amp; HD Visual Packs'));
    assert.ok(viHtml.includes('Tính năng nổi bật HNMO 1.1.0'));
    assert.ok(viHtml.includes('Đấu trường Giao Lưu Liên Host'));
    assert.equal(/github/i.test(enHtml + viHtml), false);
  });

  it('renders Discord/Zalo Community Links sorted by order, rejects GitHub URLs, and honors masterEnabled', () => {
    const cfg = makeCommunityConfig();
    const enBanner = renderCommunityLinksBanner(cfg, 'en', 'web-portal');
    const viBanner = renderCommunityLinksBanner(cfg, 'vi', 'web-portal');

    assert.ok(enBanner.includes('Join Discord'));
    assert.ok(enBanner.includes('Join Zalo Group'));
    assert.ok(!enBanner.includes('Support')); // launcher-only excluded on web-portal
    assert.ok(enBanner.indexOf('discord-main') < 0 || enBanner.indexOf('Join Discord') < enBanner.indexOf('Join Zalo Group'));
    assert.ok(viBanner.includes('Tham gia Discord'));
    assert.ok(viBanner.includes('Tham gia nhóm Zalo'));

    // masterEnabled=false hides everything
    assert.equal(renderCommunityLinksBanner(makeCommunityConfig({ masterEnabled: false }), 'en'), '');

    // Rejects GitHub hosts and non-HTTPS URLs
    assert.equal(isAllowedCommunityLinkUrl('official-site', 'https://github.com/org/repo'), false);
    assert.equal(isAllowedCommunityLinkUrl('discord', 'http://discord.gg/abc'), false);
    assert.equal(isAllowedCommunityLinkUrl('zalo', 'https://zalo.me/g/hnmo'), true);
  });

  it('strictly hides Cross-Host Arena Leaderboard Card when enabled=false (DEFAULT OFF)', () => {
    const defaultOff: CrossHostArenaPreviewState = {
      enabled: false,
      hubMasterGateState: 'off',
      entries: [
        {
          rank: 1,
          renderedLabel: 'BladeKnight01 [VN-HOST1]',
          realmKind: 's6',
          bracketPool: 'modern_open',
          wins: 12,
          points: 2400,
        },
      ],
    };

    assert.equal(renderCrossHostArenaLeaderboardCard(defaultOff, 'en'), '');
    assert.equal(renderCrossHostArenaLeaderboardCard(defaultOff, 'vi'), '');
    assert.equal(renderCrossHostArenaLeaderboardCard(undefined, 'en'), '');
    assert.equal(renderCrossHostArenaLeaderboardCard({ ...defaultOff, enabled: true, hubMasterGateState: 'off' }, 'en'), '');
  });

  it('renders Cross-Host Arena Leaderboard Card in EN & VI when explicitly enabled and escapes HTML', () => {
    const enabledState: CrossHostArenaPreviewState = {
      enabled: true,
      hubMasterGateState: 'on',
      seasonLabel: 'Pilot <S1>',
      entries: [
        {
          rank: 1,
          renderedLabel: 'BladeKnight01 [VN-HOST1]',
          realmKind: 's6',
          bracketPool: 'modern_open',
          wins: 12,
          points: 2400,
        },
      ],
    };

    const enPreview = renderWebsite110PreviewSection({
      locale: 'en',
      communityLinks: makeCommunityConfig(),
      crossHostArena: enabledState,
    });
    const viPreview = renderWebsite110PreviewSection({
      locale: 'vi',
      communityLinks: makeCommunityConfig(),
      crossHostArena: enabledState,
    });

    assert.ok(enPreview.crossHostArenaCardHtml.includes('Cross-Host Arena Leaderboard'));
    assert.ok(enPreview.crossHostArenaCardHtml.includes('BladeKnight01 [VN-HOST1]'));
    assert.ok(enPreview.crossHostArenaCardHtml.includes('Pilot &lt;S1&gt;'));
    assert.ok(enPreview.crossHostDisclaimerHtml.includes('Cross-Host Arena Fair-Play &amp; Liability Disclaimer'));
    assert.ok(enPreview.crossHostDisclaimerHtml.includes('no items or Zen can be brought back to the origin server'));
    assert.ok(viPreview.crossHostArenaCardHtml.includes('Bảng xếp hạng Giao Lưu Liên Host'));
    assert.ok(viPreview.crossHostArenaCardHtml.includes('12 thắng · 2400 điểm'));
    assert.ok(viPreview.crossHostDisclaimerHtml.includes('Tuyên bố miễn trừ trách nhiệm &amp; Công bằng Giao Lưu Liên Host'));
    assert.ok(viPreview.crossHostDisclaimerHtml.includes('không thể mang vật phẩm hay Zen quay về máy chủ gốc'));

    // Disclaimer is strictly hidden when crossHostArena is disabled or off
    const offPreview = renderWebsite110PreviewSection({
      locale: 'en',
      communityLinks: makeCommunityConfig(),
      crossHostArena: { enabled: false, hubMasterGateState: 'off', entries: [] },
    });
    assert.equal(offPreview.crossHostDisclaimerHtml, '');
  });
});
