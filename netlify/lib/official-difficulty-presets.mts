// HUB-110-OFFICIAL-DIFFICULTY-PRESET-PACKS: Official 3 Master Difficulty Preset Packs
// (easy_fun, medium_balanced, hard_classic_grind) + modular overrides (shop_original_plus_0,
// bot_gear_tiers + maxBotItemLevel 0..15) for Hub Signed Preset Pack Catalog.
import { isAllowedDownloadUrl, isValidLowerSha256 } from './manifest-integrity.mts';
import type { SignedCatalogEntry } from './signed-catalog-guard.mts';
import { parseStrictSemver } from './version-compat.mts';

export type DifficultyPresetId = 'easy_fun' | 'medium_balanced' | 'hard_classic_grind';
export type BotGearTier = 'natural' | 'starter_0_to_6' | 'mid_9_to_11' | 'endgame_13_to_15';
export type AutoPlayPolicyTier = 'Classic' | 'Standard' | 'Ultimate';

export interface DifficultyPresetBalanceSpec {
  presetId: DifficultyPresetId;
  recommendedDefault: boolean;
  expRateMin: number;
  expRateMax: number;
  starterItemLevel: number;
  starterZen: number;
  shopOriginalPlusZero: boolean;
  shopMaxItemLevel: number;
  chaos10To15StartPct: number;
  chaos10To15EndPct: number;
  resetLevel: number | null;
  autoPlayPolicy: AutoPlayPolicyTier;
  botGearTier: BotGearTier;
  maxBotItemLevel: number;
  antiKsEnabled: boolean;
}

export interface DifficultyPresetOverrides {
  shop_original_plus_0?: boolean;
  bot_gear_tiers?: BotGearTier;
  maxBotItemLevel?: number;
}

export interface OfficialPresetPackRecord {
  spec: DifficultyPresetBalanceSpec;
  catalogEntry: SignedCatalogEntry;
}

const DEFAULT_CATALOG_KEY_ID = '0123456789abcdef';
const VALID_BOT_TIERS: readonly BotGearTier[] = [
  'natural',
  'starter_0_to_6',
  'mid_9_to_11',
  'endgame_13_to_15',
];

export const OFFICIAL_DIFFICULTY_PRESET_PACKS: Record<DifficultyPresetId, OfficialPresetPackRecord> = {
  easy_fun: {
    spec: {
      presetId: 'easy_fun',
      recommendedDefault: false,
      expRateMin: 150,
      expRateMax: 300,
      starterItemLevel: 7,
      starterZen: 500_000,
      shopOriginalPlusZero: false,
      shopMaxItemLevel: 7,
      chaos10To15StartPct: 85,
      chaos10To15EndPct: 60,
      resetLevel: 350,
      autoPlayPolicy: 'Ultimate',
      botGearTier: 'endgame_13_to_15',
      maxBotItemLevel: 13,
      antiKsEnabled: true,
    },
    catalogEntry: {
      id: 'preset-easy-fun-v1',
      kind: 'balance-preset',
      titleEn: 'Easy (Fun / Weekend) Preset Pack',
      titleVi: 'Gói cân bằng Dễ (Giải trí / Cuối tuần)',
      version: '1.1.0',
      minHnmoVersion: '1.1.0',
      requiredTier: 'Free',
      sha256: '1'.repeat(64),
      signatureVerified: true,
      signatureKeyId: DEFAULT_CATALOG_KEY_ID,
      r2Url: 'https://files.hnmo.au/catalog/presets/easy_fun-1.1.0.json',
    },
  },
  medium_balanced: {
    spec: {
      presetId: 'medium_balanced',
      recommendedDefault: true,
      expRateMin: 30,
      expRateMax: 50,
      starterItemLevel: 3,
      starterZen: 50_000,
      shopOriginalPlusZero: false,
      shopMaxItemLevel: 5,
      chaos10To15StartPct: 70,
      chaos10To15EndPct: 45,
      resetLevel: 400,
      autoPlayPolicy: 'Standard',
      botGearTier: 'natural',
      maxBotItemLevel: 11,
      antiKsEnabled: true,
    },
    catalogEntry: {
      id: 'preset-medium-balanced-v1',
      kind: 'balance-preset',
      titleEn: 'Medium (Balanced — Default Recommended) Preset Pack',
      titleVi: 'Gói cân bằng Trung bình (Khuyên dùng mặc định)',
      version: '1.1.0',
      minHnmoVersion: '1.1.0',
      requiredTier: 'Free',
      sha256: '2'.repeat(64),
      signatureVerified: true,
      signatureKeyId: DEFAULT_CATALOG_KEY_ID,
      r2Url: 'https://files.hnmo.au/catalog/presets/medium_balanced-1.1.0.json',
    },
  },
  hard_classic_grind: {
    spec: {
      presetId: 'hard_classic_grind',
      recommendedDefault: false,
      expRateMin: 5,
      expRateMax: 15,
      starterItemLevel: 0,
      starterZen: 5_000,
      shopOriginalPlusZero: true,
      shopMaxItemLevel: 0,
      chaos10To15StartPct: 55,
      chaos10To15EndPct: 30,
      resetLevel: null,
      autoPlayPolicy: 'Classic',
      botGearTier: 'starter_0_to_6',
      maxBotItemLevel: 6,
      antiKsEnabled: true,
    },
    catalogEntry: {
      id: 'preset-hard-classic-grind-v1',
      kind: 'balance-preset',
      titleEn: 'Hard (Classic Grind) Preset Pack',
      titleVi: 'Gói cân bằng Khó (Cày cuốc cổ điển)',
      version: '1.1.0',
      minHnmoVersion: '1.1.0',
      requiredTier: 'Free',
      sha256: '3'.repeat(64),
      signatureVerified: true,
      signatureKeyId: DEFAULT_CATALOG_KEY_ID,
      r2Url: 'https://files.hnmo.au/catalog/presets/hard_classic_grind-1.1.0.json',
    },
  },
};

