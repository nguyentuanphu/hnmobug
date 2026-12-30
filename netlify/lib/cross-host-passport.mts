// Pure-Node Ed25519 Cross-Host Character Passport signer & verifier (HNMO-CROSS-HOST-PASSPORT-V1).
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';

export const CROSS_HOST_PASSPORT_DOMAIN = 'HNMO-CROSS-HOST-PASSPORT-V1\n';
export const CROSS_HOST_KEY_DOMAIN_PREFIX = 'HNMO-CROSS-HOST-';
export const MAX_PASSPORT_PAYLOAD_BYTES = 5120;
export const MIN_PASSPORT_TTL_SECONDS = 300;
export const MAX_PASSPORT_TTL_SECONDS = 600;

export type PassportClassCode = 'DW' | 'DK' | 'ELF' | 'MG' | 'DL' | 'SUM' | 'RF';
export type PassportRealmKind = 's6' | 's9' | 'arena' | 'classic';
export type PassportBracketPool = 'modern_open' | 'classic_only';
export type PassportRulesMode = 'equalized' | 'capped_open';

export interface AppearanceSnapshot {
  bodyModelId: number;
  hairStyleId: number;
  hairColorId: number;
  skinToneId: number;
  wingVisualGroup: number | null;
  wingVisualIndex: number | null;
  wingVisualLevel: number | null;
  mountVisualId: number | null;
  petVisualId: number | null;
  armorSetPreviewIds: number[];
}

export interface StatsSnapshot {
  level: number;
  masterLevel: number;
  strength: number;
  agility: number;
  vitality: number;
  energy: number;
  command: number;
  totalAllocated: number;
  maxHp: number;
  maxMp: number;
  maxSd: number;
  maxAg: number;
}

export interface EquippedItemDescriptor {
  slot: number;
  itemGroup: number;
  itemIndex: number;
  level: number;
  skill: boolean;
  luck: boolean;
  optionLevel: number;
  excellentOptionMask: number;
  ancientSetId: number;
  socketOptionIds: number[];
  harmonyOptionId: number;
  harmonyLevel: number;
}

export interface CrossHostPassportPayload {
  schemaVersion: 1;
  maxPayloadBytes: 5120;
  passportId: string;
  jti: string;
  displayName: string;
  hostTag: string;
  renderedLabel: string;
  classCode: PassportClassCode;
  classEvolutionTier: 0 | 1 | 2;
  realmKind: PassportRealmKind;
  bracketPool: PassportBracketPool;
  rulesMode: PassportRulesMode;
  targetVenueId: string;
  mode: 'read_only_one_way';
  read_only_one_way: true;
  writeBackToOriginDb: false;
  appearance: AppearanceSnapshot;
  stats: StatsSnapshot;
  equippedItems: EquippedItemDescriptor[];
}

export interface PassportSignatureEnvelope {
  domain: 'HNMO-CROSS-HOST-PASSPORT-V1\n';
  algorithm: 'Ed25519';
  kid: string;
  issuedAtUtc: string;
  expiresAtUtc: string;
  ttlSeconds: number;
  payloadSha256: string;
  signature: string;
}

export interface SignedCrossHostPassport extends CrossHostPassportPayload {
  signatureEnvelope: PassportSignatureEnvelope;
}

export type CrossHostKeyringEntry =
  | string
  | {
      publicKeyPem: string;
      keyDomain?: string;
    };

export interface PassportReplayGuard {
  /** Atomically records passportId + jti if unused; returns false if either was already consumed. */
  consume(passportId: string, jti: string, expiresAtMs: number, nowMs: number): boolean;
}

export class InMemoryPassportReplayGuard implements PassportReplayGuard {
  private readonly usedPassportIds = new Map<string, number>();
  private readonly usedJtis = new Map<string, number>();

  private prune(nowMs: number): void {
    for (const [id, exp] of this.usedPassportIds) {
      if (exp <= nowMs) this.usedPassportIds.delete(id);
    }
    for (const [jti, exp] of this.usedJtis) {
      if (exp <= nowMs) this.usedJtis.delete(jti);
    }
  }

