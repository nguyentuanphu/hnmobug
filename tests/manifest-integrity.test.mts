// HUB-110-MANIFEST-INTEGRITY: Release manifest SHA-256, HTTPS-only URL allowlist, anti-downgrade semver,
// and Cache-Control / nosniff header conformance tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import latestFn from '../netlify/functions/latest.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import {
  assertSemverMonotonic,
  isAllowedDownloadUrl,
  isValidLowerSha256,
  resolveAllowedDownloadOrigins,
  validateReleaseManifestIntegrity,
} from '../netlify/lib/manifest-integrity.mts';
import { memoryStore } from './memory-store.mts';

test('HUB-110-MANIFEST-INTEGRITY validates lowercase 64-hex SHA-256, HTTPS allowlist, and anti-downgrade semver', () => {
  const validSha = 'a'.repeat(64);
  assert.equal(isValidLowerSha256(validSha), true);
  assert.equal(isValidLowerSha256('A'.repeat(64)), false);
  assert.equal(isValidLowerSha256('a'.repeat(63)), false);
  assert.equal(isValidLowerSha256('g'.repeat(64)), false);

  const origins = resolveAllowedDownloadOrigins(['https://cdn.example']);
  assert.equal(isAllowedDownloadUrl('https://download.hnmo.au/releases/1.1.0/HNMO.zip', origins), true);
  assert.equal(isAllowedDownloadUrl('https://cdn.example/releases/1.1.0/HNMO.zip', origins), true);
  assert.equal(isAllowedDownloadUrl('http://download.hnmo.au/releases/1.1.0/HNMO.zip', origins), false);
  assert.equal(isAllowedDownloadUrl('javascript:alert(1)', origins), false);
  assert.equal(isAllowedDownloadUrl('https://evil.example/HNMO.zip', origins), false);
  assert.equal(isAllowedDownloadUrl('https://user:pass@download.hnmo.au/HNMO.zip', origins), false);

  assert.deepEqual(assertSemverMonotonic('1.1.0', '1.1.1'), { ok: true });
  assert.deepEqual(assertSemverMonotonic('1.1.0', '1.0.9'), { ok: false, error: 'downgrade_blocked' });
  assert.deepEqual(assertSemverMonotonic('1.1.0', '1.0.9', { allowRollback: true }), { ok: true });

  assert.deepEqual(
    validateReleaseManifestIntegrity({
      version: '1.1.0',
      manifestSha256: validSha,
      downloadUrl: 'https://download.hnmo.au/releases/1.1.0/HNMO.zip',
      files: [{ path: 'HNMO.exe', sha256: validSha }],
    }, origins),
    { ok: true },
  );
  assert.deepEqual(
    validateReleaseManifestIntegrity({
      version: '1.1.0',
      files: [{ path: 'HNMO.exe', sha256: 'BAD' }],
    }, origins),
    { ok: false, error: 'invalid_sha256' },
  );
  assert.deepEqual(
    validateReleaseManifestIntegrity({
      version: '1.1.0',
      downloadUrl: 'http://download.hnmo.au/HNMO.zip',
      files: [{ path: 'HNMO.exe', sha256: validSha }],
    }, origins),
    { ok: false, error: 'invalid_download_url' },
  );
});

test('HUB-110-MANIFEST-INTEGRITY /api/latest enforces nosniff, safe Cache-Control, and strips untrusted/non-HTTPS html_url', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  await store.setJSON('config/latest', {
    tag: '1.1.0',
    published: '2026-12-29T12:00:00.000Z',
    notes: 'Release 1.1.0',
    url: 'javascript:alert(1)',
  });

  const res = await latestFn(new Request('https://hnmo.au/api/latest'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
  const body = (await res.json()) as { tag_name: string; html_url: string };
  assert.equal(body.tag_name, '1.1.0');
  assert.equal(body.html_url, '');
});
