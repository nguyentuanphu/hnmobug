import test from 'node:test';
import assert from 'node:assert/strict';

import {
  requestSignedCatalogDownload,
  type SignedCatalogEntry,
} from '../netlify/lib/signed-catalog-guard.mts';

const KEY_ID = '0123456789abcdef';
const VALID_SHA = 'a'.repeat(64);

const LOW_RATE_PRESET: SignedCatalogEntry = {
  id: 'preset-low-rate-v1',
  kind: 'balance-preset',
  titleEn: 'Official Low Rate Preset',
  titleVi: 'Gói cân bằng Low Rate chính thức',
  version: '1.1.0',
  minHnmoVersion: '1.0.9',
  requiredTier: 'Free',
  sha256: VALID_SHA,
  signatureVerified: true,
  signatureKeyId: KEY_ID,
  r2Url: 'https://files.hnmo.au/catalog/preset-low-rate-1.1.0.zip',
};

const HD_TEXTURE_PACK: SignedCatalogEntry = {
  id: 'pack-hd-textures-v1',
  kind: 'hd-texture-pack',
  titleEn: 'Official HD Texture Pack',
  titleVi: 'Gói đồ họa HD chính thức',
  version: '1.1.0',
  minHnmoVersion: '1.1.0',
  requiredTier: 'Pro',
  sha256: VALID_SHA,
  signatureVerified: true,
  signatureKeyId: KEY_ID,
  r2Url: 'https://files.hnmo.au/catalog/hd-textures-1.1.0.zip',
};

test('HUB-110-SIGNED-PRESET-AND-HDPACK-CATALOG: issues short-lived R2 descriptor for valid signed preset and Pro HD pack', () => {
  const t0 = new Date('2026-12-29T23:40:00.000Z');
  const freePreset = requestSignedCatalogDownload({
    entry: LOW_RATE_PRESET,
    hostVersion: '1.0.9',
    hostTier: 'Free',
    now: t0,
  });
  assert.equal(freePreset.ok, true);
  if (freePreset.ok) {
    assert.equal(freePreset.descriptor.entryId, LOW_RATE_PRESET.id);
    assert.equal(freePreset.descriptor.sha256, VALID_SHA);
    assert.equal(freePreset.descriptor.downloadUrl, LOW_RATE_PRESET.r2Url);
  }

  const proHd = requestSignedCatalogDownload({
    entry: HD_TEXTURE_PACK,
    hostVersion: '1.1.0',
    hostTier: 'Pro',
    now: t0,
  });
  assert.equal(proHd.ok, true);
  if (proHd.ok) {
    assert.equal(proHd.descriptor.kind, 'hd-texture-pack');
  }
});

test('HUB-110-SIGNED-PRESET-AND-HDPACK-CATALOG: rejects unsigned entry, tier mismatch, version mismatch, and bad checksum', () => {
  const t0 = new Date('2026-12-29T23:40:00.000Z');

  // Unsigned entry refused
  const unsigned = requestSignedCatalogDownload({
    entry: { ...LOW_RATE_PRESET, signatureVerified: false, signatureKeyId: null },
    hostVersion: '1.1.0',
    hostTier: 'Pro',
    now: t0,
  });
  assert.equal(unsigned.ok, false);
  if (!unsigned.ok) assert.equal(unsigned.error, 'unsigned_entry_rejected');

  // Free host refused for Pro HD pack
  const tierDenied = requestSignedCatalogDownload({
    entry: HD_TEXTURE_PACK,
    hostVersion: '1.1.0',
    hostTier: 'Free',
    now: t0,
  });
  assert.equal(tierDenied.ok, false);
  if (!tierDenied.ok) assert.equal(tierDenied.error, 'tier_not_entitled');

  // Older HNMO version refused
  const verDenied = requestSignedCatalogDownload({
    entry: HD_TEXTURE_PACK,
    hostVersion: '1.0.9',
    hostTier: 'Pro',
    now: t0,
  });
  assert.equal(verDenied.ok, false);
  if (!verDenied.ok) assert.equal(verDenied.error, 'version_below_minimum');

  // Uppercase/invalid SHA-256 refused
  const badSha = requestSignedCatalogDownload({
    entry: { ...LOW_RATE_PRESET, sha256: 'A'.repeat(64) },
    hostVersion: '1.1.0',
    hostTier: 'Pro',
    now: t0,
  });
  assert.equal(badSha.ok, false);
  if (!badSha.ok) assert.equal(badSha.error, 'invalid_checksum');
});
