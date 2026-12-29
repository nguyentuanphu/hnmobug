// HUB-110-VERSION-COMPAT: Version compatibility matrix tests (1.0.8 -> 1.0.9 -> 1.1.0, pre-release,
// below-min forced-update, invalid semver fail-closed, and EN/VI notice parity).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareSemver,
  DEFAULT_110_COMPAT_POLICY,
  evaluateVersionCompatibility,
  parseStrictSemver,
} from '../netlify/lib/version-compat.mts';

test('HUB-110-VERSION-COMPAT handles 1.0.8 -> 1.0.9 -> 1.1.0 upgrade paths without breaking 1.0.9 hosts', () => {
  // 1.0.8 is below minSupportedVersion (1.0.9) -> forced update
  const v108 = evaluateVersionCompatibility('1.0.8', DEFAULT_110_COMPAT_POLICY);
  assert.equal(v108.ok, true);
  if (v108.ok) {
    assert.equal(v108.status, 'unsupported');
    assert.equal(v108.updateRequired, true);
    assert.equal(v108.updateRecommended, true);
    assert.ok(v108.notice.en.includes('1.0.8') && v108.notice.vi.includes('1.0.8'));
  }

  // 1.0.9 remains supported (update-available, NOT forced) when 1.1.0 ships
  const v109 = evaluateVersionCompatibility('1.0.9', DEFAULT_110_COMPAT_POLICY);
  assert.equal(v109.ok, true);
  if (v109.ok) {
    assert.equal(v109.status, 'update-available');
    assert.equal(v109.updateRequired, false);
    assert.equal(v109.updateRecommended, false);
    assert.ok(v109.notice.en.includes('1.1.0') && v109.notice.vi.includes('1.1.0'));
  }

  // 1.1.0 is current
  const v110 = evaluateVersionCompatibility('1.1.0', DEFAULT_110_COMPAT_POLICY);
  assert.equal(v110.ok, true);
  if (v110.ok) {
    assert.equal(v110.status, 'current');
    assert.equal(v110.updateRequired, false);
  }

  // Recommended intermediate tier
  const recPolicy = {
    minSupportedVersion: '1.0.9',
    recommendedVersion: '1.1.0',
    latestVersion: '1.1.1',
  };
  const v109Rec = evaluateVersionCompatibility('1.0.9', recPolicy);
  assert.equal(v109Rec.ok, true);
  if (v109Rec.ok) {
    assert.equal(v109Rec.status, 'update-recommended');
    assert.equal(v109Rec.updateRequired, false);
    assert.equal(v109Rec.updateRecommended, true);
  }
});

test('HUB-110-VERSION-COMPAT handles pre-release ordering, invalid semver fail-closed, and EN/VI parity', () => {
  const rc1 = parseStrictSemver('1.1.0-rc.1');
  const rc2 = parseStrictSemver('1.1.0-rc.2');
  const rel = parseStrictSemver('1.1.0');
  assert.ok(rc1 && rc2 && rel);
  assert.equal(compareSemver(rc1, rc2), -1);
  assert.equal(compareSemver(rc2, rel), -1);

  const rcEval = evaluateVersionCompatibility('1.1.0-rc.1', DEFAULT_110_COMPAT_POLICY);
  assert.equal(rcEval.ok, true);
  if (rcEval.ok) assert.equal(rcEval.status, 'update-available');

  for (const bad of ['', 'v1.0.9', '1.0', '01.0.9', '1.0.9+meta', '1.0.9;drop', null, 123]) {
    const res = evaluateVersionCompatibility(bad, DEFAULT_110_COMPAT_POLICY);
    assert.equal(res.ok, false);
    assert.equal(res.status, 'invalid');
    assert.ok(res.notice.en.length > 0 && res.notice.vi.length > 0);
    assert.equal(JSON.stringify(res.notice).includes('github.com'), false);
  }

  // Inverted policy fails closed
  const badPolicy = evaluateVersionCompatibility('1.0.9', {
    minSupportedVersion: '1.1.0',
    recommendedVersion: '1.0.9',
    latestVersion: '1.1.0',
  });
  assert.equal(badPolicy.ok, false);
  if (!badPolicy.ok) assert.equal(badPolicy.error, 'invalid_policy');
});
