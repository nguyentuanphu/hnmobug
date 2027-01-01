// The release key on the hub: made by the console, public half at /api/release-key, signing at /api/release-sign.
// Nothing here calls the network; the keys and secrets are made up for these tests only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { sign as signCookie } from '../netlify/lib/auth.mts';
import { CLIENT_INTEGRITY_SIGN_DOMAIN, CLIENT_SIGN_DOMAIN, keyIdOf, LATEST_SIGN_DOMAIN, makeReleaseKey, MAX_PAYLOAD, PAK_SIGN_DOMAIN, RELEASE_KEY, signRequestSignature, SIGN_LOG } from '../netlify/lib/release-sign.mts';
import { memoryStore } from './memory-store.mts';
import signFn from '../netlify/functions/release-sign.mts';
import keyFn from '../netlify/functions/release-key.mts';
import consoleFn from '../netlify/functions/console.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const KEY = 'test-only-release-key-0123456789abcdef0123456789';
const NOW = 1_800_000_000;
const ctx = { ip: '203.0.113.7' };

function setup(t: { after: (fn: () => void) => void }, key: string | undefined = KEY) {
  const store = memoryStore();
  const purged: string[][] = [];
  useStoreForTests(store);
  usePurgerForTests(async (tags) => { purged.push(tags); });
  const saved = { key: process.env.RELEASE_PUBLISH_KEY, now: Date.now };
  if (key === undefined) delete process.env.RELEASE_PUBLISH_KEY; else process.env.RELEASE_PUBLISH_KEY = key;
  Date.now = () => NOW * 1000;
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    if (saved.key === undefined) delete process.env.RELEASE_PUBLISH_KEY; else process.env.RELEASE_PUBLISH_KEY = saved.key;
    Date.now = saved.now;
  });
  return { store, purged };
}

// A real file list names the program files (package-signing.py required_files) and version.json.
const PROGRAM = ['server/HNMO.Startup.dll', 'server/HNMO.GameLogic.dll', 'server/HNMO.Integrity.dll', 'server/HNMO.GameServer.dll',
  'server/HNMO.Persistence.dll', 'web/HNMO.dll', 'version.json'];
// The packages of one system: the server is one program file, with the native library beside it.
const WIN_SINGLE = ['server/HNMO.Startup.exe', 'server/HNMO.Security.Native.dll', 'web/HNMO.exe', 'version.json'];
const LINUX_SINGLE = ['server/HNMO.Startup', 'server/libHNMO.Security.Native.so', 'web/HNMO', 'version.json'];
const entries = (paths: string[] = PROGRAM) => paths.map((path, i) => ({ path, sha256: String(i % 10).repeat(64) }));
const manifest = (tag: string, extra: Record<string, unknown> = {}) => Buffer.from(JSON.stringify({ version: tag, channel: 'official', files: entries().map((e) => ({ ...e, size: 1 })), ...extra }));
const integrity = () => Buffer.from(JSON.stringify({ buildStamp: 'x', files: entries() }));
const listOf = (files: unknown[]) => Buffer.from(JSON.stringify({ files }));
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const signed = (tag: string, kind: string, bytes: Buffer, stamp = NOW, key = KEY) => ({
  tag, kind, payload: bytes.toString('base64'), timestamp: stamp, signature: signRequestSignature(key, tag, kind, sha256(bytes), String(stamp)),
});
const send = (body: unknown, ip = ctx.ip): Promise<Response> =>
  signFn(new Request('https://hub.example/api/release-sign', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), { ip });

const cookie = () => {
  const tok = signCookie({ exp: Date.now() + 86400_000, d: 'mine' });
  return `hnmo_session=${tok}; hnmo_device=${tok}`;
};
const consoleCall = (action: string, body?: unknown) => consoleFn(new Request(`https://hub.example/c/${process.env.CONSOLE_SLUG}/api/${action}`, body === undefined
  ? { headers: { Cookie: cookie(), 'X-Console': '1' } }
  : { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie(), 'X-Console': '1' }, body: JSON.stringify(body) }), ctx);

test('the request signature is HMAC-SHA256 over "release-sign\\n<tag>\\n<kind>\\n<sha256>\\n<timestamp>" (fixed vector)', () => {
  const digest = sha256(Buffer.from('{}'));
  assert.equal(signRequestSignature('k'.repeat(32), '1.2.3', 'manifest', digest, '1800000000'),
    createHmac('sha256', 'k'.repeat(32)).update(`release-sign\n1.2.3\nmanifest\n${digest}\n1800000000`).digest('hex'));
  assert.equal(signRequestSignature('k'.repeat(32), '1.2.3', 'manifest', digest, '1800000000'), '694d4666a0f4247765c454a96625a3eae74e6e934911dac7eb9e9b08838eaba5');
});

test('the single-file packages of Windows and Linux are signed, as integrity list and as update manifest', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  let stamp = NOW;
  for (const layout of [WIN_SINGLE, LINUX_SINGLE]) {
    const doc = { version: '1.0.8', channel: 'official', files: entries([...layout, 'web/wwwroot/js/main.min.js']) };
    assert.equal((await send(signed('1.0.8', 'integrity', listOf(doc.files), ++stamp))).status, 200);
    assert.equal((await send(signed('1.0.8', 'manifest', Buffer.from(JSON.stringify(doc)), ++stamp))).status, 200);
  }
});

