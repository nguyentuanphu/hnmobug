import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, verify } from 'node:crypto';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { HVR_ASSETS, HVR_SIGN_DOMAIN, readHvrLatest } from '../netlify/lib/hvr-latest.mts';
import { hvrPublishSignature } from '../netlify/lib/hvr-publish.mts';
import { makeReleaseKey, signRequestSignature } from '../netlify/lib/release-sign.mts';
import { updateLatest } from '../netlify/lib/latest-state.mts';
import consoleFn from '../netlify/functions/console.mts';
import hvrLatestFn from '../netlify/functions/hvr-latest.mts';
import hvrPublishFn from '../netlify/functions/hvr-publish.mts';
import signFn from '../netlify/functions/release-sign.mts';
import { BASE, ctx, KEY, NOW, setup } from './release-fixtures.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const sha256Hex = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');

async function seedSignedHvrRelease(
  s: ReturnType<typeof setup>,
  tag: string,
  opts: { omit?: string[]; corruptSig?: boolean; stamp?: number } = {},
) {
  const { key } = await makeReleaseKey(s.store, false);
  const exeBytes = Buffer.from(`exe-binary-${tag}`);
  const zipBytes = Buffer.from(`zip-bundle-${tag}`);
  const tarBytes = Buffer.from(`linux-bundle-${tag}`);

  const manifestDoc = {
    schemaVersion: 1,
    artifactType: 'hnmo-vps-remote',
    channel: 'official',
    version: tag,
    releaseDate: '2026-12-17',
    commit: '07ef5fb9af13',
    keyId: key.keyId,
    notes: { en: `HVR ${tag} release`, vi: `Phiên bản HVR ${tag}` },
    assets: {
      windowsExe: { file: HVR_ASSETS.windowsExe, sha256: sha256Hex(exeBytes), size: exeBytes.length },
      windowsZip: { file: HVR_ASSETS.windowsZip, sha256: sha256Hex(zipBytes), size: zipBytes.length },
      linuxTar: { file: HVR_ASSETS.linuxTar, sha256: sha256Hex(tarBytes), size: tarBytes.length },
    },
  };
  const manBytes = Buffer.from(JSON.stringify(manifestDoc), 'utf8');
  const signInput = Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), manBytes]);
  const stamp = opts.stamp ?? NOW;
  const signReqSig = signRequestSignature(KEY, tag, 'hvr-manifest', sha256Hex(signInput), String(stamp));
  const signRes = await signFn(
    new Request('https://hub.example/api/release-sign', {
      method: 'POST',
      body: JSON.stringify({
        tag,
        kind: 'hvr-manifest',
        payload: signInput.toString('base64'),
        timestamp: stamp,
        signature: signReqSig,
      }),
    }),
    ctx,
  );
  assert.equal(signRes.status, 200);
  const signed = (await signRes.json()) as { signature: string; keyId: string };
  assert.equal(signed.keyId, key.keyId);
  assert.ok(verify(null, signInput, key.publicPem, Buffer.from(signed.signature, 'base64')));

  const omit = new Set(opts.omit ?? []);
  const dir = `${BASE}/hvr/releases/${tag}`;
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

test('HVR releases sign via hub Ed25519 key, isolate from game freezes, and publish verified packages to Cloudflare R2 feed', async (t) => {
  const s = setup(t);

  // Even when HNMO game releases are frozen/held, HVR signing and publishing continue independently.
  await updateLatest(s.store, () => ({
    next: { tag: '1.0.7', url: '', notes: 'held', published: '2026-12-17T00:00:00Z', frozen: true },
    result: true,
  }));

  const beforeLatest = await hvrLatestFn(new Request('https://hub.example/api/hvr/latest'));
  assert.equal(beforeLatest.status, 404);
  assert.equal(beforeLatest.headers.get('Netlify-Cache-Tag'), 'hvr-latest');

  await seedSignedHvrRelease(s, '0.2.0');

  // Bad HMAC or wrong domain fails 403 refused.
  const badPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      body: JSON.stringify({ tag: '0.2.0', timestamp: NOW, signature: '0'.repeat(64) }),
    }),
    ctx,
  );
  assert.equal(badPub.status, 403);

  const pubSig = hvrPublishSignature(KEY, '0.2.0', String(NOW + 1));
  const okPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      body: JSON.stringify({ tag: '0.2.0', timestamp: NOW + 1, signature: pubSig }),
    }),
    ctx,
  );
  assert.equal(okPub.status, 200);
  const pubData = (await okPub.json()) as { ok: boolean; tag: string; changed: boolean };
  assert.deepEqual({ ok: pubData.ok, tag: pubData.tag, changed: pubData.changed }, { ok: true, tag: '0.2.0', changed: true });
  assert.deepEqual(s.purged, [['hvr-latest']]);

  // Replay protection inside the 5-minute window refuses the reused signature.
  const replayPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      body: JSON.stringify({ tag: '0.2.0', timestamp: NOW + 1, signature: pubSig }),
    }),
    ctx,
  );
  assert.equal(replayPub.status, 403);

  // Public feed & redirect endpoints work for both the private HVR console tab and auto-updater clients.
  const latestRes = await hvrLatestFn(new Request('https://hub.example/api/hvr/latest'));
  assert.equal(latestRes.status, 200);
  const latestJson = (await latestRes.json()) as {
    tag_name: string;
    public_pem: string;
    manifest_url: string;
    downloads: { windows_exe: string; windows_zip: string; linux_tar: string };
  };
  assert.equal(latestJson.tag_name, '0.2.0');
  assert.match(latestJson.public_pem, /BEGIN PUBLIC KEY/);
  assert.equal(latestJson.manifest_url, `${BASE}/hvr/releases/0.2.0/hvr-manifest.json`);
  assert.equal(latestJson.downloads.windows_exe, `${BASE}/hvr/releases/0.2.0/HVR.exe`);

  for (const [asset, expectedFile] of [
    ['exe', HVR_ASSETS.windowsExe],
    ['zip', HVR_ASSETS.windowsZip],
    ['linux', HVR_ASSETS.linuxTar],
  ]) {
    const dlRes = await hvrLatestFn(new Request(`https://hub.example/download/hvr?asset=${asset}`));
    assert.equal(dlRes.status, 302);
    assert.equal(dlRes.headers.get('location'), `${BASE}/hvr/releases/0.2.0/${expectedFile}`);
    assert.equal(dlRes.headers.get('cache-control'), 'no-store');
  }
});

