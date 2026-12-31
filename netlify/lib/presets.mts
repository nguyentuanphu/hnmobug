// HUB-110-07: Shared Settings Library (42-key strict allowlist matching hub-110-07-preset.schema.json, SHA-256 verify, diff preview).
import { createHash } from 'node:crypto';
import { purge } from './cdn.mts';
import type { Store } from './hub.mts';
import type { Season } from './keys.mts';

export const PRESET_PREFIX = 'presets/';

export type PresetValue = string | number | boolean | null;

export interface LocalizedText {
  en: string;
  vi: string;
}

export interface SharedPresetManifestV1 {
  presetId: string;
  slug: string;
  title: LocalizedText;
  description: LocalizedText;
  realm: Season;
  schemaVersion: 1;
  authorAlias: string;
  tags: string[];
  settingsPatch: Record<string, PresetValue>;
  sha256: string;
  downloadCount: number;
  updatedAt: string;
  ownerMachine?: string;
  signature?: string;
  keyId?: string;
}

export interface SharedPresetImportPreview {
  presetId: string;
  sha256Verified: boolean;
  changedKeys: Array<{
    key: string;
    currentValue: PresetValue;
    proposedValue: PresetValue;
  }>;
  rejectedKeys: string[];
}

type KeyRule =
  | { type: 'number'; min: number; max: number }
  | { type: 'integer'; min: number; max: number; nullable?: boolean }
  | { type: 'boolean'; mustEqual?: boolean };

export const PRESET_ALLOWLIST: Record<string, KeyRule> = {
  'rates.exp_multiplier': { type: 'number', min: 0.1, max: 10000 },
  'rates.master_exp_multiplier': { type: 'number', min: 0.1, max: 10000 },
  'rates.maximum_level': { type: 'integer', min: 1, max: 400 },
  'rates.maximum_master_level': { type: 'integer', min: 0, max: 400 },
  'rates.reset_required_level': { type: 'integer', min: 1, max: 400 },
  'rates.reset_level_after': { type: 'integer', min: 1, max: 400 },
  'rates.reset_required_money': { type: 'integer', min: 0, max: 2000000000 },
  'rates.reset_points_per_reset': { type: 'integer', min: 0, max: 10000 },
  'rates.reset_limit': { type: 'integer', min: 0, max: 10000, nullable: true },
  'drops.should_drop_money': { type: 'boolean' },
  'drops.item_drop_duration_seconds': { type: 'integer', min: 5, max: 600 },
  'drops.money_drop_duration_seconds': { type: 'integer', min: 5, max: 600 },
  'drops.excellent_item_drop_level_delta': { type: 'integer', min: 0, max: 100 },
  'drops.excellent_drop_level_bonus': { type: 'integer', min: 0, max: 200 },
  'drops.ancient_drop_level_bonus': { type: 'integer', min: 0, max: 200 },
  'drops.maximum_item_option_level_drop': { type: 'integer', min: 0, max: 7 },
  'drops.lucky_coin_rate_per_10k': { type: 'integer', min: 0, max: 10000 },
  'drops.murummy_card_piece_rate_per_10k': { type: 'integer', min: 0, max: 10000 },
  'events.lucky_coin_enabled': { type: 'boolean' },
  'events.murummy_enabled': { type: 'boolean' },
  'events.xmas_enabled': { type: 'boolean' },
  'events.xmas_buff_duration_seconds': { type: 'integer', min: 60, max: 86400 },
  'events.xmas_gift_cooldown_minutes': { type: 'integer', min: 0, max: 1440 },
  'events.xmas_gifts_per_account_per_day': { type: 'integer', min: 0, max: 100 },
  'events.dark_elf_412_respawn_seconds': { type: 'integer', min: 10, max: 86400 },
  'shop.market_allow_website': { type: 'boolean' },
  'shop.market_fee_percent': { type: 'number', min: 0, max: 50 },
  'shop.market_listing_zen_fee': { type: 'integer', min: 0, max: 100000000 },
  'shop.market_max_listings_per_account': { type: 'integer', min: 1, max: 100 },
  'shop.market_expiry_hours': { type: 'integer', min: 1, max: 720 },
  'shop.market_safe_zone_only': { type: 'boolean' },
  'bots.enabled': { type: 'boolean' },
  'bots.reset_bots': { type: 'boolean' },
  'bots.number_of_accounts': { type: 'integer', min: 0, max: 500 },
  'bots.max_characters_per_account': { type: 'integer', min: 1, max: 5 },
  'bots.capacity_percent': { type: 'integer', min: 0, max: 100 },
  'bots.forbid_boss_and_golden_targets': { type: 'boolean' },
  'bots.include_in_load_indicators': { type: 'boolean' },
  'switches.area_skill_hits_player': { type: 'boolean' },
  'switches.maximum_party_size': { type: 'integer', min: 2, max: 10 },
  'switches.live_view_enabled': { type: 'boolean' },
  'switches.classic_autoplay_locked_off': { type: 'boolean', mustEqual: true },
};

