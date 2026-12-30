import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultOwnerSwitchRegistryState,
  isOwnerSwitchEnabledForHost,
  OWNER_SWITCH_REGISTRY,
} from '../netlify/lib/owner-switch-registry.mts';
import {
  MASTER_6TAB_OWNER_SWITCH_REGISTRY,
  renderMaster6TabOwnerSwitchRegistryUi,
} from '../netlify/lib/hub-brain-expansion-ui.mts';

test('C97-AD-01 + S69-AD-01 + FLD-AD-01: all 3 switches are in Tab 2 registries with DEFAULT OFF (false) and EN/VI labels', () => {
  const state = defaultOwnerSwitchRegistryState();
  const tab2 = MASTER_6TAB_OWNER_SWITCH_REGISTRY.find((t) => t.tabOrder === 2)!;

  for (const key of ['classic_097d_quirks', 's6_s9_quirks_and_rules', 'fun_lucky_dupe_mode'] as const) {
    const def = OWNER_SWITCH_REGISTRY.find((s) => s.key === key);
    assert.ok(def, `${key} missing from OWNER_SWITCH_REGISTRY`);
    assert.equal(def.tab, 2);
    assert.equal(def.defaultValue, false);
    assert.equal(def.signingDomain, 'HNMO-FEATURE-POLICY-V1\n');
    assert.ok(def.titleEn.length > 0 && def.titleVi.length > 0);
    assert.equal(state.switches[key], false);
    assert.equal(isOwnerSwitchEnabledForHost(state, key, '0123456789abcdef'), false);

    const uiDef = tab2.switches.find((s) => s.key === key);
    assert.ok(uiDef, `${key} missing from MASTER_6TAB_OWNER_SWITCH_REGISTRY Tab 2`);
    assert.equal(uiDef.defaultOff, true);
    assert.ok(uiDef.labelEn.length > 0 && uiDef.labelVi.length > 0);
  }

  for (const lang of ['en', 'vi'] as const) {
    const html = renderMaster6TabOwnerSwitchRegistryUi(lang);
    assert.ok(html.includes('classic_097d_quirks'));
    assert.ok(html.includes('s6_s9_quirks_and_rules'));
    assert.ok(html.includes('fun_lucky_dupe_mode'));
    assert.equal(/github\.com/i.test(html), false);
  }
});
