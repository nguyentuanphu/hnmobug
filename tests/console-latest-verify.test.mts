// i097 (C9): console action=latest checks that release files exist in storage before accepting a non-empty tag.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sign as signSession } from '../netlify/lib/auth.mts';
import consoleFn from '../netlify/functions/console.mts';
import { latest, setup, signManifestBytes } from './release-fixtures.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

test('i097: console rejects latest release with 409 when storage is missing archives/manifest, accepts when present', async (t) => {
  const s = setup(t);
  await s.store.setJSON('devices/fixture', { id: 'fixture' });
  const cookie = 'hnmo_session=' + signSession({ d: 'fixture', exp: Date.now() + 60_000 });
  const postLatest = (tag: string) => consoleFn(new Request(`https://hub.example/c/${process.env.CONSOLE_SLUG}/api/latest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Console': '1' },
    body: JSON.stringify({ action: 'latest', tag, url: '', notes: 'check' }),
  }), { ip: '203.0.113.9' });

  s.release('1.0.6', { omit: ['HNMO.zip'] });
  const missingRes = await postLatest('1.0.6');
  assert.equal(missingRes.status, 409);
  const missingBody = await missingRes.json() as { reason: string };
  assert.equal(missingBody.reason, 'archive-missing');
  assert.equal(await latest(s), null);

  s.release('1.0.6');
  const okRes = await postLatest('1.0.6');
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json() as { latest: { tag: string; manifestSha256: string } };
  assert.equal(okBody.latest.tag, '1.0.6');
  assert.ok(okBody.latest.manifestSha256);

  // Unpublishing (empty tag) works without checking storage.
  const unpubRes = await postLatest('');
  assert.equal(unpubRes.status, 200);
});

test('per-OS manifests in release check: accepts complete set, rejects missing target or missing per-OS file object', async (t) => {
  const s = setup(t);
  await s.store.setJSON('devices/fixture', { id: 'fixture' });
  const cookie = 'hnmo_session=' + signSession({ d: 'fixture', exp: Date.now() + 60_000 });
  const postLatest = (tag: string) => consoleFn(new Request(`https://hub.example/c/${process.env.CONSOLE_SLUG}/api/latest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Console': '1' },
    body: JSON.stringify({ action: 'latest', tag, url: '', notes: 'per-os' }),
  }), { ip: '203.0.113.9' });

  s.release('1.0.7');
  const relKey = await s.seedReleaseKey();
  const dir = 'https://cdn.example/hnmo/releases/1.0.7';
  const macSha = 'e'.repeat(64);
  const makeTarget = (path: string, sha256: string) => JSON.stringify({ version: '1.0.7', files: [{ path, sha256, size: 10 }] });
  const winBody = makeTarget('server/win.dll', '0'.repeat(64));
  const macBody = makeTarget('server/mac.dylib', macSha);
  const linuxBody = makeTarget('server/linux.so', '0'.repeat(64));
  s.objects.set(`${dir}/manifest-win-x64.json`, { body: winBody });
  s.objects.set(`${dir}/manifest-win-x64.json.sig`, { body: signManifestBytes(winBody, relKey) });
  s.objects.set(`${dir}/manifest-macos.json`, { body: macBody });
  s.objects.set(`${dir}/manifest-macos.json.sig`, { body: signManifestBytes(macBody, relKey) });
  s.objects.set(`${dir}/manifest-linux-x64.json`, { body: linuxBody });
  s.objects.set(`${dir}/manifest-linux-x64.json.sig`, { body: signManifestBytes(linuxBody, relKey) });
  s.objects.set('https://cdn.example/hnmo/files/' + '0'.repeat(64), { length: 10 });

  // Missing linux-arm64 manifest -> 409 manifest-missing.
  const missingTarget = await postLatest('1.0.7');
  assert.equal(missingTarget.status, 409);
  assert.equal(((await missingTarget.json()) as { reason: string }).reason, 'manifest-missing');

  // Missing non-macOS per-OS file object (linux-arm64) -> 409 files-missing.
  const armBadBody = makeTarget('server/arm.so', 'f'.repeat(64));
  s.objects.set(`${dir}/manifest-linux-arm64.json`, { body: armBadBody });
  s.objects.set(`${dir}/manifest-linux-arm64.json.sig`, { body: signManifestBytes(armBadBody, relKey) });
  const missingLinuxFile = await postLatest('1.0.7');
  assert.equal(missingLinuxFile.status, 409);
  assert.equal(((await missingLinuxFile.json()) as { reason: string }).reason, 'files-missing');

  // Non-macOS files complete, while mac-only file object is still uploading -> 200 OK for Windows/Linux with macosTag='' (not blocked!).
  const armGoodBody = makeTarget('server/arm.so', '0'.repeat(64));
  s.objects.set(`${dir}/manifest-linux-arm64.json`, { body: armGoodBody });
  s.objects.set(`${dir}/manifest-linux-arm64.json.sig`, { body: signManifestBytes(armGoodBody, relKey) });
  const partialMacRes = await postLatest('1.0.7');
  assert.equal(partialMacRes.status, 200);
  const partialLatest = (await s.store.get('config/latest', { type: 'json' })) as { macosTag?: string } | null;
  assert.equal(partialLatest?.macosTag, '');

  // Upload the mac-only file object and re-save -> 200 OK with macosTag='1.0.7'.
  s.objects.set(`https://cdn.example/hnmo/files/${macSha}`, { length: 10 });
  const okRes = await postLatest('1.0.7');
  assert.equal(okRes.status, 200);
  const completeLatest = (await s.store.get('config/latest', { type: 'json' })) as { macosTag?: string } | null;
  assert.equal(completeLatest?.macosTag, '1.0.7');
});
