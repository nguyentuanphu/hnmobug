import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  CROSS_HOST_KEY_DOMAIN_PREFIX,
  CROSS_HOST_PASSPORT_DOMAIN,
  InMemoryPassportReplayGuard,
  MAX_PASSPORT_PAYLOAD_BYTES,
  signCrossHostPassport,
  verifyCrossHostPassport,
  type CrossHostPassportPayload,
} from '../netlify/lib/cross-host-passport.mts';

function makeKeypair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function makePayload(overrides: Partial<CrossHostPassportPayload> = {}): CrossHostPassportPayload {
  return {
    schemaVersion: 1,
    maxPayloadBytes: 5120,
    passportId: randomUUID(),
    jti: randomUUID(),
    displayName: 'BladeKnight01',
    hostTag: 'VN-HOST1',
    renderedLabel: 'BladeKnight01 [VN-HOST1]',
    classCode: 'DK',
    classEvolutionTier: 2,
    realmKind: 's6',
    bracketPool: 'modern_open',
    rulesMode: 'capped_open',
    targetVenueId: 'arena-hub-main',
    mode: 'read_only_one_way',
    read_only_one_way: true,
    writeBackToOriginDb: false,
    appearance: {
      bodyModelId: 16,
      hairStyleId: 2,
      hairColorId: 4,
      skinToneId: 1,
      wingVisualGroup: 12,
      wingVisualIndex: 36,
      wingVisualLevel: 13,
      mountVisualId: null,
      petVisualId: 64,
      armorSetPreviewIds: [1, 2, 3, 4, 5],
    },
    stats: {
      level: 400,
      masterLevel: 200,
      strength: 1200,
      agility: 800,
      vitality: 600,
      energy: 200,
      command: 0,
      totalAllocated: 2800,
      maxHp: 25000,
      maxMp: 4500,
      maxSd: 18000,
      maxAg: 1200,
    },
    equippedItems: [
      {
        slot: 0,
        itemGroup: 0,
        itemIndex: 19,
        level: 13,
        skill: true,
        luck: true,
        optionLevel: 4,
        excellentOptionMask: 63,
        ancientSetId: 0,
        socketOptionIds: [1, 2, 3],
        harmonyOptionId: 5,
        harmonyLevel: 3,
      },
    ],
    ...overrides,
  };
}

