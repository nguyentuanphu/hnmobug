import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { publishMessage, publishSignature, MAX_BAD, WINDOW_SECONDS } from '../netlify/lib/publish-release.mts';
import { BASE, KEY, NOW, ctx, latest, manifestOf, publish, send, setup, sha, signed, signManifestBytes } from './release-fixtures.mts';

test('the signature is HMAC-SHA256 over "publish-release\\n<tag>\\n<timestamp>" (fixed vector the workflow also checks)', () => {
  assert.equal(publishSignature('k'.repeat(32), '1.2.3', '1800000000'),
    createHmac('sha256', 'k'.repeat(32)).update('publish-release\n1.2.3\n1800000000').digest('hex'));
  assert.equal(publishSignature('k'.repeat(32), '1.2.3', '1800000000'), '0d09e5908b2237a4f69b7e6876f70a81c8ebf97a4423f24e9a85f71783a0996d');
});

test('a valid request on a complete release sets the latest record (with its guard fields) and purges the latest tag', async (t) => {
  const s = setup(t);
  const res = await publish(s, '1.0.1');
  assert.equal(res.status, 200);
  const stored = (await latest(s))!;
  assert.deepEqual(await res.json(), { ok: true, tag: '1.0.1', changed: true, manifestSha256: stored.manifestSha256 });
  assert.deepEqual(Object.keys(stored).sort(), ['highWaterTag', 'macosHistory', 'macosTag', 'manifestSha256', 'notes', 'published', 'revision', 'tag', 'url']);
  assert.equal(stored.tag, '1.0.1');
  assert.equal(stored.highWaterTag, '1.0.1');
  assert.equal(stored.revision, 1);
  assert.match(stored.manifestSha256!, /^[0-9a-f]{64}$/);
  assert.equal(stored.url, '');
  assert.equal(stored.notes, '');
  assert.equal(stored.published, new Date(NOW * 1000).toISOString());
  assert.deepEqual(s.purged, [['latest']]);
  // the three archives, the manifest and its files were all looked at on the storage
  const heads = s.calls.filter((c) => c.method === 'HEAD').map((c) => c.url);
  for (const name of ['HNMO.zip', 'HNMO-macos.zip', 'HNMO-linux.deb', 'manifest.json']) assert.ok(heads.includes(`${BASE}/releases/1.0.1/${name}`), name);
  for (let i = 0; i < 3; i++) assert.ok(heads.includes(`${BASE}/files/${sha(i)}`));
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
    s.store.data.clear();
  }
  assert.equal(await latest(s), null);
  assert.deepEqual(s.purged, []);
});

test('GET and other methods are refused', async (t) => {
  setup(t);
  const { default: publishFn } = await import('../netlify/functions/publish-release.mts');
  const res = await publishFn(new Request('https://hub.example/api/publish-release'), ctx);
  assert.equal(res.status, 405);
});

test('a stale or a future timestamp is refused even when correctly signed; the edge of the window is accepted', async (t) => {
  const s = setup(t);
  s.release('1.0.1');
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
  s.release('1.0.1');
  const body = signed('1.0.1');
  assert.equal((await send(body)).status, 200);
  const replay = await send(body);
  assert.equal(replay.status, 403);
  assert.deepEqual(await replay.json(), { error: 'refused' });
  const markers = [...s.store.data.keys()].filter((k) => k.startsWith('publish-used/'));
  assert.equal(markers.length, 1);
  assert.ok(s.store.data.get(markers[0])!.length < 60);
  s.store.data.set('publish-used/old', JSON.stringify({ until: NOW - 1 }));
  assert.equal((await send(signed('1.0.1', NOW + 1))).status, 200);
  assert.equal(s.store.data.has('publish-used/old'), false);
});

test('an unset or too short key refuses everything, with the same generic answer', async (t) => {
  for (const key of [undefined, '', 'short']) {
    const s = setup(t, key);
    s.release('1.0.1');
    const res = await send(signed('1.0.1', NOW, key || 'x'));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'refused' });
    assert.equal(await latest(s), null);
  }
});

test('a partial release is refused with 409 not-uploaded and changes nothing: each missing object is caught', async (t) => {
  const cases: [string[], string, string[]?][] = [
    [['HNMO.zip'], 'archive-missing', ['HNMO.zip']],
    [['HNMO-windows-x64.zip'], 'archive-missing', ['HNMO-windows-x64.zip']],
    [['HNMO-linux.deb'], 'archive-missing', ['HNMO-linux.deb']],
    [['manifest.json'], 'manifest-missing', ['manifest.json']],
    [['files/1'], 'files-missing'],
  ];
  for (const [omit, reason, missing] of cases) {
    const s = setup(t);
    await s.store.setJSON('config/latest', { tag: '1.0.0', url: '', notes: 'n', published: 'p' });
    const res = await publish(s, '1.0.5', { omit });
    assert.equal(res.status, 409, omit.join());
    const body = await res.json() as Record<string, unknown>;
    assert.equal(body.error, 'not-uploaded');
    assert.equal(body.reason, reason);
    if (missing) assert.deepEqual(body.missing, missing);
    else assert.equal(body.missingFiles, 1);
    assert.doesNotMatch(JSON.stringify(body), /cdn\.example/);
    assert.equal((await latest(s))!.tag, '1.0.0');
    assert.deepEqual(s.purged, []);
  }
});