  consume(passportId: string, jti: string, expiresAtMs: number, nowMs: number): boolean {
    this.prune(nowMs);
    if (this.usedPassportIds.has(passportId) || this.usedJtis.has(jti)) {
      return false;
    }
    this.usedPassportIds.set(passportId, expiresAtMs);
    this.usedJtis.set(jti, expiresAtMs);
    return true;
  }
}

export type PassportVerifyFailureReason =
  | 'payload_too_large'
  | 'malformed'
  | 'invalid_passport'
  | 'invalid_envelope'
  | 'unknown_kid'
  | 'key_domain_mismatch'
  | 'payload_hash_mismatch'
  | 'bad_signature'
  | 'expired'
  | 'venue_mismatch'
  | 'replayed';

export type PassportVerifyResult =
  | { ok: true; passport: SignedCrossHostPassport }
  | { ok: false; reason: PassportVerifyFailureReason };

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DISPLAY_NAME_RE = /^[A-Za-z0-9_-]{2,16}$/;
const HOST_TAG_RE = /^[A-Z0-9][A-Z0-9-]{1,11}$/;
const RENDERED_LABEL_RE = /^[A-Za-z0-9_-]{2,16} \[[A-Z0-9][A-Z0-9-]{1,11}\]$/;
const TARGET_VENUE_RE = /^[a-z0-9][a-z0-9_-]{2,47}$/;
const KID_RE = /^[a-z0-9][a-z0-9._-]{2,47}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SIG_B64URL_RE = /^[A-Za-z0-9_-]{86,88}$/;

const VALID_CLASSES = new Set<PassportClassCode>(['DW', 'DK', 'ELF', 'MG', 'DL', 'SUM', 'RF']);
const CLASSIC_CLASSES = new Set<PassportClassCode>(['DW', 'DK', 'ELF', 'MG']);
const VALID_REALMS = new Set<PassportRealmKind>(['s6', 's9', 'arena', 'classic']);
const VALID_BRACKETS = new Set<PassportBracketPool>(['modern_open', 'classic_only']);
const VALID_RULES = new Set<PassportRulesMode>(['equalized', 'capped_open']);
const FORBIDDEN_KEY_PREFIXES = ['b1-', 'b2-', 'hvr-', 'brain-', 'feature-policy-', 'remote-admin-'];

function isIntInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

function isNullableIntInRange(v: unknown, min: number, max: number): v is number | null {
  return v === null || isIntInRange(v, min, max);
}

function hasExactKeys(obj: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(obj);
  if (keys.length !== expected.length) return false;
  for (const k of expected) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) return false;
  }
  return true;
}

function isValidAppearance(raw: unknown): raw is AppearanceSnapshot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const a = raw as Record<string, unknown>;
  if (!hasExactKeys(a, [
    'bodyModelId', 'hairStyleId', 'hairColorId', 'skinToneId',
    'wingVisualGroup', 'wingVisualIndex', 'wingVisualLevel',
    'mountVisualId', 'petVisualId', 'armorSetPreviewIds',
  ])) return false;
  if (!isIntInRange(a.bodyModelId, 0, 65535)) return false;
  if (!isIntInRange(a.hairStyleId, 0, 255)) return false;
  if (!isIntInRange(a.hairColorId, 0, 255)) return false;
  if (!isIntInRange(a.skinToneId, 0, 63)) return false;
  if (!isNullableIntInRange(a.wingVisualGroup, 0, 15)) return false;
  if (!isNullableIntInRange(a.wingVisualIndex, 0, 511)) return false;
  if (!isNullableIntInRange(a.wingVisualLevel, 0, 15)) return false;
  if (!isNullableIntInRange(a.mountVisualId, 0, 511)) return false;
  if (!isNullableIntInRange(a.petVisualId, 0, 511)) return false;
  if (!Array.isArray(a.armorSetPreviewIds) || a.armorSetPreviewIds.length > 5) return false;
  return a.armorSetPreviewIds.every((id) => isIntInRange(id, 0, 511));
}