// The real files of each package (package-files.txt): the first signing of the single-system packages failed only in the
// release itself, because the made-up lists of these tests had the layout the hub asked for.
const PACKAGES = ['portable', 'win-x64', 'linux-x64', 'linux-arm64'];
const PACKAGE_FILES = readFileSync(new URL('./package-files.txt', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#'))
  .map((l) => ({ marks: l.slice(0, PACKAGES.length), path: l.slice(PACKAGES.length + 1) }));
for (const [column, name] of PACKAGES.entries()) {
  test(`the real file lists of the ${name} package are signed`, async (t) => {
    const { store } = setup(t);
    await makeReleaseKey(store, false);
    const listed = PACKAGE_FILES.filter((f) => f.marks[column] !== '-');
    const integrityList = listed.filter((f) => f.marks[column] === 'i').map((f) => f.path);
    // The signing adds the integrity list and its signature to the update manifest.
    const manifestList = [...listed.map((f) => f.path), 'server/HNMO.integrity.json', 'server/HNMO.integrity.sig'];
    assert.ok(integrityList.length > 50 && manifestList.length > 900, `${integrityList.length} and ${manifestList.length} files`);
    const integrityDoc = { projectId: 'x', buildStamp: 'x', created: 'x', algorithm: 'SHA-256', files: entries(integrityList) };
    const manifestDoc = { version: '1.0.8', channel: 'official', files: entries(manifestList).map((e) => ({ ...e, size: 1 })) };
    const integrityAnswer = await send(signed('1.0.8', 'integrity', Buffer.from(JSON.stringify(integrityDoc))));
    assert.equal(integrityAnswer.status, 200, await integrityAnswer.text());
    const manifestAnswer = await send(signed('1.0.8', 'manifest', Buffer.from(JSON.stringify(manifestDoc)), NOW + 1));
    assert.equal(manifestAnswer.status, 200, await manifestAnswer.text());
  });
}

test('a good request returns an Ed25519 signature over the exact bytes that verifies against the public key, and is noted', async (t) => {
  const { store } = setup(t);
  const { key } = await makeReleaseKey(store, false);
  for (const [kind, bytes] of [['manifest', manifest('1.0.1')], ['integrity', integrity()]] as const) {
    const res = await send(signed('1.0.1', kind, bytes, kind === 'manifest' ? NOW : NOW + 1));
    assert.equal(res.status, 200, kind);
    const answer = await res.json() as { signature: string; keyId: string };
    assert.deepEqual(Object.keys(answer).sort(), ['keyId', 'signature']);
    assert.equal(answer.keyId, key.keyId);
    assert.match(answer.keyId, /^[0-9a-f]{16}$/);
    const raw = Buffer.from(answer.signature, 'base64');
    assert.equal(raw.length, 64);
    assert.ok(verify(null, bytes, key.publicPem, raw), kind);
    assert.ok(!verify(null, Buffer.concat([bytes, Buffer.from(' ')]), key.publicPem, raw));
  }
  const notes = [...store.data.entries()].filter(([k]) => k.startsWith(SIGN_LOG)).map(([, v]) => v);
  assert.equal(notes.length, 2);
  for (const n of notes) {
    const parsed = JSON.parse(n);
    assert.deepEqual(Object.keys(parsed).sort(), ['at', 'ip', 'kind', 'sha256', 'tag']);
    assert.equal(parsed.ip, ctx.ip);
    assert.doesNotMatch(n, /PRIVATE|files|official/);
  }
});

test('a wrong HMAC, a wrong field, an old or future timestamp, or a malformed body is refused with the same answer', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  const bytes = manifest('1.0.1');
  for (const body of [
    { ...signed('1.0.1', 'manifest', bytes), signature: 'a'.repeat(64) },
    signed('1.0.1', 'manifest', bytes, NOW, 'another-key-another-key-another-key-123'),
    { ...signed('1.0.1', 'manifest', bytes), tag: '1.0.2' },
    { ...signed('1.0.1', 'manifest', bytes), kind: 'integrity' },
    { ...signed('1.0.1', 'manifest', bytes), payload: manifest('1.0.1', { x: 1 }).toString('base64') },
    { ...signed('1.0.1', 'manifest', bytes), timestamp: NOW + 1 },
    signed('1.0.1', 'manifest', bytes, NOW - 301),
    signed('1.0.1', 'manifest', bytes, NOW + 301),
    signed('1.0', 'manifest', bytes),
    signed('1.0.1', 'other', bytes),
    { ...signed('1.0.1', 'manifest', bytes), payload: 'not base64!' },
    'nope',
  ]) {
    const res = await send(body);
    assert.equal(res.status, 403, JSON.stringify(body).slice(0, 80));
    assert.deepEqual(await res.json(), { error: 'refused' });
    for (const k of [...store.data.keys()]) if (k.startsWith('limits/')) store.data.delete(k);
  }
  assert.equal([...store.data.keys()].filter((k) => k.startsWith(SIGN_LOG)).length, 0);
});

test('a captured request cannot be replayed; too many bad requests lock the address out', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  const body = signed('1.0.1', 'manifest', manifest('1.0.1'));
  assert.equal((await send(body)).status, 200);
  const replay = await send(body);
  assert.equal(replay.status, 403);
  assert.deepEqual(await replay.json(), { error: 'refused' });
  assert.equal([...store.data.keys()].filter((k) => k.startsWith('release-sign-used/')).length, 1);
  for (let i = 0; i < 4; i++) await send(body);
  assert.equal((await send(signed('1.0.1', 'manifest', manifest('1.0.1'), NOW + 2))).status, 429);
});

