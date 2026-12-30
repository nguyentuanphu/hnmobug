// HBX-AF-02 (Part 2): Global Anti-Cheat Reputation Feed Envelope (HNMO-REPUTATION-FEED-V1).
// Advisory-only anonymized HMAC-SHA256 fingerprint hashes, <= 30d TTL, ZERO raw PII,
// and ZERO proprietary detection scoring logic in public repo.

import { createHmac, sign as edSign, verify as edVerify } from 'node:crypto';
import { keyIdOf } from './keys.mts';

export const REPUTATION_FEED_DOMAIN = 'HNMO-REPUTATION-FEED-V1\n';
export const MAX_REPUTATION_FEED_TTL_DAYS = 30;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ReputationSignalCategory = 'packet_flood' | 'dupe_probe' | 'bot_spam';
export type ReputationSeverity = 'low' | 'medium' | 'high';
export type ReputationConfidenceBand = 'advisory' | 'moderate' | 'strong';

export interface ReputationFeedEntry {
  fingerprintHash: string;
  category: ReputationSignalCategory;
  severity: ReputationSeverity;
  confidenceBand: ReputationConfidenceBand;
  expiresAtUtc: string;
}

export interface ReputationFeedPayload {
  schemaVersion: 1;
  featureSwitch: 'hub-brain:anticheat-reputation-feed';
  issuedAtUtc: string;
  expiresAtUtc: string;
  appealPath: '/privacy/anticheat-objection';
  entries: ReputationFeedEntry[];
}

export interface SignedReputationFeedEnvelope {
  schemaVersion: 1;
  domain: 'HNMO-REPUTATION-FEED-V1';
  kid: string;
  signatureBase64Url: string;
  payload: ReputationFeedPayload;
}

export function hashReputationFingerprint(rawIdentifier: string, monthlySalt: string): string {
  return createHmac('sha256', monthlySalt).update(rawIdentifier.trim()).digest('hex');
}

export function signReputationFeed(params: {
  entries: ReputationFeedEntry[];
  ttlDays?: number;
  privateKeyPem: string;
  publicKeyPem: string;
  now?: Date;
}):
  | { ok: true; envelope: SignedReputationFeedEnvelope }
  | { ok: false; error: 'invalid_fingerprint_hash' | 'invalid_entry_expiry' | 'ttl_exceeds_30d' } {
  const now = params.now ?? new Date();
  const ttlDays = params.ttlDays ?? 14;
  if (ttlDays < 1 || ttlDays > MAX_REPUTATION_FEED_TTL_DAYS) {
    return { ok: false, error: 'ttl_exceeds_30d' };
  }

  const maxExpiryMs = now.getTime() + MAX_REPUTATION_FEED_TTL_DAYS * DAY_MS;
  for (const e of params.entries) {
    if (!SHA256_HEX_RE.test(e.fingerprintHash)) {
      return { ok: false, error: 'invalid_fingerprint_hash' };
    }
    const expMs = Date.parse(e.expiresAtUtc);
    if (!Number.isFinite(expMs) || expMs > maxExpiryMs) {
      return { ok: false, error: 'invalid_entry_expiry' };
    }
  }

  const payload: ReputationFeedPayload = {
    schemaVersion: 1,
    featureSwitch: 'hub-brain:anticheat-reputation-feed',
    issuedAtUtc: now.toISOString(),
    expiresAtUtc: new Date(now.getTime() + ttlDays * DAY_MS).toISOString(),
    appealPath: '/privacy/anticheat-objection',
    entries: params.entries,
  };

  const kid = keyIdOf(params.publicKeyPem);
  const bytes = Buffer.concat([
    Buffer.from(REPUTATION_FEED_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(payload), 'utf8'),
  ]);
  const signatureBase64Url = edSign(null, bytes, params.privateKeyPem).toString('base64url');

  return {
    ok: true,
    envelope: {
      schemaVersion: 1,
      domain: 'HNMO-REPUTATION-FEED-V1',
      kid,
      signatureBase64Url,
      payload,
    },
  };
}

export function verifyReputationFeed(
  envelope: SignedReputationFeedEnvelope,
  publicKeyPem: string,
): boolean {
  if (!envelope || envelope.domain !== 'HNMO-REPUTATION-FEED-V1' || !envelope.payload || !envelope.signatureBase64Url) {
    return false;
  }
  const bytes = Buffer.concat([
    Buffer.from(REPUTATION_FEED_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(envelope.payload), 'utf8'),
  ]);
  try {
    return edVerify(null, bytes, publicKeyPem, Buffer.from(envelope.signatureBase64Url, 'base64url'));
  } catch {
    return false;
  }
}