function isValidStats(raw: unknown): raw is StatsSnapshot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const s = raw as Record<string, unknown>;
  if (!hasExactKeys(s, [
    'level', 'masterLevel', 'strength', 'agility', 'vitality', 'energy', 'command',
    'totalAllocated', 'maxHp', 'maxMp', 'maxSd', 'maxAg',
  ])) return false;
  return (
    isIntInRange(s.level, 1, 400) &&
    isIntInRange(s.masterLevel, 0, 1000) &&
    isIntInRange(s.strength, 0, 65535) &&
    isIntInRange(s.agility, 0, 65535) &&
    isIntInRange(s.vitality, 0, 65535) &&
    isIntInRange(s.energy, 0, 65535) &&
    isIntInRange(s.command, 0, 65535) &&
    isIntInRange(s.totalAllocated, 0, 327675) &&
    isIntInRange(s.maxHp, 1, 10000000) &&
    isIntInRange(s.maxMp, 0, 10000000) &&
    isIntInRange(s.maxSd, 0, 10000000) &&
    isIntInRange(s.maxAg, 0, 10000000)
  );
}

function isValidEquippedItem(raw: unknown): raw is EquippedItemDescriptor {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const item = raw as Record<string, unknown>;
  if (!hasExactKeys(item, [
    'slot', 'itemGroup', 'itemIndex', 'level', 'skill', 'luck',
    'optionLevel', 'excellentOptionMask', 'ancientSetId',
    'socketOptionIds', 'harmonyOptionId', 'harmonyLevel',
  ])) return false;
  if (!isIntInRange(item.slot, 0, 11)) return false;
  if (!isIntInRange(item.itemGroup, 0, 15)) return false;
  if (!isIntInRange(item.itemIndex, 0, 511)) return false;
  if (!isIntInRange(item.level, 0, 15)) return false;
  if (typeof item.skill !== 'boolean' || typeof item.luck !== 'boolean') return false;
  if (!isIntInRange(item.optionLevel, 0, 7)) return false;
  if (!isIntInRange(item.excellentOptionMask, 0, 63)) return false;
  if (!isIntInRange(item.ancientSetId, 0, 255)) return false;
  if (!Array.isArray(item.socketOptionIds) || item.socketOptionIds.length > 5) return false;
  if (!item.socketOptionIds.every((id) => isIntInRange(id, 0, 255))) return false;
  if (!isIntInRange(item.harmonyOptionId, 0, 255)) return false;
  if (!isIntInRange(item.harmonyLevel, 0, 15)) return false;
  return true;
}

function isValidPassportPayload(raw: unknown): raw is CrossHostPassportPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const p = raw as Record<string, unknown>;
  if (p.schemaVersion !== 1) return false;
  if (p.maxPayloadBytes !== MAX_PASSPORT_PAYLOAD_BYTES) return false;
  if (typeof p.passportId !== 'string' || !UUID_V4_RE.test(p.passportId)) return false;
  if (typeof p.jti !== 'string' || !UUID_V4_RE.test(p.jti)) return false;
  if (typeof p.displayName !== 'string' || !DISPLAY_NAME_RE.test(p.displayName)) return false;
  if (typeof p.hostTag !== 'string' || !HOST_TAG_RE.test(p.hostTag)) return false;
  if (typeof p.renderedLabel !== 'string' || !RENDERED_LABEL_RE.test(p.renderedLabel)) return false;
  if (p.renderedLabel !== `${p.displayName} [${p.hostTag}]`) return false;
  if (typeof p.classCode !== 'string' || !VALID_CLASSES.has(p.classCode as PassportClassCode)) return false;
  if (!isIntInRange(p.classEvolutionTier, 0, 2)) return false;
  if (typeof p.realmKind !== 'string' || !VALID_REALMS.has(p.realmKind as PassportRealmKind)) return false;
  if (typeof p.bracketPool !== 'string' || !VALID_BRACKETS.has(p.bracketPool as PassportBracketPool)) return false;
  if (p.realmKind === 'classic') {
    if (p.bracketPool !== 'classic_only' || !CLASSIC_CLASSES.has(p.classCode as PassportClassCode)) return false;
  }
  if (typeof p.rulesMode !== 'string' || !VALID_RULES.has(p.rulesMode as PassportRulesMode)) return false;
  if (typeof p.targetVenueId !== 'string' || !TARGET_VENUE_RE.test(p.targetVenueId)) return false;
  // Hard anti-dupe invariants: strictly read-only one-way, never write back to origin DB.
  if (p.mode !== 'read_only_one_way') return false;
  if (p.read_only_one_way !== true) return false;
  if (p.writeBackToOriginDb !== false) return false;
  if (!isValidAppearance(p.appearance)) return false;
  if (!isValidStats(p.stats)) return false;
  if (!Array.isArray(p.equippedItems) || p.equippedItems.length > 12) return false;
  if (!p.equippedItems.every((item) => isValidEquippedItem(item))) return false;
  return true;
}

