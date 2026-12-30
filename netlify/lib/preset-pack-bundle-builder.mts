// HUB-110-PRESET-PACK-BUNDLE-BUILDER: Deterministic Signed Preset Pack Bundle Builder
// & Diff/Rollback Validator covering all 3 Master Difficulty Presets + 8 Module Presets
// (canonical JSON ordering, SHA-256 content digest, Ed25519 manifest envelope compatibility).
import { createHash } from 'node:crypto';
import { isValidLowerSha256 } from './manifest-integrity.mts';
import {
  OFFICIAL_DIFFICULTY_PRESET_PACKS,
  resolveDifficultyPresetWithOverrides,
  type DifficultyPresetId,
  type DifficultyPresetOverrides,
} from './official-difficulty-presets.mts';
import { parseStrictSemver } from './version-compat.mts';

export const PRESET_MODULE_KEYS = [
  'starter_kit',
  'shops',
  'economy_zen_sink',
  'events_boss_schedule',
  'pvp_pk_rules',
  'bots',
  'autoplay_policy',
  'hub_signed_preset_packs',
] as const;

export type PresetModuleKey = (typeof PRESET_MODULE_KEYS)[number];

export interface PresetBundleModules {
  starter_kit: { itemLevel: number; zen: number };
  shops: { originalPlusZero: boolean; maxItemLevel: number };
  economy_zen_sink: { expRateMin: number; expRateMax: number; resetLevel: number | null };
  events_boss_schedule: { chaos10To15StartPct: number; chaos10To15EndPct: number };
  pvp_pk_rules: { antiKsEnabled: boolean };
  bots: { gearTier: string; maxBotItemLevel: number };
  autoplay_policy: { tier: string };
  hub_signed_preset_packs: { catalogEntryId: string; version: string };
}

export interface SignedPresetBundleEnvelope {
  schemaVersion: 1;
  presetId: DifficultyPresetId;
  version: string;
  modules: PresetBundleModules;
  canonicalJson: string;
  contentSha256: string;
  signatureDomain: 'HNMO-PRESET-PACK-V1';
  hubKid: string;
  signatureVerified: boolean;
}

export interface PresetBundleDiffEntry {
  moduleKey: PresetModuleKey;
  before: unknown;
  after: unknown;
}

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`);
  return `{${entries.join(',')}}`;
}

export function buildSignedPresetPackBundle(params: {
  presetId: DifficultyPresetId;
  overrides?: DifficultyPresetOverrides;
  hubKid: string;
  signatureVerified?: boolean;
}): { ok: true; bundle: SignedPresetBundleEnvelope } | { ok: false; error: string } {
  if (!/^[0-9a-f]{16}$/.test(params.hubKid)) {
    return { ok: false, error: 'invalid_hub_kid' };
  }
  const resolved = resolveDifficultyPresetWithOverrides(params.presetId, params.overrides);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }
  const { spec, catalogEntry } = resolved;
  if (!parseStrictSemver(catalogEntry.version)) {
    return { ok: false, error: 'invalid_version' };
  }

  const modules: PresetBundleModules = {
    starter_kit: { itemLevel: spec.starterItemLevel, zen: spec.starterZen },
    shops: { originalPlusZero: spec.shopOriginalPlusZero, maxItemLevel: spec.shopMaxItemLevel },
    economy_zen_sink: {
      expRateMin: spec.expRateMin,
      expRateMax: spec.expRateMax,
      resetLevel: spec.resetLevel,
    },
    events_boss_schedule: {
      chaos10To15StartPct: spec.chaos10To15StartPct,
      chaos10To15EndPct: spec.chaos10To15EndPct,
    },
    pvp_pk_rules: { antiKsEnabled: spec.antiKsEnabled },
    bots: { gearTier: spec.botGearTier, maxBotItemLevel: spec.maxBotItemLevel },
    autoplay_policy: { tier: spec.autoPlayPolicy },
    hub_signed_preset_packs: {
      catalogEntryId: OFFICIAL_DIFFICULTY_PRESET_PACKS[params.presetId].catalogEntry.id,
      version: catalogEntry.version,
    },
  };

  const canonicalJson = canonicalJsonStringify({
    schemaVersion: 1,
    presetId: params.presetId,
    version: catalogEntry.version,
    modules,
  });
  const contentSha256 = createHash('sha256').update(canonicalJson, 'utf8').digest('hex');

  return {
    ok: true,
    bundle: {
      schemaVersion: 1,
      presetId: params.presetId,
      version: catalogEntry.version,
      modules,
      canonicalJson,
      contentSha256,
      signatureDomain: 'HNMO-PRESET-PACK-V1',
      hubKid: params.hubKid,
      signatureVerified: params.signatureVerified === true,
    },
  };
}

export function computePresetBundleDiff(
  before: SignedPresetBundleEnvelope,
  after: SignedPresetBundleEnvelope,
): PresetBundleDiffEntry[] {
  const diffs: PresetBundleDiffEntry[] = [];
  for (const key of PRESET_MODULE_KEYS) {
    const prevCanon = canonicalJsonStringify(before.modules[key]);
    const nextCanon = canonicalJsonStringify(after.modules[key]);
    if (prevCanon !== nextCanon) {
      diffs.push({
        moduleKey: key,
        before: before.modules[key],
        after: after.modules[key],
      });
    }
  }
  return diffs;
}

export function validatePresetRollbackSnapshot(
  snapshot: SignedPresetBundleEnvelope,
  expectedContentSha256: string,
): { ok: true } | { ok: false; error: 'invalid_digest' | 'digest_mismatch' | 'unsigned_snapshot' } {
  if (!isValidLowerSha256(snapshot.contentSha256) || !isValidLowerSha256(expectedContentSha256)) {
    return { ok: false, error: 'invalid_digest' };
  }
  if (!snapshot.signatureVerified) {
    return { ok: false, error: 'unsigned_snapshot' };
  }
  const recomputed = createHash('sha256').update(snapshot.canonicalJson, 'utf8').digest('hex');
  if (recomputed !== snapshot.contentSha256 || snapshot.contentSha256 !== expectedContentSha256) {
    return { ok: false, error: 'digest_mismatch' };
  }
  return { ok: true };
}
