import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HUB_CONSOLE_6_TABS, renderHubConsole6TabLayout } from '../netlify/lib/hub-console-6tab-layout.mts';
import { renderHostReferralCard } from '../netlify/lib/host-referral-ui.mts';
import {
  formatPartnerBadgeLabel,
  renderCrossHostArenaLeaderboardTable,
  renderPublicServerDirectoryShowcase,
  type CrossHostLeaderboardTableState,
  type PublicServerBrandingCardInput,
} from '../netlify/lib/hub-wave3-public-ui.mts';

describe('Wave 3 Public Branding Preview & Cross-Host Leaderboard UI (Tasks A & B)', () => {
  it('renders EN & VI Custom Server Branding Preview & Đại Sứ HNMO Partner Badge', () => {
    assert.equal(formatPartnerBadgeLabel('none', 'vi'), null);
    assert.equal(formatPartnerBadgeLabel('ambassador', 'vi'), 'Đại Sứ HNMO');
    assert.equal(formatPartnerBadgeLabel('founding_partner', 'en'), 'Đại Sứ HNMO · Founding Partner');

    const servers: PublicServerBrandingCardInput[] = [
      {
        slug: 'saigon-classic',
        serverName: 'Saigon Classic',
        hostTag: 'SG-01',
        realmKind: 'classic',
        onlinePlayers: 48,
        isVerified: true,
        partnerBadge: 'ambassador',
        brandTaglineEn: 'Pure 0.97d Classic Grind',
        brandTaglineVi: 'Chuẩn 0.97d Cày cuốc',
        brandAccentHex: '#D97706',
      },
    ];

    const enHtml = renderPublicServerDirectoryShowcase(servers, 'en');
    const viHtml = renderPublicServerDirectoryShowcase(servers, 'vi');

    assert.ok(enHtml.includes('Saigon Classic'));
    assert.ok(enHtml.includes('[SG-01]'));
    assert.ok(enHtml.includes('Đại Sứ HNMO (Partner)'));
    assert.ok(enHtml.includes('Verified'));
    assert.ok(enHtml.includes('#D97706'));
    assert.ok(viHtml.includes('Đại Sứ HNMO'));
    assert.ok(viHtml.includes('Đã xác minh'));
    assert.ok(viHtml.includes('48 đang chơi'));
    assert.equal(/github/i.test(enHtml + viHtml), false);
  });

  it('strictly hides Cross-Host Arena Leaderboard Table when enabled=false (DEFAULT OFF)', () => {
    const offState: CrossHostLeaderboardTableState = {
      enabled: false,
      hubMasterGateState: 'off',
      activeCategory: 'top_pk',
      rows: [
        { rank: 1, displayName: 'DarkLord01', hostTag: 'VN-HOST1', category: 'top_pk', score: 99 },
      ],
    };

    assert.equal(renderCrossHostArenaLeaderboardTable(offState, 'en'), '');
    assert.equal(renderCrossHostArenaLeaderboardTable(offState, 'vi'), '');
    assert.equal(renderCrossHostArenaLeaderboardTable(null, 'en'), '');
    assert.equal(
      renderCrossHostArenaLeaderboardTable({ ...offState, enabled: true, hubMasterGateState: 'off' }, 'en'),
      '',
    );
  });

  it('renders Top PK / Chaos Castle / World Boss Leaderboard Table with [HostTag] attribution in EN & VI', () => {
    const rows: CrossHostLeaderboardTableState['rows'] = [
      { rank: 1, displayName: 'BladeKnight', hostTag: 'VN-HOST1', category: 'top_pk', score: 142, detailEn: '12 streak', detailVi: 'Chuỗi 12' },
      { rank: 1, displayName: 'SoulMaster', hostTag: 'AU-HOST2', category: 'chaos_castle', score: 3500 },
      { rank: 1, displayName: 'MuseElf', hostTag: 'SG-HOST3', category: 'world_boss', score: 8800 },
    ];

    const pkEn = renderCrossHostArenaLeaderboardTable({ enabled: true, hubMasterGateState: 'on', activeCategory: 'top_pk', rows }, 'en');
    const ccVi = renderCrossHostArenaLeaderboardTable({ enabled: true, hubMasterGateState: 'on', activeCategory: 'chaos_castle', rows }, 'vi');
    const bossVi = renderCrossHostArenaLeaderboardTable({ enabled: true, hubMasterGateState: 'on', activeCategory: 'world_boss', rows }, 'vi');

    assert.ok(pkEn.includes('BladeKnight [VN-HOST1]'));
    assert.ok(pkEn.includes('data-leaderboard-category="top_pk" aria-selected="true"'));
    assert.ok(pkEn.includes('overflow-x:auto'));
    assert.ok(ccVi.includes('SoulMaster [AU-HOST2]'));
    assert.ok(ccVi.includes('Điểm CC'));
    assert.ok(bossVi.includes('MuseElf [SG-HOST3]'));
    assert.ok(bossVi.includes('Điểm Boss'));
  });

  it('Task C A11y & 390x844 mobile audit: 6-tab Console & Wave 3 UI enforce ARIA, roving tabindex, and >=44px tap targets', () => {
    const consoleHtml = renderHubConsole6TabLayout({
      locale: 'en',
      activeTab: 'overview_hosts',
      analyticsCard: null,
      alertsConfig: null,
      referralState: {
        featureId: 'referral:host-program',
        enabled: true,
        policyValid: true,
        referralCode: 'HNMO2026',
        qualifiedHostsCount: 1,
      },
    });

    assert.ok(consoleHtml.includes('<nav role="tablist" aria-label="Hub Owner Console sections"'));
    assert.ok(consoleHtml.includes('overflow-x:auto'));
    for (const tab of HUB_CONSOLE_6_TABS) {
      assert.ok(consoleHtml.includes(`id="tab-${tab.id}"`), `missing tab id ${tab.id}`);
      assert.ok(consoleHtml.includes(`aria-controls="panel-${tab.id}"`), `missing aria-controls ${tab.id}`);
      assert.ok(consoleHtml.includes(`id="panel-${tab.id}"`), `missing panel id ${tab.id}`);
      assert.ok(consoleHtml.includes(`aria-labelledby="tab-${tab.id}"`), `missing aria-labelledby ${tab.id}`);
    }
    assert.ok(consoleHtml.includes('id="tab-overview_hosts" data-tab-id="overview_hosts" aria-controls="panel-overview_hosts" aria-selected="true" tabindex="0"'));
    assert.ok(consoleHtml.includes('id="tab-feature_switches" data-tab-id="feature_switches" aria-controls="panel-feature_switches" aria-selected="false" tabindex="-1"'));
    assert.ok(consoleHtml.includes('min-height:44px'));

    const refHtml = renderHostReferralCard(
      { featureId: 'referral:host-program', enabled: true, policyValid: true, referralCode: 'HNMO2026', qualifiedHostsCount: 1 },
      'vi',
    );
    assert.ok(refHtml.includes('min-height:44px;min-width:44px'));
  });
});
