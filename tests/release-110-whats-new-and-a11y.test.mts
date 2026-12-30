import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RELEASE_110_WHATS_NEW_CONFIG,
  RELEASE_110_WHATS_NEW_FEATURES,
  renderRelease110WhatsNewSection,
} from '../netlify/lib/release-110-whats-new-ui.mts';
import {
  HUB_CONSOLE_6_TABS,
  renderHubConsole6TabLayout,
} from '../netlify/lib/hub-console-6tab-layout.mts';
import { DEFAULT_GUIDES_MANIFEST } from '../netlify/lib/guides-manifest.mts';
import { renderPublicVideoGuidesSection } from '../netlify/lib/video-guides-public-ui.mts';

describe('1.1.0 What’s New Showcase + Full Mobile/ARIA/EN-VI Audit (Tasks 1 & 2)', () => {
  it('Task 1: keeps 1.1.0 What’s New feature-flagged OFF by default', () => {
    assert.equal(DEFAULT_RELEASE_110_WHATS_NEW_CONFIG.enabled, false);
    assert.equal(renderRelease110WhatsNewSection(undefined, 'en'), '');
    assert.equal(renderRelease110WhatsNewSection(DEFAULT_RELEASE_110_WHATS_NEW_CONFIG, 'en'), '');
    assert.equal(renderRelease110WhatsNewSection(DEFAULT_RELEASE_110_WHATS_NEW_CONFIG, 'vi'), '');
    assert.equal(renderRelease110WhatsNewSection(null, 'en'), '');
  });

  it('Task 1: renders all 7 1.1.0 highlights in EN & VI when enabled=true with zero GitHub links', () => {
    assert.equal(RELEASE_110_WHATS_NEW_FEATURES.length, 7);
    const enHtml = renderRelease110WhatsNewSection({ enabled: true, releaseVersion: '1.1.0' }, 'en');
    const viHtml = renderRelease110WhatsNewSection({ enabled: true, releaseVersion: '1.1.0' }, 'vi');

    for (const feat of RELEASE_110_WHATS_NEW_FEATURES) {
      assert.ok(enHtml.includes(`data-whats-new-id="${feat.id}"`), `EN missing ${feat.id}`);
      assert.ok(viHtml.includes(`data-whats-new-id="${feat.id}"`), `VI missing ${feat.id}`);
      assert.ok(feat.titleEn.trim().length > 0 && feat.titleVi.trim().length > 0);
      assert.ok(feat.summaryEn.trim().length > 0 && feat.summaryVi.trim().length > 0);
    }

    assert.ok(enHtml.includes('Hot-Reload'));
    assert.ok(enHtml.includes('30 Embedded Video Guides'));
    assert.ok(enHtml.includes('15s Pre-Seeded Setup'));
    assert.ok(enHtml.includes('+7..+15 Glow'));
    assert.ok(enHtml.includes('Smart Bots &amp; Offline AI Chat'));
    assert.ok(enHtml.includes('1-Click Server &amp; Shop Presets'));
    assert.ok(enHtml.includes('macOS &amp; Mobile Ready'));
    assert.ok(viHtml.includes('Có gì mới ở HNMO 1.1.0'));
    assert.equal(/(?:github\.com|github\.io|gitlab\.com|bitbucket\.org)/i.test(enHtml + viHtml), false);
  });

  it('Task 2: audits EN/VI missing-key parity across 6-Tab Hub Console & 30 Video Guides', () => {
    assert.equal(HUB_CONSOLE_6_TABS.length, 6);
    for (const tab of HUB_CONSOLE_6_TABS) {
      assert.ok(tab.titleEn.trim().length > 0, `Empty titleEn on tab ${tab.id}`);
      assert.ok(tab.titleVi.trim().length > 0, `Empty titleVi on tab ${tab.id}`);
      for (const grp of tab.groups) {
        assert.ok(grp.titleEn.trim().length > 0, `Empty group titleEn ${grp.groupId}`);
        assert.ok(grp.titleVi.trim().length > 0, `Empty group titleVi ${grp.groupId}`);
        for (const ctrl of grp.controls) {
          assert.ok(ctrl.labelEn.trim().length > 0, `Empty labelEn ${ctrl.id}`);
          assert.ok(ctrl.labelVi.trim().length > 0, `Empty labelVi ${ctrl.id}`);
        }
      }
    }

    assert.equal(DEFAULT_GUIDES_MANIFEST.guides.length, 30);
    for (const cat of DEFAULT_GUIDES_MANIFEST.categories) {
      assert.ok(cat.title.en.trim().length > 0 && cat.title.vi.trim().length > 0);
    }
    for (const g of DEFAULT_GUIDES_MANIFEST.guides) {
      assert.ok(g.title.en.trim().length > 0 && g.title.vi.trim().length > 0, `Missing title on ${g.guideId}`);
      assert.ok(g.summary.en.trim().length > 0 && g.summary.vi.trim().length > 0, `Missing summary on ${g.guideId}`);
      assert.ok(g.fallbackSteps.en.length > 0 && g.fallbackSteps.vi.length > 0, `Missing steps on ${g.guideId}`);
    }
  });

  it('Task 2: audits keyboard/ARIA roles & 390x844 mobile tap targets on 6-Tab Console & Video Guides UI', () => {
    const consoleEn = renderHubConsole6TabLayout({ locale: 'en', activeTab: 'overview_hosts' });
    const consoleVi = renderHubConsole6TabLayout({ locale: 'vi', activeTab: 'overview_hosts' });

    for (const html of [consoleEn, consoleVi]) {
      assert.ok(html.includes('role="tablist"'));
      assert.ok(html.includes('aria-label='));
      assert.ok(html.includes('overflow-x:auto'));
      assert.ok(html.includes('min-height:44px'));
      assert.ok(html.includes('tabindex="0"'));
      assert.ok(html.includes('tabindex="-1"'));
    }

    const guidesVi = renderPublicVideoGuidesSection(DEFAULT_GUIDES_MANIFEST, 'vi');
    assert.ok(guidesVi.includes('aria-label="Video Hướng dẫn (30 clip)"'));
    assert.ok(guidesVi.includes('min-height:44px;min-width:44px'));
  });
});