test('an unset or too short RELEASE_PUBLISH_KEY refuses everything', async (t) => {
  for (const key of [undefined, '', 'short']) {
    const { store } = setup(t, key);
    await makeReleaseKey(store, false);
    const res = await send(signed('1.0.1', 'manifest', manifest('1.0.1'), NOW, key || 'x'));
    assert.equal(res.status, 403);
  }
});

test('held by the owner: signing is refused', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  await store.setJSON('config/latest', { tag: '1.0.0', url: '', notes: '', published: 'p', frozen: true, highWaterTag: '1.0.1' });
  const res = await send(signed('1.0.1', 'manifest', manifest('1.0.1')));
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'held' });
});

test('the bytes are checked: too large, manifest version not the tag, not official, no files list, not JSON', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  const big = Buffer.from(JSON.stringify({ files: [], pad: 'x'.repeat(MAX_PAYLOAD) }));
  const tooBig = await send(signed('1.0.1', 'integrity', big));
  assert.equal(tooBig.status, 413);
  assert.deepEqual(await tooBig.json(), { error: 'too-large' });
  const cases: [string, Buffer, string][] = [
    ['manifest', manifest('1.0.2'), 'version-mismatch'],
    ['manifest', manifest('1.0.1', { channel: 'beta' }), 'not-official'],
    ['manifest', Buffer.from(JSON.stringify({ version: '1.0.1' })), 'not-official'],
    ['integrity', Buffer.from(JSON.stringify({ files: {} })), 'no-files'],
    ['integrity', Buffer.from('not json'), 'not-json'],
    ['integrity', Buffer.from([0xff, 0xfe, 0x7b, 0x7d]), 'not-json'],
  ];
  let stamp = NOW;
  for (const [kind, bytes, reason] of cases) {
    const res = await send(signed('1.0.1', kind, bytes, ++stamp));
    assert.equal(res.status, 400, reason);
    assert.deepEqual(await res.json(), { error: 'invalid-payload', reason });
  }
  assert.equal([...store.data.keys()].filter((k) => k.startsWith(SIGN_LOG)).length, 0);
});

test('no release key yet: 503 no_release_key', async (t) => {
  setup(t);
  const res = await send(signed('1.0.1', 'manifest', manifest('1.0.1')));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'no_release_key' });
});

test('GET and other methods are refused by the signing endpoint', async (t) => {
  setup(t);
  assert.equal((await signFn(new Request('https://hub.example/api/release-sign'), ctx)).status, 405);
});

test('make-release-key makes the key once, refuses to replace it without {replace: true}, and the console shows it', async (t) => {
  const { store, purged } = setup(t);
  await store.setJSON('devices/mine', { id: 'mine', name: 'browser', added: '', lastSeen: '' });
  const first = await consoleCall('make-release-key', {});
  assert.equal(first.status, 200);
  const made = await first.json() as { publicPem: string; keyId: string; made: string };
  assert.deepEqual(Object.keys(made).sort(), ['keyId', 'made', 'publicPem']);
  assert.equal(made.keyId, keyIdOf(made.publicPem));
  assert.deepEqual(purged, [['release-key']]);
  const stored = store.data.get(RELEASE_KEY)!;
  assert.doesNotMatch(stored, /PRIVATE/, 'the private half is sealed in the store');

  const again = await consoleCall('make-release-key', {});
  assert.equal(again.status, 409);
  assert.equal(((await again.json()) as { error: string; keyId: string }).keyId, made.keyId);
  assert.equal((await consoleCall('make-release-key', { replace: 'yes' })).status, 409);
  assert.equal(store.data.get(RELEASE_KEY), stored, 'unchanged');

  const replaced = await consoleCall('make-release-key', { replace: true });
  assert.equal(replaced.status, 200);
  assert.notEqual(((await replaced.json()) as { keyId: string }).keyId, made.keyId);

  const state = await (await consoleCall('state')).json() as { releaseKey: { keyId: string } | null; releaseSigns: unknown[] };
  assert.equal(state.releaseKey?.keyId, keyIdOf(JSON.parse(store.data.get(RELEASE_KEY)!).publicPem));
  assert.deepEqual(state.releaseSigns, []);
  assert.doesNotMatch(JSON.stringify(state.releaseKey), /PRIVATE|"data"|"iv"/);
  // Not signed in: refused.
  const outsider = await consoleFn(new Request(`https://hub.example/c/${process.env.CONSOLE_SLUG}/api/make-release-key`, { method: 'POST', headers: { 'X-Console': '1' }, body: '{}' }), ctx);
  assert.equal(outsider.status, 401);
});

test('GET /api/release-key: 404 before the key exists, then the public key, its id and date, never the private key', async (t) => {
  const { store } = setup(t);
  const none = await keyFn(new Request('https://hub.example/api/release-key'));
  assert.equal(none.status, 404);
  const { key } = await makeReleaseKey(store, false);
  const res = await keyFn(new Request('https://hub.example/api/release-key'));
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.doesNotMatch(text, /PRIVATE/);
  const body = JSON.parse(text) as Record<string, string>;
  assert.deepEqual(Object.keys(body).sort(), ['keyId', 'made', 'publicPem']);
  assert.deepEqual(body, key as unknown as Record<string, string>);
  assert.match(body.publicPem, /^-----BEGIN PUBLIC KEY-----/);
  assert.equal((await keyFn(new Request('https://hub.example/api/release-key', { method: 'POST' }))).status, 405);
});

