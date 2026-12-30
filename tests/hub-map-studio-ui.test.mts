import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_HUB_MAP_STUDIO_UI_STATE,
  FIVE_CUSTOM_MODULE_EDITORS,
  MAP_STUDIO_1CLICK_PRESETS,
  renderHubMapStudioAndCustomModulesUi,
} from '../netlify/lib/hub-map-studio-ui.mts';

describe('MS-AD-01..02: Hub-Hosted HNMO Map Studio & 5 Custom Modules UI (EN & VI)', () => {
  it('fails closed (returns empty) when mapStudioEnabled=false (DEFAULT OFF) and requires Google auth', () => {
    assert.equal(DEFAULT_HUB_MAP_STUDIO_UI_STATE.mapStudioEnabled, false);
    assert.equal(renderHubMapStudioAndCustomModulesUi(undefined, 'en'), '');
    assert.equal(renderHubMapStudioAndCustomModulesUi(DEFAULT_HUB_MAP_STUDIO_UI_STATE, 'vi'), '');

    const unauthHtml = renderHubMapStudioAndCustomModulesUi(
      { ...DEFAULT_HUB_MAP_STUDIO_UI_STATE, mapStudioEnabled: true, googleAuthenticated: false },
      'en',
    );
    assert.ok(unauthHtml.includes('data-gate-reason="auth_required"'));
    assert.equal(unauthHtml.includes('lorencia-fire-pit'), false);
  });

  it('enforces Referral Tier 2 (Map Studio) and Tier 3 (5 Custom Modules) gates', () => {
    const tier1Html = renderHubMapStudioAndCustomModulesUi(
      {
        googleAuthenticated: true,
        mapStudioEnabled: true,
        referralTier: 1,
        qualifiedHostsCount: 1,
      },
      'en',
    );
    assert.ok(tier1Html.includes('data-required-tier="2"'));
    assert.ok(tier1Html.includes('data-required-tier="3"'));
    assert.equal(tier1Html.includes('data-preset-id="lorencia-fire-pit"'), false);
  });

  it('renders all 4 Map Studio 1-click presets, 256x256 tile brush, EncTerrain*.obj inspector, and 5 Custom Modules in EN & VI', () => {
    assert.equal(MAP_STUDIO_1CLICK_PRESETS.length, 4);
    assert.equal(FIVE_CUSTOM_MODULE_EDITORS.length, 5);

    const state = {
      googleAuthenticated: true,
      mapStudioEnabled: true,
      referralTier: 3 as const,
      qualifiedHostsCount: 5,
      selectedBrushFlag: 'pk_free' as const,
      selectedObjectOp: 'swap' as const,
      customModulesEnabled: { 'custom:titles-and-crest-glow': true },
    };

    const enHtml = renderHubMapStudioAndCustomModulesUi(state, 'en');
    const viHtml = renderHubMapStudioAndCustomModulesUi(state, 'vi');

    for (const preset of MAP_STUDIO_1CLICK_PRESETS) {
      assert.ok(enHtml.includes(`data-preset-id="${preset.presetId}"`));
      assert.ok(viHtml.includes(`data-preset-id="${preset.presetId}"`));
    }
    assert.ok(viHtml.includes('Chảo lửa Lorencia'));
    assert.ok(viHtml.includes('Đấu trường trung tâm Devias'));
    assert.ok(viHtml.includes('Quảng trường PK Noria'));
    assert.ok(viHtml.includes('Khôi phục bản gốc'));
    assert.ok(enHtml.includes('data-grid="256x256"'));
    assert.ok(enHtml.includes('EncTerrain*.obj Inspector'));
    assert.ok(enHtml.includes('HNMO-MAP-OVERRIDE-V1'));
    assert.ok(enHtml.includes('HNMO-CUSTOM-PACK-V1'));

    for (const mod of FIVE_CUSTOM_MODULE_EDITORS) {
      assert.equal(mod.defaultOff, true);
      assert.ok(enHtml.includes(`data-module-id="${mod.moduleId}"`));
      assert.ok(viHtml.includes(`data-module-id="${mod.moduleId}"`));
    }
    assert.ok(enHtml.includes('min-height:44px'));
    assert.equal(/(?:github\.com|github\.io|gitlab\.com|bitbucket\.org)/i.test(enHtml + viHtml), false);
  });
});