function canonicalPayloadBytes(payload: CrossHostPassportPayload): Buffer {
  const ordered: CrossHostPassportPayload = {
    schemaVersion: payload.schemaVersion,
    maxPayloadBytes: payload.maxPayloadBytes,
    passportId: payload.passportId,
    jti: payload.jti,
    displayName: payload.displayName,
    hostTag: payload.hostTag,
    renderedLabel: payload.renderedLabel,
    classCode: payload.classCode,
    classEvolutionTier: payload.classEvolutionTier,
    realmKind: payload.realmKind,
    bracketPool: payload.bracketPool,
    rulesMode: payload.rulesMode,
    targetVenueId: payload.targetVenueId,
    mode: payload.mode,
    read_only_one_way: payload.read_only_one_way,
    writeBackToOriginDb: payload.writeBackToOriginDb,
    appearance: payload.appearance,
    stats: payload.stats,
    equippedItems: payload.equippedItems,
  };
  return Buffer.from(JSON.stringify(ordered), 'utf8');
}

function passportSigningInput(payloadBytes: Buffer, envelopeMeta: { kid: string; issuedAtUtc: string; expiresAtUtc: string; ttlSeconds: number; payloadSha256: string }): Buffer {
  const metaJson = JSON.stringify({
    domain: CROSS_HOST_PASSPORT_DOMAIN,
    algorithm: 'Ed25519',
    kid: envelopeMeta.kid,
    issuedAtUtc: envelopeMeta.issuedAtUtc,
    expiresAtUtc: envelopeMeta.expiresAtUtc,
    ttlSeconds: envelopeMeta.ttlSeconds,
    payloadSha256: envelopeMeta.payloadSha256,
  });
  return Buffer.concat([
    Buffer.from(CROSS_HOST_PASSPORT_DOMAIN, 'utf8'),
    payloadBytes,
    Buffer.from('\n', 'utf8'),
    Buffer.from(metaJson, 'utf8'),
  ]);
}

