// HUB-110-11: Declarative seasonal event packs schema validation, Ed25519 signature, and CDN-cached JSON bundle serving.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as edSign } from 'node:crypto';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import {
  canonicalOverlayBytes,
  computeOverlaySha256,
  saveSeasonalPack,
  SEASONAL_PACK_SIGN_DOMAIN,
  validateSeasonalPackManifest,
  type DeclarativeOverlay,
} from '../netlify/lib/seasonal-packs.mts';
import packsFn from '../netlify/functions/seasonal-packs.mts';
import { memoryStore } from './memory-store.mts';

test('HUB-110-11 validates declarative overlay, Ed25519 signature, and rejects DLL/WASM or extra fields', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const overlay: DeclarativeOverlay = {
    schedules: [{ slotId: 'slot-1', realm: 's6', label: { en: 'Lunar Boss', vi: 'Boss Tết' }, cronUtc: '0 12 * * *', durationMinutes: 30 }],
    announcements: [{ announcementId: 'ann-1', trigger: 'pack-start', text: { en: 'Event started!', vi: 'Sự kiện bắt đầu!' } }],
    rateMultipliers: { expMultiplier: 2, dropMultiplier: 1.5 },
    spawnOverlays: [{ realm: 's6', mapNumber: 0, monsterNumber: 412, count: 3, respawnSeconds: 300, x: 130, y: 120, radius: 10 }],
    rewardEntries: [{ realm: 's6', itemGroup: 14, itemNumber: 13, weight: 100, minLevel: 0, maxLevel: 0 }],
  };
  const sha = computeOverlaySha256(overlay);
  const sig = edSign(null, Buffer.concat([Buffer.from(SEASONAL_PACK_SIGN_DOMAIN, 'utf8'), canonicalOverlayBytes(overlay)]), privateKey).toString('base64');

  const manifest = {
    schemaVersion: 1,
    packId: 'lunar-2027',
    seasonTheme: 'lunar-new-year',
    title: { en: 'Lunar New Year', vi: 'Tết Nguyên Đán' },
    description: { en: 'Declarative Lunar New Year event pack', vi: 'Gói sự kiện Tết Nguyên Đán' },
    compatibleRealms: ['s6', 's9'],
    startsAtUtc: '2027-02-01T00:00:00.000Z',
    endsAtUtc: '2027-02-15T23:59:59.000Z',
    bundleSha256: sha,
    bundleSignature: sig,
    keyId: 'pack-key-1',
    bundleUrl: 'https://hnmo.au/packs/lunar-2027.json',
    declarativeOverlay: overlay,
  };

  assert.equal(validateSeasonalPackManifest(manifest, pubPem).ok, true);
  assert.equal(validateSeasonalPackManifest({ ...manifest, bundleUrl: 'https://hnmo.au/packs/evil.dll' }, pubPem).ok, false);
  assert.equal(validateSeasonalPackManifest({ ...manifest, extra: true }, pubPem).ok, false);

  const saved = await saveSeasonalPack(store, manifest, pubPem);
  assert.equal(saved.ok, true);

  const listRes = await packsFn(new Request('https://hnmo.au/api/seasonal-packs'));
  assert.equal(listRes.status, 200);
  const listBody = (await listRes.json()) as { packs: Array<{ packId: string }> };
  assert.equal(listBody.packs[0].packId, 'lunar-2027');

  const bundleRes = await packsFn(new Request('https://hnmo.au/packs/lunar-2027.json'));
  assert.equal(bundleRes.status, 200);
  const bundleBody = (await bundleRes.json()) as DeclarativeOverlay;
  assert.equal(bundleBody.rateMultipliers.expMultiplier, 2);
});