describe('Cross-Host Passport Ed25519 signer & verifier', () => {
  it('signs and verifies a valid passport within 300-600s TTL and <= 5120 B', () => {
    const kp = makeKeypair();
    const nowMs = Date.parse('2026-12-30T00:00:00.000Z');
    const payload = makePayload();
    const signed = signCrossHostPassport(payload, {
      privateKeyPem: kp.privateKey,
      kid: 'cross-host-2026-12',
      keyDomain: `${CROSS_HOST_KEY_DOMAIN_PREFIX}PASSPORT`,
      issuedAtMs: nowMs,
      ttlSeconds: 450,
    });

    assert.equal(signed.signatureEnvelope.domain, CROSS_HOST_PASSPORT_DOMAIN);
    assert.ok(Buffer.byteLength(JSON.stringify(signed), 'utf8') <= MAX_PASSPORT_PAYLOAD_BYTES);

    const guard = new InMemoryPassportReplayGuard();
    const res = verifyCrossHostPassport(
      JSON.stringify(signed),
      { 'cross-host-2026-12': { publicKeyPem: kp.publicKey, keyDomain: 'HNMO-CROSS-HOST-PASSPORT' } },
      guard,
      { nowMs: nowMs + 60_000, expectedVenueId: 'arena-hub-main' },
    );
    assert.equal(res.ok, true);
  });

  it('rejects replay of the same passportId or jti', () => {
    const kp = makeKeypair();
    const nowMs = Date.parse('2026-12-30T00:00:00.000Z');
    const guard = new InMemoryPassportReplayGuard();
    const keyring = { 'cross-host-v1': kp.publicKey };

    const p1 = makePayload();
    const s1 = signCrossHostPassport(p1, { privateKeyPem: kp.privateKey, kid: 'cross-host-v1', issuedAtMs: nowMs, ttlSeconds: 300 });
    assert.equal(verifyCrossHostPassport(s1, keyring, guard, { nowMs: nowMs + 1000 }).ok, true);

    // Exact replay
    const replaySame = verifyCrossHostPassport(s1, keyring, guard, { nowMs: nowMs + 2000 });
    assert.deepEqual(replaySame, { ok: false, reason: 'replayed' });

    // Same jti with fresh passportId
    const sSameJti = signCrossHostPassport(makePayload({ jti: p1.jti }), { privateKeyPem: kp.privateKey, kid: 'cross-host-v1', issuedAtMs: nowMs, ttlSeconds: 300 });
    assert.deepEqual(verifyCrossHostPassport(sSameJti, keyring, guard, { nowMs: nowMs + 2000 }), { ok: false, reason: 'replayed' });

    // Same passportId with fresh jti
    const sSamePid = signCrossHostPassport(makePayload({ passportId: p1.passportId }), { privateKeyPem: kp.privateKey, kid: 'cross-host-v1', issuedAtMs: nowMs, ttlSeconds: 300 });
    assert.deepEqual(verifyCrossHostPassport(sSamePid, keyring, guard, { nowMs: nowMs + 2000 }), { ok: false, reason: 'replayed' });
  });

  it('rejects TTL outside 300-600s and expired passports', () => {
    const kp = makeKeypair();
    const nowMs = Date.parse('2026-12-30T00:00:00.000Z');
    assert.throws(() => signCrossHostPassport(makePayload(), { privateKeyPem: kp.privateKey, kid: 'cross-host-v1', issuedAtMs: nowMs, ttlSeconds: 299 }), /invalid_ttl/);
    assert.throws(() => signCrossHostPassport(makePayload(), { privateKeyPem: kp.privateKey, kid: 'cross-host-v1', issuedAtMs: nowMs, ttlSeconds: 601 }), /invalid_ttl/);

    const signed = signCrossHostPassport(makePayload(), { privateKeyPem: kp.privateKey, kid: 'cross-host-v1', issuedAtMs: nowMs, ttlSeconds: 300 });
    const expiredRes = verifyCrossHostPassport(signed, { 'cross-host-v1': kp.publicKey }, undefined, { nowMs: nowMs + 300_000 });
    assert.deepEqual(expiredRes, { ok: false, reason: 'expired' });
  });

  it('enforces <= 5120 B payload cap before parsing or verifying', () => {
    const kp = makeKeypair();
    const oversized = `{"pad":"${'a'.repeat(5200)}"}`;
    const res = verifyCrossHostPassport(oversized, { 'cross-host-v1': kp.publicKey });
    assert.deepEqual(res, { ok: false, reason: 'payload_too_large' });
  });

  it('enforces read_only_one_way=true, writeBackToOriginDb=false, classic_only, and venue binding', () => {
    const kp = makeKeypair();
    const nowMs = Date.parse('2026-12-30T00:00:00.000Z');
    const signed = signCrossHostPassport(makePayload(), { privateKeyPem: kp.privateKey, kid: 'cross-host-v1', issuedAtMs: nowMs });

    const mutatedWriteBack = { ...signed, writeBackToOriginDb: true } as unknown;
    assert.deepEqual(verifyCrossHostPassport(mutatedWriteBack, { 'cross-host-v1': kp.publicKey }, undefined, { nowMs }), {
      ok: false,
      reason: 'invalid_passport',
    });

    const mutatedReadOnly = { ...signed, read_only_one_way: false } as unknown;
    assert.deepEqual(verifyCrossHostPassport(mutatedReadOnly, { 'cross-host-v1': kp.publicKey }, undefined, { nowMs }), {
      ok: false,
      reason: 'invalid_passport',
    });

    assert.deepEqual(
      verifyCrossHostPassport(signed, { 'cross-host-v1': kp.publicKey }, undefined, { nowMs, expectedVenueId: 'other-venue' }),
      { ok: false, reason: 'venue_mismatch' },
    );

    assert.throws(
      () =>
        signCrossHostPassport(
          makePayload({ realmKind: 'classic', bracketPool: 'modern_open', classCode: 'DL' }),
          { privateKeyPem: kp.privateKey, kid: 'cross-host-v1', issuedAtMs: nowMs },
        ),
      /invalid_passport/,
    );
  });

  it('enforces isolated HNMO-CROSS-HOST-* key domain and rejects tampered payload or bad signature', () => {
    const kp = makeKeypair();
    const kpOther = makeKeypair();
    const nowMs = Date.parse('2026-12-30T00:00:00.000Z');

    assert.throws(
      () => signCrossHostPassport(makePayload(), { privateKeyPem: kp.privateKey, kid: 'brain-v2-key', issuedAtMs: nowMs }),
      /key_domain_mismatch/,
    );
    assert.throws(
      () => signCrossHostPassport(makePayload(), { privateKeyPem: kp.privateKey, kid: 'cross-host-v1', keyDomain: 'HNMO-BRAIN-MANIFEST-V2', issuedAtMs: nowMs }),
      /key_domain_mismatch/,
    );

    const signed = signCrossHostPassport(makePayload(), { privateKeyPem: kp.privateKey, kid: 'cross-host-v1', issuedAtMs: nowMs });

    // Keyring entry with wrong keyDomain
    assert.deepEqual(
      verifyCrossHostPassport(signed, { 'cross-host-v1': { publicKeyPem: kp.publicKey, keyDomain: 'HNMO-BRAIN-MANIFEST-V2' } }, undefined, { nowMs }),
      { ok: false, reason: 'key_domain_mismatch' },
    );

    // Tampered stats -> payload_hash_mismatch
    const tampered = { ...signed, stats: { ...signed.stats, strength: 65000 } };
    assert.deepEqual(verifyCrossHostPassport(tampered, { 'cross-host-v1': kp.publicKey }, undefined, { nowMs }), {
      ok: false,
      reason: 'payload_hash_mismatch',
    });

    // Wrong key -> bad_signature
    assert.deepEqual(verifyCrossHostPassport(signed, { 'cross-host-v1': kpOther.publicKey }, undefined, { nowMs }), {
      ok: false,
      reason: 'bad_signature',
    });
  });
});