const ROOT_ALLOWED_KEYS = new Set([
  'presetId', 'slug', 'title', 'description', 'realm', 'schemaVersion', 'authorAlias',
  'tags', 'settingsPatch', 'sha256', 'downloadCount', 'updatedAt', 'signature', 'keyId',
]);

export function canonicalSettingsJson(patch: Record<string, PresetValue>): string {
  const ordered: Record<string, PresetValue> = {};
  for (const k of Object.keys(patch).sort()) {
    ordered[k] = patch[k];
  }
  return JSON.stringify(ordered);
}

export function computeSettingsPatchSha256(patch: Record<string, PresetValue>): string {
  return createHash('sha256').update(canonicalSettingsJson(patch), 'utf8').digest('hex');
}

export function isValidPresetValue(key: string, val: unknown): boolean {
  const rule = PRESET_ALLOWLIST[key];
  if (!rule) return false;
  if (rule.type === 'boolean') {
    if (typeof val !== 'boolean') return false;
    if (rule.mustEqual !== undefined && val !== rule.mustEqual) return false;
    return true;
  }
  if (val === null) return rule.type === 'integer' && rule.nullable === true;
  if (typeof val !== 'number' || !Number.isFinite(val)) return false;
  if (rule.type === 'integer' && !Number.isInteger(val)) return false;
  return val >= rule.min && val <= rule.max;
}

function validateLocalizedText(raw: unknown, minLen: number, maxLen: number): LocalizedText | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (k !== 'en' && k !== 'vi') return null;
  }
  if (typeof o.en !== 'string' || typeof o.vi !== 'string') return null;
  const en = o.en.trim();
  const vi = o.vi.trim();
  if (en.length < minLen || en.length > maxLen || vi.length < minLen || vi.length > maxLen) return null;
  return { en, vi };
}

export function validatePresetManifest(
  raw: unknown,
): { ok: true; manifest: SharedPresetManifestV1 } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'invalid-object' };
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!ROOT_ALLOWED_KEYS.has(k)) return { ok: false, error: `unexpected-property:${k}` };
  }

  if (typeof o.presetId !== 'string' || !/^[a-z0-9][a-z0-9_-]{7,47}$/.test(o.presetId)) {
    return { ok: false, error: 'invalid-presetId' };
  }
  if (typeof o.slug !== 'string' || !/^[a-z0-9][a-z0-9-]{2,46}[a-z0-9]$/.test(o.slug)) {
    return { ok: false, error: 'invalid-slug' };
  }
  const title = validateLocalizedText(o.title, 2, 80);
  if (!title) return { ok: false, error: 'invalid-title' };
  const description = validateLocalizedText(o.description, 4, 400);
  if (!description) return { ok: false, error: 'invalid-description' };

  if (o.realm !== 's6' && o.realm !== 's9' && o.realm !== 'arena' && o.realm !== 'classic') {
    return { ok: false, error: 'invalid-realm' };
  }
  if (o.schemaVersion !== 1) return { ok: false, error: 'invalid-schemaVersion' };
  if (typeof o.authorAlias !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._'-]{0,30}[A-Za-z0-9]$/.test(o.authorAlias)) {
    return { ok: false, error: 'invalid-authorAlias' };
  }

  if (!Array.isArray(o.tags) || o.tags.length > 6) return { ok: false, error: 'invalid-tags' };
  const tagSet = new Set<string>();
  for (const t of o.tags) {
    if (typeof t !== 'string' || !/^[a-z0-9][a-z0-9-]{1,23}$/.test(t) || tagSet.has(t)) {
      return { ok: false, error: 'invalid-tags' };
    }
    tagSet.add(t);
  }

  if (!o.settingsPatch || typeof o.settingsPatch !== 'object' || Array.isArray(o.settingsPatch)) {
    return { ok: false, error: 'invalid-settingsPatch' };
  }
  const patchEntries = Object.entries(o.settingsPatch as Record<string, unknown>);
  if (patchEntries.length < 1 || patchEntries.length > 42) {
    return { ok: false, error: 'invalid-settingsPatch-count' };
  }
  const cleanPatch: Record<string, PresetValue> = {};
  for (const [k, v] of patchEntries) {
    if (!Object.prototype.hasOwnProperty.call(PRESET_ALLOWLIST, k)) {
      return { ok: false, error: `forbidden-setting-key:${k}` };
    }
    if (!isValidPresetValue(k, v)) {
      return { ok: false, error: `invalid-setting-value:${k}` };
    }
    cleanPatch[k] = v as PresetValue;
  }

  if (typeof o.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(o.sha256)) {
    return { ok: false, error: 'invalid-sha256' };
  }
  if (o.sha256 !== computeSettingsPatchSha256(cleanPatch)) {
    return { ok: false, error: 'sha256-mismatch' };
  }
  if (typeof o.downloadCount !== 'number' || !Number.isInteger(o.downloadCount) || o.downloadCount < 0) {
    return { ok: false, error: 'invalid-downloadCount' };
  }
  if (typeof o.updatedAt !== 'string' || Number.isNaN(Date.parse(o.updatedAt))) {
    return { ok: false, error: 'invalid-updatedAt' };
  }
  if (o.signature !== undefined && (typeof o.signature !== 'string' || o.signature.length < 80)) {
    return { ok: false, error: 'invalid-signature' };
  }
  if (o.keyId !== undefined && (typeof o.keyId !== 'string' || !/^[a-z0-9_-]{4,40}$/.test(o.keyId))) {
    return { ok: false, error: 'invalid-keyId' };
  }

  return {
    ok: true,
    manifest: {
      presetId: o.presetId,
      slug: o.slug,
      title,
      description,
      realm: o.realm,
      schemaVersion: 1,
      authorAlias: o.authorAlias,
      tags: Array.from(tagSet),
      settingsPatch: cleanPatch,
      sha256: o.sha256,
      downloadCount: o.downloadCount,
      updatedAt: o.updatedAt,
      ...(typeof o.signature === 'string' ? { signature: o.signature } : {}),
      ...(typeof o.keyId === 'string' ? { keyId: o.keyId } : {}),
    },
  };
}

