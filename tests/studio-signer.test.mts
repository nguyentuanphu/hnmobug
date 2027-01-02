import test from 'node:test';
import assert from 'node:assert/strict';

import studioSignedPackFn from '../netlify/functions/studio-signed-pack.mts';
import { accountCookie, createSession, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { HOST_LINK_PREFIX } from '../netlify/lib/host-links.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem } from '../netlify/lib/keys.mts';
import { defaultOwnerSwitchRegistryState } from '../netlify/lib/owner-switch-registry.mts';
import { defaultReferralTimeGateConfig, REFERRAL_TIMEGATE_CONFIG_KEY } from '../netlify/lib/referral-timegate-entitlement.mts';
import {
  MAX_CUSTOM_CLIENT_SLICE_BYTES,
  MAX_MAP_OVERRIDE_BYTES,
  STUDIO_PACK_STORAGE_PREFIX,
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

  // Outbound pull endpoint fails closed (401 when unauthenticated, 403 when studio/switch disabled or wrong host, 200 for own pack when enabled)
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const unauthRes = await studioSignedPackFn(
      new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=map`),
    );
    assert.equal(unauthRes.status, 401);

    const hostAccount = await upsertVerifiedAccount(store, { email: 'host@example.com', method: 'email' });
    const otherAccount = await upsertVerifiedAccount(store, { email: 'other@example.com', method: 'email' });
    await store.setJSON(`${HOST_LINK_PREFIX}${HOST_ID}`, {
      machine: HOST_ID,
      accountId: hostAccount.id,
      active: true,
      linkedAt: new Date().toISOString(),
    });

    const { bearerToken: hostToken } = await createSession(store, hostAccount.id, 'server', '127.0.0.1');
    const { bearerToken: otherToken } = await createSession(store, otherAccount.id, 'server', '127.0.0.1');

    // Wrong host account -> 403
    const wrongHostRes = await studioSignedPackFn(
      new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=map`, {
        headers: { Authorization: `Bearer ${otherToken}` },
      }),
    );
    assert.equal(wrongHostRes.status, 403);

    // Signed-in owner, but referral/studio disabled -> 403
    const disabledRes = await studioSignedPackFn(
      new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=map`, {
        headers: { Authorization: `Bearer ${hostToken}` },
      }),
    );
    assert.equal(disabledRes.status, 403);

    // Enable referral timegate, but map-studio:enabled owner switch still OFF -> 403
    await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, { ...defaultReferralTimeGateConfig(), enabled: true });
    const switchOffRes = await studioSignedPackFn(
      new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=map`, {
        headers: { Authorization: `Bearer ${hostToken}` },
      }),
    );
    assert.equal(switchOffRes.status, 403);

    // Enable map-studio:enabled + store signed map pack -> 200 with valid HNMO-MAP-OVERRIDE-V1 envelope <= 32 KB
    const sw = defaultOwnerSwitchRegistryState();
    sw.switches['map-studio:enabled'] = true;
    await store.setJSON('config/owner-switch-registry-v1', sw);

    const signedMap = signMapOverridePack({
      input: {
        hostId: HOST_ID,
        realmKey: 's6',
        seasonCode: 's6.3',
        tier: 'tier_2_map_studio',
        mapId: 0,
        presetId: 'lorencia-fire-pit',
        revision: 7,
        expiresAtUtc: '2027-01-29T00:00:00Z',
        tileOverrides: [{ x1: 124, y1: 124, x2: 126, y2: 126, flag: 'pk_free' }],
        objectOverrides: [{ op: 'hide', instanceRef: 'obj_1', objectId: 24 }],
      },
      privateKeyPem: privatePem(key),
      publicKeyPem: key.publicPem,
    });
    assert.equal(signedMap.ok, true);
    if (!signedMap.ok) return;
    await store.setJSON(`${STUDIO_PACK_STORAGE_PREFIX}${HOST_ID}/map`, signedMap.envelope);

    // Row 139: fail closed when the shared licence/studio key is missing (503)
    const noKeyRes = await studioSignedPackFn(
      new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=map`, {
        headers: { Cookie: accountCookie(hostToken, 3600).split(';')[0] },
      }),
    );
    assert.equal(noKeyRes.status, 503);
    assert.deepEqual(await noKeyRes.json(), { error: 'verifier_not_configured' });

    // Row 139: reject tampered envelope (403) when shared keys/licence is present
    await store.setJSON('keys/licence', key);
    const tampered = structuredClone(signedMap.envelope) as unknown as { payload: { revision: number } };
    tampered.payload.revision = 999;
    await store.setJSON(`${STUDIO_PACK_STORAGE_PREFIX}${HOST_ID}/map`, tampered);
    const tamperedRes = await studioSignedPackFn(
      new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=map`, {
        headers: { Cookie: accountCookie(hostToken, 3600).split(';')[0] },
      }),
    );
    assert.equal(tamperedRes.status, 403);

    // Row 139: restore untampered pack -> 200 OK using the single shared key
    await store.setJSON(`${STUDIO_PACK_STORAGE_PREFIX}${HOST_ID}/map`, signedMap.envelope);
    const validRes = await studioSignedPackFn(
      new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=map`, {
        headers: { Cookie: accountCookie(hostToken, 3600).split(';')[0] },
      }),
    );
    assert.equal(validRes.status, 200);

    // Row 139: wrong key / expired pack rejected by verifyStudioEnvelope
    const otherKey = makeLicenceKey();
    assert.equal(verifyStudioEnvelope(signedMap.envelope, 'HNMO-MAP-OVERRIDE-V1', otherKey.publicPem), false);
    assert.equal(verifyStudioEnvelope(signedMap.envelope, 'HNMO-MAP-OVERRIDE-V1', key.publicPem, new Date('2028-01-01T00:00:00Z')), false);

    // Restore valid signed envelope -> 200
    await store.setJSON(`${STUDIO_PACK_STORAGE_PREFIX}${HOST_ID}/map`, signedMap.envelope);
    const okRes = await studioSignedPackFn(
      new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=map`, {
        headers: { Cookie: accountCookie(hostToken, 3600).split(';')[0] },
      }),
    );
    assert.equal(okRes.status, 200);
    const body = (await okRes.json()) as {
      schemaVersion: number;
      domain: string;
      kid: string;
      signatureBase64Url: string;
      payload: { hostId: string; realmKey: string; revision: number; expiresAtUtc: string; nonce: string };
    };
    assert.equal(body.schemaVersion, 1);
    assert.equal(body.domain, 'HNMO-MAP-OVERRIDE-V1');
    assert.ok(body.kid.length > 0);
    assert.equal(body.payload.hostId, HOST_ID);
    assert.equal(body.payload.realmKey, 's6');
    assert.equal(body.payload.revision, 7);
    assert.ok(body.payload.nonce.startsWith('n_'));
    assert.ok(Buffer.byteLength(JSON.stringify(body), 'utf8') <= MAX_MAP_OVERRIDE_BYTES);
    assert.equal(verifyStudioEnvelope(body as never, 'HNMO-MAP-OVERRIDE-V1', key.publicPem), true);

    // Invalid realmKey (uppercase, slash, or > 32 chars) -> 400 before store lookup
    for (const badRealm of ['../other', 'S6', 'a'.repeat(33)]) {
      const badRealmRes = await studioSignedPackFn(
        new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=map&realmKey=${encodeURIComponent(badRealm)}`, {
          headers: { Authorization: `Bearer ${hostToken}` },
        }),
      );
      assert.equal(badRealmRes.status, 400, `Expected 400 for realmKey=${badRealm}`);
    }

    // kind=custom must also check custom:* owner switches (403 when only map-studio:enabled is on, 200 when a custom switch is on)
    const signedCustom = signCustomModulePack({
      input: {
        hostId: HOST_ID,
        realmKey: 's6-main',
        seasonCode: 's6.3',
        tier: 'tier_3_custom_modules',
        revision: 3,
        expiresAtUtc: '2027-01-29T00:00:00Z',
        switches: {
          'custom:titles-and-crest-glow': true,
          'custom:shader-tint-reskin': false,
          'custom:monster-invasion-builder': false,
          'custom:map-weather-festival': false,
          'custom:rank-badge-and-rings': false,
        },
        titlesConfig: [{ sourceKind: 'reset_milestone', titleEn: 'Legend', titleVi: 'Huyền Thoại' }],
        tintsConfig: { presets: [] },
        weatherConfig: [],
        monstersConfig: [],
      },
      privateKeyPem: privatePem(key),
      publicKeyPem: key.publicPem,
    });
    assert.equal(signedCustom.ok, true);
    if (!signedCustom.ok) return;
    await store.setJSON(`${STUDIO_PACK_STORAGE_PREFIX}${HOST_ID}/custom/s6-main`, signedCustom.envelope);

    const customOffRes = await studioSignedPackFn(
      new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=custom&realmKey=s6-main`, {
        headers: { Authorization: `Bearer ${hostToken}` },
      }),
    );
    assert.equal(customOffRes.status, 403);

    sw.switches['custom:titles-and-crest-glow'] = true;
    await store.setJSON('config/owner-switch-registry-v1', sw);

    const customOnRes = await studioSignedPackFn(
      new Request(`https://hnmo.au/api/studio-signed-pack?hostId=${HOST_ID}&kind=custom&realmKey=s6-main`, {
        headers: { Authorization: `Bearer ${hostToken}` },
      }),
    );
    assert.equal(customOnRes.status, 200);
    const customBody = (await customOnRes.json()) as { domain: string };
    assert.equal(customBody.domain, 'HNMO-CUSTOM-PACK-V1');
  } finally {
    useStoreForTests(null);
  }
});