// J8: the desktop client's manifest, signed with its own domain prefix (package-signing.py build_client_manifest).
const clientDoc = (tag: string, keyId: string, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1, artifactType: 'hnmo-desktop-client', file: 'HNMO-client.zip', platform: 'windows', arch: 'x64',
  version: tag, commit: 'c'.repeat(40), size: 123456, sha256: 'a'.repeat(64), keyId, ...extra,
});
const clientBytes = (doc: Record<string, unknown>) => Buffer.concat([Buffer.from(CLIENT_SIGN_DOMAIN), Buffer.from(JSON.stringify(doc, null, 2) + '\n')]);

test('client-manifest: the domain-prefixed client manifest is signed and verifies; it is noted as its own kind', async (t) => {
  const { store } = setup(t);
  const { key } = await makeReleaseKey(store, false);
  const bytes = clientBytes(clientDoc('1.0.6', key.keyId));
  const res = await send(signed('1.0.6', 'client-manifest', bytes));
  assert.equal(res.status, 200);
  const answer = await res.json() as { signature: string; keyId: string };
  assert.equal(answer.keyId, key.keyId);
  assert.ok(verify(null, bytes, key.publicPem, Buffer.from(answer.signature, 'base64')));
  // The same JSON without the prefix does not verify with that signature (domain separation).
  assert.ok(!verify(null, bytes.subarray(Buffer.byteLength(CLIENT_SIGN_DOMAIN)), key.publicPem, Buffer.from(answer.signature, 'base64')));
  const notes = [...store.data.entries()].filter(([k]) => k.startsWith(SIGN_LOG)).map(([, v]) => JSON.parse(v));
  assert.deepEqual(notes.map((n) => n.kind), ['client-manifest']);
});

test('client-manifest: wrong prefix, wrong kind mixes and bad fields are refused, nothing is signed', async (t) => {
  const { store } = setup(t);
  const { key } = await makeReleaseKey(store, false);
  const good = clientDoc('1.0.6', key.keyId);
  const cases: [string, Buffer, string][] = [
    ['client-manifest', Buffer.from(JSON.stringify(good)), 'no-client-domain'],
    ['client-manifest', Buffer.concat([Buffer.from(CLIENT_SIGN_DOMAIN), manifest('1.0.6')]), 'not-client-manifest'],
    ['client-manifest', clientBytes({ ...good, version: '1.0.7' }), 'version-mismatch'],
    ['client-manifest', clientBytes({ ...good, artifactType: 'hnmo-folder' }), 'not-client-manifest'],
    ['client-manifest', clientBytes({ ...good, file: '../HNMO.zip' }), 'bad-file'],
    ['client-manifest', clientBytes({ ...good, platform: 'android' }), 'bad-platform'],
    ['client-manifest', clientBytes({ ...good, sha256: 'A'.repeat(64) }), 'bad-sha256'],
    ['client-manifest', clientBytes({ ...good, size: 0 }), 'bad-size'],
    ['client-manifest', clientBytes({ ...good, commit: '' }), 'bad-fields'],
    ['client-manifest', clientBytes({ ...good, keyId: '0123456789abcdef' }), 'key-mismatch'],
    ['client-manifest', Buffer.concat([Buffer.from(CLIENT_SIGN_DOMAIN), Buffer.from('not json')]), 'not-json'],
    // A client manifest can't be passed off as an update manifest or an integrity list.
    ['manifest', clientBytes(good), 'not-json'],
    ['integrity', clientBytes(good), 'not-json'],
  ];
  let stamp = NOW;
  for (const [kind, bytes, reason] of cases) {
    const res = await send(signed('1.0.6', kind, bytes, ++stamp));
    assert.equal(res.status, 400, `${kind} ${reason}`);
    assert.deepEqual(await res.json(), { error: 'invalid-payload', reason }, `${kind} ${reason}`);
  }
  assert.equal([...store.data.keys()].filter((k) => k.startsWith(SIGN_LOG)).length, 0);
});

test('an unknown kind (including removed hvr-manifest) is refused before anything is checked', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  const res = await send(signed('1.0.6', 'client', clientBytes(clientDoc('1.0.6', 'x'))));
  assert.equal(res.status, 403);

  const hvrPayload = Buffer.concat([
    Buffer.from('HNMO-HVR-MANIFEST-V1\n'),
    Buffer.from(JSON.stringify({
      schemaVersion: 1,
      artifactType: 'hnmo-vps-remote',
      channel: 'official',
      version: '0.2.0',
      releaseDate: '2026-12-17',
      commit: 'abc12345',
      keyId: '0123456789abcdef',
      assets: {
        windowsExe: { file: 'HVR.exe', sha256: 'a'.repeat(64), size: 10 },
        windowsZip: { file: 'HVR-Windows-x64.zip', sha256: 'b'.repeat(64), size: 20 },
        linuxTar: { file: 'HVR-linux-control-plane.tar.gz', sha256: 'c'.repeat(64), size: 30 },
      },
    })),
  ]);
  const hvrRes = await send(signed('0.2.0', 'hvr-manifest', hvrPayload, NOW + 1));
  assert.equal(hvrRes.status, 403);
  assert.deepEqual(await hvrRes.json(), { error: 'refused' });
});