test('an empty archive (content-length 0 or none) or a redirect counts as missing', async (t) => {
  for (const object of [{ length: 0 }, { length: undefined }, { status: 302, length: 5 }]) {
    const s = setup(t);
    s.release('1.0.5');
    s.objects.set(`${BASE}/releases/1.0.5/HNMO-windows-x64.zip`, object);
    const res = await send(signed('1.0.5'));
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { reason: string }).reason, 'archive-missing');
    assert.equal(await latest(s), null);
  }
});

test('a compressed manifest.json (HEAD without content-length, as Cloudflare serves it) is accepted; an archive is not', async (t) => {
  const s = setup(t);
  s.release('1.0.5');
  const url = `${BASE}/releases/1.0.5/manifest.json`;
  s.objects.set(url, { ...s.objects.get(url)!, length: undefined });
  const res = await send(signed('1.0.5'));
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await latest(s))!.tag, '1.0.5');
  // Negative control: the same missing length on an archive is still refused.
  const z = setup(t);
  z.release('1.0.5');
  const zip = `${BASE}/releases/1.0.5/HNMO.zip`;
  z.objects.set(zip, { ...z.objects.get(zip)!, length: undefined });
  const zr = await send(signed('1.0.5'));
  assert.equal(zr.status, 409);
  assert.equal(((await zr.json()) as { reason: string }).reason, 'archive-missing');
  assert.equal(await latest(z), null);
  // With no length declared, the GET cap is the only size guard: a too-big compressed manifest is still refused.
  const big = setup(t);
  big.release('1.0.5');
  big.objects.set(url, { length: undefined, body: 'x'.repeat(4 * 1024 * 1024 + 1) });
  assert.equal(((await (await send(signed('1.0.5'))).json()) as { reason: string }).reason, 'manifest-missing');
  assert.equal(await latest(big), null);
  // An empty manifest (200, no bytes) is refused as invalid.
  const empty = setup(t);
  empty.release('1.0.5');
  empty.objects.set(url, { length: undefined, body: '' });
  const er = await send(signed('1.0.5'));
  assert.equal(er.status, 409);
  assert.equal(((await er.json()) as { reason: string }).reason, 'invalid-manifest');
  assert.equal(await latest(empty), null);
});

test('a manifest that is not this release is refused: wrong version, no files, bad hash, unsafe path, not JSON, too big', async (t) => {
  const bad: [unknown, string, string?][] = [
    [manifestOf('1.0.4'), 'version-mismatch'],
    [{ files: manifestOf('1.0.5').files }, 'invalid-manifest'],
    [{ version: '1.0.5', files: [] }, 'invalid-manifest'],
    [{ version: '1.0.5' }, 'invalid-manifest'],
    [{ version: '1.0.5', files: [{ path: 'a.dll', sha256: 'xyz' }] }, 'invalid-manifest'],
    [{ version: '1.0.5', files: [{ path: '../a.dll', sha256: sha(0) }] }, 'invalid-manifest'],
    [{ version: '1.0.5', files: [{ path: '/etc/a', sha256: sha(0) }] }, 'invalid-manifest'],
    [{ version: '1.0.5', files: [{ path: 'a\\b.dll', sha256: sha(0) }] }, 'invalid-manifest'],
    [{ version: '1.0.5', files: [{ path: 'C:/a.dll', sha256: sha(0) }] }, 'invalid-manifest'],
    [{ version: '1.0.5', files: [{ path: 'a//b.dll', sha256: sha(0) }] }, 'invalid-manifest'],
    [{ version: '1.0.5', files: ['a.dll'] }, 'invalid-manifest'],
    [['not', 'an', 'object'], 'invalid-manifest'],
  ];
  for (const [manifest, reason] of bad) {
    const s = setup(t);
    s.release('1.0.5', { manifest });
    const res = await send(signed('1.0.5'));
    assert.equal(res.status, 409, JSON.stringify(manifest));
    assert.deepEqual(await res.json(), { error: 'not-uploaded', reason });
    assert.equal(await latest(s), null);
  }
  const s = setup(t);
  s.release('1.0.5', { manifestText: '{ not json' });
  assert.equal(((await (await send(signed('1.0.5'))).json()) as { reason: string }).reason, 'invalid-manifest');
  // too big: refused from the declared length, and while reading when the length is not declared
  const big = setup(t);
  big.release('1.0.5');
  big.objects.set(`${BASE}/releases/1.0.5/manifest.json`, { length: 5 * 1024 * 1024, body: 'x'.repeat(10) });
  assert.equal(((await (await send(signed('1.0.5'))).json()) as { reason: string }).reason, 'manifest-missing');
});

test('a storage that fails is 502 storage (retry); a missing object is 409 (do not retry); missing beats a failure', async (t) => {
  const fiveHundred = { status: 503, length: 1 };
  const targets = ['HNMO.zip', 'HNMO-macos.zip', 'HNMO-linux.deb', 'manifest.json'];
  for (const name of targets) {
    for (const object of [fiveHundred, { throws: true }, { status: 429, length: 1 }]) {
      const s = setup(t);
      s.release('1.0.5');
      s.objects.set(`${BASE}/releases/1.0.5/${name}`, object);
      const res = await send(signed('1.0.5'));
      assert.equal(res.status, 502, name);
      assert.deepEqual(await res.json(), { error: 'storage' });
      assert.equal(await latest(s), null);
      assert.deepEqual(s.purged, []);
    }
  }
  const s = setup(t);
  s.release('1.0.5');
  s.objects.set(`${BASE}/files/${sha(2)}`, fiveHundred);
  assert.equal((await send(signed('1.0.5'))).status, 502);
  const mixed = setup(t);
  mixed.release('1.0.5', { omit: ['HNMO-linux.deb'] });
  mixed.objects.set(`${BASE}/releases/1.0.5/HNMO.zip`, fiveHundred);
  assert.equal((await send(signed('1.0.5'))).status, 409);
  // an unsafe UPDATES_URL is a storage problem too
  const unsafe = setup(t);
  unsafe.release('1.0.5');
  process.env.UPDATES_URL = 'http://cdn.example/hnmo';
  assert.equal((await send(signed('1.0.5'))).status, 502);
  assert.equal(await latest(unsafe), null);
});

