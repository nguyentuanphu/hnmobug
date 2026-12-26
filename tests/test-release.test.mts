// Testers for a new release (i366): a release the job marks as a test goes only to the linked hosts the owner picked,
// until the owner presses "Release to everyone". The public record (config/latest) stays as it is until then.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { deleteMachine } from '../netlify/lib/limits.mts';
import { resolveHubLinkKey } from '../netlify/lib/hub-keys.mts';
import { signAdminHostLinkReceipt, unlinkHostLink, type HostLinkClaims } from '../netlify/lib/host-links.mts';
import { publishMessage, publishSignature } from '../netlify/lib/publish-release.mts';
import consoleFn from '../netlify/functions/console.mts';
import latestFn from '../netlify/functions/latest.mts';
import publishFn, { config as publishConfig } from '../netlify/functions/publish-release.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import { handleUpdateFile } from '../netlify/functions/update-file.mts';
import { BASE, KEY, NOW, ctx, latest, manifestOf, publish, send, setup, signed, type Fixture } from './release-fixtures.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HUB_KEY ??= 'h'.repeat(40);
process.env.UPDATE_TOKEN_SECRET ??= 'u'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const TESTER = '8e5abdd396d53501';
const OTHER = '1122334455667788';
const OWNER = 'account-tester-1';

let stamp = NOW;
/** The release job's request for a test release (its own signature text, so it can't be turned into a public one). */
const signedTest = (tag: string, options: { macosManifestSha256?: string; commitSha?: string } = {}) => {
  const at = stamp++;
  return { tag, timestamp: at, test: true, ...options, signature: publishSignature(KEY, tag, String(at), { ...options, test: true }) };
};
const stage = async (s: Fixture, tag: string) => { s.release(tag); return send(signedTest(tag)); };

