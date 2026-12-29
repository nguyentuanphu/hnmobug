import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import {
  sha256Hex,
  signPackManifest,
  verifyPackManifest,
  type SignedPackManifest,
} from '../netlify/lib/manifest-signing.mts';

test('signPackManifest and verifyPackManifest support valid signatures, kid rotation, and fail closed on tamper/expiry/unknown kid', () => {
  const k1 = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const k2 = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const keyring = { 'brain-k1': k1.publicKey, 'brain-k2': k2.publicKey };
  const nowMs = Date.parse('2026-12-29T12:00:00Z');

  const manifest1: SignedPackManifest = {
    version: 2,
    kind: 'preset-pack',
    packId: 'classic-99b-starter',
    contentSha256: sha256Hex('preset-pack-payload'),
    issuedAt: '2026-12-29T10:00:00Z',
    expiresAt: '2026-12-30T10:00:00Z',
    kid: 'brain-k1',
    metadata: { season: 's6', minVersion: '1.1.0' },
  };
  const env1 = signPackManifest(manifest1, k1.privateKey);
  assert.deepEqual(verifyPackManifest(env1, keyring, { nowMs }), { ok: true, manifest: manifest1 });

  // Rotated key k2 for hd-visual-pack
  const manifest2: SignedPackManifest = {
    version: 2,
    kind: 'hd-visual-pack',
    packId: 'hd-lorencia-v2',
    contentSha256: sha256Hex('hd-visual-payload'),
    issuedAt: '2026-12-29T11:00:00Z',
    expiresAt: '2026-12-31T11:00:00Z',
    kid: 'brain-k2',
  };
  const env2 = signPackManifest(manifest2, k2.privateKey);
  assert.deepEqual(verifyPackManifest(env2, keyring, { nowMs }), { ok: true, manifest: manifest2 });

  // Tampered payload
  const tampered = {
    ...env1,
    manifest: { ...env1.manifest, contentSha256: sha256Hex('tampered-payload') },
  };
  assert.deepEqual(verifyPackManifest(tampered, keyring, { nowMs }), { ok: false, reason: 'bad_signature' });

  // Expired manifest
  assert.deepEqual(
    verifyPackManifest(env1, keyring, { nowMs: Date.parse('2026-12-30T10:00:01Z') }),
    { ok: false, reason: 'expired' },
  );

  // Unknown kid
  assert.deepEqual(
    verifyPackManifest(env1, { 'other-kid': k1.publicKey }, { nowMs }),
    { ok: false, reason: 'unknown_kid' },
  );
});
