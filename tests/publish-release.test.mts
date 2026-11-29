import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { publishSignature, MAX_BAD, WINDOW_SECONDS } from '../netlify/lib/publish-release.mts';
import { memoryStore } from './memory-store.mts';
import publishFn from '../netlify/functions/publish-release.mts';

// A made-up key for these tests only (not a real secret).
const KEY = 'test-only-release-key-0123456789abcdef0123456789';
const NOW = 1_800_000_000;
const ctx = { ip: '203.0.113.7' };

type Setup = { store: ReturnType<typeof memoryStore>; purged: string[][]; heads: string[]; present: Set<string> };

function setup(t: { after: (fn: () => void) => void }, key: string | undefined = KEY): Setup {
  const store = memoryStore();
  const purged: string[][] = [];
  const heads: string[] = [];
  const present = new Set<string>(['https://cdn.example/hnmo/releases/1.0.1/HNMO.zip', 'https://cdn.example/hnmo/releases/1.0.0/HNMO.zip', 'https://cdn.example/hnmo/releases/0.9.0/HNMO.zip']);
  useStoreForTests(store);
  usePurgerForTests(async (tags) => { purged.push(tags); });
  const saved = { key: process.env.RELEASE_PUBLISH_KEY, updates: process.env.UPDATES_URL, fetch: globalThis.fetch, now: Date.now };
  if (key === undefined) delete process.env.RELEASE_PUBLISH_KEY; else process.env.RELEASE_PUBLISH_KEY = key;
  process.env.UPDATES_URL = 'https://cdn.example/hnmo/';
  Date.now = () => NOW * 1000;
  globalThis.fetch = (async (url: string, init?: { method?: string }) => {
    assert.equal(init?.method, 'HEAD');
    heads.push(url);
    return new Response(null, { status: present.has(url) ? 200 : 404 });
  }) as typeof fetch;
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    if (saved.key === undefined) delete process.env.RELEASE_PUBLISH_KEY; else process.env.RELEASE_PUBLISH_KEY = saved.key;
    if (saved.updates === undefined) delete process.env.UPDATES_URL; else process.env.UPDATES_URL = saved.updates;
    globalThis.fetch = saved.fetch;
    Date.now = saved.now;
  });
  return { store, purged, heads, present };
}

const send = (body: unknown, ip = ctx.ip) => publishFn(new Request('https://hub.example/api/publish-release', { method: 'POST', body: JSON.stringify(body) }), { ip });
const signed = (tag: string, stamp = NOW, key = KEY) => ({ tag, timestamp: stamp, signature: publishSignature(key, tag, String(stamp)) });
const latest = async (s: Setup) => (await s.store.get('config/latest', { type: 'json' })) as { tag: string; url: string; notes: string; published: string } | null;

test('the signature is HMAC-SHA256 over "publish-release\\n<tag>\\n<timestamp>" (fixed vector the workflow also checks)', () => {
  assert.equal(publishSignature('k'.repeat(32), '1.2.3', '1800000000'),
    createHmac('sha256', 'k'.repeat(32)).update('publish-release\n1.2.3\n1800000000').digest('hex'));
  assert.equal(publishSignature('k'.repeat(32), '1.2.3', '1800000000'), '0d09e5908b2237a4f69b7e6876f70a81c8ebf97a4423f24e9a85f71783a0996d');
});

test('a valid request sets the latest release exactly like the console and purges the latest tag', async (t) => {
  const s = setup(t);
  const res = await send(signed('1.0.1'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, tag: '1.0.1', changed: true });
  const stored = await latest(s);
  assert.deepEqual(Object.keys(stored!).sort(), ['notes', 'published', 'tag', 'url']);
  assert.equal(stored!.tag, '1.0.1');
  assert.equal(stored!.url, '');
  assert.equal(stored!.notes, '');
  assert.equal(stored!.published, new Date(NOW * 1000).toISOString());
  assert.deepEqual(s.purged, [['latest']]);
  assert.deepEqual(s.heads, ['https://cdn.example/hnmo/releases/1.0.1/HNMO.zip']);
});

test('a bad signature, a wrong tag or timestamp, or a malformed request is refused with the same generic answer', async (t) => {
  const s = setup(t);
  for (const body of [
    { ...signed('1.0.1'), signature: 'a'.repeat(64) },
    { ...signed('1.0.1', NOW, 'another-key-another-key-another-key-123'), },
    { ...signed('1.0.1'), tag: '1.0.2' },
    { ...signed('1.0.1'), timestamp: NOW + 1 },
    { ...signed('1.0.1'), signature: 'zz' },
    { tag: '1.0', timestamp: NOW, signature: publishSignature(KEY, '1.0', String(NOW)) },
    { tag: '1.0.1' },
    'nope',
  ]) {
    const res = await send(body);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'refused' });
    // a new address each time so the lockout of one doesn't hide the answer
    s.store.data.clear();
  }
  assert.equal(await latest(s), null);
  assert.deepEqual(s.purged, []);
});

test('GET and other methods are refused', async (t) => {
  setup(t);
  const res = await publishFn(new Request('https://hub.example/api/publish-release'), ctx);
  assert.equal(res.status, 405);
});

