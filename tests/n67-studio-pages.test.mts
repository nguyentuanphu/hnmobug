import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import {
  handleStudioPagesRequest,
  N67_OWNER_SWITCH_REGISTRY_KEY,
  signPresetListEnvelope,
  verifyPresetListEnvelope,
  WHATS_NEW_110_SWITCH_KEY,
} from '../netlify/lib/n67-studio-pages.mts';
import {
  defaultOwnerSwitchRegistryState,
  OWNER_SWITCH_REGISTRY,
} from '../netlify/lib/owner-switch-registry.mts';

function makeStore(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    async get(key: string) {
      return data.has(key) ? data.get(key) : null;
    },
    async setJSON(key: string, value: unknown) {
      data.set(key, value);
    },
  };
}

function makeDeps(accountId: string | null, machines: string[], signer?: { priv: string; keyId: string }) {
  return {
    readAuth: async () => (accountId ? ({ account: { id: accountId } } as never) : null),
    getOwnServers: async () => machines.map((machine) => ({ machine } as never)),
    signerPrivateKeyPem: signer?.priv,
    signerKeyId: signer?.keyId,
    nowUtc: new Date('2027-01-01T00:00:00Z'),
  };
}

test('N67: site:whats-new-110 is registered in OWNER_SWITCH_REGISTRY with defaultValue=false', () => {
  const def = OWNER_SWITCH_REGISTRY.find((item) => item.key === WHATS_NEW_110_SWITCH_KEY);
  assert.ok(def, 'site:whats-new-110 must exist in OWNER_SWITCH_REGISTRY');
  assert.equal(def.defaultValue, false);
});

test('N67: host routes return 401 before checking switch (F2) and public routes return 403 when OFF', async () => {
  const store = makeStore();
  // Public routes return 403 when OFF
  for (const path of ['/studio/presets', '/whats-new-110']) {
    const res = await handleStudioPagesRequest(new Request(`https://hnmo.au${path}`), store);
    assert.equal(res.status, 403, `${path} must return 403 when switch is OFF`);
  }
  // Host routes check session FIRST (401) so strangers cannot probe switch state
  for (const path of ['/studio/map', '/studio/brand', '/studio/custom']) {
    const res = await handleStudioPagesRequest(new Request(`https://hnmo.au${path}`), store, makeDeps(null, []));
    assert.equal(res.status, 401, `${path} must return 401 before checking switch`);
  }
});

test('N67: host routes require signed-in session (401) and reject mismatched ?hostId= (403)', async () => {
  const state = defaultOwnerSwitchRegistryState();
  state.switches['map-studio:enabled'] = true;
  state.switches['hub-brain:cloud-brand-studio'] = true;
  state.switches['custom:titles-and-crest-glow'] = true;
  const store = makeStore({ [N67_OWNER_SWITCH_REGISTRY_KEY]: state });

  // Unauthenticated visitor -> 401
  for (const path of ['/studio/map', '/studio/brand', '/studio/custom']) {
    const res = await handleStudioPagesRequest(new Request(`https://hnmo.au${path}?hostId=0011223344556677`), store, makeDeps(null, []));
    assert.equal(res.status, 401, `${path} must reject unauthenticated visitor`);
  }

  // Signed-in host asking for another host's id -> 403
  const mismatch = await handleStudioPagesRequest(
    new Request('https://hnmo.au/studio/brand?hostId=aaaaaaaaaaaaaaaa'),
    store,
    makeDeps('acct-1', ['bbbbbbbbbbbbbbbb']),
  );
  assert.equal(mismatch.status, 403);
});

