import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALL_REGISTERED_FEATURE_IDS,
  buildSignedFeaturePolicy,
  DEFAULT_FEATURE_POLICY,
  DEFAULT_OFF_FEATURE_CATALOG,
  evaluateHostFeatures,
  verifySignedFeaturePolicy,
} from '../netlify/lib/features.mts';
import { ensureLicenceKey, useStoreForTests } from '../netlify/lib/hub.mts';
import { defaultOwnerSwitchRegistryState, OWNER_SWITCH_REGISTRY } from '../netlify/lib/owner-switch-registry.mts';
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const MACHINE_ID = '0123456789abcdef';

test('SIT-AF-01: public_item_trail is registered as DEFAULT OFF in features.mts and owner-switch-registry.mts', () => {
  const meta = DEFAULT_OFF_FEATURE_CATALOG.find((f) => f.id === 'public_item_trail');
  assert.ok(meta);
  assert.equal(meta.defaultOff, true);
  assert.ok(ALL_REGISTERED_FEATURE_IDS.includes('public_item_trail'));

  const reg = OWNER_SWITCH_REGISTRY.find((d) => d.key === 'public_item_trail');
  assert.ok(reg);
  assert.equal(reg.tab, 2);
  assert.equal(reg.defaultValue, false);
  assert.equal(reg.signingDomain, 'HNMO-FEATURE-POLICY-V1\n');
  assert.equal(defaultOwnerSwitchRegistryState().switches.public_item_trail, false);
});

test('SIT-AF-01: public_item_trail stays OFF by default in evaluateHostFeatures and signed HNMO-FEATURE-POLICY-V1', async () => {
  const defaultEval = evaluateHostFeatures(DEFAULT_FEATURE_POLICY, MACHINE_ID, []);
  assert.equal(defaultEval.enabledFeatures.includes('public_item_trail'), false);

  const enabledEval = evaluateHostFeatures(
    { ...DEFAULT_FEATURE_POLICY, hostOverrides: { [MACHINE_ID]: { enable: ['public_item_trail'] } } },
    MACHINE_ID,
    [],
  );
  assert.ok(enabledEval.enabledFeatures.includes('public_item_trail'));

  const killedEval = evaluateHostFeatures(
    {
      ...DEFAULT_FEATURE_POLICY,
      globalDisable: ['public_item_trail'],
      hostOverrides: { [MACHINE_ID]: { enable: ['public_item_trail'] } },
    },
    MACHINE_ID,
    [],
  );
  assert.equal(killedEval.enabledFeatures.includes('public_item_trail'), false);
  assert.ok(killedEval.disabledFeatures.includes('public_item_trail'));

  const store = memoryStore();
  useStoreForTests(store);
  const key = await ensureLicenceKey(store);
  const signed = await buildSignedFeaturePolicy(store, MACHINE_ID, []);
  assert.equal(verifySignedFeaturePolicy(signed, key.publicPem), true);
  assert.equal(signed.enabledFeatures.includes('public_item_trail'), false);
});
