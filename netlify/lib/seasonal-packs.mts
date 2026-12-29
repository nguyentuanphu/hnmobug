// HUB-110-11: Declarative seasonal event packs (strict schema, SHA-256 + Ed25519 signature, CDN-cached static JSON).
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { purge } from './cdn.mts';
import type { Store } from './hub.mts';
import type { Season } from './keys.mts';

export const SEASONAL_PACK_PREFIX = 'seasonal-packs/';
export const SEASONAL_PACK_SIGN_DOMAIN = 'HNMO-SEASONAL-PACK-V1\n';

export interface LocalizedText {
  en: string;
  vi: string;
}

export interface ScheduleSlot {
  slotId: string;
  realm: Season;
  label: LocalizedText;
  cronUtc: string;
  durationMinutes: number;
}

export interface AnnouncementEntry {
  announcementId: string;
  trigger: 'pack-start' | 'slot-open' | 'slot-ending-soon' | 'slot-end' | 'pack-end';
  text: LocalizedText;
}

export interface SpawnOverlayEntry {
  realm: Season;
  mapNumber: number;
  monsterNumber: number;
  count: number;
  respawnSeconds: number;
  x: number;
  y: number;
  radius: number;
}

export interface RewardTableEntry {
  realm: Season;
  itemGroup: number;
  itemNumber: number;
  weight: number;
  minLevel: number;
  maxLevel: number;
}

export interface DeclarativeOverlay {
  schedules: ScheduleSlot[];
  announcements: AnnouncementEntry[];
  rateMultipliers: {
    expMultiplier?: number;
    dropMultiplier?: number;
    zenMultiplier?: number;
  };
  spawnOverlays: SpawnOverlayEntry[];
  rewardEntries: RewardTableEntry[];
}

export interface SeasonalEventPackManifestV1 {
  schemaVersion: 1;
  packId: string;
  seasonTheme: string;
  title: LocalizedText;
  description: LocalizedText;
  compatibleRealms: Season[];
  startsAtUtc: string;
  endsAtUtc: string;
  bundleSha256: string;
  bundleSignature: string;
  keyId: string;
  bundleUrl: string;
  declarativeOverlay: DeclarativeOverlay;
}

const isRealm = (v: unknown): v is Season => v === 's6' || v === 's9' || v === 'arena' || v === 'classic';
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isNum = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

function exactKeys(obj: unknown, allowed: readonly string[], required: readonly string[] = allowed): obj is Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const keys = Object.keys(obj);
  const allowSet = new Set(allowed);
  if (keys.some((k) => !allowSet.has(k))) return false;
  return required.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

function cleanLoc(raw: unknown, minLen: number, maxLen: number): LocalizedText | null {
  if (!exactKeys(raw, ['en', 'vi'])) return null;
  if (typeof raw.en !== 'string' || typeof raw.vi !== 'string') return null;
  const en = raw.en.trim();
  const vi = raw.vi.trim();
  if (en.length < minLen || en.length > maxLen || vi.length < minLen || vi.length > maxLen) return null;
  return { en, vi };
}

export function canonicalOverlayBytes(overlay: DeclarativeOverlay): Buffer {
  return Buffer.from(JSON.stringify(overlay), 'utf8');
}

export function computeOverlaySha256(overlay: DeclarativeOverlay): string {
  return createHash('sha256').update(canonicalOverlayBytes(overlay)).digest('hex');
}

