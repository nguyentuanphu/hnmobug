import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, createSign, generateKeyPairSync, sign as edSign, verify } from 'node:crypto';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { clearGithubJwksCacheForTests, GITHUB_OIDC_JWKS_URL, GITHUB_OIDC_TARGETS, useGithubJwksFetcherForTests } from '../netlify/lib/github-oidc.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { HVR_ASSETS, HVR_SIGN_DOMAIN, readHvrLatest, verifyHvrRelease } from '../netlify/lib/hvr-latest.mts';
import { keyIdOf, makeLicenceKey } from '../netlify/lib/keys.mts';
import { updateLatest } from '../netlify/lib/latest-state.mts';
import { buildKey } from '../netlify/lib/license.mts';
import { makeReleaseKey } from '../netlify/lib/release-sign.mts';
import consoleFn from '../netlify/functions/console.mts';
import hvrLatestFn from '../netlify/functions/hvr-latest.mts';
import hvrPublishFn from '../netlify/functions/hvr-publish.mts';
import hvrReleaseKeyFn from '../netlify/functions/hvr-release-key.mts';
import hvrReleaseSignFn from '../netlify/functions/hvr-release-sign.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const NOW = 1_800_000_000;
const CTX = { ip: '203.0.113.7' };
const HVR_HMAC_KEY = 'test-only-hvr-publish-key-0123456789abcdef0123456789';
const HNMO_HMAC_KEY = 'test-only-hnmo-release-key-fedcba9876543210fedcba98';
const HVR_BASE = 'https://cdn.example/hnmo-hvr';
const HNMO_BASE = 'https://cdn.example/hnmo';
const LOCKFILE_SHA = 'd'.repeat(64);

const sha256Hex = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');

const oidcRsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const oidcJwk = {
  ...(oidcRsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
  kid: 'dktx-jwks-1',
  alg: 'RS256',
  use: 'sig',
};
let oidcSeq = 0;

function makeDktxOidcJwt(overrides: Record<string, unknown> = {}, nowSec = NOW): string {
  const tagRef = typeof overrides.ref === 'string' ? overrides.ref : 'refs/tags/v0.2.0';
  const spec = GITHUB_OIDC_TARGETS.dktx;
  const payload = {
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'https://hnmo.au',
    repository: spec.repository,
    repository_id: spec.repositoryId,
    repository_owner: spec.repositoryOwner,
    repository_owner_id: spec.repositoryOwnerId,
    environment: spec.environment,
    event_name: 'push',
    ref: tagRef,
    workflow_ref: `${spec.repository}/${spec.workflowFile}@${tagRef}`,
    job_workflow_ref: `${spec.repository}/${spec.workflowFile}@${tagRef}`,
    iat: nowSec - 10,
    exp: nowSec + 120,
    jti: `dktx-jti-${++oidcSeq}-${nowSec}`,
    ...overrides,
  };
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'dktx-jwks-1' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const s = createSign('RSA-SHA256').update(`${h}.${p}`, 'utf8').sign(oidcRsa.privateKey).toString('base64url');
  return `${h}.${p}.${s}`;
}

function makeHnmoOidcJwt(nowSec = NOW): string {
  const spec = GITHUB_OIDC_TARGETS.hnmo;
  const payload = {
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'https://hnmo.au',
    repository: spec.repository,
    repository_id: spec.repositoryId,
    repository_owner: spec.repositoryOwner,
    repository_owner_id: spec.repositoryOwnerId,
    environment: spec.environment,
    event_name: 'push',
    ref: 'refs/heads/main',
    workflow_ref: `${spec.repository}/${spec.workflowFile}@refs/heads/main`,
    iat: nowSec - 10,
    exp: nowSec + 120,
    jti: `hnmo-jti-${++oidcSeq}-${nowSec}`,
  };
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'dktx-jwks-1' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const s = createSign('RSA-SHA256').update(`${h}.${p}`, 'utf8').sign(oidcRsa.privateKey).toString('base64url');
  return `${h}.${p}.${s}`;
}

const dktxAuthHeaders = (token = makeDktxOidcJwt()) => ({
  'Content-Type': 'application/json',
  'Authorization': `Bearer ${token}`,
});

const makeEdPemPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    keyId: keyIdOf(publicKey.export({ type: 'spki', format: 'pem' }).toString()),
  };
};

interface MockObject {
  status?: number;
  length?: number;
  body?: string;
  throws?: boolean;
}

