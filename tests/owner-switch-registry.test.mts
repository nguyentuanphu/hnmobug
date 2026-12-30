import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_OFF_CATALOG_FEATURE_IDS,
  evaluateHostFeatures,
} from '../netlify/lib/features.mts';
import {
  defaultOwnerSwitchRegistryState,
  isOwnerSwitchEnabledForHost,
  OWNER_SWITCH_REGISTRY,
  updateOwnerSwitchRegistryCas,
} from '../netlify/lib/owner-switch-registry.mts';

const HOST_ID = '0123456789abcdef';

test('HBX-AF-01 / OSR-T01..T05: every 1.1.0 switch defaults false (fail-closed) and CAS/revoke work deterministically', () => {
  const state = defaultOwnerSwitchRegistryState();
  assert.equal(state.enforceFeatureGates, false);

  for (const def of OWNER_SWITCH_REGISTRY) {
    assert.equal(def.defaultValue, false);
    assert.equal(isOwnerSwitchEnabledForHost(state, def.key, HOST_ID), false);
  }

  // All 7 hub-brain:* switches default false in features.mts too
  const hubBrainKeys = OWNER_SWITCH_REGISTRY.filter((d) => d.key.startsWith('hub-brain:')).map((d) => d.key);
  assert.equal(hubBrainKeys.length, 7);
  const featEval = evaluateHostFeatures(
    { enforceFeatureGates: false, globalDisable: [], hostOverrides: {} },
    HOST_ID,
    [],
  );
  for (const k of hubBrainKeys) {
    assert.ok(DEFAULT_OFF_CATALOG_FEATURE_IDS.includes(k));
    assert.equal(featEval.enabledFeatures.includes(k), false);
  }

  // Missing/null state fails closed
  assert.equal(isOwnerSwitchEnabledForHost(null, 'hub-brain:preset-library', HOST_ID), false);

  // Stale CAS revision returns 409 conflict
  const stale = updateOwnerSwitchRegistryCas({
    current: state,
    expectedRevision: 99,
    updates: { 'hub-brain:preset-library': true },
  });
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.status, 409);

  // Parked enforceFeatureGates cannot be flipped true
  const parked = updateOwnerSwitchRegistryCas({
    current: state,
    expectedRevision: 0,
    updates: { enforceFeatureGates: true },
  });
  assert.equal(parked.ok, false);

  // Valid CAS enable + instant host revoke
  const enabled = updateOwnerSwitchRegistryCas({
    current: state,
    expectedRevision: 0,
    updates: { 'hub-brain:preset-library': true },
  });
  assert.equal(enabled.ok, true);
  if (!enabled.ok) return;
  assert.equal(isOwnerSwitchEnabledForHost(enabled.state, 'hub-brain:preset-library', HOST_ID), true);

  const revoked = updateOwnerSwitchRegistryCas({
    current: enabled.state,
    expectedRevision: 1,
    revokeHostId: HOST_ID,
  });
  assert.equal(revoked.ok, true);
  if (revoked.ok) {
    assert.equal(isOwnerSwitchEnabledForHost(revoked.state, 'hub-brain:preset-library', HOST_ID), false);
  }
});