function isIsolatedCrossHostKid(kid: string): boolean {
  const lower = kid.toLowerCase();
  return !FORBIDDEN_KEY_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function signCrossHostPassport(
  payload: CrossHostPassportPayload,
  options: {
    privateKeyPem: string;
    kid: string;
    keyDomain?: string;
    issuedAtMs?: number;
    ttlSeconds?: number;
  },
): SignedCrossHostPassport {
  if (!isValidPassportPayload(payload)) {
    throw new Error('invalid_passport');
  }
  if (!KID_RE.test(options.kid) || !isIsolatedCrossHostKid(options.kid)) {
    throw new Error('key_domain_mismatch');
  }
  if (options.keyDomain !== undefined && !options.keyDomain.startsWith(CROSS_HOST_KEY_DOMAIN_PREFIX)) {
    throw new Error('key_domain_mismatch');
  }

  const ttlSeconds = options.ttlSeconds ?? MIN_PASSPORT_TTL_SECONDS;
  if (!isIntInRange(ttlSeconds, MIN_PASSPORT_TTL_SECONDS, MAX_PASSPORT_TTL_SECONDS)) {
    throw new Error('invalid_ttl');
  }

  const issuedAtMs = options.issuedAtMs ?? Date.now();
  const expiresAtMs = issuedAtMs + ttlSeconds * 1000;
  const issuedAtUtc = new Date(issuedAtMs).toISOString();
  const expiresAtUtc = new Date(expiresAtMs).toISOString();

  const payloadBytes = canonicalPayloadBytes(payload);
  const payloadSha256 = createHash('sha256').update(payloadBytes).digest('hex');
  const signingInput = passportSigningInput(payloadBytes, {
    kid: options.kid,
    issuedAtUtc,
    expiresAtUtc,
    ttlSeconds,
    payloadSha256,
  });
  const signature = edSign(null, signingInput, createPrivateKey(options.privateKeyPem)).toString('base64url');

  const signed: SignedCrossHostPassport = {
    ...payload,
    signatureEnvelope: {
      domain: CROSS_HOST_PASSPORT_DOMAIN,
      algorithm: 'Ed25519',
      kid: options.kid,
      issuedAtUtc,
      expiresAtUtc,
      ttlSeconds,
      payloadSha256,
      signature,
    },
  };

  if (Buffer.byteLength(JSON.stringify(signed), 'utf8') > MAX_PASSPORT_PAYLOAD_BYTES) {
    throw new Error('payload_too_large');
  }
  return signed;
}

export function verifyCrossHostPassport(
  rawOrPassport: unknown,
  publicKeysByKid: Readonly<Record<string, CrossHostKeyringEntry>>,
  replayGuard?: PassportReplayGuard,
  options: { nowMs?: number; expectedVenueId?: string } = {},
): PassportVerifyResult {
  let parsed: unknown = rawOrPassport;

  if (typeof rawOrPassport === 'string') {
    if (Buffer.byteLength(rawOrPassport, 'utf8') > MAX_PASSPORT_PAYLOAD_BYTES) {
      return { ok: false, reason: 'payload_too_large' };
    }
    try {
      parsed = JSON.parse(rawOrPassport);
    } catch {
      return { ok: false, reason: 'malformed' };
    }
  } else if (rawOrPassport instanceof Uint8Array) {
    if (rawOrPassport.byteLength > MAX_PASSPORT_PAYLOAD_BYTES) {
      return { ok: false, reason: 'payload_too_large' };
    }
    try {
      parsed = JSON.parse(Buffer.from(rawOrPassport).toString('utf8'));
    } catch {
      return { ok: false, reason: 'malformed' };
    }
  } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    if (Buffer.byteLength(JSON.stringify(parsed), 'utf8') > MAX_PASSPORT_PAYLOAD_BYTES) {
      return { ok: false, reason: 'payload_too_large' };
    }
  } else {
    return { ok: false, reason: 'malformed' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'malformed' };
  }

  const record = parsed as Record<string, unknown>;
  const { signatureEnvelope, ...rest } = record;
  if (!hasExactKeys(record, [
    'schemaVersion', 'maxPayloadBytes', 'passportId', 'jti', 'displayName', 'hostTag',
    'renderedLabel', 'classCode', 'classEvolutionTier', 'realmKind', 'bracketPool',
    'rulesMode', 'targetVenueId', 'mode', 'read_only_one_way', 'writeBackToOriginDb',
    'appearance', 'stats', 'equippedItems', 'signatureEnvelope',
  ])) {
    return { ok: false, reason: 'invalid_passport' };
  }

  if (!isValidPassportPayload(rest)) {
    return { ok: false, reason: 'invalid_passport' };
  }

  if (options.expectedVenueId !== undefined && rest.targetVenueId !== options.expectedVenueId) {
    return { ok: false, reason: 'venue_mismatch' };
  }

  if (!signatureEnvelope || typeof signatureEnvelope !== 'object' || Array.isArray(signatureEnvelope)) {
    return { ok: false, reason: 'invalid_envelope' };
  }
  const env = signatureEnvelope as Record<string, unknown>;
  if (!hasExactKeys(env, [
    'domain', 'algorithm', 'kid', 'issuedAtUtc', 'expiresAtUtc',
    'ttlSeconds', 'payloadSha256', 'signature',
  ])) {
    return { ok: false, reason: 'invalid_envelope' };
  }

  if (env.domain !== CROSS_HOST_PASSPORT_DOMAIN) return { ok: false, reason: 'key_domain_mismatch' };
  if (env.algorithm !== 'Ed25519') return { ok: false, reason: 'invalid_envelope' };
  if (typeof env.kid !== 'string' || !KID_RE.test(env.kid)) return { ok: false, reason: 'invalid_envelope' };
  if (!isIsolatedCrossHostKid(env.kid)) return { ok: false, reason: 'key_domain_mismatch' };
  if (!isIntInRange(env.ttlSeconds, MIN_PASSPORT_TTL_SECONDS, MAX_PASSPORT_TTL_SECONDS)) {
    return { ok: false, reason: 'invalid_envelope' };
  }
  if (typeof env.issuedAtUtc !== 'string' || typeof env.expiresAtUtc !== 'string') {
    return { ok: false, reason: 'invalid_envelope' };
  }
  const issuedAtMs = Date.parse(env.issuedAtUtc);
  const expiresAtMs = Date.parse(env.expiresAtUtc);
  if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresAtMs)) {
    return { ok: false, reason: 'invalid_envelope' };
  }
  if (expiresAtMs - issuedAtMs !== env.ttlSeconds * 1000) {
    return { ok: false, reason: 'invalid_envelope' };
  }
  if (typeof env.payloadSha256 !== 'string' || !SHA256_RE.test(env.payloadSha256)) {
    return { ok: false, reason: 'invalid_envelope' };
  }
  if (typeof env.signature !== 'string' || !SIG_B64URL_RE.test(env.signature)) {
    return { ok: false, reason: 'invalid_envelope' };
  }

  const keyEntry = publicKeysByKid[env.kid];
  if (!keyEntry) return { ok: false, reason: 'unknown_kid' };

  const publicKeyPem = typeof keyEntry === 'string' ? keyEntry : keyEntry.publicKeyPem;
  const keyDomain = typeof keyEntry === 'string' ? undefined : keyEntry.keyDomain;
  if (keyDomain !== undefined && !keyDomain.startsWith(CROSS_HOST_KEY_DOMAIN_PREFIX)) {
    return { ok: false, reason: 'key_domain_mismatch' };
  }

  const payloadBytes = canonicalPayloadBytes(rest);
  const actualSha256 = createHash('sha256').update(payloadBytes).digest('hex');
  if (actualSha256 !== env.payloadSha256) {
    return { ok: false, reason: 'payload_hash_mismatch' };
  }

  const signingInput = passportSigningInput(payloadBytes, {
    kid: env.kid,
    issuedAtUtc: env.issuedAtUtc,
    expiresAtUtc: env.expiresAtUtc,
    ttlSeconds: env.ttlSeconds,
    payloadSha256: env.payloadSha256,
  });

  let sigValid = false;
  try {
    sigValid = edVerify(null, signingInput, createPublicKey(publicKeyPem), Buffer.from(env.signature, 'base64url'));
  } catch {
    sigValid = false;
  }
  if (!sigValid) {
    return { ok: false, reason: 'bad_signature' };
  }

  const nowMs = options.nowMs ?? Date.now();
  if (expiresAtMs <= nowMs) {
    return { ok: false, reason: 'expired' };
  }

  if (replayGuard && !replayGuard.consume(rest.passportId, rest.jti, expiresAtMs, nowMs)) {
    return { ok: false, reason: 'replayed' };
  }

  return { ok: true, passport: parsed as SignedCrossHostPassport };
}
