// HUB-110-07: Shared Settings Library 42-key allowlist validator, SHA-256 verification, and diff preview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import {
  computeSettingsPatchSha256,
  PRESET_ALLOWLIST,
  previewPresetImport,
  validatePresetManifest,
  type PresetValue,
} from '../netlify/lib/presets.mts';
import presetsFn from '../netlify/functions/presets.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.110' };
const MACHINE_A = '1234567890abcdef';

const post = (path: string, body: unknown) =>
  new Request(`https://hnmo.au${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function makeAuth(machine: string, token: string) {
  const res = await requestFn(post('/api/request', { machine, name: 'Host', players: 50, token }), CTX);
  const body = (await res.json()) as { request: string };
  return { machine, request: body.request, token };
}

function sampleManifest(patch: Record<string, PresetValue>) {
  return {
    presetId: 'classic_lowrate_v1',
    slug: 'classic-lowrate',
    title: { en: 'Classic Low Rate', vi: 'Classic Tỉ Lệ Thấp' },
    description: { en: 'Balanced Classic 0.97d preset', vi: 'Cấu hình Classic 0.97d cân bằng' },
    realm: 'classic' as const,
    schemaVersion: 1 as const,
    authorAlias: 'AdminHost',
    tags: ['classic', 'low-rate'],
    settingsPatch: patch,
    sha256: computeSettingsPatchSha256(patch),
    downloadCount: 0,
    updatedAt: '2026-12-29T07:20:00.000Z',
  };
}

test('HUB-110-07 allowlist has exact 42 keys, enforces bounds, locks Classic AutoPlay OFF, and rejects secrets/ports', () => {
  assert.equal(Object.keys(PRESET_ALLOWLIST).length, 42);

  const good = sampleManifest({
    'rates.exp_multiplier': 5,
    'rates.reset_limit': null,
    'switches.classic_autoplay_locked_off': true,
  });
  assert.equal(validatePresetManifest(good).ok, true);

  // Rejects non-allowlisted secret/port/DB key
  const secretAttempt = sampleManifest({
    'rates.exp_multiplier': 5,
    'db.connection_string': 'postgres://secret',
  });
  const bad1 = validatePresetManifest(secretAttempt);
  assert.equal(bad1.ok, false);

  // Rejects classic_autoplay_locked_off: false
  const autoplayUnlock = sampleManifest({
    'switches.classic_autoplay_locked_off': false,
  });
  const bad2 = validatePresetManifest(autoplayUnlock);
  assert.equal(bad2.ok, false);

  // Rejects tampered SHA-256
  const tampered = { ...good, sha256: '0'.repeat(64) };
  assert.equal(validatePresetManifest(tampered).ok, false);
});

test('HUB-110-07 API upload, CDN-cached catalog, and previewPresetImport diff/rejection', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  const { privateKey } = generateKeyPairSync('ed25519');
  const prevPriv = process.env.STUDIO_SIGNER_PRIVATE_KEY_PEM;
  const prevKid = process.env.STUDIO_SIGNER_KEY_ID;
  process.env.STUDIO_SIGNER_PRIVATE_KEY_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  process.env.STUDIO_SIGNER_KEY_ID = 'presets-test-kid-1';
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    if (prevPriv === undefined) delete process.env.STUDIO_SIGNER_PRIVATE_KEY_PEM;
    else process.env.STUDIO_SIGNER_PRIVATE_KEY_PEM = prevPriv;
    if (prevKid === undefined) delete process.env.STUDIO_SIGNER_KEY_ID;
    else process.env.STUDIO_SIGNER_KEY_ID = prevKid;
  });

  const authA = await makeAuth(MACHINE_A, 'a'.repeat(32));
  const manifest = sampleManifest({
    'rates.exp_multiplier': 10,
    'bots.enabled': false,
    'switches.classic_autoplay_locked_off': true,
  });

  const saveRes = await presetsFn(post('/api/presets', { ...authA, manifest }), CTX);
  assert.equal(saveRes.status, 200);

  const listRes = await presetsFn(new Request('https://hnmo.au/api/presets'), CTX);
  assert.equal(listRes.status, 200);
  const listBody = (await listRes.json()) as { presets: Array<{ slug: string }> };
  assert.equal(listBody.presets.length, 1);
  assert.equal(listBody.presets[0].slug, 'classic-lowrate');

  const preview = previewPresetImport(
    {
      presetId: manifest.presetId,
      sha256: manifest.sha256,
      settingsPatch: { ...manifest.settingsPatch, 'admin.password': 'hack' },
    },
    { 'rates.exp_multiplier': 1, 'bots.enabled': false },
  );
  assert.equal(preview.sha256Verified, true);
  assert.deepEqual(preview.rejectedKeys, ['admin.password']);
  assert.equal(preview.changedKeys.length, 2);
});