test('the files probed are all of them up to 50, else the first 50 and the last 50', async (t) => {
  const small = setup(t);
  const manifest = (n: number) => ({ version: '1.0.5', files: Array.from({ length: n }, (_, i) => ({ path: `f${i}`, sha256: sha(i) })) });
  small.release('1.0.5', { files: 50, manifest: manifest(50) });
  assert.equal((await send(signed('1.0.5'))).status, 200);
  assert.equal(small.calls.filter((c) => c.url.includes('/files/')).length, 50);

  const big = setup(t);
  big.release('1.0.6', { files: 120, manifest: { version: '1.0.6', files: manifest(120).files } });
  big.objects.delete(`${BASE}/files/${sha(60)}`); // in the middle: not probed, not seen
  assert.equal((await send(signed('1.0.6'))).status, 200);
  const probed = big.calls.filter((c) => c.url.includes('/files/')).map((c) => c.url);
  assert.equal(probed.length, 100);
  assert.ok(probed.includes(`${BASE}/files/${sha(0)}`) && probed.includes(`${BASE}/files/${sha(49)}`));
  assert.ok(probed.includes(`${BASE}/files/${sha(70)}`) && probed.includes(`${BASE}/files/${sha(119)}`));
  assert.ok(!probed.includes(`${BASE}/files/${sha(60)}`));
  // a missing file at the edge is caught
  const edge = setup(t);
  edge.release('1.0.6', { files: 120, manifest: { version: '1.0.6', files: manifest(120).files } });
  edge.objects.delete(`${BASE}/files/${sha(119)}`);
  assert.equal((await send(signed('1.0.6'))).status, 409);
});

test('an older or equal version than the highest ever offered is superseded, with no storage call', async (t) => {
  const s = setup(t);
  await s.store.setJSON('config/latest', { tag: '1.0.1', url: '', notes: 'n', published: 'p' });
  const res = await publish(s, '1.0.0');
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'superseded' });
  assert.equal((await latest(s))!.tag, '1.0.1');
  assert.deepEqual(s.purged, []);
  assert.deepEqual(s.calls, []);
});

test('versions compare by number, not text (1.0.10 is newer than 1.0.9)', async (t) => {
  const s = setup(t);
  await s.store.setJSON('config/latest', { tag: '1.0.9', url: '', notes: '', published: 'p' });
  assert.equal((await publish(s, '1.0.10')).status, 200);
  assert.equal((await latest(s))!.tag, '1.0.10');
});

test('the same tag with the same artifacts twice is idempotent: ok, no write, no purge, no storage call', async (t) => {
  const s = setup(t);
  assert.equal((await publish(s, '1.0.1')).status, 200);
  const first = await latest(s);
  const calls = s.calls.length;
  const second = await send(signed('1.0.1', NOW + 5));
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { ok: true, tag: '1.0.1', changed: false, manifestSha256: first!.manifestSha256 });
  assert.deepEqual(await latest(s), first);
  assert.equal(s.purged.length, 1);
  assert.equal(s.calls.length, calls);
});

test('an old-format record (tag, url, notes, published) is read, guards the version, and is backfilled by the next publish', async (t) => {
  const s = setup(t);
  await s.store.setJSON('config/latest', { tag: '1.0.1', url: 'https://example.test/x', notes: 'old', published: '2026-11-27T01:00:00Z' });
  assert.deepEqual(await (await send(signed('1.0.1'))).json(), { ok: true, tag: '1.0.1', changed: false });
  assert.equal((await publish(s, '1.0.0', undefined, NOW + 1)).status, 409);
  assert.equal((await publish(s, '1.0.2', undefined, NOW + 2)).status, 200);
  const stored = (await latest(s))!;
  assert.equal(stored.tag, '1.0.2');
  assert.equal(stored.highWaterTag, '1.0.2');
  assert.equal(stored.revision, 1);
});

test('it only sets config/latest: every other record stays as it was', async (t) => {
  const s = setup(t);
  await s.store.setJSON('config/limits', { enforce: true });
  await s.store.setJSON('config/console', { passwordHash: 'x', totpSecret: 'y', made: '' });
  await s.store.setJSON('licences/L-1', { id: 'L-1' });
  const before = new Map(s.store.data);
  assert.equal((await publish(s, '1.0.1')).status, 200);
  const changed = [...s.store.data.keys()].filter((k) => before.get(k) !== s.store.data.get(k)).sort();
  assert.deepEqual(changed.filter((k) => !k.startsWith('publish-used/') && k !== 'config/oidc-migration'), ['config/latest']);
  assert.equal(changed.filter((k) => k.startsWith('publish-used/')).length, 1);
});

