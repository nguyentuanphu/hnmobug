// HUB-110-KEY-ROTATION: Dual-key (active + previous with explicit expiresAt grace window) verification
// for Hub HMAC-SHA256 secrets and Ed25519 signing keys. Unknown kid or expired previous key fails closed.
import { createHmac, sign as edSign, timingSafeEqual, verify as edVerify } from 'node:crypto';

export interface HmacKeySlot {
  kid: string;
  secret: string | Buffer;
}

export interface HmacPreviousKeySlot extends HmacKeySlot {
  expiresAt: string;
}

export interface HmacKeyRing {
  activeKey: HmacKeySlot;
  previousKey?: HmacPreviousKeySlot | null;
}

export interface Ed25519KeySlot {
  kid: string;
  publicKeyPem: string;
  privateKeyPem?: string;
}

export interface Ed25519PreviousKeySlot extends Ed25519KeySlot {
  expiresAt: string;
}

export interface Ed25519KeyRing {
  activeKey: Ed25519KeySlot;
  previousKey?: Ed25519PreviousKeySlot | null;
}

export type KeyVerifyFailureReason =
  | 'unknown_kid'
  | 'previous_key_expired'
  | 'invalid_signature'
  | 'malformed_signature';

export type KeyVerifyResult =
  | { ok: true; matchedKid: string; slot: 'active' | 'previous' }
  | { ok: false; reason: KeyVerifyFailureReason; status: 401 | 403 };

interface KeyRingBase<T extends { kid: string }, P extends T & { expiresAt: string }> {
  activeKey: T;
  previousKey?: P | null;
}

function isGraceValid(expiresAt: string, now: Date): boolean {
  const expMs = Date.parse(expiresAt);
  return Number.isFinite(expMs) && now.getTime() < expMs;
}

function resolveCandidateSlots<T extends { kid: string }, P extends T & { expiresAt: string }>(
  ring: KeyRingBase<T, P>,
  requestedKid?: string | null,
  now = new Date(),
): { ok: true; candidates: Array<{ slot: 'active' | 'previous'; key: T }> } | { ok: false; reason: KeyVerifyFailureReason; status: 401 } {
  const prev = ring.previousKey ?? null;
  if (typeof requestedKid === 'string' && requestedKid.length > 0) {
    if (requestedKid === ring.activeKey.kid) {
      return { ok: true, candidates: [{ slot: 'active', key: ring.activeKey }] };
    }
    if (prev && requestedKid === prev.kid) {
      if (!isGraceValid(prev.expiresAt, now)) {
        return { ok: false, reason: 'previous_key_expired', status: 401 };
      }
      return { ok: true, candidates: [{ slot: 'previous', key: prev }] };
    }
    return { ok: false, reason: 'unknown_kid', status: 401 };
  }

  const candidates: Array<{ slot: 'active' | 'previous'; key: T }> = [{ slot: 'active', key: ring.activeKey }];
  if (prev && isGraceValid(prev.expiresAt, now)) {
    candidates.push({ slot: 'previous', key: prev });
  }
  return { ok: true, candidates };
}

export function signWithHmacKeyRing(payload: string | Buffer, ring: HmacKeyRing): { kid: string; signatureHex: string } {
  const digest = createHmac('sha256', ring.activeKey.secret).update(payload).digest('hex');
  return { kid: ring.activeKey.kid, signatureHex: digest };
}

export function verifyWithHmacKeyRing(
  payload: string | Buffer,
  signatureHex: unknown,
  ring: HmacKeyRing,
  opts: { kid?: string | null; now?: Date } = {},
): KeyVerifyResult {
  if (typeof signatureHex !== 'string' || !/^[0-9a-f]{64}$/i.test(signatureHex)) {
    return { ok: false, reason: 'malformed_signature', status: 401 };
  }
  const now = opts.now ?? new Date();
  const selection = resolveCandidateSlots(ring, opts.kid, now);
  if (!selection.ok) return selection;

  const given = Buffer.from(signatureHex, 'hex');
  for (const candidate of selection.candidates) {
    const expected = createHmac('sha256', candidate.key.secret).update(payload).digest();
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      return { ok: true, matchedKid: candidate.key.kid, slot: candidate.slot };
    }
  }

  // If no kid was given and active failed while previous is expired, surface previous_key_expired if it would have matched.
  if (!opts.kid && ring.previousKey && !isGraceValid(ring.previousKey.expiresAt, now)) {
    const prevExpected = createHmac('sha256', ring.previousKey.secret).update(payload).digest();
    if (given.length === prevExpected.length && timingSafeEqual(given, prevExpected)) {
      return { ok: false, reason: 'previous_key_expired', status: 401 };
    }
  }

  return { ok: false, reason: 'invalid_signature', status: 403 };
}

export function signWithEd25519KeyRing(
  payload: string | Buffer,
  ring: Ed25519KeyRing,
): { kid: string; signatureBase64: string } {
  if (!ring.activeKey.privateKeyPem) {
    throw new Error('activeKey.privateKeyPem is required for signing');
  }
  const data = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  const sig = edSign(null, data, ring.activeKey.privateKeyPem).toString('base64');
  return { kid: ring.activeKey.kid, signatureBase64: sig };
}

export function verifyWithEd25519KeyRing(
  payload: string | Buffer,
  signatureBase64: unknown,
  ring: Ed25519KeyRing,
  opts: { kid?: string | null; now?: Date } = {},
): KeyVerifyResult {
  if (typeof signatureBase64 !== 'string' || !signatureBase64.trim()) {
    return { ok: false, reason: 'malformed_signature', status: 401 };
  }
  let sigBuf: Buffer;
  try {
    sigBuf = Buffer.from(signatureBase64, 'base64');
  } catch {
    return { ok: false, reason: 'malformed_signature', status: 401 };
  }
  if (sigBuf.length !== 64) {
    return { ok: false, reason: 'malformed_signature', status: 401 };
  }

  const now = opts.now ?? new Date();
  const selection = resolveCandidateSlots(ring, opts.kid, now);
  if (!selection.ok) return selection;

  const data = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  for (const candidate of selection.candidates) {
    if (edVerify(null, data, candidate.key.publicKeyPem, sigBuf)) {
      return { ok: true, matchedKid: candidate.key.kid, slot: candidate.slot };
    }
  }

  if (!opts.kid && ring.previousKey && !isGraceValid(ring.previousKey.expiresAt, now)) {
    if (edVerify(null, data, ring.previousKey.publicKeyPem, sigBuf)) {
      return { ok: false, reason: 'previous_key_expired', status: 401 };
    }
  }

  return { ok: false, reason: 'invalid_signature', status: 403 };
}