test('HNMO /api/release-sign refuses requests signed with HVR_PUBLISH_KEY', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  const prevHvr = process.env.HVR_PUBLISH_KEY;
  const hvrSecret = 'hvr-only-publish-key-0123456789abcdef0123456789';
  process.env.HVR_PUBLISH_KEY = hvrSecret;
  t.after(() => {
    if (prevHvr === undefined) delete process.env.HVR_PUBLISH_KEY;
    else process.env.HVR_PUBLISH_KEY = prevHvr;
  });
  const res = await send(signed('1.0.6', 'manifest', manifest('1.0.6'), NOW, hvrSecret));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'refused' });
});

// HNMO 1.0.6 host update flow: latest.json, signed with its own prefix (write-latest-file.py LATEST_SIGN_DOMAIN). An
// unprefixed signature over a file-less JSON would pass the server's integrity check (an empty list) for any folder.
const latestDoc = (tag: string, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1, artifactType: 'hnmo-latest', channel: 'official', version: tag, releaseDate: '2026-12-14',
  notes: { en: 'Fixes.', vi: 'Sửa lỗi.' }, ...extra,
});
const latestBytes = (doc: Record<string, unknown>) => Buffer.concat([Buffer.from(LATEST_SIGN_DOMAIN), Buffer.from(JSON.stringify(doc) + '\n')]);

test('latest: the prefixed latest file is signed and verifies only with the prefix; it is noted as its own kind', async (t) => {
  const { store } = setup(t);
  const { key } = await makeReleaseKey(store, false);
  const bytes = latestBytes(latestDoc('1.0.6'));
  const res = await send(signed('1.0.6', 'latest', bytes));
  assert.equal(res.status, 200);
  const answer = await res.json() as { signature: string; keyId: string };
  const raw = Buffer.from(answer.signature, 'base64');
  assert.ok(verify(null, bytes, key.publicPem, raw));
  // Without the prefix (the stored latest.json, or the same bytes saved as an integrity list) it does not verify.
  assert.ok(!verify(null, bytes.subarray(Buffer.byteLength(LATEST_SIGN_DOMAIN)), key.publicPem, raw));
  const notes = [...store.data.entries()].filter(([k]) => k.startsWith(SIGN_LOG)).map(([, v]) => JSON.parse(v));
  assert.deepEqual(notes.map((n) => n.kind), ['latest']);
});