test('after repeated bad signatures an address is locked out, even for a good request; another address is not', async (t) => {
  const s = setup(t);
  s.release('1.0.1');
  for (let i = 0; i < MAX_BAD; i++) assert.equal((await send({ ...signed('1.0.1'), signature: 'a'.repeat(64) })).status, 403);
  const locked = await send(signed('1.0.1'));
  assert.equal(locked.status, 429);
  assert.equal(await latest(s), null);
  assert.equal((await send(signed('1.0.1'), '198.51.100.9')).status, 200);
});

test('a purge that fails is a warning in the answer; the release is still published', async (t) => {
  const s = setup(t);
  s.failPurge = true;
  const res = await publish(s, '1.0.1');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    tag: '1.0.1',
    changed: true,
    manifestSha256: (await latest(s))!.manifestSha256,
    warnings: ['cdn-purge-failed'],
  });
  assert.equal((await latest(s))!.tag, '1.0.1');
});

test('race: 1.0.2 waits at the storage check while 1.0.3 is published; 1.0.2 then cannot overwrite it', async (t) => {
  const s = setup(t);
  await s.store.setJSON('config/latest', { tag: '1.0.1', url: '', notes: '', published: 'p' });
  s.release('1.0.2');
  s.release('1.0.3');
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  let waiting!: () => void;
  const reached = new Promise<void>((resolve) => { waiting = resolve; });
  s.hold = (url) => (url === `${BASE}/releases/1.0.2/HNMO.zip` ? (waiting(), gate) : undefined);
  const slow = send(signed('1.0.2'));
  await reached;
  const fast = await send(signed('1.0.3', NOW + 1));
  assert.equal(fast.status, 200);
  open();
  const late = await slow;
  assert.equal(late.status, 409);
  assert.deepEqual(await late.json(), { error: 'superseded' });
  const stored = (await latest(s))!;
  assert.equal(stored.tag, '1.0.3');
  assert.equal(stored.highWaterTag, '1.0.3');
  assert.equal(stored.revision, 1);
  assert.deepEqual(s.purged, [['latest']]);
});

test('race, the other order: 1.0.3 first, 1.0.2 later is refused; and in order 1.0.2 then 1.0.3 both apply', async (t) => {
  const s = setup(t);
  assert.equal((await publish(s, '1.0.3')).status, 200);
  assert.equal((await publish(s, '1.0.2', undefined, NOW + 1)).status, 409);
  assert.equal((await latest(s))!.tag, '1.0.3');

  const ordered = setup(t);
  assert.equal((await publish(ordered, '1.0.2')).status, 200);
  assert.equal((await publish(ordered, '1.0.3', undefined, NOW + 1)).status, 200);
  const stored = (await latest(ordered))!;
  assert.equal(stored.tag, '1.0.3');
  assert.equal(stored.revision, 2);
});

test('both published at once: whichever order the writes land in, the higher version wins', async (t) => {
  for (const [first, second] of [['1.0.2', '1.0.3'], ['1.0.3', '1.0.2']]) {
    const s = setup(t);
    s.release('1.0.2');
    s.release('1.0.3');
    // both pass the storage check together; the order of their final writes follows the order of the releases below
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let arrived = 0;
    s.hold = (url) => (url.endsWith('/HNMO.zip') ? (++arrived === 2 && release(), gate) : undefined);
    const a = send(signed(first));
    const b = send(signed(second, NOW + 1));
    const results = await Promise.all([a, b]);
    assert.ok(results.every((r) => r.status === 200 || r.status === 409));
    assert.equal((await latest(s))!.tag, '1.0.3');
    assert.equal((await latest(s))!.highWaterTag, '1.0.3');
  }
});

test('compare-and-set: a record that appears between the read and the first write is not overwritten', async (t) => {
  const s = setup(t);
  s.release('1.0.2');
  let hits = 0;
  const original = s.store.getWithMetadata.bind(s.store);
  s.store.getWithMetadata = (async (...args: Parameters<typeof original>) => {
    const read = await original(...args);
    if (hits++ === 0) await s.store.setJSON('config/latest', { tag: '1.0.3', url: '', notes: '', published: 'p', highWaterTag: '1.0.3', revision: 4 });
    return read;
  }) as typeof original;
  const res = await send(signed('1.0.2'));
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'superseded' });
  assert.equal((await latest(s))!.tag, '1.0.3');
  assert.equal(hits, 2);
  assert.deepEqual(s.purged, []);
});

test('compare-and-set: a record changed by someone else in between is read again and the decision remade', async (t) => {
  const s = setup(t);
  await s.store.setJSON('config/latest', { tag: '1.0.1', url: '', notes: '', published: 'p', highWaterTag: '1.0.1', revision: 1 });
  s.release('1.0.2');
  let hits = 0;
  const original = s.store.getWithMetadata.bind(s.store);
  s.store.getWithMetadata = (async (...args: Parameters<typeof original>) => {
    const read = await original(...args);
    if (hits++ === 0) await s.store.setJSON('config/latest', { tag: '1.0.1', url: '', notes: 'edited', published: 'p', highWaterTag: '1.0.1', revision: 2 });
    return read;
  }) as typeof original;
  const res = await send(signed('1.0.2'));
  assert.equal(res.status, 200);
  const stored = (await latest(s))!;
  assert.equal(stored.tag, '1.0.2');
  assert.equal(stored.revision, 3);
  assert.equal(hits, 2);
});

