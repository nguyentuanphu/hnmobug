// MS-AF-02: Pure Node Ed25519 Signer for Hub-Hosted Map Studio (HNMO-MAP-OVERRIDE-V1, < 32 KB)
// & 5 Lightweight Custom Modules (HNMO-CUSTOM-PACK-V1, <= 5,120 B client / <= 16 KB server).
// Binds hostId, realmKey, seasonCode, tier, expiresAtUtc, nonce, kid, and records audit log.

import { createHash, randomBytes, sign as edSign, verify as edVerify } from 'node:crypto';
import { ensureLicenceKey, licenceKey, type Store } from './hub.mts';
import { keyIdOf } from './keys.mts';
import { mutate } from './ledger.mts';

export const MAP_OVERRIDE_DOMAIN = 'HNMO-MAP-OVERRIDE-V1\n';
export const CUSTOM_PACK_DOMAIN = 'HNMO-CUSTOM-PACK-V1\n';
export const PRESET_PACK_DOMAIN = 'HNMO-PRESET-PACK-V1\n';
export const MAX_MAP_OVERRIDE_BYTES = 32_768;
export const MAX_CUSTOM_CLIENT_SLICE_BYTES = 5_120;
export const MAX_CUSTOM_SERVER_BYTES = 16_384;
export const MAX_TILE_OPS_PER_MAP = 256;
export const MAX_OBJECT_OPS_PER_MAP = 128;
export const STUDIO_SIGNER_AUDIT_KEY = 'audit/studio-signer-v1';
export const STUDIO_PACK_STORAGE_PREFIX = 'studio-packs/';

/** Single source of truth for signing Studio packs (`keys/licence`, created atomically if absent). */
export async function resolveStudioPackSigningKey(store: Store): ReturnType<typeof ensureLicenceKey> {
  return ensureLicenceKey(store);
}

/** Single source of truth for verifying Studio packs (`keys/licence`, read-only; returns null when absent). */
export async function resolveStudioPackVerifyPublicKey(store: Store): Promise<string | null> {
  const key = await licenceKey(store);
  const pem = key?.publicPem?.trim() ?? '';
  return pem.length > 0 ? pem : null;
}

const HEX16_RE = /^[0-9a-f]{16}$/;
const HEX_RGB_RE = /^#[0-9a-fA-F]{6}$/;
const UNSAFE_TEXT_RE = /[<>]|[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069]/;
const FORBIDDEN_CODE_HOST_RE = /(?:github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org)/i;

export type TileOverrideFlag = 'safezone' | 'pk_free' | 'wall_blocked' | 'restore_vanilla';

export interface TileOverrideOp {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  flag: TileOverrideFlag;
  borderOnly?: boolean;
}

export interface ObjectOverrideOp {
  op: 'hide' | 'swap' | 'place';
  instanceRef: string;
  objectId: number;
  position?: { x: number; y: number; z: number };
  rotation?: { x: number; y: number; z: number };
  scale?: number;
  tintRgb?: string;
}

export interface MapOverrideInput {
  hostId: string;
  realmKey: string;
  seasonCode: string;
  tier: string;
  mapId: number;
  presetId: string;
  revision: number;
  expiresAtUtc: string;
  protectedTiles?: Array<{ x: number; y: number }>;
  tileOverrides: TileOverrideOp[];
  objectOverrides: ObjectOverrideOp[];
}

export interface CustomTitleEntry {
  sourceKind: 'reset_milestone' | 'weekly_top' | 'castle_siege_owner' | 'admin_manual';
  titleEn: string;
  titleVi: string;
}

export interface CustomMonsterEntry {
  monsterId: number;
  mapId: number;
  scale: number;
  spawnCount: number;
  glowTintRgb?: string;
  announceEn?: string;
  announceVi?: string;
}

export interface CustomPackInput {
  hostId: string;
  realmKey: string;
  seasonCode: string;
  tier: string;
  revision: number;
  expiresAtUtc: string;
  switches: Record<
    | 'custom:titles-and-crest-glow'
    | 'custom:shader-tint-reskin'
    | 'custom:monster-invasion-builder'
    | 'custom:map-weather-festival'
    | 'custom:rank-badge-and-rings',
    boolean
  >;
  titlesConfig: CustomTitleEntry[];
  tintsConfig: { presets: Array<{ itemGroup: number; itemNumber: number; baseTintRgb: string }> };
  weatherConfig: Array<{ mapId: number; weatherMode: 'none' | 'snow' | 'rain' | 'sunset' | 'night' | 'festival_lanterns'; intensity: number }>;
  monstersConfig: CustomMonsterEntry[];
}