const consoleCall = async (s: Fixture, action: string, body?: unknown, trusted = true): Promise<Response> => {
  await s.store.setJSON('devices/fixture', { id: 'fixture', name: 'x', added: 'a', lastSeen: 'a' });
  const session = 'hnmo_session=' + signSession({ d: 'fixture', exp: Date.now() + 60_000 });
  const device = 'hnmo_device=' + signSession({ d: 'fixture', exp: Date.now() + 60_000 });
  return consoleFn(new Request(`https://hub.example/c/${process.env.CONSOLE_SLUG}/api/${action}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: trusted ? `${session}; ${device}` : session, 'X-Console': '1' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), { ip: '203.0.113.9' });
};

/** A linked host and the receipt its HNMO keeps. */
async function link(s: Fixture, machine: string, accountId = OWNER): Promise<{ payload: string; signature: string; keyId: string }> {
  const at = new Date(Date.now()).toISOString();
  await s.store.setJSON(`accounts/${accountId}`, { id: accountId, verifiedMethods: ['google'], createdAt: at });
  await s.store.setJSON(`host-links/${machine}`, {
    machine, legacyMachine: null, folder: null, accountId, rev: 1, active: true, purpose: 'account', keyId: '', createdAt: at, updatedAt: at,
  });
  const key = (await resolveHubLinkKey(s.store))!;
  return signAdminHostLinkReceipt(key, {
    v: 1, iss: 'hnmo-hub', authMethod: 'account', purpose: 'account', accountId, maskedEmail: '***', authMethods: ['google'],
    machine, legacyMachine: null, folder: null, rev: 1, issuedAtUtc: at, expiresAtUtc: new Date(Date.now() + 86_400_000).toISOString(), unlimitedSeasons: true,
  } satisfies HostLinkClaims);
}

const check = async (machineId: string, extra: Record<string, unknown> = {}) => {
  const res = await updateCheckFn(new Request('https://hub.example/api/update-check', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ machineId, buildStamp: 'b', ...extra }),
  }), ctx);
  return { status: res.status, body: await res.json() as Record<string, any> };
};

const setTester = (s: Fixture, machine: string, on = true) => consoleCall(s, 'tester', { machine, on });

async function released(t: Parameters<typeof setup>[0]): Promise<Fixture> {
  const s = setup(t);
  assert.equal((await publish(s, '1.0.9')).status, 200);
  stamp = NOW + 1;
  return s;
}

test('a test release has its own signature text: neither request can be turned into the other', async (t) => {
  assert.equal(publishMessage('1.2.3', '1800000000', { test: true }), 'publish-test-release\n1.2.3\n1800000000');
  const s = await released(t);
  s.release('1.0.10');
  const { test: _test, ...asPublic } = signedTest('1.0.10');
  assert.equal((await send(asPublic)).status, 403);
  assert.equal((await send({ ...signed('1.0.10', NOW + 5), test: true })).status, 403);
  assert.equal((await send({ ...signed('1.0.10', NOW + 6), test: 'yes' })).status, 403);
  assert.equal((await latest(s))!.tag, '1.0.9');
});

test('a test release leaves the public release, /api/latest and the CDN alone', async (t) => {
  const s = await released(t);
  const before = await latest(s);
  s.purged.length = 0;
  const res = await stage(s, '1.0.10');
  assert.equal(res.status, 200);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.test, true);
  assert.equal(body.changed, true);
  assert.deepEqual(await latest(s), before);
  assert.deepEqual(s.purged, []);
  const pub = await (await latestFn(new Request('https://hub.example/api/latest'))).json() as { tag_name: string };
  assert.equal(pub.tag_name, '1.0.9');
  // The same job again changes nothing.
  const again = await (await send(signedTest('1.0.10'))).json() as Record<string, unknown>;
  assert.equal(again.changed, false);
});

test('an incomplete test release is refused, and so is one that is not newer than every version offered before', async (t) => {
  const s = await released(t);
  s.release('1.0.10', { omit: ['manifest.json'] });
  const missing = await send(signedTest('1.0.10'));
  assert.equal(missing.status, 409);
  assert.equal((await missing.json() as { error: string }).error, 'not-uploaded');
  assert.equal((await stage(s, '1.0.8')).status, 409);
  assert.equal((await stage(s, '1.0.11')).status, 200);
  const older = await stage(s, '1.0.10');
  assert.equal(older.status, 409);
  assert.equal((await older.json() as { error: string }).error, 'superseded');
});

test('a stored test release is never replaced by other files of the same version', async (t) => {
  const s = await released(t);
  assert.equal((await stage(s, '1.0.10')).status, 200);
  s.release('1.0.10', { manifest: manifestOf('1.0.10', 2), files: 2 });
  const res = await send(signedTest('1.0.10'));
  assert.equal(res.status, 409);
  assert.equal((await res.json() as { reason: string }).reason, 'manifest-mismatch');
});

test('a version that waits for the button can not be published to everyone by the release job', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  const res = await send(signed('1.0.10', NOW + 50));
  assert.equal(res.status, 409);
  assert.equal((await res.json() as { error: string }).error, 'waiting');
  assert.equal((await latest(s))!.tag, '1.0.9');
  assert.equal((await consoleCall(s, 'test-release', { action: 'withdraw', tag: '1.0.10' })).status, 200);
  assert.equal((await send(signed('1.0.10', NOW + 51))).status, 409);
});

test('only a tester with proof of its link gets the test release, everyone else the public one', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  const testerLink = await link(s, TESTER);
  const otherLink = await link(s, OTHER, 'account-other-1');
  assert.equal((await check(TESTER, { hostLink: testerLink })).body.manifestVersion, '1.0.9', 'linked, not picked');
  assert.equal((await setTester(s, TESTER)).status, 200);

  const offer = (await check(TESTER, { hostLink: testerLink, version: '1.0.9' })).body;
  assert.equal(offer.manifestVersion, '1.0.10');
  assert.equal(offer.testVersion, true);
  assert.deepEqual(offer.testClient, {
    url: `${BASE}/releases/1.0.10/HNMO-client.zip`,
    manifestUrl: `${BASE}/releases/1.0.10/HNMO-client.manifest.json`,
    signatureUrl: `${BASE}/releases/1.0.10/HNMO-client.manifest.json.sig`,
  });

  for (const [why, answer] of [
    ['no proof', await check(TESTER)],
    ['another computer\'s proof', await check(TESTER, { hostLink: otherLink })],
    ['a changed proof', await check(TESTER, { hostLink: { ...testerLink, signature: otherLink.signature } })],
    ['not a tester', await check(OTHER, { hostLink: otherLink })],
  ] as const) {
    assert.equal(answer.body.manifestVersion, '1.0.9', why);
    assert.equal(answer.body.testVersion, undefined, why);
    assert.equal(answer.body.testClient, undefined, why);
  }
});

test('a tester whose link ended, or was taken over by another account, gets the public release', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  const proof = await link(s, TESTER);
  await setTester(s, TESTER);
  assert.equal((await check(TESTER, { hostLink: proof })).body.manifestVersion, '1.0.10');
  await unlinkHostLink(s.store, OWNER, TESTER);
  assert.equal((await check(TESTER, { hostLink: proof })).body.manifestVersion, '1.0.9');
  const newOwner = await link(s, TESTER, 'account-second-1');
  assert.equal((await check(TESTER, { hostLink: newOwner })).body.manifestVersion, '1.0.9');
});

test('paused updates pause the test release too, and a macOS tester waits for the macOS files', async (t) => {
  const s = await released(t);
  const releaseKey = await s.seedReleaseKey();
  s.stageSignedPerOs('1.0.10', releaseKey, { includeMacos: false });
  assert.equal((await send(signedTest('1.0.10'))).status, 200);
  const proof = await link(s, TESTER);
  await setTester(s, TESTER);
  assert.equal((await check(TESTER, { hostLink: proof, target: 'macos' })).body.testVersion, undefined);
  assert.equal((await check(TESTER, { hostLink: proof })).body.manifestVersion, '1.0.10');
  s.stageSignedPerOs('1.0.10', releaseKey);
  const mac = await (await send(signedTest('1.0.10'))).json() as { changed: boolean };
  assert.equal(mac.changed, true);
  assert.equal((await check(TESTER, { hostLink: proof, target: 'macos' })).body.manifestVersion, '1.0.10');
  await s.store.setJSON('config/download-policy', { client: true, server: true, windows: true, macos: true, linux: true, autoUpdates: false, updatedAt: 'x' });
  assert.equal((await check(TESTER, { hostLink: proof })).body.available, false);
});

test('"Release to everyone" makes exactly the tested files public; "Withdraw" stops the offer', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  const proof = await link(s, TESTER);
  await setTester(s, TESTER);
  s.purged.length = 0;

  assert.equal((await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.11' })).status, 409, 'another version than the one shown');
  const ok = await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.10' });
  assert.equal(ok.status, 200);
  assert.equal((await latest(s))!.tag, '1.0.10');
  assert.ok(s.purged.flat().includes('latest'));
  assert.equal((await check(OTHER)).body.manifestVersion, '1.0.10');
  const tester = (await check(TESTER, { hostLink: proof })).body;
  assert.equal(tester.manifestVersion, '1.0.10');
  assert.equal(tester.testVersion, undefined, 'released: no longer a test version');
  assert.equal((await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.10' })).status, 409, 'nothing waits any more');

  await stage(s, '1.0.12');
  assert.equal((await check(TESTER, { hostLink: proof })).body.manifestVersion, '1.0.12');
  assert.equal((await consoleCall(s, 'test-release', { action: 'withdraw', tag: '1.0.12' })).status, 200);
  assert.equal((await check(TESTER, { hostLink: proof })).body.manifestVersion, '1.0.10');
  assert.equal((await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.12' })).status, 409);
  const again = await send(signedTest('1.0.12'));
  assert.equal(again.status, 409);
  assert.equal((await again.json() as { error: string }).error, 'withdrawn');
});

test('files changed after the test are not released, and a public release that is held stays held', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  s.release('1.0.10', { manifest: manifestOf('1.0.10', 2), files: 2 });
  assert.equal((await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.10' })).status, 409);
  assert.equal((await latest(s))!.tag, '1.0.9');
  s.release('1.0.10');
  await consoleCall(s, 'latest', { tag: '', url: '', notes: '' });
  const held = await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.10' });
  assert.equal(held.status, 409);
  assert.equal((await held.json() as { error: string }).error, 'held');
});

test('going back from a released version does not offer it to testers again', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  const proof = await link(s, TESTER);
  await setTester(s, TESTER);
  await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.10' });
  s.release('1.0.9');
  assert.equal((await consoleCall(s, 'latest', { tag: '1.0.9', url: '', notes: '' })).status, 200);
  const answer = (await check(TESTER, { hostLink: proof })).body;
  assert.equal(answer.manifestVersion, '1.0.9');
  assert.equal(answer.testVersion, undefined);
});

test('only a linked host can be a tester, only a trusted browser changes it, and every press is in the log', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  assert.equal((await setTester(s, TESTER)).status, 409, 'not linked');
  assert.equal((await setTester(s, 'nope')).status, 400);
  const proof = await link(s, TESTER);
  assert.equal((await consoleCall(s, 'tester', { machine: TESTER, on: true }, false)).status, 403);
  assert.equal((await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.10' }, false)).status, 403);
  await setTester(s, TESTER);
  await check(TESTER, { hostLink: proof, version: '1.0.10' });

  type View = { release: { tag: string; waiting: boolean } | null; testers: { machine: string; linked: boolean; version: string }[]; onTest: number; log: { action: string; tag?: string; machine?: string }[] };
  const shown = async () => ((await (await consoleCall(s, 'state')).json()) as { testRelease: View }).testRelease;
  let view = await shown();
  assert.equal(view.release!.tag, '1.0.10');
  assert.equal(view.release!.waiting, true);
  assert.equal(view.onTest, 1);
  assert.deepEqual(view.testers.map(({ machine, linked, version }) => ({ machine, linked, version })), [{ machine: TESTER, linked: true, version: '1.0.10' }]);

  await setTester(s, TESTER, false);
  assert.equal((await check(TESTER, { hostLink: proof })).body.manifestVersion, '1.0.9');
  await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.10' });
  view = await shown();
  assert.equal(view.release!.waiting, false);
  assert.deepEqual(view.log.map((e) => e.action), ['released', 'tester-off', 'tester-on', 'stored']);
});

test('deleting a computer deletes that it was a tester', async (t) => {
  const s = await released(t);
  const proof = await link(s, TESTER);
  await setTester(s, TESTER);
  await check(TESTER, { hostLink: proof, version: '1.0.9' });
  await deleteMachine(s.store, TESTER);
  assert.equal(s.store.data.get('config/testers')!.includes(TESTER), false);
  assert.equal(s.store.data.has(`tester-checks/${TESTER}`), false);
});

test('a token for a test release opens its files only while it is offered', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  const proof = await link(s, TESTER);
  await setTester(s, TESTER);
  const { token } = (await check(TESTER, { hostLink: proof })).body;
  const file = () => handleUpdateFile(new Request(`https://hub.example/api/update-file?path=server/f0.dll&token=${token}`));
  assert.equal((await file()).status, 302);
  await consoleCall(s, 'test-release', { action: 'withdraw', tag: '1.0.10' });
  assert.equal((await file()).status, 403);
});

test('an older test version stays away from everyone after a newer one is stored, withdrawn or not', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  await consoleCall(s, 'test-release', { action: 'withdraw', tag: '1.0.10' });
  await stage(s, '1.0.11');
  const res = await send(signed('1.0.10', stamp++));
  assert.equal(res.status, 409);
  assert.equal((await res.json() as { error: string }).error, 'waiting');
  assert.equal((await latest(s))!.tag, '1.0.9');
});

