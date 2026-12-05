// The manifest the update check hands out (the .sig next to it is covered in update-check.test.mts): the cached copy is used only when the version inside is the tag and, when the
// published release pinned its manifest hash, the hash matches; a fetched manifest must name the tag and hash to the pin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolveManifestFiles } from '../netlify/lib/updates.mts';
import { memoryStore } from './memory-store.mts';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

function setup(t: { after: (fn: () => void) => void }, remote: Record<string, string>) {
  const store = memoryStore();
  const fetched: string[] = [];
  const saved = { fetch: globalThis.fetch, updates: process.env.UPDATES_URL };
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  globalThis.fetch = (async (url: string) => {
    if (url.endsWith('/manifest.json')) fetched.push(url);
    return url in remote ? new Response(remote[url], { status: 200 }) : new Response(null, { status: 404 });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = saved.fetch;
    if (saved.updates === undefined) delete process.env.UPDATES_URL; else process.env.UPDATES_URL = saved.updates;
  });
  return { store, fetched };
}
const URL_ = (tag: string) => `https://cdn.example/hnmo/releases/${tag}/manifest.json`;
const text = (version: string, sha = A) => JSON.stringify({ version, files: [{ path: 'server/a.dll', sha256: sha }] });

test('a cached manifest whose version is not the tag is ignored and the real one is fetched', async (t) => {
  const { store, fetched } = setup(t, { [URL_('1.0.2')]: text('1.0.2') });
  await store.setJSON('releases/1.0.2/manifest', { version: '1.0.1', files: [{ path: 'old.dll', sha256: B }] });
  const files = await resolveManifestFiles(store, '1.0.2');
  assert.deepEqual(files?.map((f) => f.path), ['server/a.dll']);
  assert.equal(fetched.length, 1);
  assert.equal(((await store.get('releases/1.0.2/manifest', { type: 'json' })) as { version: string }).version, '1.0.2');
});

test('a manifest fetched with another version inside, bad JSON or a bad shape is refused and not cached', async (t) => {
  for (const body of [text('1.0.1'), '{ nope', JSON.stringify({ version: '1.0.2', files: [] }), JSON.stringify({ version: '1.0.2', files: [{ path: '../x', sha256: A }] })]) {
    const { store } = setup(t, { [URL_('1.0.2')]: body });
    assert.equal(await resolveManifestFiles(store, '1.0.2'), null);
    assert.equal(await store.get('releases/1.0.2/manifest'), null);
  }
});

test('with a pinned hash the cache must carry the same hash, and the fetched bytes must hash to it', async (t) => {
  const good = text('1.0.2');
  const { store, fetched } = setup(t, { [URL_('1.0.2')]: good });
  // a cache without a hash, or with another one, is not trusted
  await store.setJSON('releases/1.0.2/manifest', { version: '1.0.2', files: [{ path: 'stale.dll', sha256: B }] });
  assert.deepEqual((await resolveManifestFiles(store, '1.0.2', hashOf(good)))?.map((f) => f.path), ['server/a.dll']);
  assert.equal(fetched.length, 1);
  // now the cache has the hash and is used without a fetch
  assert.deepEqual((await resolveManifestFiles(store, '1.0.2', hashOf(good)))?.map((f) => f.path), ['server/a.dll']);
  assert.equal(fetched.length, 1);
  // bytes that changed on the storage after the release was published are refused
  const changed = setup(t, { [URL_('1.0.2')]: text('1.0.2', B) });
  assert.equal(await resolveManifestFiles(changed.store, '1.0.2', hashOf(good)), null);
  assert.equal(await changed.store.get('releases/1.0.2/manifest'), null);
});

test('a first-format cache (version and files only) is read again once, and still serves a release with no pinned hash when the storage has nothing', async (t) => {
  const { store, fetched } = setup(t, {});
  await store.setJSON('releases/1.0.2/manifest', { version: '1.0.2', files: [{ path: 'server/a.dll', sha256: A }] });
  assert.equal((await resolveManifestFiles(store, '1.0.2'))?.length, 1);
  assert.equal(fetched.length, 1);
});

test('a first-format cache is replaced by a format-2 entry when the storage answers', async (t) => {
  const good = text('1.0.2');
  const { store, fetched } = setup(t, { [URL_('1.0.2')]: good });
  await store.setJSON('releases/1.0.2/manifest', { version: '1.0.2', files: [{ path: 'server/a.dll', sha256: A }] });
  assert.equal((await resolveManifestFiles(store, '1.0.2'))?.length, 1);
  assert.equal(((await store.get('releases/1.0.2/manifest', { type: 'json' })) as { format: number }).format, 2);
  assert.equal((await resolveManifestFiles(store, '1.0.2'))?.length, 1);
  assert.equal(fetched.length, 1);
});

test('a manifest bigger than the limit is refused', async (t) => {
  const { store } = setup(t, { [URL_('1.0.2')]: ' '.repeat(5 * 1024 * 1024) + text('1.0.2') });
  assert.equal(await resolveManifestFiles(store, '1.0.2'), null);
});
