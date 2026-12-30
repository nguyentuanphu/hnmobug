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
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const MACHINE_ID = '0123456789abcdef';

test('QOL-AF-01: inspect_equipment and events_table_reminders are registered as DEFAULT OFF', () => {
  for (const id of ['inspect_equipment', 'events_table_reminders'] as const) {
    const meta = DEFAULT_OFF_FEATURE_CATALOG.find((f) => f.id === id);
    assert.ok(meta, `Missing ${id} in DEFAULT_OFF_FEATURE_CATALOG`);
    assert.equal(meta.defaultOff, true);
    assert.ok(ALL_REGISTERED_FEATURE_IDS.includes(id));
  }
});

test('QOL-AF-01: evaluateHostFeatures keeps inspect_equipment and events_table_reminders OFF by default and honors per-host enable & global kill-switch', () => {
  const defaultEval = evaluateHostFeatures(DEFAULT_FEATURE_POLICY, MACHINE_ID, []);
  assert.equal(defaultEval.enabledFeatures.includes('inspect_equipment'), false);
  assert.equal(defaultEval.enabledFeatures.includes('events_table_reminders'), false);

  // Explicit per-host enable turns them ON
  const enabledPolicy = {
    ...DEFAULT_FEATURE_POLICY,
    hostOverrides: {
      [MACHINE_ID]: { enable: ['inspect_equipment', 'events_table_reminders'] },
    },
  };
  const enabledEval = evaluateHostFeatures(enabledPolicy, MACHINE_ID, []);
  assert.ok(enabledEval.enabledFeatures.includes('inspect_equipment'));
  assert.ok(enabledEval.enabledFeatures.includes('events_table_reminders'));

  // Emergency globalDisable overrides per-host enable
  const killedPolicy = {
    ...enabledPolicy,
    globalDisable: ['inspect_equipment'],
  };
  const killedEval = evaluateHostFeatures(killedPolicy, MACHINE_ID, []);
  assert.equal(killedEval.enabledFeatures.includes('inspect_equipment'), false);
  assert.ok(killedEval.disabledFeatures.includes('inspect_equipment'));
  assert.ok(killedEval.enabledFeatures.includes('events_table_reminders'));
});

test('QOL-AF-01: HNMO-FEATURE-POLICY-V1 signed policy keeps inspect_equipment and events_table_reminders OFF by default', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const key = await ensureLicenceKey(store);

  const signed = await buildSignedFeaturePolicy(store, MACHINE_ID, []);
  assert.ok(signed.payload && signed.signature);
  const verified = verifySignedFeaturePolicy(signed, key.publicPem);
  assert.equal(verified, true);
  assert.equal(signed.enabledFeatures.includes('inspect_equipment'), false);
  assert.equal(signed.enabledFeatures.includes('events_table_reminders'), false);
});