export interface SignedStudioEnvelope<TPayload> {
  schemaVersion: 1;
  domain: 'HNMO-MAP-OVERRIDE-V1' | 'HNMO-CUSTOM-PACK-V1';
  kid: string;
  signatureBase64Url: string;
  payload: TPayload;
}

export interface StudioSignerAuditEntry {
  atUtc: string;
  actorHash: string;
  hostId: string;
  realmKey: string;
  domain: 'HNMO-MAP-OVERRIDE-V1' | 'HNMO-CUSTOM-PACK-V1';
  revision: number;
  byteSize: number;
  expiresAtUtc: string;
  nonce: string;
  kid: string;
}

function isClassic097d(seasonCode: string): boolean {
  const s = seasonCode.trim().toLowerCase();
  return s === 'classic-0.97d' || s === '0.97d' || s === 'classic';
}

function isSafeSingleLineText(text: string, minCp: number, maxCp: number): boolean {
  const trimmed = text.trim();
  const cpLen = [...trimmed].length;
  if (cpLen < minCp || cpLen > maxCp) return false;
  if (UNSAFE_TEXT_RE.test(trimmed) || FORBIDDEN_CODE_HOST_RE.test(trimmed)) return false;
  return true;
}

function isFiniteInRange(n: unknown, min: number, max: number): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
}

export function signMapOverridePack(params: {
  input: MapOverrideInput;
  privateKeyPem: string;
  publicKeyPem: string;
  now?: Date;
}):
  | { ok: true; envelope: SignedStudioEnvelope<Record<string, unknown>>; byteSize: number }
  | { ok: false; error: string } {
  const { input } = params;
  const hostId = input.hostId.trim().toLowerCase();
  if (!HEX16_RE.test(hostId)) return { ok: false, error: 'invalid_host_id' };
  if (!Number.isInteger(input.mapId) || input.mapId < 0 || input.mapId > 255) {
    return { ok: false, error: 'invalid_map_id' };
  }
  if (isClassic097d(input.seasonCode) && input.mapId > 16) {
    return { ok: false, error: 'classic_097d_map_id_forbidden' };
  }
  if (input.tileOverrides.length > MAX_TILE_OPS_PER_MAP) {
    return { ok: false, error: 'tile_ops_limit_exceeded' };
  }
  if (input.objectOverrides.length > MAX_OBJECT_OPS_PER_MAP) {
    return { ok: false, error: 'object_ops_limit_exceeded' };
  }

  const protectedTiles = input.protectedTiles ?? [];
  for (const t of input.tileOverrides) {
    if (
      !Number.isInteger(t.x1) || !Number.isInteger(t.y1) ||
      !Number.isInteger(t.x2) || !Number.isInteger(t.y2) ||
      t.x1 < 0 || t.y1 < 0 || t.x2 > 255 || t.y2 > 255 || t.x1 > t.x2 || t.y1 > t.y2
    ) {
      return { ok: false, error: 'invalid_tile_bounds' };
    }
    if (t.flag === 'wall_blocked') {
      for (const p of protectedTiles) {
        if (p.x >= t.x1 && p.x <= t.x2 && p.y >= t.y1 && p.y <= t.y2) {
          return { ok: false, error: 'protected_spawn_tile_walled' };
        }
      }
    }
  }

  for (const o of input.objectOverrides) {
    if (!Number.isInteger(o.objectId) || o.objectId < 0) {
      return { ok: false, error: 'invalid_object_id' };
    }
    if (o.scale !== undefined && !isFiniteInRange(o.scale, 0.25, 4.0)) {
      return { ok: false, error: 'invalid_object_scale' };
    }
    if (o.position) {
      if (
        !isFiniteInRange(o.position.x, 0, 25600) ||
        !isFiniteInRange(o.position.y, 0, 25600) ||
        !isFiniteInRange(o.position.z, -2000, 4000)
      ) {
        return { ok: false, error: 'invalid_object_position' };
      }
    }
    if (o.rotation) {
      if (
        !isFiniteInRange(o.rotation.x, -360, 360) ||
        !isFiniteInRange(o.rotation.y, -360, 360) ||
        !isFiniteInRange(o.rotation.z, -360, 360)
      ) {
        return { ok: false, error: 'invalid_object_rotation' };
      }
    }
    if (o.tintRgb !== undefined && !HEX_RGB_RE.test(o.tintRgb)) {
      return { ok: false, error: 'invalid_object_tint' };
    }
  }

  const now = params.now ?? new Date();
  const nonce = `n_${randomBytes(8).toString('hex')}`;
  const corePayload = {
    featureSwitch: 'map-studio:enabled',
    hostId,
    realmKey: input.realmKey.trim(),
    seasonCode: input.seasonCode.trim(),
    tier: input.tier.trim(),
    mapId: input.mapId,
    presetId: input.presetId.trim(),
    revision: input.revision,
    issuedAtUtc: now.toISOString(),
    expiresAtUtc: input.expiresAtUtc,
    nonce,
    tileOverrides: input.tileOverrides,
    objectOverrides: input.objectOverrides,
  };
  const sha256 = createHash('sha256').update(JSON.stringify(corePayload)).digest('hex');
  const payload = { ...corePayload, sha256 };

  const kid = keyIdOf(params.publicKeyPem);
  const signingBytes = Buffer.concat([
    Buffer.from(MAP_OVERRIDE_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(payload), 'utf8'),
  ]);
  const signatureBase64Url = edSign(null, signingBytes, params.privateKeyPem).toString('base64url');
  const envelope: SignedStudioEnvelope<Record<string, unknown>> = {
    schemaVersion: 1,
    domain: 'HNMO-MAP-OVERRIDE-V1',
    kid,
    signatureBase64Url,
    payload,
  };

  const byteSize = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
  if (byteSize >= MAX_MAP_OVERRIDE_BYTES) {
    return { ok: false, error: 'map_override_exceeds_32kb' };
  }

  return { ok: true, envelope, byteSize };
}

