import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  MANIFEST_SIGN_DOMAIN,
  sha256Hex,
  signPackManifest,
  verifyPackManifest,
} from '../netlify/lib/manifest-signing.mts';
import {
  CROSS_HOST_PASSPORT_DOMAIN,
  InMemoryPassportReplayGuard,
  MAX_PASSPORT_PAYLOAD_BYTES,
  signCrossHostPassport,
  verifyCrossHostPassport,
  type CrossHostPassportPayload,
} from '../netlify/lib/cross-host-passport.mts';
import { aggregateWorldHeatmap } from '../netlify/lib/world-heatmap.mts';
import { buildWorldHeatmapViewModel } from '../netlify/lib/worldHeatmapViewModel.mts';

function makeKeypair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function makePassportPayload(): CrossHostPassportPayload {
  return {
    schemaVersion: 1,
    maxPayloadBytes: 5120,
    passportId: randomUUID(),
    jti: randomUUID(),
    displayName: 'SoulMaster99',
    hostTag: 'AU-HOST2',
    renderedLabel: 'SoulMaster99 [AU-HOST2]',
    classCode: 'DW',
    classEvolutionTier: 2,
    realmKind: 's9',
    bracketPool: 'modern_open',
    rulesMode: 'equalized',
    targetVenueId: 'arena-hub-main',
    mode: 'read_only_one_way',
    read_only_one_way: true,
    writeBackToOriginDb: false,
    appearance: {
      bodyModelId: 0,
      hairStyleId: 1,
      hairColorId: 3,
      skinToneId: 0,
      wingVisualGroup: 12,
      wingVisualIndex: 37,
      wingVisualLevel: 13,
      mountVisualId: null,
      petVisualId: null,
      armorSetPreviewIds: [10, 11, 12],
    },
    stats: {
      level: 400,
      masterLevel: 150,
      strength: 400,
      agility: 900,
      vitality: 700,
      energy: 1800,
      command: 0,
      totalAllocated: 3800,
      maxHp: 18000,
      maxMp: 24000,
      maxSd: 14000,
      maxAg: 1000,
    },
    equippedItems: [],
  };
}

