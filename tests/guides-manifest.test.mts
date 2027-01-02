import test from 'node:test';
import assert from 'node:assert/strict';

import guidesManifestFn, {
  GUIDES_MANIFEST_CACHE_CONTROL,
} from '../netlify/functions/guides-manifest.mts';
import {
  computeGuidesManifestEtag,
  DEFAULT_GUIDES_MANIFEST,
  GUIDES_MANIFEST_SCHEMA_VERSION,
  isAllowedGuideMediaUrl,
  normalizeYouTubeEmbedUrl,
  readGuidesManifest,
  saveGuidesManifestOverride,
  stripAdminOnlyGuidesForPublic,
  undoGuidesManifestOverrideWithAudit,
  updateGuideYouTubeLinksWithAudit,
  validateGuidesManifest,
  type GuidesManifest,
} from '../netlify/lib/guides-manifest.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';

test('VG-AF-01: DEFAULT_GUIDES_MANIFEST has schemaVersion 2, 6 categories x 5 clips = 30 unique guides, zero GitHub links', () => {
  assert.equal(DEFAULT_GUIDES_MANIFEST.schemaVersion, GUIDES_MANIFEST_SCHEMA_VERSION);
  assert.equal(DEFAULT_GUIDES_MANIFEST.categories.length, 6);
  assert.equal(DEFAULT_GUIDES_MANIFEST.guides.length, 30);

  const valid = validateGuidesManifest(DEFAULT_GUIDES_MANIFEST);
  assert.equal(valid.ok, true);

  const serialized = JSON.stringify(DEFAULT_GUIDES_MANIFEST);
  assert.doesNotMatch(serialized, /github\.com|githubusercontent\.com|gitlab\.com/i);

  const orders = DEFAULT_GUIDES_MANIFEST.guides.map((g) => g.order);
  assert.equal(new Set(orders).size, 30);
  assert.equal(Math.min(...orders), 1);
  assert.equal(Math.max(...orders), 30);
});

test('VG-AF-01: strict origin allowlist rejects http://, arbitrary domains, youtube.com, and github.com', async () => {
  assert.equal(isAllowedGuideMediaUrl('https://download.hnmo.au/guides/g01-first-time-setup-en.mp4', 'cdn'), true);
  assert.equal(isAllowedGuideMediaUrl('https://www.youtube-nocookie.com/embed/abc123', 'youtube-unlisted'), true);

  assert.equal(isAllowedGuideMediaUrl('http://download.hnmo.au/guides/g01.mp4', 'cdn'), false);
  assert.equal(isAllowedGuideMediaUrl('https://evil.example.com/guides/g01.mp4', 'cdn'), false);
  assert.equal(isAllowedGuideMediaUrl('https://github.com/org/repo/blob/main/g01.mp4', 'cdn'), false);
  assert.equal(isAllowedGuideMediaUrl('https://www.youtube.com/embed/abc123', 'youtube-unlisted'), false);

  const store = memoryStore();
  const badManifest: GuidesManifest = structuredClone(DEFAULT_GUIDES_MANIFEST);
  badManifest.guides[0].videoSources.en.url = 'https://github.com/leak/video.mp4';

  const saved = await saveGuidesManifestOverride(store, badManifest);
  assert.equal(saved.ok, false);

  // Stored invalid manifest falls back safely to DEFAULT_GUIDES_MANIFEST
  const loaded = await readGuidesManifest(store);
  assert.equal(loaded.guides.length, 30);
});

test('VG-AF-01: GET /api/guides-manifest returns schemaVersion 2 with CDN s-maxage=3600 and ETag / 304 support', async () => {
  const store = memoryStore();
  useStoreForTests(store);

  const res = await guidesManifestFn(new Request('https://hnmo.au/api/guides-manifest', { method: 'GET' }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), GUIDES_MANIFEST_CACHE_CONTROL);
  assert.equal(res.headers.get('netlify-cache-tag'), 'guides-manifest');
  assert.equal(res.headers.get('cache-tag'), 'guides-manifest');
  assert.match(res.headers.get('cache-control') ?? '', /s-maxage=3600/);

  const etag = res.headers.get('etag');
  const expectedPublic = stripAdminOnlyGuidesForPublic(DEFAULT_GUIDES_MANIFEST);
  assert.equal(etag, computeGuidesManifestEtag(expectedPublic));

  const rawBody = await res.text();
  assert.doesNotMatch(rawBody, /\bbots?\b/i, 'Public /api/guides-manifest must never name bots');
  const body = JSON.parse(rawBody) as GuidesManifest;
  assert.equal(body.schemaVersion, 2);
  assert.equal(body.guides.length, 29);
  assert.equal(body.guides.some((g) => g.guideId === 'g21-ai-player-bots'), false);

  const notModified = await guidesManifestFn(
    new Request('https://hnmo.au/api/guides-manifest', {
      method: 'GET',
      headers: { 'if-none-match': etag! },
    }),
  );
  assert.equal(notModified.status, 304);

  const badMethod = await guidesManifestFn(
    new Request('https://hnmo.au/api/guides-manifest', { method: 'POST' }),
  );
  assert.equal(badMethod.status, 405);

  useStoreForTests(null);
});

