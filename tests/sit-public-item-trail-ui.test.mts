import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MASTER_6TAB_OWNER_SWITCH_REGISTRY,
  renderMaster6TabOwnerSwitchRegistryUi,
} from '../netlify/lib/hub-brain-expansion-ui.mts';

test('SIT-AD-01: public_item_trail is in Hub Console Tab 2 UI with DEFAULT OFF and EN/VI labels', () => {
  const tab2 = MASTER_6TAB_OWNER_SWITCH_REGISTRY.find((t) => t.tabOrder === 2)!;
  const sw = tab2.switches.find((s) => s.key === 'public_item_trail');
  assert.ok(sw, 'public_item_trail missing from MASTER_6TAB_OWNER_SWITCH_REGISTRY Tab 2');
  assert.equal(sw.defaultOff, true);
  assert.ok(sw.labelEn.length > 0 && sw.labelVi.length > 0);

  for (const lang of ['en', 'vi'] as const) {
    const html = renderMaster6TabOwnerSwitchRegistryUi(lang);
    assert.ok(html.includes('public_item_trail'));
    assert.equal(/github\.com/i.test(html), false);
  }
});