function setupHvr(
  t: { after: (fn: () => void) => void },
  opts: {
    hvrHmacKey?: string;
    hnmoHmacKey?: string;
    hvrUpdatesUrl?: string;
    hnmoUpdatesUrl?: string;
    hvrPrivPem?: string;
    hvrPubPem?: string;
    adminAuthPrivPem?: string;
    packagePrivPem?: string;
  } = {},
) {
  const store = memoryStore();
  const purged: string[][] = [];
  const objects = new Map<string, MockObject>();
  const calls: { method: string; url: string }[] = [];
  const hvrPair = makeEdPemPair();
  const adminPair = makeEdPemPair();
  const pkgPair = makeEdPemPair();

  useStoreForTests(store);
  usePurgerForTests(async (tags) => { purged.push(tags); });
  useGithubJwksFetcherForTests(async (url) => {
    if (String(url) === GITHUB_OIDC_JWKS_URL) {
      return new Response(JSON.stringify({ keys: [oidcJwk] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(null, { status: 404 });
  });
  clearGithubJwksCacheForTests();

  const savedEnv = { ...process.env };
  const savedFetch = globalThis.fetch;
  const savedNow = Date.now;

  const setOrDel = (name: string, val: string | undefined) => {
    if (val === undefined) delete process.env[name];
    else process.env[name] = val;
  };

  setOrDel('HVR_PUBLISH_KEY', 'hvrHmacKey' in opts ? opts.hvrHmacKey : undefined);
  setOrDel('RELEASE_PUBLISH_KEY', 'hnmoHmacKey' in opts ? opts.hnmoHmacKey : HNMO_HMAC_KEY);
  setOrDel('LICENCE_KEY_SECRET', 'k'.repeat(40));
  setOrDel('HVR_UPDATES_URL', 'hvrUpdatesUrl' in opts ? opts.hvrUpdatesUrl : `${HVR_BASE}/`);
  setOrDel('UPDATES_URL', 'hnmoUpdatesUrl' in opts ? opts.hnmoUpdatesUrl : `${HNMO_BASE}/`);
  setOrDel('HUB_HVR_SIGNING_PRIVATE_KEY_PEM', 'hvrPrivPem' in opts ? opts.hvrPrivPem : hvrPair.privatePem);
  setOrDel('HUB_HVR_SIGNING_PUBLIC_KEY_PEM', 'hvrPubPem' in opts ? opts.hvrPubPem : undefined);
  setOrDel('HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM', 'adminAuthPrivPem' in opts ? opts.adminAuthPrivPem : adminPair.privatePem);
  setOrDel('HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM', 'packagePrivPem' in opts ? opts.packagePrivPem : pkgPair.privatePem);

  Date.now = () => NOW * 1000;
  globalThis.fetch = (async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url });
    const obj = objects.get(url);
    if (obj?.throws) throw new Error('down');
    if (!obj) return new Response(null, { status: 404 });
    const headers: Record<string, string> = obj.length === undefined ? {} : { 'content-length': String(obj.length) };
    if (obj.status && obj.status !== 200) return new Response(null, { status: obj.status, headers });
    return method === 'HEAD' ? new Response(null, { status: 200, headers }) : new Response(obj.body ?? '', { status: 200, headers });
  }) as typeof fetch;

  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    useGithubJwksFetcherForTests(null);
    clearGithubJwksCacheForTests();
    globalThis.fetch = savedFetch;
    Date.now = savedNow;
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
    Object.assign(process.env, savedEnv);
  });

  return { store, purged, objects, calls, hvrPair, adminPair, pkgPair };
}

function buildHvrManifestDoc(tag: string, keyId: string, exeBytes: Buffer, zipBytes: Buffer, tarBytes: Buffer) {
  return {
    schemaVersion: 1 as const,
    artifactType: 'hnmo-vps-remote' as const,
    channel: 'official' as const,
    version: tag,
    releaseDate: '2026-12-17',
    commit: '07ef5fb9af13',
    keyId,
    lockfileSha256: LOCKFILE_SHA,
    notes: { en: `HVR ${tag} release`, vi: `Phiên bản HVR ${tag}` },
    assets: {
      windowsExe: { file: HVR_ASSETS.windowsExe, sha256: sha256Hex(exeBytes), size: exeBytes.length },
      windowsZip: { file: HVR_ASSETS.windowsZip, sha256: sha256Hex(zipBytes), size: zipBytes.length },
      linuxTar: { file: HVR_ASSETS.linuxTar, sha256: sha256Hex(tarBytes), size: tarBytes.length },
    },
  };
}