describe('Hub Brain v2 Wave 2 Rollup E2E', () => {
  it('enforces key-domain isolation between HNMO-BRAIN-MANIFEST-V2 and HNMO-CROSS-HOST-PASSPORT-V1', () => {
    assert.notEqual(MANIFEST_SIGN_DOMAIN, CROSS_HOST_PASSPORT_DOMAIN);
    const sharedKp = makeKeypair();
    const nowMs = Date.parse('2026-12-30T00:00:00.000Z');

    const manifestEnv = signPackManifest(
      {
        version: 2,
        kind: 'preset-pack',
        packId: 'season9-pvp-pack',
        contentSha256: sha256Hex('{"preset":"s9"}'),
        issuedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + 3600_000).toISOString(),
        kid: 'brain-v2-k1',
      },
      sharedKp.privateKey,
    );

    const passportEnv = signCrossHostPassport(makePassportPayload(), {
      privateKeyPem: sharedKp.privateKey,
      kid: 'cross-host-k1',
      keyDomain: 'HNMO-CROSS-HOST-PASSPORT',
      issuedAtMs: nowMs,
      ttlSeconds: 300,
    });

    // Cross-verification must fail closed
    const manifestAsPassport = verifyCrossHostPassport(
      manifestEnv,
      { 'brain-v2-k1': sharedKp.publicKey },
      undefined,
      { nowMs },
    );
    assert.equal(manifestAsPassport.ok, false);

    const passportAsManifest = verifyPackManifest(
      passportEnv,
      { 'cross-host-k1': sharedKp.publicKey },
      { nowMs },
    );
    assert.equal(passportAsManifest.ok, false);

    // Passport signed under a Brain keyDomain must be rejected
    const wrongDomainPassport = verifyCrossHostPassport(
      passportEnv,
      { 'cross-host-k1': { publicKeyPem: sharedKp.publicKey, keyDomain: 'HNMO-BRAIN-MANIFEST-V2' } },
      undefined,
      { nowMs },
    );
    assert.deepEqual(wrongDomainPassport, { ok: false, reason: 'key_domain_mismatch' });
  });

  it('supports kid rotation, <= 5120 B passport cap, and single-use replay rejection', () => {
    const k1 = makeKeypair();
    const k2 = makeKeypair();
    const nowMs = Date.parse('2026-12-30T00:00:00.000Z');
    const guard = new InMemoryPassportReplayGuard();

    const p1 = signCrossHostPassport(makePassportPayload(), {
      privateKeyPem: k1.privateKey,
      kid: 'cross-host-k1',
      issuedAtMs: nowMs,
      ttlSeconds: 300,
    });
    const p2 = signCrossHostPassport(makePassportPayload(), {
      privateKeyPem: k2.privateKey,
      kid: 'cross-host-k2',
      issuedAtMs: nowMs,
      ttlSeconds: 450,
    });

    const overlapKeys = { 'cross-host-k1': k1.publicKey, 'cross-host-k2': k2.publicKey };
    assert.equal(verifyCrossHostPassport(p1, overlapKeys, guard, { nowMs: nowMs + 1000, expectedVenueId: 'arena-hub-main' }).ok, true);
    assert.equal(verifyCrossHostPassport(p2, overlapKeys, guard, { nowMs: nowMs + 1000, expectedVenueId: 'arena-hub-main' }).ok, true);

    // Replay of p1 is rejected
    assert.deepEqual(verifyCrossHostPassport(p1, overlapKeys, guard, { nowMs: nowMs + 2000 }), {
      ok: false,
      reason: 'replayed',
    });

    // After k1 is retired from keyring, p1 fails with unknown_kid while p2 still passes (if fresh)
    const rotatedOnlyKeys = { 'cross-host-k2': k2.publicKey };
    assert.deepEqual(verifyCrossHostPassport(p1, rotatedOnlyKeys, undefined, { nowMs: nowMs + 2000 }), {
      ok: false,
      reason: 'unknown_kid',
    });

    // <= 5120 B cap enforced before parsing
    const oversized = `{"oversized":"${'x'.repeat(MAX_PASSPORT_PAYLOAD_BYTES)}"}`;
    assert.deepEqual(verifyCrossHostPassport(oversized, rotatedOnlyKeys), {
      ok: false,
      reason: 'payload_too_large',
    });
  });

  it('enforces World Heatmap k-anonymity and zero PII / zero external CDN end-to-end', () => {
    const nowMs = Date.parse('2026-12-30T00:00:00.000Z');
    const recentIso = new Date(nowMs - 3600_000).toISOString();
    const report = aggregateWorldHeatmap(
      [
        { countryCode: 'VN', nearestTown: 'Hanoi', activePlayers: 40, lastSeenIso: recentIso },
        { countryCode: 'VN', nearestTown: 'Hanoi', activePlayers: 35, lastSeenIso: recentIso },
        { countryCode: 'VN', nearestTown: 'Hanoi', activePlayers: 25, lastSeenIso: recentIso },
        { countryCode: 'VN', nearestTown: 'DaNang', activePlayers: 10, lastSeenIso: recentIso },
        { countryCode: 'AU', nearestTown: 'Sydney', activePlayers: 20, lastSeenIso: recentIso },
      ],
      { window: '48h', kThreshold: 3, nowMs },
    );

    const vm = buildWorldHeatmapViewModel(report);
    assert.equal(vm.privacyFootnoteEn, 'No raw IPs stored');
    assert.equal(vm.totalHosts, 5);
    assert.equal(vm.totalPlayers, 130);
    // Hanoi (3 hosts >= k=3) stays visible; DaNang (1 host < 3) folds into VN; AU (1 host < 3) folds into OTHER
    assert.ok(vm.pins.some((p) => p.bucketKey === 'VN:hanoi'));
    assert.ok(!vm.pins.some((p) => p.bucketKey === 'VN:danang'));
    assert.ok(vm.pins.some((p) => p.countryCode === 'ZZ' || p.bucketKey === 'OTHER'));

    const serialized = JSON.stringify(vm);
    assert.equal(/https?:\/\//i.test(serialized), false);
    assert.equal(/\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(serialized), false);
  });
});