test('latest: no prefix, wrong fields, files, another tag and kind mixes are refused, nothing is signed', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  const good = latestDoc('1.0.6');
  const plain = Buffer.from(JSON.stringify(good));
  const cases: [string, Buffer, string][] = [
    ['latest', plain, 'no-latest-domain'],
    ['latest', Buffer.concat([Buffer.from(CLIENT_SIGN_DOMAIN), plain]), 'no-latest-domain'],
    ['latest', latestBytes({ ...good, files: [] }), 'unexpected-field'],
    ['latest', latestBytes({ ...good, files: [{ path: 'a', sha256: 'a'.repeat(64) }] }), 'unexpected-field'],
    ['latest', latestBytes({ ...good, artifactType: 'hnmo-folder' }), 'not-latest'],
    ['latest', latestBytes({ ...good, schemaVersion: 2 }), 'not-latest'],
    ['latest', latestBytes({ ...good, channel: 'development' }), 'not-official'],
    ['latest', latestBytes({ ...good, version: '1.0.7' }), 'version-mismatch'],
    ['latest', latestBytes({ ...good, releaseDate: '2026-02-30' }), 'bad-release-date'],
    ['latest', latestBytes({ ...good, releaseDate: '14/12/2026' }), 'bad-release-date'],
    ['latest', latestBytes({ ...good, notes: { en: 'x'.repeat(2001) } }), 'bad-notes'],
    ['latest', latestBytes({ ...good, notes: { de: 'x' } }), 'bad-notes'],
    ['latest', Buffer.concat([Buffer.from(LATEST_SIGN_DOMAIN), Buffer.from('not json')]), 'not-json'],
    ['latest', Buffer.concat([Buffer.from(LATEST_SIGN_DOMAIN), manifest('1.0.6')]), 'unexpected-field'],
    // A latest file (prefixed or not) is never signed as an update manifest or an integrity list.
    ['manifest', plain, 'not-manifest'],
    ['integrity', plain, 'not-integrity'],
    ['manifest', latestBytes(good), 'not-json'],
    ['integrity', latestBytes(good), 'not-json'],
    // A file-less document is never signed without a prefix.
    ['manifest', Buffer.from(JSON.stringify({ version: '1.0.6', channel: 'official' })), 'no-files'],
    ['manifest', Buffer.from(JSON.stringify({ version: '1.0.6', channel: 'official', files: [] })), 'no-files'],
    ['integrity', Buffer.from(JSON.stringify({ files: [] })), 'no-files'],
    ['integrity', Buffer.from(JSON.stringify({ files: [{}] })), 'no-files'],
    ['integrity', Buffer.from(JSON.stringify({ files: [null] })), 'no-files'],
    ['integrity', Buffer.from(JSON.stringify({ files: [{ path: 'server/HNMO.Startup.dll' }] })), 'no-files'],
    ['integrity', Buffer.from(JSON.stringify({ files: [{ path: '', sha256: 'a'.repeat(64) }] })), 'no-files'],
    ['integrity', Buffer.from(JSON.stringify({ files: [...entries(), { sha256: 'b'.repeat(64) }] })), 'no-files'],
    ['manifest', Buffer.from(JSON.stringify({ version: '1.0.6', channel: 'official', files: [{}] })), 'no-files'],
    // A list that does not cover the program, or a path that leaves the folder, verifies any folder: never signed.
    ['integrity', listOf(entries(['version.json'])), 'missing-program-files'],
    ['integrity', listOf(entries(['server/HNMO.Startup.dll', 'version.json'])), 'missing-program-files'],
    // The licence and the player cap live in these: a list without them would pass a patched copy.
    ['integrity', listOf(entries(PROGRAM.filter((p) => p !== 'server/HNMO.GameLogic.dll'))), 'missing-program-files'],
    ['integrity', listOf(entries(PROGRAM.filter((p) => p !== 'server/HNMO.Integrity.dll'))), 'missing-program-files'],
    ['integrity', listOf(entries(PROGRAM.filter((p) => p !== 'web/HNMO.dll'))), 'missing-program-files'],
    // Single-file packages: every part of one system, and no other server .dll beside it.
    ...[WIN_SINGLE, LINUX_SINGLE].flatMap((layout) => layout.map((left): [string, Buffer, string] =>
      ['integrity', listOf(entries(layout.filter((p) => p !== left))), 'missing-program-files'])),
    ['integrity', listOf(entries(['server/HNMO.Startup.exe', 'server/libHNMO.Security.Native.so', 'web/HNMO', 'version.json'])), 'missing-program-files'],
    ['integrity', listOf(entries([...WIN_SINGLE, 'server/HNMO.GameLogic.dll'])), 'mixed-layout'],
    ['integrity', listOf(entries([...LINUX_SINGLE, 'server/vi/HNMO.GameLogic.resources.DLL'])), 'mixed-layout'],
    ['manifest', Buffer.from(JSON.stringify({ version: '1.0.6', channel: 'official', files: entries(WIN_SINGLE.slice(1)) })), 'missing-program-files'],
    ['integrity', listOf(entries([...PROGRAM, 'C:/Windows/win.ini'])), 'bad-path'],
    ['integrity', listOf(entries([...PROGRAM, '/etc/hosts'])), 'bad-path'],
    ['integrity', listOf(entries([...PROGRAM, '../x.dll'])), 'bad-path'],
    ['integrity', listOf(entries([...PROGRAM, 'server/./a.dll'])), 'bad-path'],
    ['integrity', listOf(entries([...PROGRAM, 'server//a.dll'])), 'bad-path'],
    ['integrity', listOf(entries([...PROGRAM, 'server\\a.dll'])), 'bad-path'],
    ['integrity', listOf(entries([...PROGRAM, 'server/a\u0001.dll'])), 'bad-path'],
    ['integrity', listOf(entries([...PROGRAM, 'VERSION.json'])), 'duplicate-path'],
    ['manifest', Buffer.from(JSON.stringify({ version: '1.0.6', channel: 'official', files: entries(['version.json']) })), 'missing-program-files'],
    // An integrity list never carries a version or channel (it could stand for a manifest of any version).
    ['integrity', Buffer.from(JSON.stringify({ version: '9.9.9', channel: 'official', files: entries() })), 'unexpected-field'],
    ['integrity', Buffer.from(JSON.stringify({ channel: 'official', files: entries() })), 'unexpected-field'],
    // A leading BOM: the server can't parse it.
    ['integrity', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), integrity()]), 'bom'],
    ['manifest', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), manifest('1.0.6')]), 'bom'],
    ['integrity', Buffer.from(JSON.stringify({ version: '1.0.6' })), 'unexpected-field'],
  ];
  let stamp = NOW;
  for (const [kind, bytes, reason] of cases) {
    const res = await send(signed('1.0.6', kind, bytes, ++stamp));
    assert.equal(res.status, 400, `${kind} ${reason}`);
    assert.deepEqual(await res.json(), { error: 'invalid-payload', reason }, `${kind} ${reason}`);
  }
  assert.equal([...store.data.keys()].filter((k) => k.startsWith(SIGN_LOG)).length, 0);
  // Negative control: the good prefixed document is signed.
  assert.equal((await send(signed('1.0.6', 'latest', latestBytes(good), ++stamp))).status, 200);
});

const pakManifestDoc = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  format: 'HNMOPAK1',
  entryCount: 1,
  indexOffset: 64,
  indexSha256: 'a'.repeat(64),
  pakSize: 128,
  ...extra,
});
const pakBytes = (doc: Record<string, unknown>) =>
  Buffer.concat([Buffer.from(PAK_SIGN_DOMAIN), Buffer.from(JSON.stringify(doc))]);