test('compare-and-set: after 6 lost races the answer is 503 with Retry-After, and nothing of ours is written', async (t) => {
  const s = setup(t);
  await s.store.setJSON('config/latest', { tag: '1.0.1', url: '', notes: '', published: 'p', highWaterTag: '1.0.1', revision: 1 });
  s.release('1.0.2');
  let hits = 0;
  const original = s.store.getWithMetadata.bind(s.store);
  s.store.getWithMetadata = (async (...args: Parameters<typeof original>) => {
    const read = await original(...args);
    await s.store.setJSON('config/latest', { tag: '1.0.1', url: '', notes: `n${hits}`, published: 'p', highWaterTag: '1.0.1', revision: 2 + hits++ });
    return read;
  }) as typeof original;
  const res = await send(signed('1.0.2'));
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('Retry-After'), '5');
  assert.deepEqual(await res.json(), { error: 'busy' });
  assert.equal(hits, 6);
  assert.equal((await latest(s))!.tag, '1.0.1');
  assert.deepEqual(s.purged, []);
});

test('HNMO /api/publish-release refuses requests signed with HVR_PUBLISH_KEY', async (t) => {
  const s = setup(t);
  s.release('1.0.1');
  const prevHvr = process.env.HVR_PUBLISH_KEY;
  const hvrSecret = 'hvr-only-publish-key-0123456789abcdef0123456789';
  process.env.HVR_PUBLISH_KEY = hvrSecret;
  t.after(() => {
    if (prevHvr === undefined) delete process.env.HVR_PUBLISH_KEY;
    else process.env.HVR_PUBLISH_KEY = prevHvr;
  });
  const res = await send(signed('1.0.1', NOW, hvrSecret));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'refused' });
  assert.equal(await latest(s), null);
});

test('deferred macOS release: partial/incomplete macOS NEVER blocks Windows/Linux (macosTag stays 1.0.7) and flips to 1.0.8 once complete', async (t) => {
  const s = setup(t);
  const relKey = await s.seedReleaseKey();

  // 1. Seed 1.0.7 with full assets including HNMO-macos.zip and signed per-OS manifests.
  s.stageSignedPerOs('1.0.7', relKey);
  const p7 = await send(signed('1.0.7', NOW));
  assert.equal(p7.status, 200);
  const stored7 = (await latest(s))!;
  assert.equal(stored7.tag, '1.0.7');
  assert.equal(stored7.macosTag, '1.0.7');
  assert.deepEqual(s.purged, [['latest']]);

  // 2. Partial/incomplete macOS upload on 1.0.8 (parallel macOS CI still uploading) MUST STILL publish Windows/Linux (200)
  // while keeping macosTag='1.0.7' and never setting macosTag='1.0.8' until the entire macOS asset set is valid!
  const man8 = manifestOf('1.0.8');
  const man8Body = JSON.stringify(man8);
  const man8Sha = createHash('sha256').update(man8Body).digest('hex');
  const macExtraSha = sha(99);
  const man8MacWithExtraBody = JSON.stringify({
    version: '1.0.8',
    files: [...man8.files, { path: 'server/libmac.dylib', sha256: macExtraSha, size: 77 }],
  });
  const man8MacSha = createHash('sha256').update(man8MacWithExtraBody).digest('hex');
  s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
  // 2a. manifest-macos.json uploaded before HNMO-macos.zip arrives -> publishes 1.0.8 with macosTag='1.0.7'!
  s.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json`, { length: man8MacWithExtraBody.length, body: man8MacWithExtraBody });
  s.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json.sig`, { length: 128, body: signManifestBytes(man8MacWithExtraBody, relKey) });
  s.purged.length = 0;
  const pPartial = await send(signed('1.0.8', NOW + 1));
  assert.equal(pPartial.status, 200);
  assert.deepEqual(await pPartial.json(), { ok: true, tag: '1.0.8', changed: true, manifestSha256: man8Sha });
  const storedPartial = (await latest(s))!;
  assert.equal(storedPartial.tag, '1.0.8');
  assert.equal(storedPartial.macosTag, '1.0.7');
  assert.equal(storedPartial.macosPublished, stored7.published);
  assert.deepEqual(s.purged, [['latest'], ['download-policy']]);

  // 2b. Re-sending 1.0.8 with HNMO-macos.zip uploaded while macOS file object `macExtraSha` is still missing -> idempotent, macosTag stays '1.0.7'.
  s.objects.set(`${BASE}/releases/1.0.8/HNMO-macos.zip`, { length: 2048 });
  s.purged.length = 0;
  const pMissingMacFile = await send(signed('1.0.8', NOW + 2));
  assert.equal(pMissingMacFile.status, 200);
  assert.deepEqual(await pMissingMacFile.json(), { ok: true, tag: '1.0.8', changed: false, manifestSha256: man8Sha });
  assert.equal((await latest(s))!.macosTag, '1.0.7');
  assert.deepEqual(s.purged, []);

  // 2c. Broken signature also keeps macosTag='1.0.7' without blocking Windows/Linux.
  s.objects.set(`${BASE}/files/${macExtraSha}`, { length: 77 });
  s.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json.sig`, { length: 8, body: '{bad' });
  const pBadSig = await send(signed('1.0.8', NOW + 3));
  assert.equal(pBadSig.status, 200);
  assert.deepEqual(await pBadSig.json(), { ok: true, tag: '1.0.8', changed: false, manifestSha256: man8Sha });
  assert.equal((await latest(s))!.macosTag, '1.0.7');

  // 3. Complete the 1.0.8 macOS upload (valid Ed25519 sig + archive + manifest + all files) and re-publish 1.0.8 -> macosTag flips to 1.0.8 and purges both tags!
  s.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json.sig`, {
    length: 128,
    body: signManifestBytes(man8MacWithExtraBody, relKey),
  });
  s.purged.length = 0;
  const p8Mac = await send(signed('1.0.8', NOW + 4));
  assert.equal(p8Mac.status, 200);
  assert.deepEqual(await p8Mac.json(), {
    ok: true,
    tag: '1.0.8',
    changed: true,
    manifestSha256: man8Sha,
    macosManifestSha256: man8MacSha,
  });
  const stored8Mac = (await latest(s))!;
  assert.equal(stored8Mac.tag, '1.0.8');
  assert.equal(stored8Mac.macosTag, '1.0.8');
  assert.deepEqual(s.purged, [['latest'], ['download-policy']]);
});