test('HVR publish rejects tampered Ed25519 signature or missing assets, and console hvr-latest holds/resumes cleanly', async (t) => {
  const s = setup(t);
  await s.store.setJSON('devices/fixture', { id: 'fixture' });
  const cookie = 'hnmo_session=' + signSession({ d: 'fixture', exp: Date.now() + 60_000 });

  await seedSignedHvrRelease(s, '0.2.0', { corruptSig: true });
  const badSigPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      body: JSON.stringify({
        tag: '0.2.0',
        timestamp: NOW + 2,
        signature: hvrPublishSignature(KEY, '0.2.0', String(NOW + 2)),
      }),
    }),
    ctx,
  );
  assert.equal(badSigPub.status, 409);
  assert.equal(((await badSigPub.json()) as { reason: string }).reason, 'invalid-signature');

  // Fix signature and missing archive scenario in console POST.
  await seedSignedHvrRelease(s, '0.3.0', { omit: [HVR_ASSETS.linuxTar], stamp: NOW + 10 });
  const consolePost = (body: unknown) =>
    consoleFn(
      new Request(`https://hub.example/c/${process.env.CONSOLE_SLUG}/api/${(body as { action: string }).action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Console': '1' },
        body: JSON.stringify(body),
      }),
      ctx,
    );

  const missingAssetRes = await consolePost({ action: 'hvr-latest', tag: '0.3.0', notes: 'n/a' });
  assert.equal(missingAssetRes.status, 409);
  assert.equal(((await missingAssetRes.json()) as { reason: string }).reason, 'archive-missing');

  // Restore full R2 release for 0.3.0, publish cleanly via console, unpublish to hold, then resume.
  await seedSignedHvrRelease(s, '0.3.0', { stamp: NOW + 11 });
  const okConsoleRes = await consolePost({ action: 'hvr-latest', tag: '0.3.0', notes: 'Shipped auto-update' });
  assert.equal(okConsoleRes.status, 200);
  assert.equal((await readHvrLatest(s.store))?.tag, '0.3.0');

  // Pre-sign 0.4.0 before owner pauses HVR auto-publish; after hold, neither signing nor publish moves forward.
  await seedSignedHvrRelease(s, '0.4.0', { stamp: NOW + 12 });

  const holdRes = await consolePost({ action: 'hvr-latest', tag: '' });
  assert.equal(holdRes.status, 200);
  assert.equal((await readHvrLatest(s.store))?.frozen, true);

  // Automatic CI publish is refused 409 held while paused by owner.
  const heldPub = await hvrPublishFn(
    new Request('https://hub.example/api/hvr/publish', {
      method: 'POST',
      body: JSON.stringify({
        tag: '0.4.0',
        timestamp: NOW + 3,
        signature: hvrPublishSignature(KEY, '0.4.0', String(NOW + 3)),
      }),
    }),
    ctx,
  );
  assert.equal(heldPub.status, 409);
  assert.equal(((await heldPub.json()) as { error: string }).error, 'held');

  const resumeRes = await consolePost({ action: 'hvr-latest-resume' });
  assert.equal(resumeRes.status, 200);
  assert.equal((await readHvrLatest(s.store))?.frozen, undefined);
});