test('the form for the latest release does not take a version that waits or was withdrawn', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  assert.equal((await consoleCall(s, 'latest', { tag: '1.0.10', url: '' })).status, 409);
  await consoleCall(s, 'test-release', { action: 'withdraw', tag: '1.0.10' });
  assert.equal((await consoleCall(s, 'latest', { tag: '1.0.10', url: '' })).status, 409);
  assert.equal((await latest(s))!.tag, '1.0.9');
});

test('macOS files the release job has not reported are not released with the button', async (t) => {
  const s = await released(t);
  const releaseKey = await s.seedReleaseKey();
  s.stageSignedPerOs('1.0.10', releaseKey, { includeMacos: false });
  assert.equal((await send(signedTest('1.0.10'))).status, 200);
  s.stageSignedPerOs('1.0.10', releaseKey, { includeMacos: true });
  assert.equal((await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.10' })).status, 200);
  const record = (await latest(s))!;
  assert.equal(record.tag, '1.0.10');
  assert.notEqual(record.macosTag, '1.0.10');
  assert.equal((await check(OTHER, { target: 'macos' })).body.manifestVersion === '1.0.10', false);
});

test('a tester hears that it is one, also while nothing waits', async (t) => {
  const s = await released(t);
  const proof = await link(s, TESTER);
  assert.equal((await check(TESTER, { hostLink: proof })).body.tester, undefined);
  await setTester(s, TESTER);
  const quiet = (await check(TESTER, { hostLink: proof })).body;
  assert.equal(quiet.tester, true);
  assert.equal(quiet.testVersion, undefined);
  await stage(s, '1.0.10');
  assert.equal((await check(TESTER, { hostLink: proof })).body.tester, true);
  assert.equal((await check(TESTER)).body.tester, undefined);
});

test('a host whose link ended is not counted, and broken records stop neither the console nor a deletion', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  const proof = await link(s, TESTER);
  await setTester(s, TESTER);
  await check(TESTER, { hostLink: proof, version: '1.0.10' });
  const view = async () => ((await (await consoleCall(s, 'state')).json()) as { testRelease: { onTest: number; active: number } }).testRelease;
  assert.deepEqual([(await view()).onTest, (await view()).active], [1, 1]);
  await unlinkHostLink(s.store, OWNER, TESTER);
  assert.deepEqual([(await view()).onTest, (await view()).active], [0, 0]);

  await s.store.setJSON('config/testers', { [OTHER]: null });
  await s.store.setJSON('config/test-release', {});
  await s.store.setJSON('audit/test-releases', [null]);
  assert.equal((await consoleCall(s, 'state')).status, 200);
  assert.equal(await deleteMachine(s.store, TESTER), true);
  assert.equal((await stage(s, '1.0.11')).status, 200);
});

test('the release job sends a test to its own address, which an older hub does not have', async (t) => {
  assert.deepEqual(publishConfig.path, ['/api/publish-release', '/api/publish-test-release']);
  const s = await released(t);
  s.release('1.0.10');
  const post = (body: unknown) => publishFn(new Request('https://hub.example/api/publish-test-release', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), ctx);
  // A public publish sent there is refused: that address never offers anything to everyone.
  const at = stamp++;
  const publicBody = { tag: '1.0.10', timestamp: at, signature: publishSignature(KEY, '1.0.10', String(at)) };
  assert.equal((await post(publicBody)).status, 400);
  assert.equal((await latest(s))?.tag, '1.0.9');

  const res = await post(signedTest('1.0.10', { commitSha: 'abcdef1234567' }));
  assert.equal(res.status, 200);
  const answer = await res.json() as Record<string, unknown>;
  assert.equal(answer.test, true);
  assert.equal(answer.commitSha, 'abcdef1234567', 'the job checks the commit it sent');
  assert.equal((await latest(s))?.tag, '1.0.9');
});

test('after "Release to everyone" the console says that one step is left, until the update check names the version', async (t) => {
  const s = await released(t);
  await stage(s, '1.0.10');
  let file: () => Response = () => new Response(JSON.stringify({ artifactType: 'hnmo-latest', version: '1.0.9' }));
  const storage = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) =>
    String(url).startsWith(`${BASE}/latest.json`) ? file() : storage(url, init)) as typeof fetch;
  t.after(() => { globalThis.fetch = storage; });
  const step = async () => (await consoleCall(s, 'release-step')).json();

  assert.deepEqual(await step(), { state: 'done', released: '1.0.9', offered: '1.0.9' });
  assert.equal((await consoleCall(s, 'test-release', { action: 'release', tag: '1.0.10' })).status, 200);
  assert.deepEqual(await step(), { state: 'left', released: '1.0.10', offered: '1.0.9' });
  file = () => new Response(JSON.stringify({ artifactType: 'hnmo-latest', version: '1.0.10' }));
  assert.deepEqual(await step(), { state: 'done', released: '1.0.10', offered: '1.0.10' });

  // The owner went back: the job never does, so the console must not ask for it.
  file = () => new Response(JSON.stringify({ artifactType: 'hnmo-latest', version: '1.0.11' }));
  assert.deepEqual(await step(), { state: 'newer', released: '1.0.10', offered: '1.0.11' });

  // Without an answer it never says that everything is done.
  file = () => new Response(null, { status: 503 });
  assert.deepEqual(await step(), { state: 'unknown', released: '1.0.10', offered: '' });
  file = () => new Response('<html>');
  assert.equal((await step() as { state: string }).state, 'unknown');
  file = () => new Response(null, { status: 404 });
  assert.equal((await step() as { state: string }).state, 'left');

  await consoleCall(s, 'latest', { tag: '', url: '', notes: '' });
  assert.equal((await step() as { state: string }).state, 'none');
});

