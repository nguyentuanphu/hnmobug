// The owner's console actions share the publish endpoint's record: a manual downgrade or unpublish holds the workflow
// out until it is resumed, and nothing the workflow sends later can quietly undo what the owner did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign as signSession } from '../netlify/lib/auth.mts';
import consoleFn from '../netlify/functions/console.mts';
import latestFn from '../netlify/functions/latest.mts';
import { latest, publish, send, setup, signed, NOW, type Fixture } from './release-fixtures.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

async function owner(s: Fixture) {
  await s.store.setJSON('devices/fixture', { id: 'fixture' });
  const cookie = 'hnmo_session=' + signSession({ d: 'fixture', exp: Date.now() + 60_000 });
  return (action: string, body: unknown) => consoleFn(new Request(`https://hub.example/c/${process.env.CONSOLE_SLUG}/api/${action}`, {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Console': '1' },
  }), { ip: '203.0.113.9' });
}

test('a manual downgrade keeps the high-water version and holds the workflow; a stale publish retry is refused', async (t) => {
  const s = setup(t);
  const consolePost = await owner(s);
  assert.equal((await publish(s, '1.0.3')).status, 200);
  s.release('1.0.1');
  const down = await consolePost('latest', { tag: '1.0.1', url: '', notes: 'back' });
  assert.equal(down.status, 200);
  const body = await down.json() as { held: boolean; latest: { tag: string } };
  assert.equal(body.held, true);
  assert.equal(body.latest.tag, '1.0.1');
  const stored = (await latest(s))!;
  assert.deepEqual([stored.tag, stored.highWaterTag, stored.frozen, stored.revision], ['1.0.1', '1.0.3', true, 2]);

  // the same signed request retried (a new signature, same release) and a newer one are both held
  const retry = await send(signed('1.0.3', NOW + 1));
  assert.equal(retry.status, 409);
  assert.deepEqual(await retry.json(), { error: 'held' });
  assert.equal((await publish(s, '1.0.4', undefined, NOW + 2)).status, 409);
  assert.equal((await latest(s))!.tag, '1.0.1');
  assert.equal(s.purged.length, 2); // publish of 1.0.3 and the console's change; none for the refused ones

  // /api/latest serves what the owner chose
  const served = await latestFn(new Request('https://hub.example/api/latest'));
  assert.equal(((await served.json()) as { tag_name: string }).tag_name, '1.0.1');
});

test('resuming from the console lets a higher version through again, but never one at or below the high-water version', async (t) => {
  const s = setup(t);
  const consolePost = await owner(s);
  await publish(s, '1.0.3');
  s.release('1.0.1');
  await consolePost('latest', { tag: '1.0.1', url: '', notes: '' });
  const resumed = await consolePost('latest-resume', {});
  assert.deepEqual(await resumed.json(), { ok: true, resumed: true });
  const stored = (await latest(s))!;
  assert.deepEqual([stored.tag, stored.highWaterTag, stored.frozen], ['1.0.1', '1.0.3', undefined]);
  const stale = await publish(s, '1.0.3', undefined, NOW + 1);
  assert.deepEqual(await stale.json(), { error: 'superseded' });
  assert.equal((await publish(s, '1.0.4', undefined, NOW + 2)).status, 200);
  assert.equal((await latest(s))!.tag, '1.0.4');
  // resuming when nothing is held changes nothing
  assert.deepEqual(await (await consolePost('latest-resume', {})).json(), { ok: true, resumed: false });
});

test('unpublishing keeps the record (high-water version, held) so a stale publish cannot bring the release back', async (t) => {
  const s = setup(t);
  const consolePost = await owner(s);
  await publish(s, '1.0.3');
  const off = await consolePost('latest', { tag: '', url: '', notes: '' });
  assert.deepEqual(await off.json(), { ok: true, latest: null, held: true });
  const stored = (await latest(s))!;
  assert.deepEqual([stored.tag, stored.highWaterTag, stored.frozen], ['', '1.0.3', true]);
  assert.equal((await latestFn(new Request('https://hub.example/api/latest'))).status, 404);
  const retry = await send(signed('1.0.3', NOW + 1));
  assert.deepEqual(await retry.json(), { error: 'held' });
  assert.equal((await latestFn(new Request('https://hub.example/api/latest'))).status, 404);
  // unpublishing with nothing there writes nothing
  const empty = setup(t);
  const emptyPost = await owner(empty);
  assert.deepEqual(await (await emptyPost('latest', { tag: '', url: '', notes: '' })).json(), { ok: true, latest: null, held: false });
  assert.equal(await latest(empty), null);
});

test('setting a version at or above the high-water version by hand ends the hold and moves the high-water version up', async (t) => {
  const s = setup(t);
  const consolePost = await owner(s);
  await publish(s, '1.0.3');
  s.release('1.0.1');
  s.release('1.0.5');
  await consolePost('latest', { tag: '1.0.1', url: '', notes: '' });
  const up = await consolePost('latest', { tag: '1.0.5', url: '', notes: 'by hand' });
  assert.equal(((await up.json()) as { held: boolean }).held, false);
  const stored = (await latest(s))!;
  assert.deepEqual([stored.tag, stored.highWaterTag, stored.frozen, stored.notes], ['1.0.5', '1.0.5', undefined, 'by hand']);
  assert.equal((await publish(s, '1.0.4', undefined, NOW + 1)).status, 409);
});

test('the console and the workflow racing on the record: a downgrade that lands first is not undone by a publish read before it', async (t) => {
  const s = setup(t);
  const consolePost = await owner(s);
  await publish(s, '1.0.2');
  s.release('1.0.1');
  s.release('1.0.3');
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  let waiting!: () => void;
  const reached = new Promise<void>((resolve) => { waiting = resolve; });
  s.hold = (url) => (url.endsWith('releases/1.0.3/HNMO.zip') ? (waiting(), gate) : undefined);
  const slow = send(signed('1.0.3', NOW + 1));
  await reached;
  await consolePost('latest', { tag: '1.0.1', url: '', notes: '' });
  open();
  assert.deepEqual(await (await slow).json(), { error: 'held' });
  const stored = (await latest(s))!;
  assert.deepEqual([stored.tag, stored.frozen], ['1.0.1', true]);
});

test('a console write answers a purge failure as a warning, and the shop test of a plain set still purges latest', async (t) => {
  const s = setup(t);
  const consolePost = await owner(s);
  s.release('1.0.1');
  s.failPurge = true;
  const res = await consolePost('latest', { tag: '1.0.1', url: '', notes: '' });
  assert.equal(res.status, 200);
  assert.deepEqual(((await res.json()) as { warnings: string[] }).warnings, ['cdn-purge-failed']);
  assert.equal((await latest(s))!.tag, '1.0.1');
  assert.equal((await consolePost('latest', { tag: '1.0', url: '', notes: '' })).status, 400);
});