export type PresetValidationResult =
  | { ok: true; spec: DifficultyPresetBalanceSpec; catalogEntry: SignedCatalogEntry; diffKeys: string[] }
  | {
      ok: false;
      error:
        | 'unknown_preset'
        | 'invalid_bot_gear_tier'
        | 'invalid_max_bot_item_level'
        | 'invalid_catalog_signature'
        | 'invalid_catalog_checksum'
        | 'invalid_catalog_version'
        | 'disallowed_catalog_url';
    };

export function validateOfficialPresetPack(record: OfficialPresetPackRecord): PresetValidationResult {
  const { catalogEntry, spec } = record;
  if (!catalogEntry.signatureVerified || !catalogEntry.signatureKeyId || !/^[0-9a-f]{16}$/.test(catalogEntry.signatureKeyId)) {
    return { ok: false, error: 'invalid_catalog_signature' };
  }
  if (!isValidLowerSha256(catalogEntry.sha256)) {
    return { ok: false, error: 'invalid_catalog_checksum' };
  }
  if (!parseStrictSemver(catalogEntry.version) || !parseStrictSemver(catalogEntry.minHnmoVersion)) {
    return { ok: false, error: 'invalid_catalog_version' };
  }
  if (!isAllowedDownloadUrl(catalogEntry.r2Url)) {
    return { ok: false, error: 'disallowed_catalog_url' };
  }
  return { ok: true, spec, catalogEntry, diffKeys: [] };
}

export function resolveDifficultyPresetWithOverrides(
  presetId: string,
  overrides: DifficultyPresetOverrides = {},
): PresetValidationResult {
  if (!(presetId in OFFICIAL_DIFFICULTY_PRESET_PACKS)) {
    return { ok: false, error: 'unknown_preset' };
  }
  const base = OFFICIAL_DIFFICULTY_PRESET_PACKS[presetId as DifficultyPresetId];
  const baseValid = validateOfficialPresetPack(base);
  if (!baseValid.ok) return baseValid;

  const spec: DifficultyPresetBalanceSpec = { ...base.spec };
  const diffKeys: string[] = [];

  if (typeof overrides.shop_original_plus_0 === 'boolean') {
    spec.shopOriginalPlusZero = overrides.shop_original_plus_0;
    if (overrides.shop_original_plus_0) {
      spec.shopMaxItemLevel = 0;
    }
    diffKeys.push('shop_original_plus_0');
  }

  if (overrides.bot_gear_tiers !== undefined) {
    if (!VALID_BOT_TIERS.includes(overrides.bot_gear_tiers)) {
      return { ok: false, error: 'invalid_bot_gear_tier' };
    }
    spec.botGearTier = overrides.bot_gear_tiers;
    diffKeys.push('bot_gear_tiers');
  }

  if (overrides.maxBotItemLevel !== undefined) {
    if (
      !Number.isInteger(overrides.maxBotItemLevel) ||
      overrides.maxBotItemLevel < 0 ||
      overrides.maxBotItemLevel > 15
    ) {
      return { ok: false, error: 'invalid_max_bot_item_level' };
    }
    spec.maxBotItemLevel = overrides.maxBotItemLevel;
    diffKeys.push('maxBotItemLevel');
  }

  return { ok: true, spec, catalogEntry: base.catalogEntry, diffKeys };
}