async function seedSignedHvrRelease(
  s: ReturnType<typeof setupHvr>,
  tag: string,
  opts: { omit?: string[]; corruptSig?: boolean; stamp?: number; baseUrl?: string } = {},
) {
  const keyRes = await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'));
  assert.equal(keyRes.status, 200);
  const key = (await keyRes.json()) as { keyId: string; publicPem: string };

  const exeBytes = Buffer.from(`exe-binary-${tag}`);
  const zipBytes = Buffer.from(`zip-bundle-${tag}`);
  const tarBytes = Buffer.from(`linux-bundle-${tag}`);
  const manifestDoc = buildHvrManifestDoc(tag, key.keyId, exeBytes, zipBytes, tarBytes);
  const manBytes = Buffer.from(JSON.stringify(manifestDoc, null, 2), 'utf8');
  const signInput = Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), manBytes]);
  const stamp = opts.stamp ?? NOW;

  const signRes = await hvrReleaseSignFn(
    new Request('https://hub.example/api/hvr/release-sign', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: `refs/tags/v${tag}` }, stamp)),
      body: JSON.stringify({
        tag,
        kind: 'hvr-manifest',
        payload: signInput.toString('base64'),
      }),
    }),
    CTX,
  );
  assert.equal(signRes.status, 200);
  const signed = (await signRes.json()) as { signature: string; keyId: string };
  assert.equal(signed.keyId, key.keyId);
  assert.ok(verify(null, signInput, key.publicPem, Buffer.from(signed.signature, 'base64')));

  const omit = new Set(opts.omit ?? []);
  const dir = `${opts.baseUrl ?? HVR_BASE}/hvr/releases/${tag}`;
  if (!omit.has(HVR_ASSETS.windowsExe)) s.objects.set(`${dir}/${HVR_ASSETS.windowsExe}`, { length: exeBytes.length, body: exeBytes.toString() });
  if (!omit.has(HVR_ASSETS.windowsZip)) s.objects.set(`${dir}/${HVR_ASSETS.windowsZip}`, { length: zipBytes.length, body: zipBytes.toString() });
  if (!omit.has(HVR_ASSETS.linuxTar)) s.objects.set(`${dir}/${HVR_ASSETS.linuxTar}`, { length: tarBytes.length, body: tarBytes.toString() });
  if (!omit.has('hvr-manifest.json')) s.objects.set(`${dir}/hvr-manifest.json`, { length: manBytes.length, body: manBytes.toString('utf8') });
  if (!omit.has('hvr-manifest.json.sig')) {
    const sigDoc = JSON.stringify({
      schemaVersion: 1,
      algorithm: 'ed25519',
      keyId: key.keyId,
      signature: opts.corruptSig ? Buffer.alloc(64, 7).toString('base64') : signed.signature,
    });
    s.objects.set(`${dir}/hvr-manifest.json.sig`, { length: sigDoc.length, body: sigDoc });
  }
  return { key, manifestDoc, manBytes };
}

