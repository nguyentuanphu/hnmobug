import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectAllowedImageFormat,
  signBrandPack,
  stripImageMetadata,
  verifyBrandPack,
} from '../netlify/lib/brand-pack-signer.mts';
import { makeLicenceKey, privatePem } from '../netlify/lib/keys.mts';
import {
  hashReputationFingerprint,
  signReputationFeed,
  verifyReputationFeed,
} from '../netlify/lib/reputation-feed.mts';

process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const HOST_ID = '0123456789abcdef';

function makeMinimalPngWithExif(): Buffer {
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const buf = Buffer.alloc(12 + data.length);
    buf.writeUInt32BE(data.length, 0);
    buf.write(type, 4, 'ascii');
    data.copy(buf, 8);
    return buf;
  };
  const ihdr = makeChunk('IHDR', Buffer.alloc(13));
  const exif = makeChunk('eXIf', Buffer.from('SecretCameraGPS'));
  const iend = makeChunk('IEND', Buffer.alloc(0));
  return Buffer.concat([magic, ihdr, exif, iend]);
}

test('HBX-AF-02: brand-pack-signer validates magic bytes (rejects SVG/HTML), strips EXIF, and signs HNMO-BRAND-PACK-V1', () => {
  assert.equal(detectAllowedImageFormat(Buffer.from('<svg onload=alert(1)>')), null);
  assert.equal(detectAllowedImageFormat(Buffer.from('<html><body>x</body></html>')), null);

  const pngWithExif = makeMinimalPngWithExif();
  assert.equal(detectAllowedImageFormat(pngWithExif), 'png');
  const stripped = stripImageMetadata(pngWithExif, 'png');
  assert.equal(stripped.includes(Buffer.from('SecretCameraGPS')), false);

  const key = makeLicenceKey();
  const signed = signBrandPack({
    hostId: HOST_ID,
    tier: 'tier_1_brand',
    revision: 1,
    expiresAtUtc: '2027-01-29T00:00:00Z',
    serverName: 'Aurora Classic',
    tagline: { en: 'Fair Adventures', vi: 'Hành trình Công bằng' },
    media: [
      {
        slot: 'logo',
        bytes: pngWithExif,
        width: 256,
        height: 256,
        url: `https://download.hnmo.au/brand/${HOST_ID}/1/logo.png`,
      },
    ],
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
  });
  assert.equal(signed.ok, true);
  if (!signed.ok) return;
  assert.equal(verifyBrandPack(signed.envelope, key.publicPem), true);
  assert.equal(signed.envelope.payload.assets[0].bytes, stripped.length);
});

test('HBX-AF-02: reputation-feed signs anonymized HMAC hashes with <= 30d TTL and zero raw PII', () => {
  const key = makeLicenceKey();
  const now = new Date('2026-12-30T09:00:00Z');
  const fpHash = hashReputationFingerprint('client-fp-1', 'monthly-salt-2026-12');

  const tooLong = signReputationFeed({
    entries: [
      {
        fingerprintHash: fpHash,
        category: 'packet_flood',
        severity: 'high',
        confidenceBand: 'strong',
        expiresAtUtc: '2027-03-01T00:00:00Z',
      },
    ],
    ttlDays: 45,
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    now,
  });
  assert.equal(tooLong.ok, false);

  const okFeed = signReputationFeed({
    entries: [
      {
        fingerprintHash: fpHash,
        category: 'dupe_probe',
        severity: 'medium',
        confidenceBand: 'moderate',
        expiresAtUtc: '2027-01-15T00:00:00Z',
      },
    ],
    ttlDays: 14,
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    now,
  });
  assert.equal(okFeed.ok, true);
  if (okFeed.ok) {
    assert.equal(verifyReputationFeed(okFeed.envelope, key.publicPem), true);
    assert.equal(okFeed.envelope.payload.appealPath, '/privacy/anticheat-objection');
  }
});