export function previewPresetImport(
  manifest: Pick<SharedPresetManifestV1, 'presetId' | 'sha256' | 'settingsPatch'>,
  currentSettings: Record<string, PresetValue>,
): SharedPresetImportPreview {
  const allowedPatch: Record<string, PresetValue> = {};
  const rejectedKeys: string[] = [];
  const changedKeys: SharedPresetImportPreview['changedKeys'] = [];

  for (const [k, v] of Object.entries(manifest.settingsPatch ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(PRESET_ALLOWLIST, k) || !isValidPresetValue(k, v)) {
      rejectedKeys.push(k);
      continue;
    }
    allowedPatch[k] = v;
    const cur = Object.prototype.hasOwnProperty.call(currentSettings, k) ? currentSettings[k] : null;
    if (cur !== v) {
      changedKeys.push({ key: k, currentValue: cur, proposedValue: v });
    }
  }

  const sha256Verified = manifest.sha256 === computeSettingsPatchSha256(allowedPatch);
  return {
    presetId: manifest.presetId,
    sha256Verified,
    changedKeys,
    rejectedKeys,
  };
}

export async function listPresets(store: Store): Promise<SharedPresetManifestV1[]> {
  const { blobs } = await store.list({ prefix: PRESET_PREFIX });
  const out: SharedPresetManifestV1[] = [];
  for (const blob of blobs.slice(0, 500)) {
    const item = (await store.get(blob.key, { type: 'json' })) as SharedPresetManifestV1 | null;
    if (item) out.push(item);
  }
  return out.sort((a, b) => b.downloadCount - a.downloadCount || b.updatedAt.localeCompare(a.updatedAt));
}

export async function savePreset(
  store: Store,
  raw: unknown,
  ownerMachine?: string,
): Promise<{ ok: true; manifest: SharedPresetManifestV1 } | { ok: false; error: string; status: number }> {
  const validated = validatePresetManifest(raw);
  if (!validated.ok) return { ok: false, error: validated.error, status: 400 };
  const key = `${PRESET_PREFIX}${validated.manifest.slug}`;
  const existing = (await store.get(key, { type: 'json' })) as SharedPresetManifestV1 | null;
  if (existing && existing.ownerMachine && ownerMachine && existing.ownerMachine !== ownerMachine) {
    return { ok: false, error: 'forbidden-preset-owner', status: 403 };
  }
  const toSave: SharedPresetManifestV1 = {
    ...validated.manifest,
    ...(existing?.ownerMachine || ownerMachine ? { ownerMachine: existing?.ownerMachine || ownerMachine } : {}),
  };
  await store.setJSON(key, toSave);
  await purge('presets');
  return { ok: true, manifest: toSave };
}