test('GET /api/hvr/release-key auto-creates with LICENCE_KEY_SECRET and fails closed on missing/invalid/reused keys', async (t) => {
  const s = setupHvr(t, { hvrPrivPem: undefined });
  // Without env PEM AND without LICENCE_KEY_SECRET -> fails closed 404 (cannot auto-create).
  delete process.env.LICENCE_KEY_SECRET;
  assert.equal((await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'))).status, 404);
  assert.equal((await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key', { method: 'POST' }))).status, 405);

  // With valid LICENCE_KEY_SECRET and no env PEM -> auto-creates HVR key on first use cleanly (200).
  process.env.LICENCE_KEY_SECRET = 'k'.repeat(40);
  const autoRes = await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'));
  assert.equal(autoRes.status, 200);
  const autoBody = (await autoRes.json()) as { keyId: string; publicPem: string };
  assert.equal(autoBody.keyId, keyIdOf(autoBody.publicPem));
  assert.notEqual(await s.store.get('keys/hvr'), null);

  // Refuse reuse of HNMO releaseKey, licenceKey, admin-auth key, package key, buildKey, RSA key, public PEM, or mismatched public PEM.
  const { key: hnmoRel } = await makeReleaseKey(s.store, false);
  const reusedRel = makeEdPemPair();
  await s.store.setJSON('keys/release', { publicPem: reusedRel.publicPem, iv: 'aQ==', tag: 'dA==', data: 'ZA==', made: new Date().toISOString() });
  const reusedLic = makeLicenceKey();
  await s.store.setJSON('keys/licence', reusedLic);
  const rsaPriv = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  for (const badKey of [
    'not-a-pem',
    rsaPriv,
    s.hvrPair.publicPem,
    s.adminPair.privatePem,
    s.pkgPair.privatePem,
    reusedRel.privatePem,
  ]) {
    process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM = badKey;
    const r = await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'));
    assert.equal(r.status, 404);
  }
  assert.notEqual(hnmoRel.keyId, s.hvrPair.keyId);

  // Mismatched optional HUB_HVR_SIGNING_PUBLIC_KEY_PEM fails closed.
  process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM = s.hvrPair.privatePem;
  process.env.HUB_HVR_SIGNING_PUBLIC_KEY_PEM = s.adminPair.publicPem;
  assert.equal((await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'))).status, 404);

  // Escaped newlines work when dedicated key is valid and isolated.
  delete process.env.HUB_HVR_SIGNING_PUBLIC_KEY_PEM;
  process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM = s.hvrPair.privatePem.replace(/\n/g, '\\n');
  const okRes = await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'));
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('cache-control'), 'no-store');
  const bodyText = await okRes.text();
  assert.doesNotMatch(bodyText, /PRIVATE/);
  const body = JSON.parse(bodyText) as { keyId: string; publicPem: string; purpose: string; algorithm: string };
  assert.equal(body.keyId, s.hvrPair.keyId);
  assert.equal(body.publicPem, s.hvrPair.publicPem);
  assert.equal(body.algorithm, 'Ed25519');
  assert.equal(body.purpose, 'hnmo-hvr-release');
});

test('HVR OIDC auth rejects legacy HVR_PUBLISH_KEY HMAC & HNMO OIDC tokens, isolates keys from HNMO, and reads solely from HVR bucket hnmo-hvr', async (t) => {
  const s = setupHvr(t, { hvrHmacKey: HVR_HMAC_KEY });
  const { key: hnmoRelKey } = await makeReleaseKey(s.store, false);

  // Even when HNMO game releases are frozen/held, HVR signing and publishing continue independently.
  await updateLatest(s.store, () => ({
    next: { tag: '1.0.7', url: '', notes: 'held', published: '2026-12-17T00:00:00Z', frozen: true },
    result: true,
  }));

  const beforeLatest = await hvrLatestFn(new Request('https://hub.example/api/hvr/latest'));
  assert.equal(beforeLatest.status, 404);
  assert.equal(beforeLatest.headers.get('Netlify-Cache-Tag'), 'hvr-latest');

  // Verify /api/hvr/release-sign rejects legacy HVR_PUBLISH_KEY HMAC requests (even with HVR_PUBLISH_KEY set in env) AND rejects HNMO OIDC tokens!
  const exeBytes = Buffer.from('exe-0.2.0');
  const zipBytes = Buffer.from('zip-0.2.0');
  const tarBytes = Buffer.from('tar-0.2.0');
  const manBytes = Buffer.from(JSON.stringify(buildHvrManifestDoc('0.2.0', s.hvrPair.keyId, exeBytes, zipBytes, tarBytes)));
  const signInput = Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), manBytes]);
  const legacyHmacSig = createHmac('sha256', HVR_HMAC_KEY)
    .update(`hvr-sign\n0.2.0\nhvr-manifest\n${sha256Hex(signInput)}\n${NOW}`)
    .digest('hex');
  const legacySignRes = await hvrReleaseSignFn(
    new Request('https://hub.example/api/hvr/release-sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag: '0.2.0',
        kind: 'hvr-manifest',
        payload: signInput.toString('base64'),
        timestamp: NOW,
        signature: legacyHmacSig,
      }),
    }),
    CTX,
  );
  assert.equal(legacySignRes.status, 403);
  assert.deepEqual(await legacySignRes.json(), { error: 'refused' });

  const hnmoTokenSignRes = await hvrReleaseSignFn(
    new Request('https://hub.example/api/hvr/release-sign', {
      method: 'POST',
      headers: dktxAuthHeaders(makeHnmoOidcJwt()),
      body: JSON.stringify({ tag: '0.2.0', kind: 'hvr-manifest', payload: signInput.toString('base64') }),
    }),
    CTX,
  );
  assert.equal(hnmoTokenSignRes.status, 403);

  // Non-hvr-manifest kinds on /api/hvr/release-sign are refused 400.
  const wrongKindRes = await hvrReleaseSignFn(
    new Request('https://hub.example/api/hvr/release-sign', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: 'refs/tags/v0.2.0' })),
      body: JSON.stringify({
        tag: '0.2.0',
        kind: 'manifest',
        payload: signInput.toString('base64'),
      }),
    }),
    CTX,
  );
  assert.equal(wrongKindRes.status, 400);

  await seedSignedHvrRelease(s, '0.2.0');

  // /api/hvr/publish rejects HNMO OIDC tokens and legacy HMAC requests.
  const badPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(makeHnmoOidcJwt()),
      body: JSON.stringify({ tag: '0.2.0' }),
    }),
    CTX,
  );
  assert.equal(badPub.status, 403);

  const pubToken = makeDktxOidcJwt({ ref: 'refs/tags/v0.2.0' }, NOW);
  const okPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(pubToken),
      body: JSON.stringify({ tag: '0.2.0' }),
    }),
    CTX,
  );
  assert.equal(okPub.status, 200);
  const pubData = (await okPub.json()) as { ok: boolean; tag: string; changed: boolean };
  assert.deepEqual({ ok: pubData.ok, tag: pubData.tag, changed: pubData.changed }, { ok: true, tag: '0.2.0', changed: true });
  assert.deepEqual(s.purged, [['hvr-latest']]);

  // Verify zero fetches touched HNMO's bucket (ignoring JWKS fetch); all R2 fetches read from HVR_BASE (hnmo-hvr).
  const r2Calls = s.calls.filter((c) => !c.url.startsWith('https://token.actions.githubusercontent.com/'));
  assert.ok(r2Calls.length > 0);
  assert.ok(r2Calls.every((c) => c.url.startsWith(`${HVR_BASE}/hvr/releases/`)));
  assert.ok(!r2Calls.some((c) => c.url.startsWith(`${HNMO_BASE}/`)));

  // Single-use `jti` replay protection refuses the reused OIDC JWT.
  const replayPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(pubToken),
      body: JSON.stringify({ tag: '0.2.0' }),
    }),
    CTX,
  );
  assert.equal(replayPub.status, 403);

  // Public feed & redirect endpoints expose dedicated HVR public key (NOT HNMO release key) and hnmo-hvr URLs.
  const latestRes = await hvrLatestFn(new Request('https://hub.example/api/hvr/latest'));
  assert.equal(latestRes.status, 200);
  const latestJson = (await latestRes.json()) as {
    tag_name: string;
    key_id: string;
    public_pem: string;
    manifest_url: string;
    signature_url: string;
    downloads: { windows_exe: string; windows_zip: string; linux_tar: string };
  };
  assert.equal(latestJson.tag_name, '0.2.0');
  assert.equal(latestJson.key_id, s.hvrPair.keyId);
  assert.equal(latestJson.public_pem, s.hvrPair.publicPem);
  assert.notEqual(latestJson.public_pem, hnmoRelKey.publicPem);
  assert.equal(latestJson.manifest_url, `${HVR_BASE}/hvr/releases/0.2.0/hvr-manifest.json`);
  assert.equal(latestJson.signature_url, `${HVR_BASE}/hvr/releases/0.2.0/hvr-manifest.json.sig`);
  assert.equal(latestJson.downloads.windows_exe, `${HVR_BASE}/hvr/releases/0.2.0/HVR.exe`);

  for (const [asset, expectedFile] of [
    ['exe', HVR_ASSETS.windowsExe],
    ['zip', HVR_ASSETS.windowsZip],
    ['linux', HVR_ASSETS.linuxTar],
  ]) {
    const dlRes = await hvrLatestFn(new Request(`https://hub.example/download/hvr?asset=${asset}`));
    assert.equal(dlRes.status, 302);
    assert.equal(dlRes.headers.get('location'), `${HVR_BASE}/hvr/releases/0.2.0/${expectedFile}`);
    assert.equal(dlRes.headers.get('cache-control'), 'no-store');
  }
});

