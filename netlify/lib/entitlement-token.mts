// Hub-signed Brain entitlement token issuer, verifier, and bounded 72h offline grace evaluator.
import { createPrivateKey, createPublicKey, randomUUID, sign as edSign, verify as edVerify } from 'node:crypto';

export const ENTITLEMENT_TOKEN_DOMAIN = 'HNMO-BRAIN-ENTITLEMENT-V1\n';
export const MAX_OFFLINE_GRACE_SEC = 72 * 3600;
export const ENTITLEMENT_CLOCK_SKEW_SEC = 60;

export type EntitlementPlanTier = 'free' | 'starter' | 'pro' | 'enterprise';

export interface BrainEntitlementClaims {
  hostId: string;
  planTier: EntitlementPlanTier;
  maxRealms: number;
  enabledFeatures: string[];
  iat: number;
  exp: number;
  jti: string;
  keyId: string;
}

export type EntitlementVerifyResult =
  | { ok: true; state: 'active' | 'offline_grace'; graceRemainingSec: number; claims: BrainEntitlementClaims }
  | { ok: false; reason: 'malformed' | 'unknown_key' | 'bad_signature' | 'expired_beyond_grace' | 'future_iat' | 'invalid_claims' };

const VALID_TIERS = new Set<EntitlementPlanTier>(['free', 'starter', 'pro', 'enterprise']);

function isValidClaims(raw: unknown): raw is BrainEntitlementClaims {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as Partial<BrainEntitlementClaims>;
  return (
    typeof c.hostId === 'string' && c.hostId.length >= 4 && c.hostId.length <= 64
    && typeof c.planTier === 'string' && VALID_TIERS.has(c.planTier as EntitlementPlanTier)
    && typeof c.maxRealms === 'number' && Number.isInteger(c.maxRealms) && c.maxRealms >= 1 && c.maxRealms <= 100
    && Array.isArray(c.enabledFeatures) && c.enabledFeatures.every((f) => typeof f === 'string' && f.length > 0 && f.length <= 40)
    && typeof c.iat === 'number' && Number.isFinite(c.iat)
    && typeof c.exp === 'number' && Number.isFinite(c.exp) && c.exp > c.iat
    && typeof c.jti === 'string' && c.jti.length >= 8 && c.jti.length <= 64
    && typeof c.keyId === 'string' && /^[A-Za-z0-9._-]{4,64}$/.test(c.keyId)
  );
}

/** Issues a compact Ed25519-signed Brain entitlement token. */
export function issueEntitlementToken(
  input: Omit<BrainEntitlementClaims, 'iat' | 'exp' | 'jti'> & { ttlSec?: number; nowMs?: number; jti?: string },
  privateKeyPem: string,
): string {
  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const ttlSec = input.ttlSec ?? 3600;
  const claims: BrainEntitlementClaims = {
    hostId: input.hostId,
    planTier: input.planTier,
    maxRealms: input.maxRealms,
    enabledFeatures: [...input.enabledFeatures],
    iat: nowSec,
    exp: nowSec + ttlSec,
    jti: input.jti ?? randomUUID(),
    keyId: input.keyId,
  };
  if (!isValidClaims(claims)) throw new Error('invalid_entitlement_claims');

  const body = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const key = createPrivateKey(privateKeyPem);
  const sig = edSign(null, Buffer.from(`${ENTITLEMENT_TOKEN_DOMAIN}${body}`, 'utf8'), key).toString('base64url');
  return `${body}.${sig}`;
}

/**
 * Verifies an entitlement token against a `keyId -> publicKeyPem` keyring and evaluates
 * the bounded `<= 72h` offline grace window.
 */
export function verifyEntitlementToken(
  token: string,
  publicKeysById: Readonly<Record<string, string>>,
  options: { nowMs?: number; maxGraceSec?: number } = {},
): EntitlementVerifyResult {
  if (typeof token !== 'string' || !token.includes('.')) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  const [body, sigB64] = parts;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!isValidClaims(parsed)) return { ok: false, reason: 'invalid_claims' };

  const pubPem = publicKeysById[parsed.keyId];
  if (!pubPem) return { ok: false, reason: 'unknown_key' };

  let validSig = false;
  try {
    const pubKey = createPublicKey(pubPem);
    validSig = edVerify(
      null,
      Buffer.from(`${ENTITLEMENT_TOKEN_DOMAIN}${body}`, 'utf8'),
      pubKey,
      Buffer.from(sigB64, 'base64url'),
    );
  } catch {
    validSig = false;
  }
  if (!validSig) return { ok: false, reason: 'bad_signature' };

  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  if (parsed.iat > nowSec + ENTITLEMENT_CLOCK_SKEW_SEC) {
    return { ok: false, reason: 'future_iat' };
  }

  if (nowSec <= parsed.exp) {
    return { ok: true, state: 'active', graceRemainingSec: 0, claims: parsed };
  }

  const maxGrace = Math.min(options.maxGraceSec ?? MAX_OFFLINE_GRACE_SEC, MAX_OFFLINE_GRACE_SEC);
  const elapsedPastExp = nowSec - parsed.exp;
  if (elapsedPastExp <= maxGrace) {
    return {
      ok: true,
      state: 'offline_grace',
      graceRemainingSec: maxGrace - elapsedPastExp,
      claims: parsed,
    };
  }

  return { ok: false, reason: 'expired_beyond_grace' };
}

export const entitlementTokenGuard = {
  issueEntitlementToken,
  verifyEntitlementToken,
};
