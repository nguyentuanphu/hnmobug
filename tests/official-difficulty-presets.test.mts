import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OFFICIAL_DIFFICULTY_PRESET_PACKS,
  resolveDifficultyPresetWithOverrides,
  validateOfficialPresetPack,
} from '../netlify/lib/official-difficulty-presets.mts';
import { requestSignedCatalogDownload } from '../netlify/lib/signed-catalog-guard.mts';

test('HUB-110-OFFICIAL-DIFFICULTY-PRESET-PACKS: all 3 master presets pass catalog signature, SHA-256, and URL validation', () => {
  assert.equal(OFFICIAL_DIFFICULTY_PRESET_PACKS.medium_balanced.spec.recommendedDefault, true);
  assert.equal(OFFICIAL_DIFFICULTY_PRESET_PACKS.hard_classic_grind.spec.shopOriginalPlusZero, true);
  assert.equal(OFFICIAL_DIFFICULTY_PRESET_PACKS.hard_classic_grind.spec.maxBotItemLevel, 6);

  for (const id of ['easy_fun', 'medium_balanced', 'hard_classic_grind'] as const) {
    const pack = OFFICIAL_DIFFICULTY_PRESET_PACKS[id];
    const valid = validateOfficialPresetPack(pack);
    assert.equal(valid.ok, true);

    const dl = requestSignedCatalogDownload({
      entry: pack.catalogEntry,
      hostVersion: '1.1.0',
      hostTier: 'Free',
    });
    assert.equal(dl.ok, true);
  }
});

test('HUB-110-OFFICIAL-DIFFICULTY-PRESET-PACKS: applies modular overrides (shop_original_plus_0, bot_gear_tiers) and rejects invalid values', () => {
  const overridden = resolveDifficultyPresetWithOverrides('medium_balanced', {
    shop_original_plus_0: true,
    bot_gear_tiers: 'starter_0_to_6',
    maxBotItemLevel: 6,
  });
  assert.equal(overridden.ok, true);
  if (overridden.ok) {
    assert.equal(overridden.spec.shopOriginalPlusZero, true);
    assert.equal(overridden.spec.shopMaxItemLevel, 0);
    assert.equal(overridden.spec.botGearTier, 'starter_0_to_6');
    assert.equal(overridden.spec.maxBotItemLevel, 6);
    assert.deepEqual(overridden.diffKeys, ['shop_original_plus_0', 'bot_gear_tiers', 'maxBotItemLevel']);
  }

  const badBotLevel = resolveDifficultyPresetWithOverrides('easy_fun', { maxBotItemLevel: 16 });
  assert.equal(badBotLevel.ok, false);
  if (!badBotLevel.ok) assert.equal(badBotLevel.error, 'invalid_max_bot_item_level');

  const badPreset = resolveDifficultyPresetWithOverrides('nonexistent_preset');
  assert.equal(badPreset.ok, false);
  if (!badPreset.ok) assert.equal(badPreset.error, 'unknown_preset');
});