test('HVR refuses legacy HMAC secrets even when matching HNMO, refuses HNMO release-key signatures, and refuses HNMO updates bucket fallback', async (t) => {
  // 1. Refuse legacy HMAC-only requests even when HVR_PUBLISH_KEY === RELEASE_PUBLISH_KEY.
  const sameSecret = setupHvr(t, { hvrHmacKey: HNMO_HMAC_KEY, hnmoHmacKey: HNMO_HMAC_KEY });
  const exe = Buffer.from('exe');
  const zip = Buffer.from('zip');
  const tar = Buffer.from('tar');
  const doc = buildHvrManifestDoc('0.2.1', sameSecret.hvrPair.keyId, exe, zip, tar);
  const input = Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), Buffer.from(JSON.stringify(doc))]);
  const signRes = await hvrReleaseSignFn(
    new Request('https://hub.example/api/hvr/release-sign', {
      method: 'POST',
      body: JSON.stringify({
        tag: '0.2.1',
        kind: 'hvr-manifest',
        payload: input.toString('base64'),
        timestamp: NOW,
        signature: createHmac('sha256', HNMO_HMAC_KEY).update(`hvr-sign\n0.2.1\nhvr-manifest\n${sha256Hex(input)}\n${NOW}`).digest('hex'),
      }),
    }),
    CTX,
  );
  assert.equal(signRes.status, 403);
  const pubSameRes = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      body: JSON.stringify({
        tag: '0.2.1',
        timestamp: NOW,
        signature: createHmac('sha256', HNMO_HMAC_KEY).update(`publish-hvr\n0.2.1\n${NOW}`).digest('hex'),
      }),
    }),
    CTX,
  );
  assert.equal(pubSameRes.status, 403);

  // 2. Manifest signed with HNMO's keys/release Ed25519 key (instead of HVR key) is rejected on /api/hvr/publish.
  const s = setupHvr(t);
  await makeReleaseKey(s.store, false);
  const hnmoRawKey = (await s.store.get('keys/release', { type: 'json' })) as { publicPem: string };
  const { privatePem: hnmoPrivPem } = await import('../netlify/lib/keys.mts');
  const hnmoKeyId = keyIdOf(hnmoRawKey.publicPem);
  const rogueDoc = buildHvrManifestDoc('0.2.5', hnmoKeyId, exe, zip, tar);
  const rogueManBytes = Buffer.from(JSON.stringify(rogueDoc), 'utf8');
  const roguePayload = Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), rogueManBytes]);
  const rogueSig = edSign(null, roguePayload, hnmoPrivPem(hnmoRawKey as Parameters<typeof hnmoPrivPem>[0])).toString('base64');
  const dir = `${HVR_BASE}/hvr/releases/0.2.5`;
  s.objects.set(`${dir}/${HVR_ASSETS.windowsExe}`, { length: exe.length, body: exe.toString() });
  s.objects.set(`${dir}/${HVR_ASSETS.windowsZip}`, { length: zip.length, body: zip.toString() });
  s.objects.set(`${dir}/${HVR_ASSETS.linuxTar}`, { length: tar.length, body: tar.toString() });
  s.objects.set(`${dir}/hvr-manifest.json`, { length: rogueManBytes.length, body: rogueManBytes.toString('utf8') });
  s.objects.set(`${dir}/hvr-manifest.json.sig`, {
    length: 128,
    body: JSON.stringify({ schemaVersion: 1, algorithm: 'ed25519', keyId: hnmoKeyId, signature: rogueSig }),
  });

  const roguePub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: 'refs/tags/v0.2.5' })),
      body: JSON.stringify({ tag: '0.2.5' }),
    }),
    CTX,
  );
  assert.equal(roguePub.status, 409);
  assert.equal(((await roguePub.json()) as { reason: string }).reason, 'key-mismatch');

  // 3. When HVR_UPDATES_URL is missing or equals UPDATES_URL, never fall back to HNMO updates bucket!
  const noHvrBucket = setupHvr(t, { hvrUpdatesUrl: undefined, hnmoUpdatesUrl: `${HNMO_BASE}/` });
  await seedSignedHvrRelease(noHvrBucket, '0.2.6', { baseUrl: HNMO_BASE });
  const noBucketPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: 'refs/tags/v0.2.6' })),
      body: JSON.stringify({ tag: '0.2.6' }),
    }),
    CTX,
  );
  assert.equal(noBucketPub.status, 502);
  assert.equal(noHvrBucket.calls.length, 0);

  // Also /download/hvr refuses 503 instead of redirecting to UPDATES_URL when HVR_UPDATES_URL is unset or equal to UPDATES_URL.
  await noHvrBucket.store.setJSON('config/hvr-latest', { tag: '0.2.6', notes: 'x', published: '2026-12-17T00:00:00Z' });
  assert.equal((await hvrLatestFn(new Request('https://hub.example/download/hvr?asset=exe'))).status, 503);

  await seedSignedHvrRelease(noHvrBucket, '0.2.7', { baseUrl: HNMO_BASE, stamp: NOW + 2 });
  process.env.HVR_UPDATES_URL = `${HNMO_BASE}/`;
  const sameBucketPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: 'refs/tags/v0.2.7' })),
      body: JSON.stringify({ tag: '0.2.7' }),
    }),
    CTX,
  );
  assert.equal(sameBucketPub.status, 502);
  assert.equal((await hvrLatestFn(new Request('https://hub.example/download/hvr?asset=exe'))).status, 503);
});

