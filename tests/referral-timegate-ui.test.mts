import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REFERRAL_TIMEGATE_UI_STATE,
  EXCLUSIVE_4_TIER_PRIZE_LADDER,
  formatGrantExpiryCountdown,
  formatTimeGateStateLabel,
  renderReferralTimeGatePanel,
} from '../netlify/lib/referral-timegate-ui.mts';

describe('4-Tier Exclusive Prize Ladder & Referral Time-Gate Progress UI (EN & VI)', () => {
  it('enforces DEFAULT OFF across the panel and all 4 prize tiers', () => {
    assert.equal(DEFAULT_REFERRAL_TIMEGATE_UI_STATE.enabled, false);
    assert.equal(renderReferralTimeGatePanel(undefined, 'en'), '');
    assert.equal(renderReferralTimeGatePanel(DEFAULT_REFERRAL_TIMEGATE_UI_STATE, 'en'), '');
    assert.equal(renderReferralTimeGatePanel(DEFAULT_REFERRAL_TIMEGATE_UI_STATE, 'vi'), '');

    assert.equal(EXCLUSIVE_4_TIER_PRIZE_LADDER.length, 4);
    for (const tier of EXCLUSIVE_4_TIER_PRIZE_LADDER) {
      assert.equal(tier.defaultOff, true);
    }
  });

  it('renders all 4 prize tiers (Branding, HNMO Map Studio Chảo lửa & Swap Object, Custom Boss/5 Modules, Verified Partner) in EN & VI', () => {
    const htmlEn = renderReferralTimeGatePanel(
      { enabled: true, qualifiedHostsCount: 3, hosts: [] },
      'en',
    );
    const htmlVi = renderReferralTimeGatePanel(
      { enabled: true, qualifiedHostsCount: 3, hosts: [] },
      'vi',
    );

    for (const html of [htmlEn, htmlVi]) {
      assert.ok(html.includes('HNMO Map Studio (Chảo lửa &amp; Swap Object)'));
      assert.ok(html.includes('Custom Boss/Invasion + 5 Custom Modules'));
      assert.ok(html.includes('data-tier="1" data-tier-id="tier_1_custom_branding" data-default-off="true" data-unlocked="true"'));
      assert.ok(html.includes('data-tier="2" data-tier-id="tier_2_map_studio" data-default-off="true" data-unlocked="true"'));
      assert.ok(html.includes('data-tier="3" data-tier-id="tier_3_custom_boss_modules" data-default-off="true" data-unlocked="false"'));
      assert.ok(html.includes('data-tier="4" data-tier-id="tier_4_verified_partner_featured" data-default-off="true" data-unlocked="false"'));
    }
    assert.ok(htmlEn.includes('Verified Partner Badge &amp; Featured Listing'));
    assert.ok(htmlVi.includes('Huy hiệu Đối tác Xác minh &amp; Hiển thị Nổi bật'));
  });

  it('renders live host time-gate states, Permanent vs 30/90d countdown, and Hub Owner Toggle/Revoke controls', () => {
    const nowMs = Date.parse('2026-12-30T00:00:00.000Z');
    const in15Days = new Date(nowMs + 15 * 86_400_000).toISOString();
    const in80Days = new Date(nowMs + 80 * 86_400_000).toISOString();

    assert.equal(formatGrantExpiryCountdown('permanent', null, 'en', nowMs), 'Permanent');
    assert.equal(formatGrantExpiryCountdown('permanent', null, 'vi', nowMs), 'Vĩnh viễn');
    assert.equal(formatGrantExpiryCountdown('30d', in15Days, 'en', nowMs), '15d left (30d grant)');
    assert.equal(formatGrantExpiryCountdown('90d', in80Days, 'vi', nowMs), 'Còn 80 ngày (gói 90d)');

    assert.equal(
      formatTimeGateStateLabel(
        {
          attributionId: 'ref_1',
          hostLabel: 'HostA',
          liveState: 'verifying',
          activeDays: 2,
          uptimeHours: 14,
          grantDuration: '30d',
        },
        'en',
      ),
      'Verifying: 2/3 active days, 14/24h uptime',
    );

    const ownerHtml = renderReferralTimeGatePanel(
      {
        enabled: true,
        qualifiedHostsCount: 1,
        isOwnerConsole: true,
        nowMs,
        hosts: [
          { attributionId: 'ref_inst', hostLabel: 'HostInst', liveState: 'installed', activeDays: 0, uptimeHours: 1, grantDuration: '30d', expiresAtUtc: in15Days },
          { attributionId: 'ref_ver', hostLabel: 'HostVer', liveState: 'verifying', activeDays: 2, uptimeHours: 18, grantDuration: '90d', expiresAtUtc: in80Days },
          { attributionId: 'ref_qual', hostLabel: 'HostQual', liveState: 'qualified', activeDays: 3, uptimeHours: 24, grantDuration: 'permanent' },
        ],
      },
      'en',
    );

    assert.ok(ownerHtml.includes('Installed'));
    assert.ok(ownerHtml.includes('Verifying: 2/3 active days, 18/24h uptime'));
    assert.ok(ownerHtml.includes('Qualified ✓'));
    assert.ok(ownerHtml.includes('15d left (30d grant)'));
    assert.ok(ownerHtml.includes('80d left (90d grant)'));
    assert.ok(ownerHtml.includes('Permanent'));
    assert.ok(ownerHtml.includes('data-owner-action="toggle-program"'));
    assert.ok(ownerHtml.includes('data-owner-action="revoke-host" data-attribution-id="ref_ver"'));

    // Non-owner view hides owner controls
    const nonOwnerHtml = renderReferralTimeGatePanel(
      {
        enabled: true,
        qualifiedHostsCount: 1,
        isOwnerConsole: false,
        nowMs,
        hosts: [{ attributionId: 'ref_ver', hostLabel: 'HostVer', liveState: 'verifying', activeDays: 2, uptimeHours: 18, grantDuration: '30d', expiresAtUtc: in15Days }],
      },
      'en',
    );
    assert.equal(nonOwnerHtml.includes('data-owner-action='), false);
  });
});