test('N67: save & load round-trip works for /studio/brand and AF-signed /studio/map', async () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  const state = defaultOwnerSwitchRegistryState();
  state.switches['map-studio:enabled'] = true;
  state.switches['hub-brain:cloud-brand-studio'] = true;
  state.switches['hub-brain:preset-library'] = true;
  state.switches['custom:titles-and-crest-glow'] = true;
  state.switches[WHATS_NEW_110_SWITCH_KEY] = true;
  const store = makeStore({ [N67_OWNER_SWITCH_REGISTRY_KEY]: state });
  const deps = makeDeps('acct-1', ['0011223344556677'], { priv: privPem, keyId: 'k1' });

  // Save brand then GET renders saved serverName + working form/script (EN + VI).
  const saveBrand = await handleStudioPagesRequest(
    new Request('https://hnmo.au/studio/brand', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverName: 'Valiant Saved MU', accentColorHex: '#ff6600' }),
    }),
    store,
    deps,
  );
  assert.equal(saveBrand.status, 200);
  const getBrand = await handleStudioPagesRequest(new Request('https://hnmo.au/studio/brand?lang=vi'), store, {
    ...deps,
    getReferralTier: async () => ({ referralTier: 3, qualifiedHostsCount: 5 }),
  });
  assert.equal(getBrand.status, 200);
  const brandHtml = await getBrand.text();
  assert.match(brandHtml, /Valiant Saved MU/);
  assert.match(brandHtml, /id="n67-brand-form"/);
  assert.match(brandHtml, /id="n67-brand-save"/);
  assert.match(brandHtml, /id="n67-brand-status"/);
  assert.match(brandHtml, /Đã lưu thương hiệu máy chủ thành công!/);

  // /studio/map and /studio/custom render working save forms + scripts + EN/VI messages.
  const getMapEn = await handleStudioPagesRequest(new Request('https://hnmo.au/studio/map?lang=en'), store, {
    ...deps,
    getReferralTier: async () => ({ referralTier: 2, qualifiedHostsCount: 3 }),
  });
  assert.equal(getMapEn.status, 200);
  const mapHtml = await getMapEn.text();
  assert.match(mapHtml, /id="n67-map-form"/);
  assert.match(mapHtml, /id="n67-map-save"/);
  assert.match(mapHtml, /id="n67-map-status"/);
  assert.match(mapHtml, /Map override signed and saved!/);

  const getCustomVi = await handleStudioPagesRequest(new Request('https://hnmo.au/studio/custom?lang=vi'), store, {
    ...deps,
    getReferralTier: async () => ({ referralTier: 3, qualifiedHostsCount: 5 }),
  });
  assert.equal(getCustomVi.status, 200);
  const customHtml = await getCustomVi.text();
  assert.match(customHtml, /id="n67-custom-form"/);
  assert.match(customHtml, /id="n67-custom-save"/);
  assert.match(customHtml, /id="n67-custom-status"/);
  assert.match(customHtml, /Đã ký và lưu 5 module tùy chỉnh thành công!/);

  // Public routes still render when ON.
  for (const path of ['/studio/presets', '/whats-new-110']) {
    const res = await handleStudioPagesRequest(new Request(`https://hnmo.au${path}?lang=vi`), store, deps);
    assert.equal(res.status, 200);
  }
});

test('N67: preset list signature covers domain, keyId, issuedAtUtc, expiresAtUtc, and payload', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const now = new Date('2027-01-01T00:00:00Z');

  const env = signPresetListEnvelope({
    presets: [{ slug: 'weekend-x5', realm: 's6' }],
    privateKeyPem: privPem,
    keyId: 'k1',
    nowUtc: now,
    ttlSeconds: 3600,
  });
  assert.equal(verifyPresetListEnvelope(env, pubPem, now), true);

  // Tampering ANY signed field must fail verification.
  assert.equal(verifyPresetListEnvelope({ ...env, payload: { presets: [{ slug: 'weekend-x99', realm: 's6' }] } }, pubPem, now), false, 'tampered payload');
  assert.equal(verifyPresetListEnvelope({ ...env, keyId: 'k2' }, pubPem, now), false, 'tampered keyId');
  assert.equal(verifyPresetListEnvelope({ ...env, issuedAtUtc: '2027-01-01T00:05:00.000Z' }, pubPem, now), false, 'tampered issuedAtUtc');
  assert.equal(verifyPresetListEnvelope({ ...env, expiresAtUtc: '2027-01-02T00:00:00.000Z' }, pubPem, now), false, 'tampered expiresAtUtc');
  assert.equal(verifyPresetListEnvelope(env, pubPem, new Date('2027-01-01T02:00:00Z')), false, 'expired');

  // Future issuedAtUtc (beyond 5m clock skew) must be rejected (AQ2 F3).
  const futureEnv = signPresetListEnvelope({
    presets: [{ slug: 'future-x5', realm: 's6' }],
    privateKeyPem: privPem,
    keyId: 'k1',
    nowUtc: new Date('2027-01-01T00:10:00Z'),
    ttlSeconds: 3600,
  });
  assert.equal(verifyPresetListEnvelope(futureEnv, pubPem, now), false, 'future issuedAtUtc');
});