test('a stale or a future timestamp is refused even when correctly signed; the edge of the window is accepted', async (t) => {
  const s = setup(t);
  for (const stamp of [NOW - WINDOW_SECONDS - 1, NOW + WINDOW_SECONDS + 1]) {
    const res = await send(signed('1.0.1', stamp));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'refused' });
  }
  assert.equal(await latest(s), null);
  assert.equal((await send(signed('1.0.1', NOW - WINDOW_SECONDS))).status, 200);
});

test('a captured request cannot be replayed inside the window; the marker is small and an expired one is dropped', async (t) => {
  const s = setup(t);
  const body = signed('1.0.1');
  assert.equal((await send(body)).status, 200);
  const replay = await send(body);
  assert.equal(replay.status, 403);
  assert.deepEqual(await replay.json(), { error: 'refused' });
  const markers = [...s.store.data.keys()].filter((k) => k.startsWith('publish-used/'));
  assert.equal(markers.length, 1);
  assert.ok(s.store.data.get(markers[0])!.length < 60);
  // an old marker left over from an earlier release is removed by the next valid request
  s.store.data.set('publish-used/old', JSON.stringify({ until: NOW - 1 }));
  assert.equal((await send(signed('1.0.1', NOW + 1))).status, 200);
  assert.equal(s.store.data.has('publish-used/old'), false);
});

test('an unset or too short key refuses everything, with the same generic answer', async (t) => {
  for (const key of [undefined, '', 'short']) {
    const s = setup(t, key);
    const res = await send(signed('1.0.1', NOW, key || 'x'));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'refused' });
    assert.equal(await latest(s), null);
  }
});

test('a release whose HNMO.zip is not on the storage changes nothing', async (t) => {
  const s = setup(t);
  await s.store.setJSON('config/latest', { tag: '1.0.0', url: '', notes: 'n', published: 'p' });
  const res = await send(signed('1.0.5'));
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'not-uploaded' });
  assert.equal((await latest(s))!.tag, '1.0.0');
  assert.deepEqual(s.purged, []);
});

test('an unreachable storage or an unsafe UPDATES_URL changes nothing', async (t) => {
  const s = setup(t);
  process.env.UPDATES_URL = 'http://cdn.example/hnmo';
  assert.equal((await send(signed('1.0.1'))).status, 502);
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  globalThis.fetch = (async () => { throw new Error('down'); }) as typeof fetch;
  assert.equal((await send(signed('1.0.1', NOW + 1))).status, 502);
  assert.equal(await latest(s), null);
  assert.deepEqual(s.purged, []);
});

test('an older version than the current latest is refused (going back stays a console action)', async (t) => {
  const s = setup(t);
  await s.store.setJSON('config/latest', { tag: '1.0.1', url: '', notes: 'n', published: 'p' });
  const res = await send(signed('1.0.0'));
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'older' });
  assert.equal((await latest(s))!.tag, '1.0.1');
  assert.deepEqual(s.purged, []);
  assert.deepEqual(s.heads, []);
});

test('versions compare by number, not text (1.0.10 is newer than 1.0.9)', async (t) => {
  const s = setup(t);
  s.present.add('https://cdn.example/hnmo/releases/1.0.10/HNMO.zip');
  await s.store.setJSON('config/latest', { tag: '1.0.9', url: '', notes: '', published: 'p' });
  assert.equal((await send(signed('1.0.10'))).status, 200);
  assert.equal((await latest(s))!.tag, '1.0.10');
});

test('the same tag twice is idempotent: the second answer is ok and writes and purges nothing', async (t) => {
  const s = setup(t);
  assert.equal((await send(signed('1.0.1'))).status, 200);
  const first = await latest(s);
  const second = await send(signed('1.0.1', NOW + 5));
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { ok: true, tag: '1.0.1', changed: false });
  assert.deepEqual(await latest(s), first);
  assert.equal(s.purged.length, 1);
  assert.equal(s.heads.length, 1);
});

test('it only sets config/latest: every other record stays as it was', async (t) => {
  const s = setup(t);
  await s.store.setJSON('config/limits', { enforce: true });
  await s.store.setJSON('config/console', { passwordHash: 'x', totpSecret: 'y', made: '' });
  await s.store.setJSON('licences/L-1', { id: 'L-1' });
  const before = new Map(s.store.data);
  assert.equal((await send(signed('1.0.1'))).status, 200);
  const changed = [...s.store.data.keys()].filter((k) => before.get(k) !== s.store.data.get(k)).sort();
  assert.deepEqual(changed.filter((k) => !k.startsWith('publish-used/')), ['config/latest']);
  assert.equal(changed.filter((k) => k.startsWith('publish-used/')).length, 1);
});

test('after repeated bad signatures an address is locked out, even for a good request; another address is not', async (t) => {
  const s = setup(t);
  for (let i = 0; i < MAX_BAD; i++) assert.equal((await send({ ...signed('1.0.1'), signature: 'a'.repeat(64) })).status, 403);
  const locked = await send(signed('1.0.1'));
  assert.equal(locked.status, 429);
  assert.equal(await latest(s), null);
  assert.equal((await send(signed('1.0.1'), '198.51.100.9')).status, 200);
});