export function signCustomModulePack(params: {
  input: CustomPackInput;
  privateKeyPem: string;
  publicKeyPem: string;
  now?: Date;
}):
  | {
      ok: true;
      envelope: SignedStudioEnvelope<Record<string, unknown>>;
      clientSliceBytes: number;
      totalBytes: number;
    }
  | { ok: false; error: string } {
  const { input } = params;
  const hostId = input.hostId.trim().toLowerCase();
  if (!HEX16_RE.test(hostId)) return { ok: false, error: 'invalid_host_id' };

  for (const title of input.titlesConfig) {
    if (!isSafeSingleLineText(title.titleEn, 1, 24) || !isSafeSingleLineText(title.titleVi, 1, 24)) {
      return { ok: false, error: 'invalid_custom_title' };
    }
  }

  for (const w of input.weatherConfig) {
    if (isClassic097d(input.seasonCode) && w.mapId > 16) {
      return { ok: false, error: 'classic_097d_map_id_forbidden' };
    }
    if (!isFiniteInRange(w.intensity, 0.1, 1.0)) {
      return { ok: false, error: 'invalid_weather_intensity' };
    }
  }

  for (const m of input.monstersConfig) {
    if (!isFiniteInRange(m.scale, 1.0, 2.0)) {
      return { ok: false, error: 'invalid_monster_scale' };
    }
    if (!Number.isInteger(m.spawnCount) || m.spawnCount < 1 || m.spawnCount > 30) {
      return { ok: false, error: 'invalid_monster_spawn_count' };
    }
    if (isClassic097d(input.seasonCode) && m.mapId > 16) {
      return { ok: false, error: 'classic_097d_map_id_forbidden' };
    }
    if (m.announceEn && !isSafeSingleLineText(m.announceEn, 1, 160)) {
      return { ok: false, error: 'invalid_monster_announce' };
    }
    if (m.announceVi && !isSafeSingleLineText(m.announceVi, 1, 160)) {
      return { ok: false, error: 'invalid_monster_announce' };
    }
  }

  const clientSlice = {
    titlesConfig: input.titlesConfig,
    tintsConfig: input.tintsConfig,
    weatherConfig: input.weatherConfig,
  };
  const clientSliceBytes = Buffer.byteLength(JSON.stringify(clientSlice), 'utf8');
  if (clientSliceBytes > MAX_CUSTOM_CLIENT_SLICE_BYTES) {
    return { ok: false, error: 'client_slice_exceeds_5kb' };
  }

  const now = params.now ?? new Date();
  const nonce = `c_${randomBytes(8).toString('hex')}`;
  const corePayload = {
    hostId,
    realmKey: input.realmKey.trim(),
    seasonCode: input.seasonCode.trim(),
    tier: input.tier.trim(),
    revision: input.revision,
    issuedAtUtc: now.toISOString(),
    expiresAtUtc: input.expiresAtUtc,
    nonce,
    switches: input.switches,
    ...clientSlice,
    monstersConfig: input.monstersConfig,
  };
  const sha256 = createHash('sha256').update(JSON.stringify(corePayload)).digest('hex');
  const payload = { ...corePayload, sha256 };

  const kid = keyIdOf(params.publicKeyPem);
  const signingBytes = Buffer.concat([
    Buffer.from(CUSTOM_PACK_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(payload), 'utf8'),
  ]);
  const signatureBase64Url = edSign(null, signingBytes, params.privateKeyPem).toString('base64url');
  const envelope: SignedStudioEnvelope<Record<string, unknown>> = {
    schemaVersion: 1,
    domain: 'HNMO-CUSTOM-PACK-V1',
    kid,
    signatureBase64Url,
    payload,
  };

  const totalBytes = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
  if (totalBytes > MAX_CUSTOM_SERVER_BYTES) {
    return { ok: false, error: 'custom_pack_exceeds_16kb' };
  }

  return { ok: true, envelope, clientSliceBytes, totalBytes };
}

