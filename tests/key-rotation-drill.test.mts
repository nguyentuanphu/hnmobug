import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import {
  createKeyRing,
  revokeKey,
  rotateKeyRing,
  signWithPurposeKey,
  verifyDualSecretHmac,
  verifyWithKeyRing,
} from '../netlify/lib/key-rotation-drill.mts';

test('Dual-key rotation accepts active and previous during grace, rejects post-grace and unknown keyId', () => {
  const k1 = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const k2 = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const t0 = 1_800_000_000_000;
  let ring = createKeyRing('entitlement', 'k1', k1.publicKey);
  const sig1 = signWithPurposeKey('entitlement', 'k1', 'host=h1', k1.privateKey);

  // Rotate to k2 with 60s grace window
  ring = rotateKeyRing(ring, 'k2', k2.publicKey, 60_000, t0);
  const sig2 = signWithPurposeKey('entitlement', 'k2', 'host=h1', k2.privateKey);

  // During grace window: both k1 and k2 verify
  assert.deepEqual(verifyWithKeyRing(ring, 'k1', 'host=h1', sig1, t0 + 30_000), { ok: true });
  assert.deepEqual(verifyWithKeyRing(ring, 'k2', 'host=h1', sig2, t0 + 30_000), { ok: true });

  // After grace window: k1 fails closed, k2 succeeds
  assert.deepEqual(verifyWithKeyRing(ring, 'k1', 'host=h1', sig1, t0 + 60_001), { ok: false, reason: 'grace_expired' });
  assert.deepEqual(verifyWithKeyRing(ring, 'k2', 'host=h1', sig2, t0 + 60_001), { ok: true });

  // Unknown keyId refused
  assert.deepEqual(verifyWithKeyRing(ring, 'k-unknown', 'host=h1', sig2, t0), { ok: false, reason: 'unknown_key' });
});

test('Emergency revokeKey cuts off compromised key immediately and dual-secret HMAC respects grace/revocation', () => {
  const k1 = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const k2 = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const t0 = 1_800_000_000_000;
  let ring = createKeyRing('i514-poll', 'k1', k1.publicKey);
  ring = rotateKeyRing(ring, 'k2', k2.publicKey, 600_000, t0);
  const sig1 = signWithPurposeKey('i514-poll', 'k1', 'cmd=notice', k1.privateKey);

  // Emergency revoke k1 within grace window -> immediate zero-grace refusal
  ring = revokeKey(ring, 'k1', t0 + 5_000);
  assert.deepEqual(verifyWithKeyRing(ring, 'k1', 'cmd=notice', sig1, t0 + 5_000), { ok: false, reason: 'key_revoked' });

  // Dual-secret webhook HMAC check
  const active = 'whsec_active_123456';
  const previous = 'whsec_prev_654321';
  const sigPrev = createHmac('sha256', previous).update('evt=1', 'utf8').digest('hex');
  assert.equal(verifyDualSecretHmac('evt=1', sigPrev, { active, previous, previousGraceUntilMs: t0 + 10_000 }, t0 + 5_000), true);
  assert.equal(verifyDualSecretHmac('evt=1', sigPrev, { active, previous, previousGraceUntilMs: t0 + 10_000 }, t0 + 10_001), false);
  assert.equal(
    verifyDualSecretHmac('evt=1', sigPrev, { active, previous, revokedSecrets: new Set([previous]) }, t0),
    false,
  );
});