test('HVR publish rejects tampered Ed25519 signature or missing assets, and console hvr-latest holds/resumes cleanly', async (t) => {
  const s = setupHvr(t);
  await s.store.setJSON('devices/fixture', { id: 'fixture' });
  const cookie = 'hnmo_session=' + signSession({ d: 'fixture', exp: Date.now() + 60_000 }) + '; hnmo_device=' + signSession({ d: 'fixture', exp: Date.now() + 60_000 });

  await seedSignedHvrRelease(s, '0.2.0', { corruptSig: true });
  const badSigPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: 'refs/tags/v0.2.0' })),
      body: JSON.stringify({ tag: '0.2.0' }),
    }),
    CTX,
  );
  assert.equal(badSigPub.status, 409);
  assert.equal(((await badSigPub.json()) as { reason: string }).reason, 'invalid-signature');

  await seedSignedHvrRelease(s, '0.3.0', { omit: [HVR_ASSETS.linuxTar], stamp: NOW + 10 });
  const consolePost = (body: unknown) =>
    consoleFn(
      new Request(`https://hub.example/c/${process.env.CONSOLE_SLUG}/api/${(body as { action: string }).action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Console': '1' },
        body: JSON.stringify(body),
      }),
      CTX,
    );

  const missingAssetRes = await consolePost({ action: 'hvr-latest', tag: '0.3.0', notes: 'n/a' });
  assert.equal(missingAssetRes.status, 409);
  assert.equal(((await missingAssetRes.json()) as { reason: string }).reason, 'archive-missing');

  await seedSignedHvrRelease(s, '0.3.0', { stamp: NOW + 11 });
  const okConsoleRes = await consolePost({ action: 'hvr-latest', tag: '0.3.0', notes: 'Shipped auto-update' });
  assert.equal(okConsoleRes.status, 200);
  assert.equal((await readHvrLatest(s.store))?.tag, '0.3.0');

  // Pre-sign 0.4.0 before owner pauses HVR auto-publish; after hold, neither signing nor publish moves forward.
  await seedSignedHvrRelease(s, '0.4.0', { stamp: NOW + 12 });

  const holdRes = await consolePost({ action: 'hvr-latest', tag: '' });
  assert.equal(holdRes.status, 200);
  assert.equal((await readHvrLatest(s.store))?.frozen, true);

  const heldSignInput = Buffer.concat([
    Buffer.from(HVR_SIGN_DOMAIN, 'utf8'),
    Buffer.from(JSON.stringify(buildHvrManifestDoc('0.4.1', s.hvrPair.keyId, Buffer.from('e'), Buffer.from('z'), Buffer.from('t')))),
  ]);
  const heldSignRes = await hvrReleaseSignFn(
    new Request('https://hub.example/api/hvr/release-sign', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: 'refs/tags/v0.4.1' })),
      body: JSON.stringify({
        tag: '0.4.1',
        kind: 'hvr-manifest',
        payload: heldSignInput.toString('base64'),
      }),
    }),
    CTX,
  );
  assert.equal(heldSignRes.status, 409);
  assert.deepEqual(await heldSignRes.json(), { error: 'held' });

  const heldPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: 'refs/tags/v0.4.0' })),
      body: JSON.stringify({ tag: '0.4.0' }),
    }),
    CTX,
  );
  assert.equal(heldPub.status, 409);
  assert.equal(((await heldPub.json()) as { error: string }).error, 'held');

  const resumeRes = await consolePost({ action: 'hvr-latest-resume' });
  assert.equal(resumeRes.status, 200);
  assert.equal((await readHvrLatest(s.store))?.frozen, undefined);

  // Console state exposes dedicated hvrReleaseKey & hvrStorageUrl (from HVR_UPDATES_URL).
  const stateRes = await consoleFn(
    new Request(`https://hub.example/c/${process.env.CONSOLE_SLUG}/api/state`, { headers: { Cookie: cookie, 'X-Console': '1' } }),
    CTX,
  );
  assert.equal(stateRes.status, 200);
  const stateJson = (await stateRes.json()) as {
    hvrReleaseKey: { keyId: string; publicPem: string } | null;
    hvrStorageUrl: string | null;
  };
  assert.equal(stateJson.hvrReleaseKey?.keyId, s.hvrPair.keyId);
  assert.equal(stateJson.hvrStorageUrl, HVR_BASE);
  assert.equal(buildKey().includes('BEGIN PUBLIC KEY'), true);
});