test('only a trusted browser marks a computer as the developer\'s own, and the other mark keeps it', async (t) => {
  const s = await released(t);
  const mark = async () => await s.store.get(`marks/${TESTER}`, { type: 'json' }) as { test: boolean; developer?: boolean } | null;
  assert.equal((await consoleCall(s, 'developer-machine', { machine: TESTER, on: true }, false)).status, 403);
  assert.equal((await consoleCall(s, 'developer-machine', { machine: 'nope', on: true })).status, 400);
  assert.equal(await mark(), null);

  assert.equal((await consoleCall(s, 'developer-machine', { machine: TESTER, on: true })).status, 200);
  assert.deepEqual([(await mark())?.test, (await mark())?.developer], [true, true]);
  assert.equal((await consoleCall(s, 'mark', { machine: TESTER, test: false })).status, 200);
  assert.deepEqual([(await mark())?.test, (await mark())?.developer], [false, true]);

  // Anybody signed in without a trusted browser can still sort computers, but gives nobody this right.
  assert.equal((await consoleCall(s, 'mark', { machine: OTHER, test: true, developer: true })).status, 200);
  assert.equal((await s.store.get(`marks/${OTHER}`, { type: 'json' }) as { developer?: boolean }).developer, undefined);

  assert.equal((await consoleCall(s, 'developer-machine', { machine: TESTER, on: false })).status, 200);
  assert.equal((await mark())?.developer, undefined);
});