test('N67: POST /studio/map and /studio/custom ignore browser-supplied tier, expiry, and disabled switches', async () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  const state = defaultOwnerSwitchRegistryState();
  state.switches['map-studio:enabled'] = true;
  state.switches['custom:titles-and-crest-glow'] = true;
  // custom:monster-invasion-builder intentionally left OFF
  const store = makeStore({ [N67_OWNER_SWITCH_REGISTRY_KEY]: state });
  const baseDeps = makeDeps('acct-1', ['0011223344556677'], { priv: privPem, keyId: 'k1' });

  // Tier 1 host trying to spoof tier_4_verified_partner -> 403
  const deniedMap = await handleStudioPagesRequest(
    new Request('https://hnmo.au/studio/map', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostId: 'ffffffffffffffff',
        realmKey: 's6',
        seasonCode: 's6.3',
        tier: 'tier_4_verified_partner',
        mapId: 0,
        presetId: 'custom',
        revision: 1,
        expiresAtUtc: '2099-01-01T00:00:00.000Z',
        tileOverrides: [],
        objectOverrides: [],
      }),
    }),
    store,
    { ...baseDeps, getReferralTier: async () => ({ referralTier: 1, qualifiedHostsCount: 1 }) },
  );
  assert.equal(deniedMap.status, 403);

  // Tier 2 host trying to spoof tier_4_verified_partner, foreign hostId, and year-2099 expiry -> signed with server values
  const okMap = await handleStudioPagesRequest(
    new Request('https://hnmo.au/studio/map', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostId: 'ffffffffffffffff',
        realmKey: 's6',
        seasonCode: 's6',
        tier: 'tier_4_verified_partner',
        mapId: 0,
        presetId: 'custom',
        revision: 1,
        expiresAtUtc: '2099-01-01T00:00:00.000Z',
        tileOverrides: [],
        objectOverrides: [],
      }),
    }),
    store,
    { ...baseDeps, getReferralTier: async () => ({ referralTier: 2, qualifiedHostsCount: 3 }) },
  );
  assert.equal(okMap.status, 200);
  const mapJson = (await okMap.json()) as { envelope: { payload: { hostId: string; tier: string; expiresAtUtc: string } } };
  assert.equal(mapJson.envelope.payload.hostId, '0011223344556677');
  assert.equal(mapJson.envelope.payload.tier, 'tier_2_map_studio');
  assert.equal(mapJson.envelope.payload.expiresAtUtc, '2027-01-31T00:00:00.000Z');

  // Invalid seasonCode ('s6.3', 's10') must be refused with 400 invalid_season_code
  const badMapSeason = await handleStudioPagesRequest(
    new Request('https://hnmo.au/studio/map', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmKey: 's6',
        seasonCode: 's6.3',
        mapId: 0,
        presetId: 'custom',
        revision: 1,
        tileOverrides: [],
        objectOverrides: [],
      }),
    }),
    store,
    { ...baseDeps, getReferralTier: async () => ({ referralTier: 2, qualifiedHostsCount: 3 }) },
  );
  assert.equal(badMapSeason.status, 400);

  // Tier 3 host trying to spoof tier_4_verified_partner and enable an OFF switch -> clamped to tier_3 & OFF switch stays false
  const okCustom = await handleStudioPagesRequest(
    new Request('https://hnmo.au/studio/custom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostId: 'ffffffffffffffff',
        realmKey: 's6',
        seasonCode: 's6',
        tier: 'tier_4_verified_partner',
        revision: 1,
        expiresAtUtc: '2099-01-01T00:00:00.000Z',
        switches: {
          'custom:titles-and-crest-glow': true,
          'custom:shader-tint-reskin': false,
          'custom:monster-invasion-builder': true,
          'custom:map-weather-festival': false,
          'custom:rank-badge-and-rings': false,
        },
        titlesConfig: [],
        tintsConfig: { presets: [] },
        weatherConfig: [],
        monstersConfig: [],
      }),
    }),
    store,
    { ...baseDeps, getReferralTier: async () => ({ referralTier: 3, qualifiedHostsCount: 5 }) },
  );
  assert.equal(okCustom.status, 200);
  const customJson = (await okCustom.json()) as {
    envelope: { payload: { hostId: string; tier: string; expiresAtUtc: string; switches: Record<string, boolean> } };
  };
  assert.equal(customJson.envelope.payload.hostId, '0011223344556677');
  assert.equal(customJson.envelope.payload.tier, 'tier_3_custom_modules');
  assert.equal(customJson.envelope.payload.expiresAtUtc, '2027-01-31T00:00:00.000Z');
  assert.equal(customJson.envelope.payload.switches['custom:titles-and-crest-glow'], true);
  assert.equal(customJson.envelope.payload.switches['custom:monster-invasion-builder'], false);

  const badCustomSeason = await handleStudioPagesRequest(
    new Request('https://hnmo.au/studio/custom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmKey: 's6',
        seasonCode: 's10',
        revision: 1,
        switches: {},
        titlesConfig: [],
        tintsConfig: { presets: [] },
        weatherConfig: [],
        monstersConfig: [],
      }),
    }),
    store,
    { ...baseDeps, getReferralTier: async () => ({ referralTier: 3, qualifiedHostsCount: 5 }) },
  );
  assert.equal(badCustomSeason.status, 400);
});
