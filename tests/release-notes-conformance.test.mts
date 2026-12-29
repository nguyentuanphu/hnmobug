import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RELEASE_NOTES,
  buildReleaseNotesFeed,
  containsInternalTerm,
  sanitizeReleaseNoteText,
} from '../netlify/lib/release-notes.mts';

test('HUB-110-RELEASE-NOTES: DEFAULT_RELEASE_NOTES passes parity, semver order, and internal-term checks', () => {
  const res = buildReleaseNotesFeed(DEFAULT_RELEASE_NOTES);
  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.equal(res.entries.length, DEFAULT_RELEASE_NOTES.length);
  assert.equal(res.entries[0].version, '1.1.0');
  assert.equal(res.entries[1].version, '1.0.9');

  for (const entry of res.entries) {
    assert.equal(entry.highlightsEn.length, entry.highlightsVi.length);
    assert.ok(entry.highlightsEn.length > 0);
    for (const line of [...entry.highlightsEn, ...entry.highlightsVi, ...entry.breakingChanges]) {
      assert.equal(containsInternalTerm(line), false);
      assert.equal(line.includes('<'), false);
      assert.equal(line.includes('>'), false);
    }
  }
});

test('HUB-110-RELEASE-NOTES: strips script/style/HTML tags and XSS payloads cleanly', () => {
  const dirty =
    'Added <script>alert("xss")</script><b>fast</b> updater <img src=x onerror=alert(1)> javascript:alert(2) <svg onload=alert(3)>x</svg>';
  const cleaned = sanitizeReleaseNoteText(dirty);

  assert.equal(cleaned.includes('<script'), false);
  assert.equal(cleaned.includes('alert("xss")'), false);
  assert.equal(cleaned.includes('<img'), false);
  assert.equal(cleaned.includes('onerror='), false);
  assert.equal(cleaned.includes('javascript:'), false);
  assert.equal(cleaned.includes('<svg'), false);
  assert.equal(cleaned.includes('<'), false);
  assert.equal(cleaned.includes('>'), false);
  assert.ok(cleaned.includes('Added'));
  assert.ok(cleaned.includes('fast'));
  assert.ok(cleaned.includes('updater'));
});

test('HUB-110-RELEASE-NOTES: sorts entries newest-first by strict semver including prereleases', () => {
  const res = buildReleaseNotesFeed([
    {
      version: '1.0.9',
      releasedAt: '2026-12-10T00:00:00Z',
      highlightsEn: ['Older stable release'],
      highlightsVi: ['Phiên bản ổn định cũ hơn'],
    },
    {
      version: '1.1.0-rc.2',
      releasedAt: '2026-12-25T00:00:00Z',
      highlightsEn: ['Release candidate two'],
      highlightsVi: ['Bản thử nghiệm hai'],
    },
    {
      version: '1.1.0',
      releasedAt: '2026-12-29T00:00:00Z',
      highlightsEn: ['Final 1.1.0 release'],
      highlightsVi: ['Phiên bản chính thức 1.1.0'],
    },
    {
      version: '1.1.0-rc.10',
      releasedAt: '2026-12-26T00:00:00Z',
      highlightsEn: ['Release candidate ten'],
      highlightsVi: ['Bản thử nghiệm mười'],
    },
  ]);

  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.deepEqual(
    res.entries.map((e) => e.version),
    ['1.1.0', '1.1.0-rc.10', '1.1.0-rc.2', '1.0.9'],
  );
});

test('HUB-110-RELEASE-NOTES: rejects EN/VI parity mismatch, invalid semver, and internal/private terms', () => {
  const parityRes = buildReleaseNotesFeed([
    {
      version: '1.1.0',
      releasedAt: '2026-12-29T00:00:00Z',
      highlightsEn: ['Item 1', 'Item 2'],
      highlightsVi: ['Mục 1'],
    },
  ]);
  assert.equal(parityRes.ok, false);
  if (!parityRes.ok) {
    assert.equal(parityRes.errors[0].reason, 'en_vi_parity_mismatch');
  }

  const semverRes = buildReleaseNotesFeed([
    {
      version: 'v1.1.0',
      releasedAt: '2026-12-29T00:00:00Z',
      highlightsEn: ['Item 1'],
      highlightsVi: ['Mục 1'],
    },
  ]);
  assert.equal(semverRes.ok, false);
  if (!semverRes.ok) {
    assert.equal(semverRes.errors[0].reason, 'invalid_semver');
  }

  const internalRes = buildReleaseNotesFeed([
    {
      version: '1.1.0',
      releasedAt: '2026-12-29T00:00:00Z',
      highlightsEn: ['See github.com/nguyentuanphu/HNMspare for details'],
      highlightsVi: ['Xem chi tiết nội bộ'],
    },
  ]);
  assert.equal(internalRes.ok, false);
  if (!internalRes.ok) {
    assert.equal(internalRes.errors[0].reason, 'internal_term_detected');
  }
});
