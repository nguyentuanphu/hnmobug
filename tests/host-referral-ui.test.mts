import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHostReferralLink,
  HOST_REFERRAL_MILESTONE_LADDER,
  renderHostReferralCard,
  type HostReferralUiState,
} from '../netlify/lib/host-referral-ui.mts';

function makeState(overrides: Partial<HostReferralUiState> = {}): HostReferralUiState {
  return {
    featureId: 'referral:host-program',
    enabled: true,
    policyValid: true,
    referralCode: 'HNMO2026',
    qualifiedHostsCount: 3,
    attributions: [
      {
        attributionId: 'ref_host001abc123',
        hostLabel: 'SaigonClassic',
        status: 'observing',
        distinctDaysCount: 2,
        minDistinctOnlineDays: 3,
      },
    ],
    ...overrides,
  };
}

describe('Host Referral Progress & Exclusive-Unlock Milestone Ladder UI (Wave 3)', () => {
  it('strictly hides card when referral:host-program is false (DEFAULT OFF) or policy is invalid', () => {
    assert.equal(renderHostReferralCard(makeState({ enabled: false }), 'en'), '');
    assert.equal(renderHostReferralCard(makeState({ enabled: false }), 'vi'), '');
    assert.equal(renderHostReferralCard(makeState({ policyValid: false }), 'en'), '');
    assert.equal(renderHostReferralCard(null, 'en'), '');
  });

  it('renders only the approved 5-host Advanced Auto Play step, copyable hnmo.au/?ref= link, and day X/3 progress in EN & VI', () => {
    assert.deepEqual(
      HOST_REFERRAL_MILESTONE_LADDER.map((t) => t.requiredQualifiedHosts),
      [5],
    );
    assert.equal(buildHostReferralLink('HNMO2026'), 'https://hnmo.au/?ref=HNMO2026');
    assert.equal(buildHostReferralLink('bad-code!'), null);

    const enHtml = renderHostReferralCard(makeState(), 'en');
    const viHtml = renderHostReferralCard(makeState(), 'vi');

    assert.ok(enHtml.includes('https://hnmo.au/?ref=HNMO2026'));
    assert.ok(enHtml.includes('data-copy-ref="https://hnmo.au/?ref=HNMO2026"'));
    assert.ok(enHtml.includes('day 2/3'));
    assert.ok(enHtml.includes('data-tier-id="tier_5_ai_transmog_scale" data-unlocked="false"'));
    assert.equal(enHtml.includes('tier_1_brand_and_hd'), false);
    assert.equal(enHtml.includes('tier_3_engagement_early_access'), false);
    assert.equal(enHtml.includes('tier_10_founding_partner'), false);

    assert.ok(viHtml.includes('ngày 2/3'));
    assert.ok(viHtml.includes('Sao chép liên kết'));
    assert.ok(viHtml.includes('Host đủ điều kiện: 3'));
    assert.equal(/github/i.test(enHtml + viHtml), false);
  });
});
