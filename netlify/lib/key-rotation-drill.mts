// Zero-downtime dual-key signing & webhook secret rotation drill guard.
import { createHmac, createPrivateKey, createPublicKey, sign as edSign, timingSafeEqual, verify as edVerify } from 'node:crypto';

export type KeyPurpose = 'entitlement' | 'i514-poll' | 'webhook';

export interface AsymmetricKeySlot {
  keyId: string;
  publicKeyPem: string;
  retiredAtMs?: number;
  graceUntilMs?: number;
  revokedAtMs?: number;
}

export interface KeyRotationRing {
  purpose: KeyPurpose;
  activeKeyId: string;
  slots: Record<string, AsymmetricKeySlot>;
}

export function createKeyRing(purpose: KeyPurpose, activeKeyId: string, publicKeyPem: string): KeyRotationRing {
  return {
    purpose,
    activeKeyId,
    slots: {
      [activeKeyId]: { keyId: activeKeyId, publicKeyPem },
    },
  };
}

/** Rotates to a new active key while keeping the previous key valid for `graceWindowMs`. */
export function rotateKeyRing(
  ring: KeyRotationRing,
  newKeyId: string,
  newPublicKeyPem: string,
  graceWindowMs: number,
  nowMs = Date.now(),
): KeyRotationRing {
  const nextSlots: Record<string, AsymmetricKeySlot> = { ...ring.slots };
  const prev = nextSlots[ring.activeKeyId];
  if (prev && !prev.revokedAtMs) {
    nextSlots[ring.activeKeyId] = {
      ...prev,
      retiredAtMs: nowMs,
      graceUntilMs: nowMs + Math.max(0, graceWindowMs),
    };
  }
  nextSlots[newKeyId] = { keyId: newKeyId, publicKeyPem: newPublicKeyPem };
  return {
    purpose: ring.purpose,
    activeKeyId: newKeyId,
    slots: nextSlots,
  };
}

/** Emergency compromise revocation: cuts off `keyId` immediately with zero grace delay. */
export function revokeKey(ring: KeyRotationRing, keyId: string, nowMs = Date.now()): KeyRotationRing {
  const slot = ring.slots[keyId];
  if (!slot) return ring;
  return {
    ...ring,
    slots: {
      ...ring.slots,
      [keyId]: { ...slot, revokedAtMs: nowMs, graceUntilMs: nowMs },
    },
  };
}

/** Resolves a verifying public key if active or within non-revoked grace window. */
export function resolveVerifyingKey(
  ring: KeyRotationRing,
  keyId: string,
  nowMs = Date.now(),
): { ok: true; publicKeyPem: string } | { ok: false; reason: 'unknown_key' | 'key_revoked' | 'grace_expired' } {
  const slot = ring.slots[keyId];
  if (!slot) return { ok: false, reason: 'unknown_key' };
  if (typeof slot.revokedAtMs === 'number' && nowMs >= slot.revokedAtMs) {
    return { ok: false, reason: 'key_revoked' };
  }
  if (typeof slot.graceUntilMs === 'number' && nowMs > slot.graceUntilMs) {
    return { ok: false, reason: 'grace_expired' };
  }
  return { ok: true, publicKeyPem: slot.publicKeyPem };
}

export function signWithPurposeKey(purpose: KeyPurpose, keyId: string, payload: string, privateKeyPem: string): string {
  const msg = Buffer.from(`${purpose}\n${keyId}\n${payload}`, 'utf8');
  return edSign(null, msg, createPrivateKey(privateKeyPem)).toString('base64url');
}

export function verifyWithKeyRing(
  ring: KeyRotationRing,
  keyId: string,
  payload: string,
  signatureB64: string,
  nowMs = Date.now(),
): { ok: true } | { ok: false; reason: 'unknown_key' | 'key_revoked' | 'grace_expired' | 'bad_signature' } {
  const resolved = resolveVerifyingKey(ring, keyId, nowMs);
  if (!resolved.ok) return resolved;
  const msg = Buffer.from(`${ring.purpose}\n${keyId}\n${payload}`, 'utf8');
  try {
    const valid = edVerify(null, msg, createPublicKey(resolved.publicKeyPem), Buffer.from(signatureB64, 'base64url'));
    return valid ? { ok: true } : { ok: false, reason: 'bad_signature' };
  } catch {
    return { ok: false, reason: 'bad_signature' };
  }
}

/** Dual-secret HMAC rotation check for webhook secrets with emergency revocation support. */
export function verifyDualSecretHmac(
  payload: string,
  hexSig: string,
  secrets: { active: string; previous?: string; previousGraceUntilMs?: number; revokedSecrets?: ReadonlySet<string> },
  nowMs = Date.now(),
): boolean {
  if (!/^[a-f0-9]{64}$/i.test(hexSig)) return false;
  const given = Buffer.from(hexSig, 'hex');
  const candidates: string[] = [];
  if (secrets.active && !secrets.revokedSecrets?.has(secrets.active)) {
    candidates.push(secrets.active);
  }
  if (
    secrets.previous
    && !secrets.revokedSecrets?.has(secrets.previous)
    && (secrets.previousGraceUntilMs === undefined || nowMs <= secrets.previousGraceUntilMs)
  ) {
    candidates.push(secrets.previous);
  }
  return candidates.some((secret) => {
    const expected = createHmac('sha256', secret).update(payload, 'utf8').digest();
    return timingSafeEqual(expected, given);
  });
}

export const keyRotationDrillGuard = {
  createKeyRing,
  rotateKeyRing,
  revokeKey,
  resolveVerifyingKey,
  signWithPurposeKey,
  verifyWithKeyRing,
  verifyDualSecretHmac,
};