test('synchronized macOS digest & commitSha binding: same build echoes digests, second build fails 409, tampering fails 403, legacy callers stay compatible', async (t) => {
  // Canonical signing message preserves legacy 3-line form when omitted, and 5-line form when either optional field is present.
  assert.equal(publishMessage('1.0.8', '1800000000'), 'publish-release\n1.0.8\n1800000000');
  const macHex = 'a'.repeat(64);
  const commitHex = '1234567890abcdef1234567890abcdef12345678';
  assert.equal(
    publishMessage('1.0.8', '1800000000', { macosManifestSha256: macHex.toUpperCase(), commitSha: commitHex.toUpperCase() }),
    `publish-release\n1.0.8\n1800000000\n${macHex}\n${commitHex}`,
  );
  assert.equal(
    publishMessage('1.0.8', '1800000000', { macosManifestSha256: macHex }),
    `publish-release\n1.0.8\n1800000000\n${macHex}\n`,
  );
  assert.equal(
    publishMessage('1.0.8', '1800000000', { commitSha: commitHex }),
    `publish-release\n1.0.8\n1800000000\n\n${commitHex}`,
  );

  // Setup: 1.0.8 published first by Win/Linux (no macOS) -> manifestSha256 echoed, NO macosManifestSha256 yet.
  const s = setup(t);
  const relKey = await s.seedReleaseKey();
  s.stageSignedPerOs('1.0.7', relKey, { includeMacos: true });
  const man7Sha = createHash('sha256').update(s.objects.get(`${BASE}/releases/1.0.7/manifest.json`)!.body!).digest('hex');
  const mac7Sha = createHash('sha256').update(s.objects.get(`${BASE}/releases/1.0.7/manifest-macos.json`)!.body!).digest('hex');
  const commit7 = 'a'.repeat(40);
  const p7 = await send(signed('1.0.7', NOW, KEY, { macosManifestSha256: mac7Sha.toUpperCase(), commitSha: commit7.toUpperCase() }));
  assert.equal(p7.status, 200);
  assert.deepEqual(await p7.json(), {
    ok: true,
    tag: '1.0.7',
    changed: true,
    manifestSha256: man7Sha,
    macosManifestSha256: mac7Sha,
    commitSha: commit7,
  });
  assert.equal((await latest(s))!.macosCommitSha, commit7);

  s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
  const man8Sha = createHash('sha256').update(s.objects.get(`${BASE}/releases/1.0.8/manifest.json`)!.body!).digest('hex');
  const p8Win = await send(signed('1.0.8', NOW + 1));
  assert.equal(p8Win.status, 200);
  assert.deepEqual(await p8Win.json(), {
    ok: true,
    tag: '1.0.8',
    changed: true,
    manifestSha256: man8Sha,
  });
  // Prior 1.0.7 macosCommitSha stays bound while macosTag is 1.0.7.
  assert.equal((await latest(s))!.macosCommitSha, commit7);

  // macOS caller asserting macosManifestSha256 while macOS archive is missing -> 409 not-uploaded (never 200 changed:false!).
  const mac8ShaBuild1 = createHash('sha256').update(JSON.stringify({ version: '1.0.8', files: manifestOf('1.0.8').files })).digest('hex');
  const commit8Build1 = 'b'.repeat(40);
  const pMissingMac = await send(signed('1.0.8', NOW + 2, KEY, { macosManifestSha256: mac8ShaBuild1, commitSha: commit8Build1 }));
  assert.equal(pMissingMac.status, 409);
  assert.deepEqual(await pMissingMac.json(), { error: 'not-uploaded', reason: 'archive-missing' });
  assert.equal((await latest(s))!.macosTag, '1.0.7');

  // Stage 1.0.8 build 1 macOS, then refuse caller with a DIFFERENT macosManifestSha256 -> 409 manifest-mismatch.
  s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
  const actualMac8Sha = createHash('sha256').update(s.objects.get(`${BASE}/releases/1.0.8/manifest-macos.json`)!.body!).digest('hex');
  assert.equal(actualMac8Sha, mac8ShaBuild1);
  const pWrongReqDigest = await send(signed('1.0.8', NOW + 3, KEY, { macosManifestSha256: 'c'.repeat(64), commitSha: commit8Build1 }));
  assert.equal(pWrongReqDigest.status, 409);
  assert.deepEqual(await pWrongReqDigest.json(), { error: 'not-uploaded', reason: 'manifest-mismatch' });
  assert.equal((await latest(s))!.macosTag, '1.0.7');

  // Valid 1.0.8 macOS publish with matching macosManifestSha256 + commitSha -> 200 changed:true echoing all digests & commitSha.
  const p8Mac = await send(signed('1.0.8', NOW + 4, KEY, { macosManifestSha256: mac8ShaBuild1.toUpperCase(), commitSha: commit8Build1.toUpperCase() }));
  assert.equal(p8Mac.status, 200);
  assert.deepEqual(await p8Mac.json(), {
    ok: true,
    tag: '1.0.8',
    changed: true,
    manifestSha256: man8Sha,
    macosManifestSha256: mac8ShaBuild1,
    commitSha: commit8Build1,
  });
  const stored8 = (await latest(s))!;
  assert.equal(stored8.macosManifestSha256, mac8ShaBuild1);
  assert.equal(stored8.macosCommitSha, commit8Build1);

  // (a) Same build re-run (changed:false) with matching macosManifestSha256 + commitSha -> 200 echoing macosManifestSha256, manifestSha256, commitSha.
  const callsBeforeRerun = s.calls.length;
  const pSame = await send(signed('1.0.8', NOW + 5, KEY, { macosManifestSha256: mac8ShaBuild1, commitSha: commit8Build1 }));
  assert.equal(pSame.status, 200);
  assert.deepEqual(await pSame.json(), {
    ok: true,
    tag: '1.0.8',
    changed: false,
    manifestSha256: man8Sha,
    macosManifestSha256: mac8ShaBuild1,
    commitSha: commit8Build1,
  });
  assert.equal(s.calls.length, callsBeforeRerun);

  // (b) Second build of same tag: different macosManifestSha256 OR different commitSha -> 409 not-uploaded manifest-mismatch.
  const pSecondManifest = await send(signed('1.0.8', NOW + 6, KEY, { macosManifestSha256: 'd'.repeat(64), commitSha: commit8Build1 }));
  assert.equal(pSecondManifest.status, 409);
  assert.deepEqual(await pSecondManifest.json(), { error: 'not-uploaded', reason: 'manifest-mismatch' });

  const pSecondCommit = await send(signed('1.0.8', NOW + 7, KEY, { macosManifestSha256: mac8ShaBuild1, commitSha: 'e'.repeat(40) }));
  assert.equal(pSecondCommit.status, 409);
  assert.deepEqual(await pSecondCommit.json(), { error: 'not-uploaded', reason: 'manifest-mismatch' });

  // (d) Legacy Win/Linux caller (no macosManifestSha256/commitSha) still passes idempotently & echoes committed digests.
  const pLegacyCall = await send(signed('1.0.8', NOW + 8));
  assert.equal(pLegacyCall.status, 200);
  assert.deepEqual(await pLegacyCall.json(), {
    ok: true,
    tag: '1.0.8',
    changed: false,
    manifestSha256: man8Sha,
    macosManifestSha256: mac8ShaBuild1,
    commitSha: commit8Build1,
  });

  // (c) Tampering / malformed fields / mismatched canonical signatures -> 403 refused (use fresh IP per case before lockout).
  const badBodies: unknown[] = [
    // Re-using 3-line signature while injecting macosManifestSha256 or commitSha.
    { ...signed('1.0.8', NOW + 9), macosManifestSha256: mac8ShaBuild1 },
    { ...signed('1.0.8', NOW + 10), commitSha: commit8Build1 },
    // Tampering signed fields after signing.
    { ...signed('1.0.8', NOW + 11, KEY, { macosManifestSha256: mac8ShaBuild1, commitSha: commit8Build1 }), macosManifestSha256: 'f'.repeat(64) },
    { ...signed('1.0.8', NOW + 12, KEY, { macosManifestSha256: mac8ShaBuild1, commitSha: commit8Build1 }), commitSha: '1'.repeat(40) },
    // Malformed field formats.
    signed('1.0.8', NOW + 13, KEY, { macosManifestSha256: 'not-hex', commitSha: commit8Build1 }),
    signed('1.0.8', NOW + 14, KEY, { macosManifestSha256: ` ${mac8ShaBuild1}`, commitSha: commit8Build1 }),
    signed('1.0.8', NOW + 15, KEY, { macosManifestSha256: mac8ShaBuild1, commitSha: 'abc123' }),
    { ...signed('1.0.8', NOW + 16), macosManifestSha256: null },
    null,
  ];
  for (const [idx, body] of badBodies.entries()) {
    const badRes = await send(body, `198.51.100.${50 + idx}`);
    assert.equal(badRes.status, 403, `tamper case ${idx}`);
    assert.deepEqual(await badRes.json(), { error: 'refused' });
  }

  // Legacy record missing stored macosManifestSha256 -> fails closed (409 manifest-mismatch) when caller asserts macosManifestSha256;
  // legacy record WITH matching macosManifestSha256 but missing macosCommitSha -> backfills on first commitSha publish,
  // stays no-op when commitSha is omitted, locks out different commitSha (409), and echoes commitSha idempotently on retry.
  const sLeg = setup(t);
  await sLeg.store.setJSON('config/latest', {
    tag: '1.0.7',
    url: '',
    notes: '',
    published: '2026-12-16T00:00:00Z',
    highWaterTag: '1.0.7',
    revision: 1,
  });
  const legMissingDigest = await send(signed('1.0.7', NOW, KEY, { macosManifestSha256: mac7Sha, commitSha: commit7 }));
  assert.equal(legMissingDigest.status, 409);
  assert.deepEqual(await legMissingDigest.json(), { error: 'not-uploaded', reason: 'manifest-mismatch' });

  await sLeg.store.setJSON('config/latest', {
    tag: '1.0.8',
    url: '',
    notes: '',
    published: '2026-12-17T00:00:00Z',
    highWaterTag: '1.0.8',
    revision: 2,
    manifestSha256: man8Sha,
    macosTag: '1.0.8',
    macosManifestSha256: mac8ShaBuild1,
  });
  // Caller without commitSha preserves existing behavior without inventing a commit pin.
  const legDigestOnly = await send(signed('1.0.8', NOW + 1, KEY, { macosManifestSha256: mac8ShaBuild1 }));
  assert.equal(legDigestOnly.status, 200);
  assert.deepEqual(await legDigestOnly.json(), {
    ok: true,
    tag: '1.0.8',
    changed: false,
    manifestSha256: man8Sha,
    macosManifestSha256: mac8ShaBuild1,
  });
  assert.equal((await latest(sLeg))!.macosCommitSha, undefined);
  assert.equal((await latest(sLeg))!.revision, 2);

  // First digest-matching publish with valid commitSha (uppercase) backfills lowercase macosCommitSha and echoes it.
  const legNoCommit = await send(signed('1.0.8', NOW + 2, KEY, {
    macosManifestSha256: mac8ShaBuild1.toUpperCase(),
    commitSha: commit8Build1.toUpperCase(),
  }));
  assert.equal(legNoCommit.status, 200);
  assert.deepEqual(await legNoCommit.json(), {
    ok: true,
    tag: '1.0.8',
    changed: true,
    manifestSha256: man8Sha,
    macosManifestSha256: mac8ShaBuild1,
    commitSha: commit8Build1,
  });
  const backfilledLeg = (await latest(sLeg))!;
  assert.equal(backfilledLeg.macosCommitSha, commit8Build1);
  assert.equal(backfilledLeg.revision, 3);
  assert.equal(sLeg.calls.length, 0);
  assert.deepEqual(sLeg.purged, [['latest']]);

  // Subsequent retry with a DIFFERENT commitSha (even with matching digest) fails closed with 409 not-uploaded.
  const legDiffCommit = await send(signed('1.0.8', NOW + 3, KEY, { macosManifestSha256: mac8ShaBuild1, commitSha: 'e'.repeat(40) }));
  assert.equal(legDiffCommit.status, 409);
  assert.deepEqual(await legDiffCommit.json(), { error: 'not-uploaded', reason: 'manifest-mismatch' });
  assert.equal((await latest(sLeg))!.macosCommitSha, commit8Build1);
  assert.equal((await latest(sLeg))!.revision, 3);

  // Subsequent retry with the SAME commitSha succeeds idempotently and echoes commitSha.
  sLeg.purged.length = 0;
  const legSameCommit = await send(signed('1.0.8', NOW + 4, KEY, { macosManifestSha256: mac8ShaBuild1, commitSha: commit8Build1 }));
  assert.equal(legSameCommit.status, 200);
  assert.deepEqual(await legSameCommit.json(), {
    ok: true,
    tag: '1.0.8',
    changed: false,
    manifestSha256: man8Sha,
    macosManifestSha256: mac8ShaBuild1,
    commitSha: commit8Build1,
  });
  assert.equal((await latest(sLeg))!.revision, 3);
  assert.deepEqual(sLeg.purged, []);

  // Concurrent CAS race during deferred promotion: another build commits 1.0.8 macOS first -> mismatched request returns 409 manifest-mismatch.
  const sRace = setup(t);
  const rkRace = await sRace.seedReleaseKey();
  sRace.stageSignedPerOs('1.0.8', rkRace, { includeMacos: false });
  assert.equal((await send(signed('1.0.8', NOW))).status, 200);
  sRace.stageSignedPerOs('1.0.8', rkRace, { includeMacos: true });
  const macRaceSha = createHash('sha256').update(sRace.objects.get(`${BASE}/releases/1.0.8/manifest-macos.json`)!.body!).digest('hex');
  let gateOpen!: () => void;
  const raceGate = new Promise<void>((resolve) => { gateOpen = resolve; });
  let paused!: () => void;
  const atMac = new Promise<void>((resolve) => { paused = resolve; });
  sRace.hold = (url) => (url === `${BASE}/releases/1.0.8/manifest-macos.json` ? (paused(), raceGate) : undefined);
  const inFlight = send(signed('1.0.8', NOW + 1, KEY, { macosManifestSha256: macRaceSha, commitSha: '1111111' }));
  await atMac;
  // Concurrent build commits with different commitSha while inFlight was verifying R2.
  const prevLatest = (await latest(sRace))!;
  await sRace.store.setJSON('config/latest', {
    ...prevLatest,
    revision: (prevLatest.revision ?? 0) + 1,
    macosTag: '1.0.8',
    macosManifestSha256: macRaceSha,
    macosCommitSha: '2222222',
  });
  gateOpen();
  const raceRes = await inFlight;
  assert.equal(raceRes.status, 409);
  assert.deepEqual(await raceRes.json(), { error: 'not-uploaded', reason: 'manifest-mismatch' });
});
