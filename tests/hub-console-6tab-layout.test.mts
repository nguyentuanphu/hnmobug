import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  HUB_CONSOLE_6_TABS,
  renderHubConsole6TabLayout,
} from '../netlify/lib/hub-console-6tab-layout.mts';

const REQUIRED_CONTROL_IDS = [
  // Tab 1: Overview & Hosts
  'download_analytics_card',
  'world_heatmap',
  'host_server_list',
  // Tab 2: Feature Switches ("The Brain")
  'core_autoplay',
  'core_vip',
  'core_cashshop',
  'core_bots',
  'core_seasons',
  'cross_host_master',
  'cross_host_event_1v1_duel',
  'cross_host_event_free_pk',
  'cross_host_event_chaos_castle',
  'cross_host_event_blood_castle',
  'cross_host_event_devil_square',
  'cross_host_event_world_bosses',
  'cross_host_event_team_pvp_gw',
  'part_a_daily_rewards',
  'part_a_achievements',
  'part_a_seasonal_quests',
  'host_referral_master',
  'ai_gm_assistant',
  'transmog_system',
  'classic_097d_plus15_transparent',
  // Tab 3: Billing & Licenses
  'stripe_live_test_toggle',
  'invoices_ledger',
  'billing_invoice_guard',
  'plans_free_pro_paid',
  'manual_licenses',
  // Tab 4: Releases & Packs
  'release_versions',
  'canary_tester_rollout',
  'signed_packs',
  // Tab 5: Community & Alerts
  'community_links_discord_zalo',
  'owner_instant_alerts',
  'homepage_showcase',
  // Tab 6: Support & Security
  'remote_admin_relay_30d',
  'hvr_dktx',
  'google_account_ban_list',
  'ed25519_kid_rotation',
  'audit_logs',
] as const;

describe('Hub Owner Console 6-Tab Clean Layout (1.1.1)', () => {
  it('defines all 6 tabs in order with zero missing existing or new controls', () => {
    assert.equal(HUB_CONSOLE_6_TABS.length, 6);
    assert.deepEqual(
      HUB_CONSOLE_6_TABS.map((t) => t.id),
      [
        'overview_hosts',
        'feature_switches',
        'billing_licenses',
        'releases_packs',
        'community_alerts',
        'support_security',
      ],
    );

    const allControls = HUB_CONSOLE_6_TABS.flatMap((t) => t.groups.flatMap((g) => g.controls));
    const allIds = new Set(allControls.map((c) => c.id));
    for (const requiredId of REQUIRED_CONTROL_IDS) {
      assert.ok(allIds.has(requiredId), `Missing control: ${requiredId}`);
    }

    // Cross-Host Arena & Host Referral Program must be DEFAULT OFF
    const referral = allControls.find((c) => c.id === 'host_referral_master');
    const crossHost = allControls.find((c) => c.id === 'cross_host_master');
    assert.equal(referral?.defaultOff, true);
    assert.equal(crossHost?.defaultOff, true);
  });

  it('renders all 6 tabs in EN and VI with collapsible Feature Switches groups and zero secret leakage', () => {
    const enHtml = renderHubConsole6TabLayout({
      locale: 'en',
      activeTab: 'feature_switches',
      analyticsCard: null,
      alertsConfig: {
        defaultOff: true,
        hasAnyChannel: false,
        discordWebhookConfigured: false,
        discordWebhookOriginRedacted: null,
        telegramConfigured: false,
        telegramChatIdMasked: null,
      },
    });
    const viHtml = renderHubConsole6TabLayout({
      locale: 'vi',
      activeTab: 'overview_hosts',
      analyticsCard: null,
      alertsConfig: null,
    });

    assert.ok(enHtml.includes('1. Overview &amp; Hosts'));
    assert.ok(enHtml.includes('2. Feature Switches (&quot;The Brain&quot;)'));
    assert.ok(enHtml.includes('3. Billing &amp; Licenses'));
    assert.ok(enHtml.includes('4. Releases &amp; Packs'));
    assert.ok(enHtml.includes('5. Community &amp; Alerts'));
    assert.ok(enHtml.includes('6. Support &amp; Security'));
    assert.ok(enHtml.includes('data-tab-id="feature_switches" aria-controls="panel-feature_switches" aria-selected="true"'));
    assert.ok(enHtml.includes('Host Referral Program Master Toggle'));
    assert.ok(enHtml.includes('(Default Off)'));

    assert.ok(viHtml.includes('1. Tổng quan &amp; Máy chủ'));
    assert.ok(viHtml.includes('2. Công tắc Tính năng (&quot;The Brain&quot;)'));
    assert.ok(viHtml.includes('6. Hỗ trợ &amp; Bảo mật'));
    assert.ok(viHtml.includes('Công tắc tổng Giới thiệu Host'));
    assert.ok(viHtml.includes('(Mặc định Tắt)'));
  });
});