test('pak-manifest: prefixed pak manifest is signed, verifies only with prefix, and is logged as pak-manifest', async (t) => {
  const { store } = setup(t);
  const { key } = await makeReleaseKey(store, false);
  const bytes = pakBytes(pakManifestDoc());
  const res = await send(signed('1.0.7', 'pak-manifest', bytes));
  assert.equal(res.status, 200);
  const answer = await res.json() as { signature: string; keyId: string };
  const raw = Buffer.from(answer.signature, 'base64');
  assert.ok(verify(null, bytes, key.publicPem, raw));
  assert.ok(!verify(null, bytes.subarray(Buffer.byteLength(PAK_SIGN_DOMAIN)), key.publicPem, raw));
  const notes = [...store.data.entries()].filter(([k]) => k.startsWith(SIGN_LOG)).map(([, v]) => JSON.parse(v));
  assert.deepEqual(notes.map((n) => n.kind), ['pak-manifest']);
});

test('pak-manifest: the six data packs of 1.1.0 are signed, and no other list of packs', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  const pack = (name: string) => ({ name, size: 128, sha256: 'b'.repeat(64), entryCount: 1, indexOffset: 64, indexSha256: 'a'.repeat(64) });
  const packs = ['hnmo.pak', 'hnmo-monster.pak', 'hnmo-character.pak', 'hnmo-map.pak', 'hnmo-sound.pak', 'hnmo-season9.pak'].map(pack);
  const changed = (i: number, change: Record<string, unknown>) => packs.map((p, k) => (k === i ? { ...p, ...change } : p));
  let stamp = NOW;
  const sign = (list: unknown) => send(signed('1.1.0', 'pak-manifest', pakBytes(pakManifestDoc({ packs: list })), ++stamp));
  assert.equal((await sign(packs)).status, 200);
  const refused: unknown[] = [
    null, [], {}, packs.slice(0, 5), [...packs, pack('other.pak')], [...packs].reverse(), [null, ...packs.slice(1)],
    changed(5, { name: 'hnmo.pak' }), changed(1, { name: '../hnmo-monster.pak' }), changed(2, { size: 64 }), changed(3, { sha256: 'x' }),
    changed(4, { entryCount: 0 }), changed(4, { indexOffset: 3 }), changed(4, { extra: 1 }), changed(4, { sha256: undefined }),
    changed(0, { size: 129 }), // not the pack which the older fields describe
  ];
  for (const list of refused) {
    const res = await sign(list);
    assert.equal(res.status, 400, JSON.stringify(list));
    assert.equal((await res.json() as { reason: string }).reason, 'bad-packs', JSON.stringify(list));
  }
});

test('pak-manifest: no prefix, vacuous manifest, bad fields, and cross-kind mixes are refused', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  const good = pakManifestDoc();
  const plain = Buffer.from(JSON.stringify(good));
  const cases: [string, Buffer, string][] = [
    ['pak-manifest', plain, 'no-pak-domain'],
    ['pak-manifest', Buffer.concat([Buffer.from(CLIENT_SIGN_DOMAIN), plain]), 'no-pak-domain'],
    ['pak-manifest', Buffer.concat([Buffer.from(LATEST_SIGN_DOMAIN), plain]), 'no-pak-domain'],
    ['pak-manifest', pakBytes({ ...good, entryCount: 0 }), 'no-entries'],
    ['pak-manifest', pakBytes({ ...good, indexOffset: 10 }), 'bad-index'],
    ['pak-manifest', pakBytes({ ...good, format: 'OTHER' }), 'not-pak-manifest'],
    ['pak-manifest', pakBytes({ ...good, schemaVersion: 2 }), 'not-pak-manifest'],
    ['pak-manifest', pakBytes({ ...good, indexSha256: 'bad' }), 'bad-index'],
    ['pak-manifest', pakBytes({ ...good, pakSize: 64 }), 'bad-size'],
    ['pak-manifest', pakBytes({ ...good, extra: 1 }), 'unexpected-field'],
    ['pak-manifest', pakBytes({ ...good, entries: [] }), 'unexpected-field'],
    ['pak-manifest', Buffer.concat([Buffer.from(PAK_SIGN_DOMAIN), manifest('1.0.7')]), 'unexpected-field'],
    ['pak-manifest', Buffer.concat([Buffer.from(PAK_SIGN_DOMAIN), Buffer.from(JSON.stringify(latestDoc('1.0.7')))]), 'unexpected-field'],
    // Other 4 kinds cannot sign a pak manifest (with or without pak prefix).
    ['integrity', plain, 'not-integrity'],
    ['manifest', plain, 'not-manifest'],
    ['client-manifest', plain, 'no-client-domain'],
    ['latest', plain, 'no-latest-domain'],
    ['integrity', pakBytes(good), 'not-json'],
    ['manifest', pakBytes(good), 'not-json'],
    ['client-manifest', pakBytes(good), 'no-client-domain'],
    ['latest', pakBytes(good), 'no-latest-domain'],
  ];
  let stamp = NOW;
  for (const [kind, bytes, reason] of cases) {
    const res = await send(signed('1.0.7', kind, bytes, ++stamp));
    assert.equal(res.status, 400, `${kind} ${reason}`);
    assert.deepEqual(await res.json(), { error: 'invalid-payload', reason }, `${kind} ${reason}`);
  }
  assert.equal([...store.data.keys()].filter((k) => k.startsWith(SIGN_LOG)).length, 0);
  // Negative control: good prefixed pak manifest succeeds.
  assert.equal((await send(signed('1.0.7', 'pak-manifest', pakBytes(good), ++stamp))).status, 200);
});