test('POST /api/hvr/release-sign enforces jti replay protection, lockout (429), 503 missing key, and strict manifest validation', async (t) => {
  const s = setupHvr(t);
  const exe = Buffer.from('exe');
  const zip = Buffer.from('zip');
  const tar = Buffer.from('tar');
  const goodDoc = buildHvrManifestDoc('0.2.8', s.hvrPair.keyId, exe, zip, tar);
  const goodInput = Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), Buffer.from(JSON.stringify(goodDoc))]);

  const postSign = (body: unknown, token?: string, ip = CTX.ip) =>
    hvrReleaseSignFn(
      new Request('https://hub.example/api/hvr/release-sign', {
        method: 'POST',
        headers: token ? { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` } : { 'Content-Type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
      { ip },
    );

  // GET -> 405
  assert.equal((await hvrReleaseSignFn(new Request('https://hub.example/api/hvr/release-sign'), CTX)).status, 405);

  // Valid request signs and logs under hvr-release-sign-log/, then replaying the same JWT jti is refused 403.
  const validBody = {
    tag: '0.2.8',
    kind: 'hvr-manifest',
    payload: goodInput.toString('base64'),
  };
  const firstJwt = makeDktxOidcJwt({ ref: 'refs/tags/v0.2.8' });
  assert.equal((await postSign(validBody, firstJwt)).status, 200);
  assert.equal((await postSign(validBody, firstJwt)).status, 403);

  // Missing HVR key AND missing LICENCE_KEY_SECRET -> 503 no_hvr_release_key.
  delete process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.LICENCE_KEY_SECRET;
  const noKeyRes = await postSign(validBody, makeDktxOidcJwt({ ref: 'refs/tags/v0.2.8' }));
  assert.equal(noKeyRes.status, 503);
  assert.deepEqual(await noKeyRes.json(), { error: 'no_hvr_release_key' });
  process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM = s.hvrPair.privatePem;
  process.env.LICENCE_KEY_SECRET = 'k'.repeat(40);

  // Payload validation errors -> 400 invalid-payload.
  const badPayloads: [Buffer, string][] = [
    [Buffer.from(JSON.stringify(goodDoc)), 'no-hvr-domain'],
    [Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN), Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(goodDoc))]), 'bom'],
    [Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN), Buffer.from('not-json')]), 'not-json'],
    [Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN), Buffer.from(JSON.stringify({ ...goodDoc, version: '0.2.9' }))]), 'version-mismatch'],
    [Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN), Buffer.from(JSON.stringify({ ...goodDoc, lockfileSha256: 'bad' }))]), 'bad-lockfile-sha256'],
    [Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN), Buffer.from(JSON.stringify({ ...goodDoc, extra: 1 }))]), 'unexpected-field'],
    [Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN), Buffer.from(JSON.stringify({ ...goodDoc, keyId: '0123456789abcdef' }))]), 'key-mismatch'],
  ];
  for (const [bytes, reason] of badPayloads) {
    const res = await postSign({
      tag: '0.2.8',
      kind: 'hvr-manifest',
      payload: bytes.toString('base64'),
    }, makeDktxOidcJwt({ ref: 'refs/tags/v0.2.8' }));
    assert.equal(res.status, 400, reason);
    assert.deepEqual(await res.json(), { error: 'invalid-payload', reason }, reason);
  }

  // Repeated bad auth requests trigger IP lockout (429).
  const spamIp = '198.51.100.44';
  for (let i = 0; i < 5; i++) {
    assert.equal((await postSign(validBody, 'bad.jwt.token', spamIp)).status, 403);
  }
  const locked = await postSign(validBody, makeDktxOidcJwt({ ref: 'refs/tags/v0.2.8' }), spamIp);
  assert.equal(locked.status, 429);
});

test('HVR key rotation: stored release key_id always matches public_pem via HUB_HVR_SIGNING_KEY_MAP or fails cleanly 503', async (t) => {
  const s = setupHvr(t);
  const key1 = s.hvrPair;
  const key2 = makeEdPemPair();

  // Sign and publish 0.2.0 under key1.
  await seedSignedHvrRelease(s, '0.2.0');
  const pubRes = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: 'refs/tags/v0.2.0' })),
      body: JSON.stringify({ tag: '0.2.0' }),
    }),
    CTX,
  );
  assert.equal(pubRes.status, 200);

  // Rotate active HUB_HVR_SIGNING_PRIVATE_KEY_PEM from key1 -> key2 WITHOUT adding key1 to HUB_HVR_SIGNING_KEY_MAP.
  process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM = key2.privatePem;
  delete process.env.HUB_HVR_SIGNING_KEY_MAP;

  // Old stored release 0.2.0 MUST fail cleanly (503) when key1 is missing from HUB_HVR_SIGNING_KEY_MAP;
  // and a new release signed with old key1 MUST be rejected by verifyHvrRelease & POST /api/hvr/publish even if mapped!
  const mismatchFeed = await hvrLatestFn(new Request('https://hub.example/api/hvr/latest'));
  assert.equal(mismatchFeed.status, 503);
  assert.equal(mismatchFeed.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await mismatchFeed.json(), { error: 'key-mismatch' });

  const verifyMissing = await verifyHvrRelease('0.2.0', s.store);
  assert.deepEqual(verifyMissing, { ok: false, kind: 'missing', reason: 'key-mismatch' });

  // Map with wrong keyId label or reused admin key MUST be ignored (isolation + keyId match check).
  process.env.HUB_HVR_SIGNING_KEY_MAP = JSON.stringify({
    [key1.keyId]: s.adminPair.publicPem,
    [key2.keyId]: key1.publicPem,
  });
  assert.equal((await hvrLatestFn(new Request('https://hub.example/api/hvr/latest'))).status, 503);

  // Configure HUB_HVR_SIGNING_KEY_MAP with key1's public key -> feed & stored verification both match key1!
  for (const mapVal of [
    JSON.stringify({ [key1.keyId]: key1.publicPem }),
    JSON.stringify([key1.publicPem]),
    key1.publicPem,
  ]) {
    process.env.HUB_HVR_SIGNING_KEY_MAP = mapVal;
    const feedRes = await hvrLatestFn(new Request('https://hub.example/api/hvr/latest'));
    assert.equal(feedRes.status, 200);
    const feed = (await feedRes.json()) as {
      key_id: string;
      public_pem: string;
      manifest_url: string;
      signature_url: string;
    };
    assert.equal(feed.key_id, key1.keyId);
    assert.equal(feed.public_pem, key1.publicPem);
    assert.equal(keyIdOf(feed.public_pem), feed.key_id);

    // Signature of stored manifest verifies cleanly using feed.public_pem.
    const manRes = await fetch(feed.manifest_url);
    const sigRes = await fetch(feed.signature_url);
    const manBytes = Buffer.from(await manRes.text(), 'utf8');
    const sigJson = JSON.parse(await sigRes.text()) as { keyId: string; signature: string };
    assert.equal(sigJson.keyId, feed.key_id);
    assert.equal(
      verify(null, Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), manBytes]), feed.public_pem, Buffer.from(sigJson.signature, 'base64')),
      true,
    );

    // Already-stored release 0.2.0 stays readable on /api/hvr/latest & verifies with feed.public_pem via HUB_HVR_SIGNING_KEY_MAP,
    // while any NEW upload/publish signed by retired key1 is REJECTED (verifyHvrRelease accepts active key2 ONLY!).
    const verifyRetiredPublish = await verifyHvrRelease('0.2.0', s.store);
    assert.deepEqual(verifyRetiredPublish, { ok: false, kind: 'missing', reason: 'key-mismatch' });
  }

  // Attempting to publish a NEW tag (0.4.0) signed with retired key1 while key1 is in HUB_HVR_SIGNING_KEY_MAP is rejected 409!
  process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM = key1.privatePem;
  await seedSignedHvrRelease(s, '0.4.0', { stamp: NOW + 2 });
  process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM = key2.privatePem;
  process.env.HUB_HVR_SIGNING_KEY_MAP = JSON.stringify({ [key1.keyId]: key1.publicPem });

  const retiredPublishRes = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: 'refs/tags/v0.4.0' })),
      body: JSON.stringify({ tag: '0.4.0' }),
    }),
    CTX,
  );
  assert.equal(retiredPublishRes.status, 409);
  assert.equal(((await retiredPublishRes.json()) as { reason: string }).reason, 'key-mismatch');
  assert.equal((await readHvrLatest(s.store))?.tag, '0.2.0');

  // Active signing key endpoint (/api/hvr/release-key) now returns key2 for upcoming builds.
  const activeRes = await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'));
  assert.equal(((await activeRes.json()) as { keyId: string }).keyId, key2.keyId);

  // Publishing 0.3.0 signed by key2 switches feed cleanly to key2.
  await seedSignedHvrRelease(s, '0.3.0', { stamp: NOW + 5 });
  const pubNew = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      headers: dktxAuthHeaders(makeDktxOidcJwt({ ref: 'refs/tags/v0.3.0' })),
      body: JSON.stringify({ tag: '0.3.0' }),
    }),
    CTX,
  );
  assert.equal(pubNew.status, 200);
  const nextFeed = (await (await hvrLatestFn(new Request('https://hub.example/api/hvr/latest'))).json()) as {
    tag_name: string;
    key_id: string;
    public_pem: string;
  };
  assert.equal(nextFeed.tag_name, '0.3.0');
  assert.equal(nextFeed.key_id, key2.keyId);
  assert.equal(nextFeed.public_pem, key2.publicPem);
});