export function verifyStudioEnvelope(
  envelope: SignedStudioEnvelope<Record<string, unknown>>,
  expectedDomain: 'HNMO-MAP-OVERRIDE-V1' | 'HNMO-CUSTOM-PACK-V1',
  publicKeyPem: string,
  now: Date = new Date(),
): boolean {
  if (!envelope || typeof envelope !== 'object') {
    return false;
  }
  if (envelope.schemaVersion !== 1 || envelope.domain !== expectedDomain) {
    return false;
  }
  if (typeof envelope.kid !== 'string' || !envelope.kid.trim()) {
    return false;
  }
  if (typeof envelope.signatureBase64Url !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(envelope.signatureBase64Url)) {
    return false;
  }
  if (!envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)) {
    return false;
  }
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.trim()) {
    return false;
  }

  let expectedKid: string;
  try {
    expectedKid = keyIdOf(publicKeyPem);
  } catch {
    return false;
  }
  if (envelope.kid !== expectedKid) {
    return false;
  }

  const expiresRaw = envelope.payload.expiresAtUtc;
  if (typeof expiresRaw !== 'string' || !Number.isFinite(Date.parse(expiresRaw)) || Date.parse(expiresRaw) <= now.getTime()) {
    return false;
  }

  const sig = Buffer.from(envelope.signatureBase64Url, 'base64url');
  if (sig.length !== 64) {
    return false;
  }

  if (typeof envelope.payload.sha256 === 'string') {
    const core = { ...envelope.payload };
    delete core.sha256;
    const expectedSha = createHash('sha256').update(JSON.stringify(core)).digest('hex');
    if (envelope.payload.sha256 !== expectedSha) {
      return false;
    }
  }

  const prefix = expectedDomain === 'HNMO-MAP-OVERRIDE-V1' ? MAP_OVERRIDE_DOMAIN : CUSTOM_PACK_DOMAIN;
  const bytes = Buffer.concat([
    Buffer.from(prefix, 'utf8'),
    Buffer.from(JSON.stringify(envelope.payload), 'utf8'),
  ]);
  try {
    return edVerify(null, bytes, publicKeyPem, sig);
  } catch {
    return false;
  }
}

export async function recordStudioSignerAudit(
  store: Store,
  entry: StudioSignerAuditEntry,
): Promise<void> {
  await mutate<StudioSignerAuditEntry[], void>(store, STUDIO_SIGNER_AUDIT_KEY, async (cur) => {
    const list = Array.isArray(cur) ? cur : [];
    return { next: [entry, ...list].slice(0, 100), result: undefined };
  });
}
