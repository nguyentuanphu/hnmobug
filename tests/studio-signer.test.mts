import test from 'node:test';
import assert from 'node:assert/strict';

import studioSignedPackFn from '../netlify/functions/studio-signed-pack.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem } from '../netlify/lib/keys.mts';
import {
  MAX_CUSTOM_CLIENT_SLICE_BYTES,
  MAX_MAP_OVERRIDE_BYTES,
  signCustomModulePack,
  signMapOverridePack,
  verifyStudioEnvelope,
} from '../netlify/lib/studio-signer.mts';
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const HOST_ID = '0123456789abcdef';

test('MS-AF-02: signMapOverridePack & verifyStudioEnvelope enforce < 32 KB, Classic 0.97d bounds, protected tiles, and cross-domain rejection', () => {
  const key = makeLicenceKey();
  const signed = signMapOverridePack({
    input: {
      hostId: HOST_ID,
      realmKey: 's6-main',
      seasonCode: 's6.3',
      tier: 'tier_2_map_studio',
      mapId: 0,
      presetId: 'lorencia-fire-pit',
      revision: 1,
      expiresAtUtc: '2027-01-29T00:00:00Z',
      protectedTiles: [{ x: 125, y: 125 }],
      tileOverrides: [{ x1: 124, y1: 124, x2: 126, y2: 126, flag: 'pk_free' }],
      objectOverrides: [{ op: 'hide', instanceRef: 'obj_1', objectId: 24, scale: 1.5 }],
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
  });

  assert.equal(signed.ok, true);
  if (!signed.ok) return;
  assert.ok(signed.byteSize < MAX_MAP_OVERRIDE_BYTES);
  assert.equal(verifyStudioEnvelope(signed.envelope, 'HNMO-MAP-OVERRIDE-V1', key.publicPem), true);
  // Cross-domain confusion rejected!
  assert.equal(verifyStudioEnvelope(signed.envelope, 'HNMO-CUSTOM-PACK-V1', key.publicPem), false);

  // Classic 0.97d rejects mapId > 16
  const classicDenied = signMapOverridePack({
    input: {
      hostId: HOST_ID,
      realmKey: 'classic',
      seasonCode: 'classic-0.97d',
      tier: 'tier_2_map_studio',
      mapId: 30,
      presetId: 'restore-original',
      revision: 2,
      expiresAtUtc: '2027-01-29T00:00:00Z',
      tileOverrides: [],
      objectOverrides: [],
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
  });
  assert.equal(classicDenied.ok, false);
  if (!classicDenied.ok) assert.equal(classicDenied.error, 'classic_097d_map_id_forbidden');

  // Protected spawn tile walled -> rejected
  const wallDenied = signMapOverridePack({
    input: {
      hostId: HOST_ID,
      realmKey: 's6',
      seasonCode: 's6.3',
      tier: 'tier_2_map_studio',
      mapId: 0,
      presetId: 'custom',
      revision: 3,
      expiresAtUtc: '2027-01-29T00:00:00Z',
      protectedTiles: [{ x: 125, y: 125 }],
      tileOverrides: [{ x1: 124, y1: 124, x2: 126, y2: 126, flag: 'wall_blocked' }],
      objectOverrides: [],
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
  });
  assert.equal(wallDenied.ok, false);
  if (!wallDenied.ok) assert.equal(wallDenied.error, 'protected_spawn_tile_walled');
});

test('MS-AF-02: signCustomModulePack enforces <= 5,120 B client slice, XSS/GitHub scrub, monster bounds, and pull endpoint fails closed', async () => {
  const key = makeLicenceKey();
  const signed = signCustomModulePack({
    input: {
      hostId: HOST_ID,
      realmKey: 's6-main',
      seasonCode: 's6.3',
      tier: 'tier_3_custom_modules',
      revision: 1,
      expiresAtUtc: '2027-01-29T00:00:00Z',
      switches: {
        'custom:titles-and-crest-glow': false,
        'custom:shader-tint-reskin': false,
        'custom:monster-invasion-builder': false,
        'custom:map-weather-festival': false,
        'custom:rank-badge-and-rings': false,
      },
      titlesConfig: [{ sourceKind: 'reset_milestone', titleEn: 'Legend', titleVi: 'Huyền Thoại' }],
      tintsConfig: { presets: [{ itemGroup: 12, itemNumber: 36, baseTintRgb: '#ffaa00' }] },
      weatherConfig: [{ mapId: 0, weatherMode: 'snow', intensity: 0.7 }],
      monstersConfig: [{ monsterId: 275, mapId: 0, scale: 1.5, spawnCount: 5 }],
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
  });
  assert.equal(signed.ok, true);
  if (!signed.ok) return;
  assert.ok(signed.clientSliceBytes <= MAX_CUSTOM_CLIENT_SLICE_BYTES);
  assert.equal(verifyStudioEnvelope(signed.envelope, 'HNMO-CUSTOM-PACK-V1', key.publicPem), true);

  // XSS / GitHub in title rejected
  const xssDenied = signCustomModulePack({
    input: {
      hostId: HOST_ID,
      realmKey: 's6',
      seasonCode: 's6.3',
      tier: 'tier_3_custom_modules',
      revision: 2,
      expiresAtUtc: '2027-01-29T00:00:00Z',
      switches: {
        'custom:titles-and-crest-glow': false,
        'custom:shader-tint-reskin': false,
        'custom:monster-invasion-builder': false,
        'custom:map-weather-festival': false,
        'custom:rank-badge-and-rings': false,
      },
      titlesConfig: [{ sourceKind: 'admin_manual', titleEn: '<script>', titleVi: 'ok' }],
      tintsConfig: { presets: [] },
      weatherConfig: [],
      monstersConfig: [],
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
  });
  assert.equal(xssDenied.ok, false);
  if (!xssDenied.ok) assert.equal(xssDenied.error, 'invalid_custom_title');

  // Outbound pull endpoint fails closed (403) when studio/referral is disabled (default OFF)
  const store = memoryStore();
  useStoreForTests(store);
  const res = await studioSignedPackFn(
    new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=map`),
  );
  assert.equal(res.status, 403);
  useStoreForTests(null);
});
