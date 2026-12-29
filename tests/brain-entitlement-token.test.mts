import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import {
  MAX_OFFLINE_GRACE_SEC,
  issueEntitlementToken,
  verifyEntitlementToken,
} from '../netlify/lib/entitlement-token.mts';

test('entitlementTokenGuard verifies valid tokens, supports keyId rotation, and evaluates <=72h offline grace', () => {
  const k1 = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const k2 = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const keyring = { 'key-v1': k1.publicKey, 'key-v2': k2.publicKey };
  const t0 = 1_800_000_000_000;

  const token = issueEntitlementToken(
    {
      hostId: 'host-abc123',
      planTier: 'pro',
      maxRealms: 4,
      enabledFeatures: ['remote-seasons', 'rankings'],
      keyId: 'key-v2',
      ttlSec: 3600,
      nowMs: t0,
    },
    k2.privateKey,
  );

  const active = verifyEntitlementToken(token, keyring, { nowMs: t0 + 1800 * 1000 });
  assert.equal(active.ok, true);
  if (active.ok) {
    assert.equal(active.state, 'active');
    assert.equal(active.claims.planTier, 'pro');
  }

  // 12 hours past exp -> still within 72h offline grace warning state
  const grace = verifyEntitlementToken(token, keyring, { nowMs: t0 + (3600 + 12 * 3600) * 1000 });
  assert.equal(grace.ok, true);
  if (grace.ok) {
    assert.equal(grace.state, 'offline_grace');
    assert.equal(grace.graceRemainingSec, MAX_OFFLINE_GRACE_SEC - 12 * 3600);
  }

  // 72h + 1s past exp -> fails closed
  const expired = verifyEntitlementToken(token, keyring, { nowMs: t0 + (3600 + MAX_OFFLINE_GRACE_SEC + 1) * 1000 });
  assert.deepEqual(expired, { ok: false, reason: 'expired_beyond_grace' });
});

test('entitlementTokenGuard rejects tampered plan escalation and unknown keyId', () => {
  const k1 = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const t0 = 1_800_000_000_000;
  const token = issueEntitlementToken(
    {
      hostId: 'host-abc123',
      planTier: 'starter',
      maxRealms: 1,
      enabledFeatures: [],
      keyId: 'key-v1',
      ttlSec: 3600,
      nowMs: t0,
    },
    k1.privateKey,
  );

  const [body, sig] = token.split('.');
  const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
  parsed.planTier = 'enterprise';
  parsed.maxRealms = 99;
  const tamperedToken = `${Buffer.from(JSON.stringify(parsed), 'utf8').toString('base64url')}.${sig}`;

  assert.deepEqual(verifyEntitlementToken(tamperedToken, { 'key-v1': k1.publicKey }, { nowMs: t0 }), {
    ok: false,
    reason: 'bad_signature',
  });
  assert.deepEqual(verifyEntitlementToken(token, { 'key-other': k1.publicKey }, { nowMs: t0 }), {
    ok: false,
    reason: 'unknown_key',
  });
});
