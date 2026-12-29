// HUB-110-KEY-ROTATION: Dual-key (active + previous with expiresAt grace window) conformance tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign as edSign } from 'node:crypto';
import {
  signWithEd25519KeyRing,
  signWithHmacKeyRing,
  verifyWithEd25519KeyRing,
  verifyWithHmacKeyRing,
  type Ed25519KeyRing,
  type HmacKeyRing,
} from '../netlify/lib/key-rotation.mts';

test('HUB-110-KEY-ROTATION HMAC-SHA256: active key, previous key within grace, expired previous key, unknown kid, and tamper rejection', () => {
  const now = new Date('2026-12-29T12:00:00.000Z');
  const graceEnd = new Date(now.getTime() + 3600_000).toISOString();
  const prevSecret = 'prev-hmac-secret-0123456789abcdef0123';
  const activeSecret = 'active-hmac-secret-fedcba9876543210abcd';

  const ring: HmacKeyRing = {
    activeKey: { kid: 'k-2026-02', secret: activeSecret },
    previousKey: { kid: 'k-2026-01', secret: prevSecret, expiresAt: graceEnd },
  };

  const payload = 'machine=1111222233334444&action=heartbeat';

  // 1. Active key accepted
  const activeSig = signWithHmacKeyRing(payload, ring);
  assert.deepEqual(verifyWithHmacKeyRing(payload, activeSig.signatureHex, ring, { kid: activeSig.kid, now }), {
    ok: true,
    matchedKid: 'k-2026-02',
    slot: 'active',
  });

  // 2. Previous key accepted within grace window (both with explicit kid and without kid)
  const prevSigHex = createHmac('sha256', prevSecret).update(payload).digest('hex');
  assert.deepEqual(verifyWithHmacKeyRing(payload, prevSigHex, ring, { kid: 'k-2026-01', now }), {
    ok: true,
    matchedKid: 'k-2026-01',
    slot: 'previous',
  });
  assert.deepEqual(verifyWithHmacKeyRing(payload, prevSigHex, ring, { now }), {
    ok: true,
    matchedKid: 'k-2026-01',
    slot: 'previous',
  });

  // 3. Previous key rejected after expiresAt grace window
  const afterGrace = new Date(Date.parse(graceEnd) + 1000);
  assert.deepEqual(verifyWithHmacKeyRing(payload, prevSigHex, ring, { kid: 'k-2026-01', now: afterGrace }), {
    ok: false,
    reason: 'previous_key_expired',
    status: 401,
  });
  assert.deepEqual(verifyWithHmacKeyRing(payload, prevSigHex, ring, { now: afterGrace }), {
    ok: false,
    reason: 'previous_key_expired',
    status: 401,
  });

  // 4. Unknown kid fails closed (401)
  assert.deepEqual(verifyWithHmacKeyRing(payload, activeSig.signatureHex, ring, { kid: 'k-unknown', now }), {
    ok: false,
    reason: 'unknown_kid',
    status: 401,
  });

  // 5. Tampered signature or tampered payload fails closed (403)
  const tamperedSig = (activeSig.signatureHex[0] === '0' ? '1' : '0') + activeSig.signatureHex.slice(1);
  assert.deepEqual(verifyWithHmacKeyRing(payload, tamperedSig, ring, { kid: activeSig.kid, now }), {
    ok: false,
    reason: 'invalid_signature',
    status: 403,
  });
  assert.deepEqual(verifyWithHmacKeyRing(payload + '&tamper=1', activeSig.signatureHex, ring, { kid: activeSig.kid, now }), {
    ok: false,
    reason: 'invalid_signature',
    status: 403,
  });
});

test('HUB-110-KEY-ROTATION Ed25519: active key, previous key within grace, expired previous key, and tamper rejection', () => {
  const now = new Date('2026-12-29T12:00:00.000Z');
  const graceEnd = new Date(now.getTime() + 3600_000).toISOString();
  const prevPair = generateKeyPairSync('ed25519');
  const activePair = generateKeyPairSync('ed25519');

  const ring: Ed25519KeyRing = {
    activeKey: {
      kid: 'ed-2026-02',
      publicKeyPem: activePair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      privateKeyPem: activePair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    },
    previousKey: {
      kid: 'ed-2026-01',
      publicKeyPem: prevPair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      expiresAt: graceEnd,
    },
  };

  const payload = 'HNMO-ADMIN-AUTH-V1\nnonce=abc123';
  const activeSig = signWithEd25519KeyRing(payload, ring);
  assert.deepEqual(verifyWithEd25519KeyRing(payload, activeSig.signatureBase64, ring, { kid: activeSig.kid, now }), {
    ok: true,
    matchedKid: 'ed-2026-02',
    slot: 'active',
  });

  const prevSigB64 = edSign(null, Buffer.from(payload, 'utf8'), prevPair.privateKey).toString('base64');
  assert.deepEqual(verifyWithEd25519KeyRing(payload, prevSigB64, ring, { kid: 'ed-2026-01', now }), {
    ok: true,
    matchedKid: 'ed-2026-01',
    slot: 'previous',
  });

  const afterGrace = new Date(Date.parse(graceEnd) + 1000);
  assert.deepEqual(verifyWithEd25519KeyRing(payload, prevSigB64, ring, { kid: 'ed-2026-01', now: afterGrace }), {
    ok: false,
    reason: 'previous_key_expired',
    status: 401,
  });

  assert.deepEqual(verifyWithEd25519KeyRing(payload + '!', activeSig.signatureBase64, ring, { kid: activeSig.kid, now }), {
    ok: false,
    reason: 'invalid_signature',
    status: 403,
  });
});