test('VG-AF-01: normalizeYouTubeEmbedUrl converts youtu.be and watch?v= links to youtube-nocookie embed URLs', () => {
  const id = 'dQw4w9WgXcQ';
  const expected = `https://www.youtube-nocookie.com/embed/${id}`;
  assert.equal(normalizeYouTubeEmbedUrl(`https://youtu.be/${id}`), expected);
  assert.equal(normalizeYouTubeEmbedUrl(`https://youtu.be/${id}?si=abc123&t=15`), expected);
  assert.equal(normalizeYouTubeEmbedUrl(`https://www.youtube.com/watch?v=${id}`), expected);
  assert.equal(normalizeYouTubeEmbedUrl(`https://m.youtube.com/watch?v=${id}&list=PL123`), expected);
  assert.equal(normalizeYouTubeEmbedUrl(`https://www.youtube.com/embed/${id}`), expected);
  assert.equal(normalizeYouTubeEmbedUrl(`https://www.youtube-nocookie.com/embed/${id}`), expected);
  assert.equal(normalizeYouTubeEmbedUrl(`https://www.youtube.com/shorts/${id}`), expected);

  assert.equal(normalizeYouTubeEmbedUrl(`http://youtu.be/${id}`), null);
  assert.equal(normalizeYouTubeEmbedUrl('https://youtu.be/short'), null);
  assert.equal(normalizeYouTubeEmbedUrl(`https://evil.example.com/watch?v=${id}`), null);
  assert.equal(normalizeYouTubeEmbedUrl(`https://github.com/org/repo/watch?v=${id}`), null);
  assert.equal(normalizeYouTubeEmbedUrl('not-a-url'), null);
});

test('VG-AF-01: owner YouTube link overrides normalize, audit, undo, and never expose g21 publicly', async () => {
  const store = memoryStore();
  const updated = await updateGuideYouTubeLinksWithAudit(
    store,
    [
      { guideId: 'g01-first-time-setup', en: 'https://youtu.be/dQw4w9WgXcQ', vi: 'https://www.youtube.com/watch?v=9bZkp7q19f0' },
      { guideId: 'g21-ai-player-bots', en: 'https://www.youtube.com/shorts/kJQP7kiw5Fk' },
    ],
    'owner-dev-1',
    '2027-01-02T01:45:00Z',
  );
  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  assert.equal(updated.canUndo, true);
  assert.equal(updated.audit.length, 1);
  assert.equal(updated.audit[0].action, 'update');
  assert.deepEqual(updated.audit[0].guideIds, ['g01-first-time-setup', 'g21-ai-player-bots']);
  assert.equal(
    updated.manifest.guides.find((g) => g.guideId === 'g01-first-time-setup')?.videoSources.en.url,
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
  );

  // Public view still strips g21 completely and exposes g01 YouTube embed URL.
  const pub = stripAdminOnlyGuidesForPublic(await readGuidesManifest(store));
  assert.equal(pub.guides.some((g) => g.guideId === 'g21-ai-player-bots'), false);
  assert.doesNotMatch(JSON.stringify(pub), /\bbots?\b/i);
  assert.equal(
    pub.guides.find((g) => g.guideId === 'g01-first-time-setup')?.videoSources.vi.url,
    'https://www.youtube-nocookie.com/embed/9bZkp7q19f0',
  );

  // Invalid link is rejected without changing saved manifest.
  const bad = await updateGuideYouTubeLinksWithAudit(
    store,
    [{ guideId: 'g01-first-time-setup', en: 'https://github.com/org/repo/watch?v=dQw4w9WgXcQ' }],
    'owner-dev-1',
  );
  assert.equal(bad.ok, false);

  // Undo restores previous manifest cleanly.
  const undone = await undoGuidesManifestOverrideWithAudit(store, 'owner-dev-1', '2027-01-02T01:46:00Z');
  assert.equal(undone.ok, true);
  assert.equal(undone.canUndo, false);
  assert.equal(undone.audit[0].action, 'undo');
  assert.equal(
    undone.manifest.guides.find((g) => g.guideId === 'g01-first-time-setup')?.videoSources.en.kind,
    'cdn-mp4',
  );
});
