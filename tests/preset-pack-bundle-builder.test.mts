import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PRESET_MODULE_KEYS,
  buildSignedPresetPackBundle,
  canonicalJsonStringify,
  computePresetBundleDiff,
  validatePresetRollbackSnapshot,
} from '../netlify/lib/preset-pack-bundle-builder.mts';

const HUB_KID = '0123456789abcdef';

test('HUB-110-PRESET-PACK-BUNDLE-BUILDER: deterministic canonical JSON, 8 modules, SHA-256 digest, diff, and rollback validation', () => {
  // Canonical JSON ordering invariant
  assert.equal(
    canonicalJsonStringify({ b: 2, a: { y: 1, x: 0 } }),
    canonicalJsonStringify({ a: { x: 0, y: 1 }, b: 2 }),
  );
  assert.equal(PRESET_MODULE_KEYS.length, 8);

  const med = buildSignedPresetPackBundle({
    presetId: 'medium_balanced',
    hubKid: HUB_KID,
    signatureVerified: true,
  });
  assert.equal(med.ok, true);
  if (!med.ok) return;

  const hard = buildSignedPresetPackBundle({
    presetId: 'hard_classic_grind',
    hubKid: HUB_KID,
    signatureVerified: true,
  });
  assert.equal(hard.ok, true);
  if (!hard.ok) return;

  const diffs = computePresetBundleDiff(med.bundle, hard.bundle);
  assert.ok(diffs.some((d) => d.moduleKey === 'shops'));
  assert.ok(diffs.some((d) => d.moduleKey === 'bots'));
  assert.ok(diffs.some((d) => d.moduleKey === 'autoplay_policy'));

  // Rollback snapshot validates cleanly
  assert.equal(validatePresetRollbackSnapshot(med.bundle, med.bundle.contentSha256).ok, true);

  // Tampered canonicalJson fails rollback verification
  const tampered = { ...med.bundle, canonicalJson: med.bundle.canonicalJson.replace('50000', '999999') };
  const tamperedRes = validatePresetRollbackSnapshot(tampered, med.bundle.contentSha256);
  assert.equal(tamperedRes.ok, false);
  if (!tamperedRes.ok) assert.equal(tamperedRes.error, 'digest_mismatch');
});
