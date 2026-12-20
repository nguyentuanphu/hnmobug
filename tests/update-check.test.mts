import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { ipHash, signUpdateToken, useStoreForTests, verifyUpdateToken } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';
import updateCheckFn, { updateDownloadBase } from '../netlify/functions/update-check.mts';
import { handleUpdateFile } from '../netlify/functions/update-file.mts';
import latestFn from '../netlify/functions/latest.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HUB_KEY ??= 'h'.repeat(40);
process.env.UPDATE_TOKEN_SECRET ??= 'u'.repeat(40);

const MACHINE = '8e5abdd396d53501';
const LEGACY = '1122334455667788';
const ctx = { ip: '203.0.113.10' };

const post = (body: unknown, method = 'POST') =>
  new Request('https://hub.example/api/update-check', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });

test('POST /api/update-check issues manifest + short-lived token for a valid hub-signed licence and stores minimal fields', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevUpdates = process.env.UPDATES_URL;
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  t.after(() => {
    useStoreForTests(null);
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
  });

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licenceId = 'L-2026-11-27-aaaaaa';
  const file = signLicence({ licensee: 'Minh', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-11-27T00:00:00Z', id: licenceId }, privatePem(key));
  await store.setJSON(`licences/${licenceId}`, { id: licenceId, licensee: 'Minh', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-11-27T00:00:00Z', requestId: null, revoked: null, file });
  await store.setJSON('config/latest', { tag: '1.2.3', url: '', notes: 'Security update', published: '2026-11-27T01:00:00Z' });
  await store.setJSON('releases/1.2.3/manifest', {
    version: '1.2.3',
    files: [{ path: 'server/HNMO.Startup.dll', sha256: 'a'.repeat(64), size: 1234, exec: false }],
  });

  const res = await updateCheckFn(post({
    licenceId,
    machineId: MACHINE,
    buildStamp: 'HNMO-1abdb72e-f72e-457c-93d5-3141ad991109-20261114',
    licence: Buffer.from(file).toString('base64'),
  }), ctx);

  assert.equal(res.status, 200);
  const body = await res.json() as { manifestVersion: string; files: { path: string; sha256: string }[]; downloadBase: string; token: string };
  assert.equal(body.manifestVersion, '1.2.3');
  // Straight to the storage: HNMO 1.0.4/1.0.5 launchers refuse the 302 that /api/update-file answers.
  assert.equal(body.downloadBase, 'https://cdn.example/hnmo/files');
  assert.equal(body.files.length, 1);
  assert.equal(body.files[0].path, 'server/HNMO.Startup.dll');

  const claims = verifyUpdateToken<{ licenceId: string; machineId: string; version: string; exp: number }>(body.token);
  assert.ok(claims);
  assert.equal(claims.licenceId, licenceId);
  assert.equal(claims.machineId, MACHINE);
  assert.equal(claims.version, '1.2.3');
  assert.equal(verifyUpdateToken(body.token, claims.exp + 1), null, 'expired token rejected');

  const stored = JSON.parse(store.data.get(`update-checks/${licenceId}/${MACHINE}`)!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(stored).sort(), ['buildStamp', 'ip', 'lastSeen', 'licenceId', 'machineId']);
  assert.equal(stored.ip, ipHash('203.0.113.10'));
  assert.equal(stored.licenceId, licenceId);
  assert.equal(stored.machineId, MACHINE);

  // Public /api/latest must not hand out unauthenticated files_url or manifest_url.
  const latestRes = await latestFn(new Request('https://hub.example/api/latest'));
  assert.equal(latestRes.status, 200);
  const latestBody = await latestRes.json() as { files_url: string; manifest_url: string };
  assert.equal(latestBody.files_url, '');
  assert.equal(latestBody.manifest_url, '');
});

test('GET /api/update-file requires dedicated UPDATE_TOKEN_SECRET and enforces token, machine, manifest path, and withdrawal', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevUpdates = process.env.UPDATES_URL;
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  t.after(() => {
    useStoreForTests(null);
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
  });

  // Dedicated secret only: missing UPDATE_TOKEN_SECRET throws even when HUB_KEY/SESSION_SECRET exist.
  const prevSecret = process.env.UPDATE_TOKEN_SECRET;
  delete process.env.UPDATE_TOKEN_SECRET;
  assert.throws(() => signUpdateToken({ licenceId: 'L-1', machineId: MACHINE, buildStamp: 'B', version: '1.0', exp: Date.now() + 60_000 }));
  process.env.UPDATE_TOKEN_SECRET = prevSecret;

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licenceId = 'L-2026-11-27-gated';
  const file = signLicence({ licensee: 'Minh', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-11-27T00:00:00Z', id: licenceId }, privatePem(key));
  await store.setJSON(`licences/${licenceId}`, { id: licenceId, licensee: 'Minh', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-11-27T00:00:00Z', requestId: null, revoked: null, file });
  await store.setJSON('config/latest', { tag: '1.2.3', url: '', notes: '', published: '2026-11-27T01:00:00Z' });
  await store.setJSON('releases/1.2.3/manifest', {
    version: '1.2.3',
    files: [{ path: 'server/HNMO.Startup.dll', sha256: 'c'.repeat(64) }],
  });

  const checkRes = await updateCheckFn(post({
    licenceId, machineId: MACHINE, legacyMachineId: LEGACY, buildStamp: 'HNMO-b1', licence: Buffer.from(file).toString('base64'),
  }), ctx);
  const { token } = await checkRes.json() as { token: string };
  // Authorized: redirected to the file on the update storage (Cloudflare), not streamed through the hub
  const okFile = await handleUpdateFile(
    new Request(`https://hub.example/api/update-file?path=server/HNMO.Startup.dll&token=${encodeURIComponent(token)}`, {
      headers: { 'x-hnmo-machine': MACHINE },
    }),
    ctx,
  );
  assert.equal(okFile.status, 302);
  assert.equal(okFile.headers.get('location'), `https://cdn.example/hnmo/files/${'c'.repeat(64)}`);
  assert.equal(okFile.headers.get('x-hnmo-sha256'), 'c'.repeat(64));

  // Expired token refused
  const expiredToken = signUpdateToken({ licenceId, machineId: MACHINE, buildStamp: 'HNMO-b1', version: '1.2.3', exp: Date.now() - 1000 });
  const expiredRes = await handleUpdateFile(
    new Request(`https://hub.example/api/update-file?path=server/HNMO.Startup.dll&token=${encodeURIComponent(expiredToken)}`),
    ctx,
  );
  assert.equal(expiredRes.status, 403);

  // Another machine refused
  const otherMachineRes = await handleUpdateFile(
    new Request(`https://hub.example/api/update-file?path=server/HNMO.Startup.dll&token=${encodeURIComponent(token)}&machine=deadbeefdeadbeef`),
    ctx,
  );
  assert.equal(otherMachineRes.status, 403);

  // Path outside manifest refused
  const offManifestRes = await handleUpdateFile(
    new Request(`https://hub.example/api/update-file?path=../secret.txt&token=${encodeURIComponent(token)}`, {
      headers: { 'x-hnmo-machine': MACHINE },
    }),
    ctx,
  );
  assert.equal(offManifestRes.status, 403);

  // Withdrawn licence refused even with an earlier valid token
  await store.setJSON(`licences/${licenceId}`, { id: licenceId, licensee: 'Minh', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-11-27T00:00:00Z', requestId: null, revoked: '2026-11-27T08:00:00Z', file });
  const withdrawnRes = await handleUpdateFile(
    new Request(`https://hub.example/api/update-file?path=server/HNMO.Startup.dll&token=${encodeURIComponent(token)}`, {
      headers: { 'x-hnmo-machine': MACHINE },
    }),
    ctx,
  );
  assert.equal(withdrawnRes.status, 403);
});

test('POST /api/update-check matches legacyMachineId and accepts 403 rejections cleanly', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const licenceId = 'L-2026-11-27-legacy';
  const file = signLicence({ licensee: 'OldHost', maxPlayers: 20, expires: null, machine: LEGACY, issued: '2026-11-27T00:00:00Z', id: licenceId }, privatePem(key));
  await store.setJSON(`licences/${licenceId}`, { id: licenceId, licensee: 'OldHost', maxPlayers: 20, expires: null, machine: LEGACY, issued: '2026-11-27T00:00:00Z', requestId: null, revoked: null, file });
  await store.setJSON('config/latest', { tag: '1.2.3', url: '', notes: '', published: '2026-11-27T01:00:00Z' });
  await store.setJSON('releases/1.2.3/manifest', { version: '1.2.3', files: [{ path: 'web/HNMO.dll', sha256: 'b'.repeat(64) }] });

  // Matching via legacyMachineId succeeds
  const okRes = await updateCheckFn(post({ licenceId, machineId: MACHINE, legacyMachineId: LEGACY, buildStamp: 'HNMO-test', licence: Buffer.from(file).toString('base64') }), ctx);
  assert.equal(okRes.status, 200);

  // Wrong machine without matching legacyMachineId -> 403
  const wrongMachine = await updateCheckFn(post({ licenceId, machineId: 'ffffffffffffffff', buildStamp: 'HNMO-test', licence: Buffer.from(file).toString('base64') }), ctx);
  assert.equal(wrongMachine.status, 403);

  // Forged key -> 403
  const { privateKey: rogue } = generateKeyPairSync('ed25519');
  const payload = Buffer.from(JSON.stringify({ licensee: 'Fake', maxPlayers: 99, machine: MACHINE, id: 'L-fake' }));
  const forged = JSON.stringify({ payload: payload.toString('base64'), signature: edSign(null, payload, rogue).toString('base64') });
  const forgedRes = await updateCheckFn(post({ licenceId: 'L-fake', machineId: MACHINE, buildStamp: 'HNMO-test', licence: Buffer.from(forged).toString('base64') }), ctx);
  assert.equal(forgedRes.status, 403);

  // Withdrawn licence -> 403
  await store.setJSON(`licences/${licenceId}`, { id: licenceId, licensee: 'OldHost', maxPlayers: 20, expires: null, machine: LEGACY, issued: '2026-11-27T00:00:00Z', requestId: null, revoked: '2026-11-27T05:00:00Z', file });
  const revokedRes = await updateCheckFn(post({ licenceId, machineId: MACHINE, legacyMachineId: LEGACY, buildStamp: 'HNMO-test', licence: Buffer.from(file).toString('base64') }), ctx);
  assert.equal(revokedRes.status, 403);
  assert.equal((await updateCheckFn(post(null, 'GET'), ctx)).status, 405);
});

test('POST /api/update-check: a server without a licence updates as a free host; a broken or withdrawn licence does not', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  await store.setJSON('config/latest', { tag: '1.0.1', url: '', notes: '', published: '2026-11-27T09:00:00Z' });
  await store.setJSON('releases/1.0.1/manifest', { version: '1.0.1', files: [{ path: 'server/HNMO.Startup.dll', sha256: 'b'.repeat(64) }] });

  // No licence file: the free build still gets the update, recorded under "free".
  const free = await updateCheckFn(post({ machineId: MACHINE, buildStamp: 'HNMO-free' }), ctx);
  assert.equal(free.status, 200);
  const body = await free.json() as { manifestVersion: string; token: string; files: unknown[] };
  assert.equal(body.manifestVersion, '1.0.1');
  assert.equal(body.files.length, 1);
  const claims = verifyUpdateToken<{ licenceId: string; machineId: string; exp: number }>(body.token);
  assert.equal(claims?.licenceId, 'free');
  assert.equal(claims?.machineId, MACHINE);
  assert.ok(store.data.has(`update-checks/free/${MACHINE}`));

  // The free host's token downloads files of the manifest only.
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  t.after(() => { delete process.env.UPDATES_URL; });
  const ok = await handleUpdateFile(new Request(`https://hub.example/api/update-file?path=server/HNMO.Startup.dll&token=${body.token}`), {});
  assert.equal(ok.status, 302);
  const off = await handleUpdateFile(new Request(`https://hub.example/api/update-file?path=server/other.dll&token=${body.token}`), {});
  assert.equal(off.status, 403);

  // Still needs a machine id.
  assert.equal((await updateCheckFn(post({ buildStamp: 'HNMO-free' }), ctx)).status, 403);

  // A licence that is sent must be valid: garbage is refused, not treated as "free".
  const broken = await updateCheckFn(post({ machineId: MACHINE, licence: Buffer.from('not a licence').toString('base64') }), ctx);
  assert.equal(broken.status, 403);

  // A withdrawn licence is refused, and a licence can't claim the "free" id.
  const licenceId = 'L-2026-11-27-bbbbbb';
  const file = signLicence({ licensee: 'Lan', maxPlayers: 30, expires: '2028-01-01', machine: MACHINE, issued: '2026-11-27T00:00:00Z', id: licenceId }, privatePem(key));
  await store.setJSON(`licences/${licenceId}`, { id: licenceId, licensee: 'Lan', maxPlayers: 30, expires: '2028-01-01', machine: MACHINE, issued: '2026-11-27T00:00:00Z', requestId: null, revoked: '2026-11-27T08:00:00Z', file });
  const withdrawn = await updateCheckFn(post({ machineId: MACHINE, licence: Buffer.from(file).toString('base64') }), ctx);
  assert.equal(withdrawn.status, 403);
  assert.equal(((await withdrawn.json()) as { reason: string }).reason, 'withdrawn');
});

// The release storage (UPDATES_URL) for a test: each key under https://cdn.example/hnmo/ answers its bytes, or the HTTP
// status when it is a number; anything else is a 404. Every URL asked is recorded.
const CDN = 'https://cdn.example/hnmo';
function stubStorage(t: { after: (fn: () => void) => void }, objects: Record<string, string | Uint8Array | number> = {}) {
  const prevFetch = globalThis.fetch;
  const prevUpdates = process.env.UPDATES_URL;
  process.env.UPDATES_URL = CDN;
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    const value = url.startsWith(`${CDN}/`) ? objects[url.slice(CDN.length + 1)] : undefined;
    if (value === undefined) return new Response('not found', { status: 404 });
    if (typeof value === 'number') return new Response('storage error', { status: value });
    return new Response(typeof value === 'string' ? value : new Uint8Array(value), { status: 200 });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = prevFetch;
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
  });
  return asked;
}

const BUILD = {
  schemaVersion: 1,
  buildId: '20261205T010203Z-0123456789ab-1a2b3c4d',
  commitSha: '0123456789abcdef0123456789abcdef01234567',
  shortSha: '0123456789ab',
  builtAtUtc: '2026-12-05T01:02:03Z',
  dirty: false,
  revisionState: 'clean',
  source: 'ci',
  packageTarget: 'portable',
  platform: 'portable',
  architecture: 'multi',
  ciRunId: '47379931107',
  ciRunAttempt: '1',
};

async function offerFor(store: ReturnType<typeof memoryStore>, licenceId: string) {
  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  const file = signLicence({ licensee: 'Minh', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-11-27T00:00:00Z', id: licenceId }, privatePem(key));
  await store.setJSON(`licences/${licenceId}`, { id: licenceId, licensee: 'Minh', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-11-27T00:00:00Z', requestId: null, revoked: null, file });
  await store.setJSON('config/latest', { tag: '1.0.3', url: '', notes: '', published: '2026-12-05T01:00:00Z' });
  return () => updateCheckFn(post({ licenceId, machineId: MACHINE, buildStamp: 'HNMO-x-20261204', licence: Buffer.from(file).toString('base64') }), ctx);
}

test('POST /api/update-check passes on the offered package buildMetadata from its manifest.json, and keeps it in the cache', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const asked = stubStorage(t, {
    'releases/1.0.3/manifest.json': JSON.stringify({ version: '1.0.3', build: 'HNMO-x-20261205', files: [{ path: 'server/app.dll', size: 3, sha256: 'a'.repeat(64), exec: false }], buildMetadata: BUILD }),
  });

  const check = await offerFor(store, 'L-2026-12-05-build');
  for (let round = 0; round < 2; round++) {
    const res = await check();
    assert.equal(res.status, 200);
    const body = await res.json() as { manifestVersion: string; files: { path: string }[]; buildMetadata?: Record<string, unknown> };
    assert.equal(body.manifestVersion, '1.0.3');
    assert.deepEqual(body.files.map((f) => f.path), ['server/app.dll']);
    assert.deepEqual(body.buildMetadata, BUILD, `round ${round}: the offered commit`);
  }

  assert.deepEqual(asked, [`${CDN}/releases/1.0.3/manifest.json`, `${CDN}/releases/1.0.3/manifest.json.sig`], 'read once (manifest, then its signature); the second answer comes from the cache');
  const cached = JSON.parse(store.data.get('releases/1.0.3/manifest')!) as { buildMetadata: unknown };
  assert.deepEqual(cached.buildMetadata, BUILD);
});

test('POST /api/update-check drops a buildMetadata that is not a flat record of short values, and still offers the files', async (t) => {
  const bad: unknown[] = [
    'clean',
    [BUILD],
    { ...BUILD, nested: { a: 1 } },
    { ...BUILD, commitSha: 'x'.repeat(201) },
    {},
  ];
  for (const [index, buildMetadata] of bad.entries()) {
    const store = memoryStore();
    useStoreForTests(store);
    t.after(() => useStoreForTests(null));
    await store.setJSON('releases/1.0.3/manifest', { version: '1.0.3', files: [{ path: 'server/app.dll', sha256: 'a'.repeat(64) }], buildMetadata });
    const res = await (await offerFor(store, `L-2026-12-05-bad${index}`))();
    assert.equal(res.status, 200, `case ${index}`);
    const body = await res.json() as { files: unknown[]; buildMetadata?: unknown };
    assert.equal(body.files.length, 1, `case ${index}`);
    assert.equal(body.buildMetadata, undefined, `case ${index}: dropped`);
  }
});

// ---- Signed manifests (HNMO release signing): the exact bytes of manifest.json and manifest.json.sig, base64. ----

const keyIdOf = (publicKey: KeyObject): string =>
  createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16);

/** A release as HNMO's package-signing.py writes it: manifest bytes with their own layout, and the .sig JSON. */
function signedRelease(version = '1.0.3', extra: Record<string, unknown> = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const manifest = {
    version,
    build: 'HNMO-x-20261205',
    channel: 'official',
    buildMetadata: BUILD,
    files: [
      { path: 'server/HNMO.Startup.dll', sha256: 'A'.repeat(64), size: 1234, exec: false },
      { path: 'hnmo-start.sh', sha256: 'b'.repeat(64), size: 10, exec: true },
      { path: 'web/wwwroot/Trò chơi.txt', sha256: 'c'.repeat(64), size: 0 },
    ],
    ...extra,
  };
  // Indented, a trailing newline and non-ASCII text: a re-serialised copy would not be byte-equal.
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const signature = edSign(null, manifestBytes, privateKey);
  const sigBytes = Buffer.from(`${JSON.stringify({ schemaVersion: 1, algorithm: 'Ed25519', keyId: keyIdOf(publicKey), signature: signature.toString('base64') })}\n`, 'utf8');
  return { manifest, manifestBytes, sigBytes, publicKey };
}

type Offer = {
  manifestVersion: string;
  files: { path: string; sha256: string; size?: number; exec?: boolean }[];
  buildMetadata?: Record<string, unknown>;
  signedManifest?: string;
  manifestSignature?: string;
  token: string;
};

/** What the launcher (Updater.CheckSignedOffer) checks of a signed offer, short of the trust set. */
function launcherAccepts(offer: Offer, publicKey: KeyObject): void {
  assert.ok(offer.signedManifest && offer.manifestSignature, 'both fields present');
  const bytes = Buffer.from(offer.signedManifest, 'base64');
  const sig = JSON.parse(Buffer.from(offer.manifestSignature, 'base64').toString('utf8')) as { schemaVersion: number; algorithm: string; keyId: string; signature: string };
  assert.equal(sig.schemaVersion, 1);
  assert.equal(sig.algorithm, 'Ed25519');
  assert.equal(sig.keyId, keyIdOf(publicKey));
  assert.ok(edVerify(null, bytes, publicKey, Buffer.from(sig.signature, 'base64')), 'the signature verifies over the decoded bytes');
  const signed = JSON.parse(bytes.toString('utf8')) as { version: string; files: { path: string; sha256: string; size: number; exec?: boolean }[]; buildMetadata?: unknown };
  assert.equal(signed.version, offer.manifestVersion);
  assert.equal(offer.files.length, signed.files.length, 'same number of files');
  const bySigned = new Map(signed.files.map((f) => [f.path, f]));
  for (const f of offer.files) {
    const s = bySigned.get(f.path);
    assert.ok(s, `${f.path} is signed`);
    assert.equal(f.sha256.toLowerCase(), s.sha256.toLowerCase());
    assert.equal(f.size, s.size);
    assert.equal(f.exec === true, s.exec === true);
  }
  if (offer.buildMetadata !== undefined) assert.deepEqual(offer.buildMetadata, signed.buildMetadata, 'build information equals the signed one');
}

test('signed release: update-check sends signedManifest and manifestSignature byte-exact, also from the cache, and the launcher checks pass', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const release = signedRelease();
  const asked = stubStorage(t, {
    'releases/1.0.3/manifest.json': release.manifestBytes,
    'releases/1.0.3/manifest.json.sig': release.sigBytes,
  });

  const check = await offerFor(store, 'L-2026-12-05-signed');
  for (let round = 0; round < 2; round++) {
    const res = await check();
    assert.equal(res.status, 200, `round ${round}`);
    const offer = await res.json() as Offer;
    assert.ok(Buffer.from(offer.signedManifest!, 'base64').equals(release.manifestBytes), `round ${round}: manifest.json bytes unchanged`);
    assert.ok(Buffer.from(offer.manifestSignature!, 'base64').equals(release.sigBytes), `round ${round}: manifest.json.sig bytes unchanged`);
    assert.deepEqual(offer.files.map((f) => f.path), release.manifest.files.map((f) => f.path));
    assert.deepEqual(offer.buildMetadata, BUILD);
    launcherAccepts(offer, release.publicKey);
  }
  assert.equal(asked.length, 2, 'the storage is read once; the second answer comes from the cache');

  // update-file still serves the signed release's files with the same token gating.
  const offer = await (await check()).json() as Offer;
  const okFile = await handleUpdateFile(
    new Request(`https://hub.example/api/update-file?path=hnmo-start.sh&token=${encodeURIComponent(offer.token)}`, { headers: { 'x-hnmo-machine': MACHINE } }),
    ctx,
  );
  // The hub sends the server to the release storage's file (it does not pass the bytes on).
  assert.equal(okFile.status, 302);
  assert.match(okFile.headers.get('Location') ?? '', /\/files\/[0-9a-f]{64}$/);
});

test('unsigned release (no manifest.json.sig): the answer is as before, without the signed fields', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const { manifestBytes } = signedRelease();
  stubStorage(t, { 'releases/1.0.3/manifest.json': manifestBytes });

  const res = await (await offerFor(store, 'L-2026-12-05-unsigned'))();
  assert.equal(res.status, 200);
  const offer = await res.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(offer).sort(), ['buildMetadata', 'downloadBase', 'featurePolicy', 'files', 'limits', 'manifestVersion', 'notes', 'token']);
  const cached = JSON.parse(store.data.get('releases/1.0.3/manifest')!) as Record<string, unknown>;
  assert.equal(cached.signedManifest, undefined);
  assert.equal(cached.manifestSignature, undefined);
});

test('an older cache entry is read again once: signed in the storage gets the pair; storage down keeps the old answer, unsigned', async (t) => {
  const release = signedRelease();
  const legacy = { version: '1.0.3', files: [{ path: 'server/HNMO.Startup.dll', sha256: 'a'.repeat(64) }] };

  // The storage holds a signed release: the cache is replaced and the pair is sent.
  {
    const store = memoryStore();
    useStoreForTests(store);
    t.after(() => useStoreForTests(null));
    await store.setJSON('releases/1.0.3/manifest', legacy);
    const asked = stubStorage(t, { 'releases/1.0.3/manifest.json': release.manifestBytes, 'releases/1.0.3/manifest.json.sig': release.sigBytes });
    const check = await offerFor(store, 'L-2026-12-05-heal');
    launcherAccepts(await (await check()).json() as Offer, release.publicKey);
    await check();
    assert.equal(asked.length, 2, 're-read once, then cached');
  }

  // The storage does not answer: the old entry is used as before (no pair), and kept for a later try.
  {
    const store = memoryStore();
    useStoreForTests(store);
    t.after(() => useStoreForTests(null));
    await store.setJSON('releases/1.0.3/manifest', legacy);
    stubStorage(t, { 'releases/1.0.3/manifest.json': 503 });
    const res = await (await offerFor(store, 'L-2026-12-05-down'))();
    assert.equal(res.status, 200);
    const offer = await res.json() as Offer;
    assert.equal(offer.signedManifest, undefined);
    assert.equal(offer.manifestSignature, undefined);
    assert.deepEqual(offer.files.map((f) => f.path), ['server/HNMO.Startup.dll']);
    assert.deepEqual(JSON.parse(store.data.get('releases/1.0.3/manifest')!), legacy);
  }
});

test('a signature that is there but can not be paired consistently is never sent, and nothing is cached', async (t) => {
  const release = signedRelease();
  const other = signedRelease('1.0.4');
  const cases: [string, Record<string, string | Uint8Array | number>][] = [
    ['signature storage error', { 'releases/1.0.3/manifest.json': release.manifestBytes, 'releases/1.0.3/manifest.json.sig': 500 }],
    ['manifest storage error', { 'releases/1.0.3/manifest.json': 500, 'releases/1.0.3/manifest.json.sig': release.sigBytes }],
    ['signature only (manifest not stored)', { 'releases/1.0.3/manifest.json.sig': release.sigBytes }],
    ['signature not JSON', { 'releases/1.0.3/manifest.json': release.manifestBytes, 'releases/1.0.3/manifest.json.sig': 'garbage' }],
    ['signature cut short', { 'releases/1.0.3/manifest.json': release.manifestBytes, 'releases/1.0.3/manifest.json.sig': release.sigBytes.subarray(0, 20) }],
    ['unknown algorithm', { 'releases/1.0.3/manifest.json': release.manifestBytes, 'releases/1.0.3/manifest.json.sig': JSON.stringify({ schemaVersion: 1, algorithm: 'RSA', keyId: 'x', signature: 'y' }) }],
    ['signature too big', { 'releases/1.0.3/manifest.json': release.manifestBytes, 'releases/1.0.3/manifest.json.sig': 'x'.repeat(5000) }],
    ['signed manifest of another version', { 'releases/1.0.3/manifest.json': other.manifestBytes, 'releases/1.0.3/manifest.json.sig': other.sigBytes }],
    ['signed manifest not UTF-8 JSON', { 'releases/1.0.3/manifest.json': Uint8Array.from([0xff, 0xfe, 0x7b]), 'releases/1.0.3/manifest.json.sig': release.sigBytes }],
    ['signed manifest with an incomplete entry', {
      'releases/1.0.3/manifest.json': JSON.stringify({ version: '1.0.3', files: [{ path: 'a.dll', sha256: 'a'.repeat(64), size: 1 }, { path: 'b.dll' }] }),
      'releases/1.0.3/manifest.json.sig': release.sigBytes,
    }],
  ];
  for (const [name, objects] of cases) {
    const store = memoryStore();
    useStoreForTests(store);
    t.after(() => useStoreForTests(null));
    stubStorage(t, objects);
    const res = await (await offerFor(store, `L-2026-12-05-${name.replace(/\W+/g, '-')}`.slice(0, 60)))();
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 404, name);
    assert.equal(body.error, 'manifest_unavailable', name);
    assert.equal(body.signedManifest, undefined, name);
    assert.equal(store.data.has('releases/1.0.3/manifest'), false, `${name}: not cached`);
  }

  // A cache entry holding only half a pair is not trusted: it is read again from the storage.
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('releases/1.0.3/manifest', { format: 2, version: '1.0.3', files: [], signedManifest: release.manifestBytes.toString('base64') });
  stubStorage(t, { 'releases/1.0.3/manifest.json': release.manifestBytes, 'releases/1.0.3/manifest.json.sig': release.sigBytes });
  launcherAccepts(await (await (await offerFor(store, 'L-2026-12-05-half'))()).json() as Offer, release.publicKey);
});

// Cross-check with HNMO's own signing tool (a disposable key; nothing real): set HNMO_PACKAGE_SIGNING to the path of
// HNMO's client/web/tools/package-signing.py (and HNMO_PYTHON if python3 is not the interpreter). Needs openssl.
test('cross-check: a manifest signed by HNMO package-signing.py comes back byte-exact and verifies with its own reader', { skip: !process.env.HNMO_PACKAGE_SIGNING && 'HNMO_PACKAGE_SIGNING not set' }, async (t) => {
  const tool = process.env.HNMO_PACKAGE_SIGNING!;
  const python = process.env.HNMO_PYTHON || 'python3';
  const work = mkdtempSync(join(tmpdir(), 'hub-sign-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const helper = `
import importlib.util, os, subprocess, sys
spec = importlib.util.spec_from_file_location('package_signing', sys.argv[1]); ps = importlib.util.module_from_spec(spec); spec.loader.exec_module(ps)
mode, work = sys.argv[2], sys.argv[3]
key, pub = os.path.join(work, 'key.pem'), os.path.join(work, 'pub.pem')
if mode == 'sign':
    subprocess.run([ps.openssl(), 'genpkey', '-algorithm', 'ed25519', '-out', key], check=True)
    with ps.SigningKey({'HNMO_SIGNING_KEY_FILE': key}) as k:
        public = k.public_pem(); data = ps.read(work, 'manifest.json'); sig = k.sign(data)
    open(pub, 'wb').write(public)
    open(os.path.join(work, 'manifest.json.sig'), 'wb').write(ps.signature_file_bytes(sig, public))
else:
    public = open(pub, 'rb').read()
    kid, raw = ps.parse_signature_file(ps.read(work, 'hub.sig'))
    assert kid == ps.key_id(public), 'key id'
    assert ps.verify_signature(ps.read(work, 'hub.json'), raw, public), 'signature'
    print('verified')
`;
  writeFileSync(join(work, 'helper.py'), helper);
  const { manifestBytes } = signedRelease();
  writeFileSync(join(work, 'manifest.json'), manifestBytes);
  execFileSync(python, ['-I', join(work, 'helper.py'), tool, 'sign', work]);

  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const sigBytes = readFileSync(join(work, 'manifest.json.sig'));
  stubStorage(t, { 'releases/1.0.3/manifest.json': manifestBytes, 'releases/1.0.3/manifest.json.sig': sigBytes });
  const offer = await (await (await offerFor(store, 'L-2026-12-05-tool'))()).json() as Offer;
  writeFileSync(join(work, 'hub.json'), Buffer.from(offer.signedManifest!, 'base64'));
  writeFileSync(join(work, 'hub.sig'), Buffer.from(offer.manifestSignature!, 'base64'));
  assert.ok(readFileSync(join(work, 'hub.json')).equals(manifestBytes));
  assert.ok(readFileSync(join(work, 'hub.sig')).equals(sigBytes));
  assert.match(execFileSync(python, ['-I', join(work, 'helper.py'), tool, 'verify', work]).toString(), /verified/);
});
test('update-check keeps /api/update-file as the download base only when no storage address is set', () => {
  const prev = process.env.UPDATES_URL;
  try {
    delete process.env.UPDATES_URL;
    assert.equal(updateDownloadBase('https://hub.example'), 'https://hub.example/api/update-file');
    process.env.UPDATES_URL = 'https://cdn.example/hnmo/';
    assert.equal(updateDownloadBase('https://hub.example'), 'https://cdn.example/hnmo/files');
    // An address launchers would refuse (plain http) or a GitHub host is never handed out.
    process.env.UPDATES_URL = 'http://cdn.example/hnmo';
    assert.equal(updateDownloadBase('https://hub.example'), 'https://hub.example/api/update-file');
    process.env.UPDATES_URL = 'https://example.github.io/hnmo';
    assert.equal(updateDownloadBase('https://hub.example'), 'https://hub.example/api/update-file');
  } finally {
    if (prev === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prev;
  }
});

test('target: update-check serves manifest-<target>.json with target-scoped token and falls back to manifest.json when absent', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevUpdates = process.env.UPDATES_URL;
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  const prevFetch = globalThis.fetch;
  t.after(() => {
    useStoreForTests(null);
    globalThis.fetch = prevFetch;
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
  });

  const { privateKey } = generateKeyPairSync('ed25519');
  const winManifest = JSON.stringify({
    version: '1.0.7',
    files: [{ path: 'server/win-only.dll', sha256: 'b'.repeat(64), size: 100 }],
  });
  const winBytes = Buffer.from(winManifest, 'utf8');
  const winSig = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    algorithm: 'Ed25519',
    keyId: 'k1',
    signature: edSign(null, Buffer.concat([Buffer.from('HNMO-MANIFEST-V1\n'), winBytes]), privateKey).toString('base64'),
  }));
  const macManifest = JSON.stringify({
    version: '1.0.7',
    files: [{ path: 'server/mac-only.dylib', sha256: 'c'.repeat(64), size: 100 }],
  });

  globalThis.fetch = (async (url: string) => {
    if (url.endsWith('/releases/1.0.7/manifest-win-x64.json')) return new Response(winBytes, { status: 200 });
    if (url.endsWith('/releases/1.0.7/manifest-win-x64.json.sig')) return new Response(winSig, { status: 200 });
    if (url.endsWith('/releases/1.0.7/manifest-macos.json')) return new Response(macManifest, { status: 200 });
    if (url.endsWith('/releases/1.0.7/manifest.json')) return new Response(JSON.stringify({ version: '1.0.7', files: [{ path: 'server/common.dll', sha256: 'd'.repeat(64), size: 10 }] }), { status: 200 });
    return new Response(null, { status: 404 });
  }) as typeof fetch;

  await store.setJSON('config/latest', { tag: '1.0.7', url: '', notes: 'Per-OS', published: '2026-12-14T00:00:00Z' });

  const winRes = await updateCheckFn(post({ machineId: MACHINE, buildStamp: 'HNMO-test', target: 'win-x64' }), ctx);
  assert.equal(winRes.status, 200);
  const winBody = await winRes.json() as { files: { path: string }[]; token: string; signedManifest?: string; manifestSignature?: string };
  assert.deepEqual(winBody.files.map((f) => f.path), ['server/win-only.dll']);
  assert.ok(winBody.signedManifest && winBody.manifestSignature);

  const claims = verifyUpdateToken<{ target?: string; exp: number }>(winBody.token);
  assert.equal(claims?.target, 'win-x64');

  // Target-scoped token permits win-only.dll and rejects mac-only.dylib.
  const okFile = await handleUpdateFile(new Request(`https://hub.example/api/update-file?path=server/win-only.dll&token=${encodeURIComponent(winBody.token)}`, { method: 'GET' }), ctx);
  assert.equal(okFile.status, 302);
  const macFile = await handleUpdateFile(new Request(`https://hub.example/api/update-file?path=server/mac-only.dylib&token=${encodeURIComponent(winBody.token)}`, { method: 'GET' }), ctx);
  assert.equal(macFile.status, 403);

  // When manifest-linux-x64.json is 404, falls back to manifest.json.
  const linuxRes = await updateCheckFn(post({ machineId: MACHINE, buildStamp: 'HNMO-test', target: 'linux-x64' }), ctx);
  assert.equal(linuxRes.status, 200);
  const linuxBody = await linuxRes.json() as { files: { path: string }[] };
  assert.deepEqual(linuxBody.files.map((f) => f.path), ['server/common.dll']);
});
