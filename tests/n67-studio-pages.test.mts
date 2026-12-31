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
import { defaultOwnerSwitchRegistryState } from '../netlify/lib/owner-switch-registry.mts';

function makeStore(initial: Record<string, unknown> = {}) {
  return {
    async get(key: string) {
      return key in initial ? initial[key] : null;
    },
  };
}

test('N67: all 5 routes fail closed (403) when owner switches are OFF by default', async () => {
  const store = makeStore();
  for (const path of ['/studio/map', '/studio/brand', '/studio/presets', '/studio/custom', '/whats-new-110']) {
    const res = await handleStudioPagesRequest(new Request(`https://hnmo.au${path}`), store);
    assert.equal(res.status, 403, `${path} must return 403 when switch is OFF`);
    const html = await res.text();
    assert.match(html, /n67-feature-off/);
    assert.match(html, /n67-studio-nav/);
  }
});

test('N67: each route renders its real UI module and nav bar when its owner switch is ON', async () => {
  const state = defaultOwnerSwitchRegistryState();
  state.switches['map-studio:enabled'] = true;
  state.switches['hub-brain:cloud-brand-studio'] = true;
  state.switches['hub-brain:preset-library'] = true;
  state.switches['custom:titles-and-crest-glow'] = true;
  state.switches[WHATS_NEW_110_SWITCH_KEY] = true;

  const store = makeStore({ [N67_OWNER_SWITCH_REGISTRY_KEY]: state });

  for (const path of ['/studio/map', '/studio/brand', '/studio/presets', '/studio/custom', '/whats-new-110']) {
    const res = await handleStudioPagesRequest(new Request(`https://hnmo.au${path}?lang=vi`), store);
    assert.equal(res.status, 200, `${path} must return 200 when switch is ON`);
    const html = await res.text();
    assert.match(html, /n67-studio-nav/);
    assert.match(html, /href="\/studio\/map\?lang=vi"/);
    assert.match(html, /href="\/studio\/presets\?lang=vi"/);
    assert.match(html, /href="\/whats-new-110\?lang=vi"/);
  }
});

test('N67: preset list signing reuses AF studio-signer Ed25519 domain and rejects tampering', () => {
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

  // Tampered payload fails verification.
  const tampered = { ...env, payload: { presets: [{ slug: 'weekend-x99', realm: 's6' }] } };
  assert.equal(verifyPresetListEnvelope(tampered, pubPem, now), false);

  // Expired envelope fails verification.
  assert.equal(verifyPresetListEnvelope(env, pubPem, new Date('2027-01-01T02:00:00Z')), false);
});