export function verifyPackSignature(overlay: DeclarativeOverlay, signatureB64: string, publicKeyPem: string): boolean {
  try {
    const pub = createPublicKey(publicKeyPem);
    const msg = Buffer.concat([Buffer.from(SEASONAL_PACK_SIGN_DOMAIN, 'utf8'), canonicalOverlayBytes(overlay)]);
    return edVerify(null, msg, pub, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

export function validateSeasonalPackManifest(
  raw: unknown,
  publicKeyPem?: string,
): { ok: true; manifest: SeasonalEventPackManifestV1 } | { ok: false; error: string } {
  const rootKeys = [
    'packId', 'seasonTheme', 'title', 'description', 'compatibleRealms', 'startsAtUtc', 'endsAtUtc',
    'bundleSha256', 'bundleSignature', 'keyId', 'bundleUrl', 'schemaVersion', 'declarativeOverlay',
  ] as const;
  if (!exactKeys(raw, rootKeys)) return { ok: false, error: 'invalid-root-properties' };
  if (raw.schemaVersion !== 1) return { ok: false, error: 'invalid-schemaVersion' };
  if (typeof raw.packId !== 'string' || !/^[a-z0-9][a-z0-9-]{3,47}$/.test(raw.packId)) return { ok: false, error: 'invalid-packId' };
  if (typeof raw.seasonTheme !== 'string' || !/^[a-z0-9][a-z0-9-]{2,31}$/.test(raw.seasonTheme)) return { ok: false, error: 'invalid-seasonTheme' };

  const title = cleanLoc(raw.title, 2, 80);
  if (!title) return { ok: false, error: 'invalid-title' };
  const description = cleanLoc(raw.description, 4, 400);
  if (!description) return { ok: false, error: 'invalid-description' };

  if (!Array.isArray(raw.compatibleRealms) || raw.compatibleRealms.length < 1 || raw.compatibleRealms.length > 4) {
    return { ok: false, error: 'invalid-realms' };
  }
  const realmSet = new Set<Season>();
  for (const r of raw.compatibleRealms) {
    if (!isRealm(r) || realmSet.has(r)) return { ok: false, error: 'invalid-realms' };
    realmSet.add(r);
  }

  if (typeof raw.startsAtUtc !== 'string' || Number.isNaN(Date.parse(raw.startsAtUtc))) return { ok: false, error: 'invalid-startsAtUtc' };
  if (typeof raw.endsAtUtc !== 'string' || Number.isNaN(Date.parse(raw.endsAtUtc))) return { ok: false, error: 'invalid-endsAtUtc' };
  if (typeof raw.bundleSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.bundleSha256)) return { ok: false, error: 'invalid-bundleSha256' };
  if (typeof raw.bundleSignature !== 'string' || raw.bundleSignature.length < 80) return { ok: false, error: 'invalid-bundleSignature' };
  if (typeof raw.keyId !== 'string' || !/^[a-z0-9_-]{4,40}$/.test(raw.keyId)) return { ok: false, error: 'invalid-keyId' };
  if (typeof raw.bundleUrl !== 'string' || !/^https:\/\/hnmo\.au\/packs\/[a-z0-9][a-z0-9-]{2,47}\.json$/.test(raw.bundleUrl)) {
    return { ok: false, error: 'invalid-bundleUrl' };
  }

  const ov = raw.declarativeOverlay;
  if (!exactKeys(ov, ['schedules', 'announcements', 'rateMultipliers', 'spawnOverlays', 'rewardEntries'])) {
    return { ok: false, error: 'invalid-overlay' };
  }
  if (!Array.isArray(ov.schedules) || ov.schedules.length > 24) return { ok: false, error: 'invalid-schedules' };
  const schedules: ScheduleSlot[] = [];
  for (const s of ov.schedules) {
    if (!exactKeys(s, ['slotId', 'realm', 'label', 'cronUtc', 'durationMinutes'])) return { ok: false, error: 'invalid-schedule-slot' };
    const lbl = cleanLoc(s.label, 2, 80);
    if (
      typeof s.slotId !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,31}$/.test(s.slotId)
      || !isRealm(s.realm) || !lbl
      || typeof s.cronUtc !== 'string' || !/^[0-9*,\-]+ [0-9*,\-]+ [0-9*,\-]+ [0-9*,\-]+ [0-9*,\-]+$/.test(s.cronUtc)
      || !isInt(s.durationMinutes, 5, 1440)
    ) return { ok: false, error: 'invalid-schedule-slot' };
    schedules.push({ slotId: s.slotId, realm: s.realm, label: lbl, cronUtc: s.cronUtc, durationMinutes: s.durationMinutes });
  }

  if (!Array.isArray(ov.announcements) || ov.announcements.length > 16) return { ok: false, error: 'invalid-announcements' };
  const announcements: AnnouncementEntry[] = [];
  const validTriggers = new Set(['pack-start', 'slot-open', 'slot-ending-soon', 'slot-end', 'pack-end']);
  for (const a of ov.announcements) {
    if (!exactKeys(a, ['announcementId', 'trigger', 'text'])) return { ok: false, error: 'invalid-announcement' };
    const txt = cleanLoc(a.text, 2, 80);
    if (
      typeof a.announcementId !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,31}$/.test(a.announcementId)
      || typeof a.trigger !== 'string' || !validTriggers.has(a.trigger) || !txt
    ) return { ok: false, error: 'invalid-announcement' };
    announcements.push({ announcementId: a.announcementId, trigger: a.trigger as AnnouncementEntry['trigger'], text: txt });
  }

  if (!exactKeys(ov.rateMultipliers, ['expMultiplier', 'dropMultiplier', 'zenMultiplier'], [])) {
    return { ok: false, error: 'invalid-rateMultipliers' };
  }
  const rm: DeclarativeOverlay['rateMultipliers'] = {};
  if (ov.rateMultipliers.expMultiplier !== undefined) {
    if (!isNum(ov.rateMultipliers.expMultiplier, 0.5, 10)) return { ok: false, error: 'invalid-expMultiplier' };
    rm.expMultiplier = ov.rateMultipliers.expMultiplier;
  }
  if (ov.rateMultipliers.dropMultiplier !== undefined) {
    if (!isNum(ov.rateMultipliers.dropMultiplier, 0.5, 10)) return { ok: false, error: 'invalid-dropMultiplier' };
    rm.dropMultiplier = ov.rateMultipliers.dropMultiplier;
  }
  if (ov.rateMultipliers.zenMultiplier !== undefined) {
    if (!isNum(ov.rateMultipliers.zenMultiplier, 0.5, 10)) return { ok: false, error: 'invalid-zenMultiplier' };
    rm.zenMultiplier = ov.rateMultipliers.zenMultiplier;
  }

  if (!Array.isArray(ov.spawnOverlays) || ov.spawnOverlays.length > 48) return { ok: false, error: 'invalid-spawnOverlays' };
  const spawnOverlays: SpawnOverlayEntry[] = [];
  for (const sp of ov.spawnOverlays) {
    if (!exactKeys(sp, ['realm', 'mapNumber', 'monsterNumber', 'count', 'respawnSeconds', 'x', 'y', 'radius'])) {
      return { ok: false, error: 'invalid-spawnOverlay' };
    }
    if (
      !isRealm(sp.realm) || !isInt(sp.mapNumber, 0, 120) || !isInt(sp.monsterNumber, 0, 1000)
      || !isInt(sp.count, 1, 50) || !isInt(sp.respawnSeconds, 30, 86400)
      || !isInt(sp.x, 0, 255) || !isInt(sp.y, 0, 255) || !isInt(sp.radius, 0, 32)
    ) return { ok: false, error: 'invalid-spawnOverlay' };
    spawnOverlays.push({
      realm: sp.realm, mapNumber: sp.mapNumber, monsterNumber: sp.monsterNumber,
      count: sp.count, respawnSeconds: sp.respawnSeconds, x: sp.x, y: sp.y, radius: sp.radius,
    });
  }

  if (!Array.isArray(ov.rewardEntries) || ov.rewardEntries.length > 64) return { ok: false, error: 'invalid-rewardEntries' };
  const rewardEntries: RewardTableEntry[] = [];
  for (const rw of ov.rewardEntries) {
    if (!exactKeys(rw, ['realm', 'itemGroup', 'itemNumber', 'weight', 'minLevel', 'maxLevel'])) {
      return { ok: false, error: 'invalid-rewardEntry' };
    }
    if (
      !isRealm(rw.realm) || !isInt(rw.itemGroup, 0, 15) || !isInt(rw.itemNumber, 0, 511)
      || !isInt(rw.weight, 1, 10000) || !isInt(rw.minLevel, 0, 15) || !isInt(rw.maxLevel, 0, 15)
    ) return { ok: false, error: 'invalid-rewardEntry' };
    rewardEntries.push({
      realm: rw.realm, itemGroup: rw.itemGroup, itemNumber: rw.itemNumber,
      weight: rw.weight, minLevel: rw.minLevel, maxLevel: rw.maxLevel,
    });
  }

  const cleanOverlay: DeclarativeOverlay = {
    schedules,
    announcements,
    rateMultipliers: rm,
    spawnOverlays,
    rewardEntries,
  };
  if (raw.bundleSha256 !== computeOverlaySha256(cleanOverlay)) {
    return { ok: false, error: 'sha256-mismatch' };
  }
  if (publicKeyPem && !verifyPackSignature(cleanOverlay, raw.bundleSignature, publicKeyPem)) {
    return { ok: false, error: 'invalid-signature' };
  }

  return {
    ok: true,
    manifest: {
      schemaVersion: 1,
      packId: raw.packId,
      seasonTheme: raw.seasonTheme,
      title,
      description,
      compatibleRealms: Array.from(realmSet),
      startsAtUtc: raw.startsAtUtc,
      endsAtUtc: raw.endsAtUtc,
      bundleSha256: raw.bundleSha256,
      bundleSignature: raw.bundleSignature,
      keyId: raw.keyId,
      bundleUrl: raw.bundleUrl,
      declarativeOverlay: cleanOverlay,
    },
  };
}

export async function listSeasonalPacks(store: Store): Promise<SeasonalEventPackManifestV1[]> {
  const { blobs } = await store.list({ prefix: SEASONAL_PACK_PREFIX });
  const out: SeasonalEventPackManifestV1[] = [];
  for (const blob of blobs.slice(0, 200)) {
    const item = (await store.get(blob.key, { type: 'json' })) as SeasonalEventPackManifestV1 | null;
    if (item) out.push(item);
  }
  return out.sort((a, b) => b.startsAtUtc.localeCompare(a.startsAtUtc));
}

export async function saveSeasonalPack(
  store: Store,
  raw: unknown,
  publicKeyPem?: string,
): Promise<{ ok: true; manifest: SeasonalEventPackManifestV1 } | { ok: false; error: string; status: number }> {
  const res = validateSeasonalPackManifest(raw, publicKeyPem);
  if (!res.ok) return { ok: false, error: res.error, status: 400 };
  await store.setJSON(`${SEASONAL_PACK_PREFIX}${res.manifest.packId}`, res.manifest);
  await purge('seasonal-packs');
  return { ok: true, manifest: res.manifest };
}
