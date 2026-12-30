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
const SWITCH_IDS = ['classic_097d_quirks', 's6_s9_quirks_and_rules', 'fun_lucky_dupe_mode'] as const;

test('C97/S69/FLD-AF-01: all 3 switches are registered as DEFAULT OFF in features.mts and owner-switch-registry.mts', () => {
  const registryDefaults = defaultOwnerSwitchRegistryState();
  for (const id of SWITCH_IDS) {
    const meta = DEFAULT_OFF_FEATURE_CATALOG.find((f) => f.id === id);
    assert.ok(meta, `Missing ${id} in DEFAULT_OFF_FEATURE_CATALOG`);
    assert.equal(meta.defaultOff, true);
    assert.ok(ALL_REGISTERED_FEATURE_IDS.includes(id));

    const reg = OWNER_SWITCH_REGISTRY.find((d) => d.key === id);
    assert.ok(reg, `Missing ${id} in OWNER_SWITCH_REGISTRY`);
    assert.equal(reg.tab, 2);
    assert.equal(reg.defaultValue, false);
    assert.equal(reg.signingDomain, 'HNMO-FEATURE-POLICY-V1\n');
    assert.equal(registryDefaults.switches[id], false);
  }
});

test('C97/S69/FLD-AF-01: evaluateHostFeatures keeps all 3 switches OFF by default and honors per-host enable & global kill-switch', () => {
  const defaultEval = evaluateHostFeatures(DEFAULT_FEATURE_POLICY, MACHINE_ID, []);
  for (const id of SWITCH_IDS) {
    assert.equal(defaultEval.enabledFeatures.includes(id), false);
  }

  const enabledPolicy = {
    ...DEFAULT_FEATURE_POLICY,
    hostOverrides: {
      [MACHINE_ID]: { enable: [...SWITCH_IDS] },
    },
  };
  const enabledEval = evaluateHostFeatures(enabledPolicy, MACHINE_ID, []);
  for (const id of SWITCH_IDS) {
    assert.ok(enabledEval.enabledFeatures.includes(id));
  }

  const killedPolicy = {
    ...enabledPolicy,
    globalDisable: ['fun_lucky_dupe_mode'],
  };
  const killedEval = evaluateHostFeatures(killedPolicy, MACHINE_ID, []);
  assert.equal(killedEval.enabledFeatures.includes('fun_lucky_dupe_mode'), false);
  assert.ok(killedEval.disabledFeatures.includes('fun_lucky_dupe_mode'));
  assert.ok(killedEval.enabledFeatures.includes('classic_097d_quirks'));
  assert.ok(killedEval.enabledFeatures.includes('s6_s9_quirks_and_rules'));
});

test('C97/S69/FLD-AF-01: HNMO-FEATURE-POLICY-V1 signed policy keeps all 3 switches OFF by default', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const key = await ensureLicenceKey(store);

  const signed = await buildSignedFeaturePolicy(store, MACHINE_ID, []);
  assert.ok(signed.payload && signed.signature);
  assert.equal(verifySignedFeaturePolicy(signed, key.publicPem), true);
  for (const id of SWITCH_IDS) {
    assert.equal(signed.enabledFeatures.includes(id), false);
  }
});
