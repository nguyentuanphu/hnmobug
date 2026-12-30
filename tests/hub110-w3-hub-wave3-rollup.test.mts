import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CROSS_HOST_ARENA_EVENTS,
  defaultCrossHostArenaPolicy,
  isCrossHostEventAllowed,
} from '../netlify/lib/cross-host-arena-policy.mts';
import {
  CUSTOM_BRANDING_FEATURE_ID,
  issueCustomBrandingEntitlement,
} from '../netlify/lib/custom-branding-pack-policy.mts';
import {
  hasAnyOwnerAlertChannel,
  resolveOwnerAlertsConfig,
} from '../netlify/lib/download-analytics-and-owner-alerts.mts';
import {
  DEFAULT_OFF_CATALOG_FEATURE_IDS,
  evaluateHostFeatures,
} from '../netlify/lib/features.mts';
import {
  defaultHostReferralProgramConfig,
  REFERRAL_PROGRAM_FEATURE_ID,
} from '../netlify/lib/host-referral-program.mts';

const HOST_ID = '0123456789abcdef';

test('HUB-W3-CROSS-MODULE-LOCK: all new Wave 2 & Wave 3 feature flags default false (fail-closed)', () => {
  // 1. crossHostArena + all 7 per-event toggles default OFF
  const arena = defaultCrossHostArenaPolicy();
  assert.equal(arena.enabled, false);
  assert.equal(arena.hubMasterGateState, 'off');
  for (const ev of CROSS_HOST_ARENA_EVENTS) {
    assert.equal(arena.eventToggles[ev], false);
    assert.equal(isCrossHostEventAllowed(arena, ev), false);
  }

  // 2. engagement:* + referral:host-program default OFF even when enforceFeatureGates=false
  const expectedDefaultOff = [
    'engagement:daily-quests-pass',
    'engagement:off-store',
    'engagement:weekly-rankings',
    REFERRAL_PROGRAM_FEATURE_ID,
  ];
  for (const fid of expectedDefaultOff) {
    assert.ok(DEFAULT_OFF_CATALOG_FEATURE_IDS.includes(fid));
  }
  const featureEval = evaluateHostFeatures(
    { enforceFeatureGates: false, globalDisable: [], hostOverrides: {} },
    HOST_ID,
    [],
  );
  for (const fid of expectedDefaultOff) {
    assert.equal(featureEval.enabledFeatures.includes(fid), false);
  }

  // 3. referral:host-program config defaults OFF
  const referralCfg = defaultHostReferralProgramConfig();
  assert.equal(referralCfg.enabled, false);
  assert.equal(referralCfg.defaultEnabled, false);

  // 4. ownerAlerts defaults OFF when env unset
  const alertsCfg = resolveOwnerAlertsConfig({});
  assert.equal(hasAnyOwnerAlertChannel(alertsCfg), false);

  // 5. custom-branding fails closed without referral Milestone 1 or owner override
  const brandingDenied = issueCustomBrandingEntitlement({
    pack: {
      machineId: HOST_ID,
      serverDisplayName: 'Test MU',
      assets: [
        {
          slot: 'logo',
          url: 'https://cdn.example.com/logo.png',
          sha256: 'a'.repeat(64),
          sizeBytes: 1024,
          width: 128,
          height: 128,
        },
      ],
    },
  });
  assert.equal(brandingDenied.ok, false);
  if (!brandingDenied.ok) {
    assert.equal(brandingDenied.error, 'branding_not_entitled');
  }
  assert.equal(CUSTOM_BRANDING_FEATURE_ID, 'custom-branding');
});