// The desktop client's file list (package-signing.py client_integrity_bytes), Windows and macOS.
const PAK_TRIO = ['Data/hnmo.pak', 'Data/hnmo.pak.manifest.json', 'Data/hnmo.pak.manifest.json.sig'];
const WINDOWS_CLIENT = ['HNMO.exe', 'game/HNMO-game.exe', ...PAK_TRIO];
const MACOS_CLIENT = ['HNMO-game.app/Contents/MacOS/Main', ...PAK_TRIO];
const clientList = (paths: string[], extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1, artifactType: 'hnmo-desktop-client-integrity', version: '1.0.8', commit: 'c'.repeat(40), algorithm: 'SHA-256',
  files: entries(paths).map((e) => ({ ...e, role: 'credit' })), ...extra,
});
const clientListBytes = (doc: Record<string, unknown>) =>
  Buffer.concat([Buffer.from(CLIENT_INTEGRITY_SIGN_DOMAIN), Buffer.from(JSON.stringify(doc, null, 2) + '\n')]);

test('client-integrity: the prefixed file list of the Windows and the macOS client is signed and noted', async (t) => {
  const { store } = setup(t);
  const { key } = await makeReleaseKey(store, false);
  let stamp = NOW;
  for (const paths of [WINDOWS_CLIENT, MACOS_CLIENT]) {
    const bytes = clientListBytes(clientList([...paths, 'README.txt', 'fonts/DejaVuSans.ttf']));
    const res = await send(signed('1.0.8', 'client-integrity', bytes, ++stamp));
    assert.equal(res.status, 200);
    const raw = Buffer.from((await res.json() as { signature: string }).signature, 'base64');
    assert.ok(verify(null, bytes, key.publicPem, raw));
    assert.ok(!verify(null, bytes.subarray(Buffer.byteLength(CLIENT_INTEGRITY_SIGN_DOMAIN)), key.publicPem, raw));
  }
  const notes = [...store.data.entries()].filter(([k]) => k.startsWith(SIGN_LOG)).map(([, v]) => JSON.parse(v));
  assert.deepEqual(notes.map((n) => n.kind), ['client-integrity', 'client-integrity']);
});

test('client-integrity: no prefix, missing programs, bad entries and cross-kind mixes are refused', async (t) => {
  const { store } = setup(t);
  await makeReleaseKey(store, false);
  const good = clientList(WINDOWS_CLIENT);
  const plain = Buffer.from(JSON.stringify(good));
  const withFiles = (files: unknown) => clientListBytes({ ...good, files });
  const cases: [string, Buffer, string][] = [
    ['client-integrity', plain, 'no-client-integrity-domain'],
    ['client-integrity', Buffer.concat([Buffer.from(CLIENT_SIGN_DOMAIN), plain]), 'no-client-integrity-domain'],
    ['client-integrity', clientListBytes({ ...good, version: '1.0.7' }), 'version-mismatch'],
    ['client-integrity', clientListBytes({ ...good, artifactType: 'hnmo-desktop-client' }), 'not-client-integrity'],
    ['client-integrity', clientListBytes({ ...good, schemaVersion: 2 }), 'not-client-integrity'],
    ['client-integrity', clientListBytes({ ...good, algorithm: 'MD5' }), 'not-client-integrity'],
    ['client-integrity', clientListBytes({ ...good, commit: '' }), 'bad-fields'],
    ['client-integrity', clientListBytes({ ...good, channel: 'official' }), 'unexpected-field'],
    ['client-integrity', withFiles(undefined), 'no-files'],
    ['client-integrity', withFiles([]), 'no-files'],
    ['client-integrity', withFiles([{}]), 'no-files'],
    ['client-integrity', withFiles(entries([...WINDOWS_CLIENT, '../outside.dll'])), 'bad-path'],
    ['client-integrity', withFiles(entries([...WINDOWS_CLIENT, 'hnmo.EXE'])), 'duplicate-path'],
    ['client-integrity', withFiles(entries(PAK_TRIO)), 'missing-program-files'],
    ['client-integrity', withFiles(entries(WINDOWS_CLIENT.slice(1))), 'missing-program-files'],
    ['client-integrity', withFiles(entries(MACOS_CLIENT.slice(0, -1))), 'missing-program-files'],
    // A client list never stands for a server list or an update manifest, and the other way round.
    ['integrity', plain, 'not-integrity'],
    ['manifest', plain, 'not-manifest'],
    ['client-manifest', clientListBytes(good), 'no-client-domain'],
    ['client-integrity', Buffer.concat([Buffer.from(CLIENT_INTEGRITY_SIGN_DOMAIN), manifest('1.0.8')]), 'unexpected-field'],
    ['client-integrity', Buffer.concat([Buffer.from(CLIENT_INTEGRITY_SIGN_DOMAIN), listOf(entries())]), 'not-client-integrity'],
  ];
  let stamp = NOW;
  for (const [kind, bytes, reason] of cases) {
    const res = await send(signed('1.0.8', kind, bytes, ++stamp));
    assert.equal(res.status, 400, `${kind} ${reason}`);
    assert.deepEqual(await res.json(), { error: 'invalid-payload', reason }, `${kind} ${reason}`);
  }
  assert.equal([...store.data.keys()].filter((k) => k.startsWith(SIGN_LOG)).length, 0);
  assert.equal((await send(signed('1.0.8', 'client-integrity', clientListBytes(good), ++stamp))).status, 200);
});
