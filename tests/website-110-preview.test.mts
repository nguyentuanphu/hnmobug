import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { accountPortalPage, clientAuthPage } from '../netlify/lib/account-pages.mts';
import {
  MANIFEST_SIGN_DOMAIN,
  sha256Hex,
  signPackManifest,
  verifyPackManifest,
} from '../netlify/lib/manifest-signing.mts';
import {
  isAllowedCommunityLinkUrl,
  renderCommunityLinksBanner,
  renderCrossHostArenaLeaderboardCard,
  renderFeatureHighlightsSection,
  renderReleaseHighlightsAndUpgradeGuideSection,
  renderSecurityAndFairplaySummaryCard,
  renderServerPresetShowcaseSection,
  renderWebsite110PreviewSection,
  SERVER_PRESET_SHOWCASE,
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

  it('renders EN & VI 1-Click Server Presets Showcase (Easy, Medium, Hard + Original +0 Shops) with zero GitHub refs', () => {
    assert.equal(SERVER_PRESET_SHOWCASE.length, 3);
    const enPresets = renderServerPresetShowcaseSection('en');
    const viPresets = renderServerPresetShowcaseSection('vi');

    assert.ok(enPresets.includes('Easy / Fun'));
    assert.ok(enPresets.includes('Medium / Balanced'));
    assert.ok(enPresets.includes('Hard / Classic Grind'));
    assert.ok(enPresets.includes('Original +0 Shops'));
    assert.ok(viPresets.includes('Bộ Preset Máy Chủ 1-Click (Bao gồm Shop Original +0)'));
    assert.ok(viPresets.includes('Shop Original +0 (Chưa cộng)'));
    assert.equal(/github/i.test(enPresets + viPresets), false);
  });

  it('verifies Ed25519 signed Preset Pack payloads under HNMO-BRAIN-MANIFEST-V2 and rejects tampered/expired packs', () => {
    assert.equal(MANIFEST_SIGN_DOMAIN, 'HNMO-BRAIN-MANIFEST-V2\n');
    const kp1 = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const kp2 = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    const presetPackPayload = JSON.stringify({
      presetId: 'hard-classic-original-shops',
      expRate: '10x',
      shopsPlusLevel: 0,
      autoPlayTier: 'Classic',
    });
    const nowMs = Date.parse('2026-12-30T01:00:00.000Z');
    const envelope = signPackManifest(
      {
        version: 2,
        kind: 'preset-pack',
        packId: 'hard-classic-original-shops',
        contentSha256: sha256Hex(presetPackPayload),
        issuedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + 3600_000).toISOString(),
        kid: 'brain-preset-k2',
        metadata: { shopsPlusZero: true, difficulty: 'hard' },
      },
      kp2.privateKey,
    );

    const keyring = { 'brain-preset-k1': kp1.publicKey, 'brain-preset-k2': kp2.publicKey };
    const okRes = verifyPackManifest(envelope, keyring, { nowMs: nowMs + 60_000 });
    assert.equal(okRes.ok, true);

    // Tampered preset payload fails contentSha256 check
    const tamperedPayload = presetPackPayload.replace('"10x"', '"999x"');
    assert.notEqual(sha256Hex(tamperedPayload), envelope.manifest.contentSha256);

    // Tampered manifest fails signature verification
    const tamperedManifest = { ...envelope, manifest: { ...envelope.manifest, packId: 'tampered-pack' } };
    assert.deepEqual(verifyPackManifest(tamperedManifest, keyring, { nowMs: nowMs + 60_000 }), {
      ok: false,
      reason: 'bad_signature',
    });

    // Expired manifest fails closed
    assert.deepEqual(verifyPackManifest(envelope, keyring, { nowMs: nowMs + 3600_001 }), {
      ok: false,
      reason: 'expired',
    });
  });

  it('renders EN & VI 1.1.0 Release Highlights & Host 1-Click Upgrade Guide with zero external GitHub URLs', () => {
    const enGuide = renderReleaseHighlightsAndUpgradeGuideSection('en');
    const viGuide = renderReleaseHighlightsAndUpgradeGuideSection('vi');

    assert.ok(enGuide.includes('HNMO 1.1.0 Release Highlights &amp; Host 1-Click Upgrade Guide'));
    assert.ok(enGuide.includes('Brain v2 Signed Packs'));
    assert.ok(enGuide.includes('HD Visuals +7..+15'));
    assert.ok(enGuide.includes('Offline Smart AI'));
    assert.ok(enGuide.includes('AutoPlay Policy'));
    assert.ok(enGuide.includes('zero GitHub, Netlify, or Tailscale required'));

    assert.ok(viGuide.includes('Điểm nhấn HNMO 1.1.0 &amp; Hướng dẫn Nâng cấp 1-Click cho Host'));
    assert.ok(viGuide.includes('Đồ họa HD +7..+15'));
    assert.ok(viGuide.includes('AI Offline'));
    assert.ok(viGuide.includes('Chính sách AutoPlay'));
    assert.ok(viGuide.includes('không cần GitHub, Netlify hay Tailscale'));

    assert.equal(/https?:\/\/github\./i.test(enGuide + viGuide), false);
  });

  it('renders EN & VI Security & Fair-Play summary and hides Cross-Host details when enabled=false', () => {
    const offEn = renderSecurityAndFairplaySummaryCard('en', { enabled: false, hubMasterGateState: 'off', entries: [] });
    const offVi = renderSecurityAndFairplaySummaryCard('vi', { enabled: false, hubMasterGateState: 'off', entries: [] });
    assert.ok(offEn.includes('Verified Google Sign-In (PKCE + Turnstile) required'));
    assert.ok(offEn.includes('data-cross-host-visible="false"'));
    assert.equal(offEn.includes('Cross-Host Arena'), false);
    assert.ok(offVi.includes('Bắt buộc đăng nhập Google đã xác minh'));
    assert.equal(offVi.includes('Đấu trường Giao Lưu Liên Host'), false);

    const onEn = renderSecurityAndFairplaySummaryCard('en', { enabled: true, hubMasterGateState: 'on', entries: [] });
    const onVi = renderSecurityAndFairplaySummaryCard('vi', { enabled: true, hubMasterGateState: 'on', entries: [] });
    assert.ok(onEn.includes('data-cross-host-visible="true"'));
    assert.ok(onEn.includes('Equalized fair-play'));
    assert.ok(onEn.includes('zero write-back'));
    assert.ok(onVi.includes('Cân bằng (Equalized)'));
    assert.ok(onVi.includes('không bao giờ ghi ngược'));
  });

  it('renders collapsible EN + VI Google cookie troubleshooting tip below Continue with Google on Hub Sign-In pages', () => {
    const portalHtml = accountPortalPage({ turnstileSiteKey: '', googleEnabled: true });
    const clientHtml = clientAuthPage({
      turnstileSiteKey: '',
      googleEnabled: true,
      pollId: 'poll-123',
      clientState: 'state-123',
      challenge: 'challenge-123',
    });

    for (const html of [portalHtml, clientHtml]) {
      const btnIdx = html.indexOf('id="google-btn"');
      const helpIdx = html.indexOf('id="google-cookie-help"');
      assert.ok(btnIdx >= 0 && helpIdx > btnIdx);
      assert.ok(html.includes('Cookies are disabled'));
      assert.ok(html.includes('Cookie bị vô hiệu hóa'));
      assert.ok(html.includes('accounts.google.com'));
      assert.ok(html.includes('hnmo.au'));
    }
  });
});
