// The signed list of withdrawn licences in the weekly answer: who gets what, its order, its signature, and reports
// without a key. Run: npm test
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { ensureLicenceKey, useStoreForTests, type LicenceRecord } from '../netlify/lib/hub.mts';
import { privatePem, signLicence } from '../netlify/lib/keys.mts';
import { MAX_KNOWN_LICENCES, nextWithdrawals, type WithdrawalClaims, type WithdrawalRecord } from '../netlify/lib/licence-withdrawals.mts';
import { memoryStore } from './memory-store.mts';
import weeklyFn from '../netlify/functions/weekly.mts';

const SECRET = 'k'.repeat(40);
const A = 'aaaaaaaaaaaaaaa1';
const B = 'bbbbbbbbbbbbbbb2';
const OLD = 'ccccccccccccccc3';
type TestStore = ReturnType<typeof memoryStore>;
interface Answer { ok: boolean; revoked: boolean; withdrawals?: { payload: string; signature: string } }

beforeEach(() => { process.env.LICENCE_KEY_SECRET = SECRET; });

async function hubWithKey(): Promise<TestStore> {
  const store = memoryStore();
  useStoreForTests(store);
  await ensureLicenceKey(store);
  return store;
}

async function issue(store: TestStore, id: string, machine: string | null, change: Partial<LicenceRecord> = {}): Promise<string> {
  const body = { licensee: 'Minh', maxPlayers: 40, expires: null, machine, issued: '2026-12-01T00:00:00.000Z', id };
  const file = signLicence(body, privatePem(await ensureLicenceKey(store)));
  await store.setJSON(`licences/${id}`, { ...body, requestId: null, revoked: null, file, ...change });
  return file;
}

const change = async (store: TestStore, id: string, fields: Partial<LicenceRecord>): Promise<void> => {
  const record = (await store.get(`licences/${id}`, { type: 'json' })) as LicenceRecord;
  await store.setJSON(`licences/${id}`, { ...record, ...fields });
};

/** One weekly report; every call uses another server folder, so the gap between two reports doesn't matter. */
let folders = 0;
async function report(licence: string | null, machine: string, legacyMachine?: string): Promise<Answer> {
  const folder = (++folders).toString(16).padStart(16, '0');
  const res = await weeklyFn(new Request('https://hub.example/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine, legacyMachine, folder, version: '1.0.9', licence, players: { peak: 3, limit: 40 } }),
  }), { ip: '203.0.113.9' });
  assert.equal(res.status, 200);
  return await res.json() as Answer;
}

const PREFIX = Buffer.from('HNMO-LICENCE-WITHDRAWN-V1\n', 'utf8');
async function open(store: TestStore, answer: Answer): Promise<WithdrawalClaims> {
  assert.ok(answer.withdrawals, 'the answer has the list');
  const payload = Buffer.from(answer.withdrawals.payload, 'base64');
  const key = createPublicKey((await ensureLicenceKey(store)).publicPem);
  assert.equal(verify(null, Buffer.concat([PREFIX, payload]), key, Buffer.from(answer.withdrawals.signature, 'base64')), true);
  return JSON.parse(payload.toString('utf8')) as WithdrawalClaims;
}

test('the list is signed with the licence key over its own first line and the payload', async () => {
  const store = await hubWithKey();
  const answer = await report(await issue(store, 'L-one', A), A);
  const claims = await open(store, answer);
  assert.deepEqual(Object.keys(answer.withdrawals!).sort(), ['payload', 'signature']);
  assert.deepEqual(Object.keys(claims).sort(), ['issued', 'revision', 'v', 'withdrawn']);
  assert.equal(claims.v, 1);
  assert.ok(Number.isSafeInteger(claims.revision) && claims.revision >= 1);
  assert.equal(new Date(claims.issued).toISOString(), claims.issued);
  const payload = Buffer.from(answer.withdrawals!.payload, 'base64');
  const signature = Buffer.from(answer.withdrawals!.signature, 'base64');
  const key = createPublicKey((await ensureLicenceKey(store)).publicPem);
  assert.equal(verify(null, payload, key, signature), false, 'not without the first line');
  assert.equal(verify(null, Buffer.concat([Buffer.from('HNMO-LICENCE-HEARTBEAT-V1\n'), payload]), key, signature), false, 'not as another document');
});

test('a withdrawn licence is on the list, one given back leaves it, and the revision grows each time', async () => {
  const store = await hubWithKey();
  const file = await issue(store, 'L-one', A);
  const first = await open(store, await report(file, A));
  assert.deepEqual(first.withdrawn, []);

  await change(store, 'L-one', { revoked: '2026-12-10T00:00:00.000Z', revokedScope: 'full' });
  const answer = await report(file, A);
  assert.equal(answer.revoked, true, 'the plain word stays for older servers');
  const second = await open(store, answer);
  assert.deepEqual(second.withdrawn, ['L-one']);
  assert.ok(second.revision > first.revision);

  await change(store, 'L-one', { revoked: null, revokedScope: null });
  const third = await open(store, await report(file, A));
  assert.deepEqual(third.withdrawn, []);
  assert.ok(third.revision > second.revision);
});

test('a refund (no scope) and the hub\'s withdrawn mark count; withdrawn extras alone do not', async () => {
  const store = await hubWithKey();
  const refunded = await issue(store, 'L-refund', A, { revoked: '2026-12-10T00:00:00.000Z', revokedReason: 'refund' });
  const extras = await issue(store, 'L-extras', B, { revoked: '2026-12-10T00:00:00.000Z', revokedScope: 'extras' });
  const marked = await issue(store, 'L-marked', OLD);
  await store.set('withdrawn/L-marked', '1');
  assert.deepEqual((await open(store, await report(refunded, A))).withdrawn, ['L-refund']);
  const extrasAnswer = await report(extras, B);
  assert.equal(extrasAnswer.revoked, true);
  assert.deepEqual((await open(store, extrasAnswer)).withdrawn, []);
  assert.deepEqual((await open(store, await report(marked, OLD))).withdrawn, ['L-marked']);
});

test('a server hears nothing about licences of other computers', async () => {
  const store = await hubWithKey();
  const other = await issue(store, 'L-other', B, { revoked: '2026-12-10T00:00:00.000Z' });
  await issue(store, 'L-never-reported', null, { revoked: '2026-12-10T00:00:00.000Z' });
  assert.deepEqual((await open(store, await report(other, B))).withdrawn, ['L-other']);
  assert.deepEqual((await open(store, await report(await issue(store, 'L-one', A), A))).withdrawn, []);
  assert.equal((await report(other, A)).withdrawals, undefined, 'a licence of another computer opens no list');
  assert.equal((await report(null, B)).withdrawals, undefined, 'a report without a licence neither');
});

test('a computer that changes its licence still hears that its earlier one is withdrawn', async () => {
  const store = await hubWithKey();
  const first = await issue(store, 'L-first', A);
  await report(first, A);
  await change(store, 'L-first', { revoked: '2026-12-10T00:00:00.000Z' });
  const next = await issue(store, 'L-next', A);
  assert.deepEqual((await open(store, await report(next, A))).withdrawn, ['L-first'], 'the new one is in force');
  await store.delete('licences/L-first');
  assert.deepEqual((await open(store, await report(next, A))).withdrawn, ['L-first'], 'deleting it is not giving it back');
});

test('the licence before the first list is known from the last report', async () => {
  const store = await hubWithKey();
  await report(await issue(store, 'L-first', A, { revoked: '2026-12-10T00:00:00.000Z' }), A);
  await store.delete(`withdrawals/${A}`);
  assert.deepEqual((await open(store, await report(await issue(store, 'L-next', A), A))).withdrawn, ['L-first']);
});

test('after a move the new computer\'s licence is in force and its list is newer than the old computer\'s', async () => {
  const store = await hubWithKey();
  const old = await issue(store, 'L-old', A, { revoked: '2026-12-10T00:00:00.000Z', revokedReason: `moved to ${B}` });
  const fresh = await issue(store, 'L-new', B);
  const left = await open(store, await report(old, A));
  await new Promise((resolve) => setTimeout(resolve, 5));
  const arrived = await open(store, await report(fresh, B));
  assert.deepEqual(left.withdrawn, ['L-old']);
  assert.deepEqual(arrived.withdrawn, []);
  assert.ok(arrived.revision > left.revision, 'a server folder taken along accepts the new computer\'s list');
});

test('the list goes on when a computer gets its real id, only when its licence proves the old one', async () => {
  const store = await hubWithKey();
  await report(await issue(store, 'L-first', OLD, { revoked: '2026-12-10T00:00:00.000Z' }), OLD);
  const next = await issue(store, 'L-next', OLD);
  const before = await open(store, await report(next, OLD));
  const after = await open(store, await report(next, A, OLD));
  assert.deepEqual(after.withdrawn, ['L-first']);
  assert.ok(after.revision > before.revision);
  const stranger = await open(store, await report(await issue(store, 'L-stranger', B), B, OLD));
  assert.deepEqual(stranger.withdrawn, [], 'an old id that is only claimed shows nothing');
});

test('the revision never goes back, also when the clock does', async () => {
  const store = await hubWithKey();
  await issue(store, 'L-one', A);
  const input = { machine: A, licenceId: 'L-one' };
  const revisions: number[] = [];
  for (const time of [5000, 5000, 1000, 9000]) revisions.push((await nextWithdrawals(store, input, () => time)).revision);
  assert.deepEqual(revisions, [5000, 5001, 5002, 9000]);
});

test('two reports at once: each gets its own revision, and the higher one has the newer state', async () => {
  const store = await hubWithKey();
  await issue(store, 'L-one', A);
  await issue(store, 'L-two', A, { revoked: '2026-12-10T00:00:00.000Z' });
  const both = await Promise.all([
    nextWithdrawals(store, { machine: A, licenceId: 'L-one' }, () => 1000),
    nextWithdrawals(store, { machine: A, licenceId: 'L-two' }, () => 1000),
  ]);
  const [low, high] = both.sort((a, b) => a.revision - b.revision);
  assert.ok(high.revision > low.revision);
  assert.deepEqual(high.withdrawn, ['L-two'], 'the later one knows both licences');
  const kept = (await store.get(`withdrawals/${A}`, { type: 'json' })) as WithdrawalRecord;
  assert.equal(kept.revision, high.revision);
  assert.deepEqual([...kept.licences].sort(), ['L-one', 'L-two']);
});

test('a write that lost the race reads the licences again', async () => {
  const store = await hubWithKey();
  await issue(store, 'L-one', A, { revoked: '2026-12-10T00:00:00.000Z' });
  const write = store.setJSON.bind(store);
  let raced: WithdrawalClaims | null = null;
  store.setJSON = (async (key: string, value: unknown, options?: object) => {
    if (key === `withdrawals/${A}` && !raced) {
      store.setJSON = write;
      await change(store, 'L-one', { revoked: null });
      raced = await nextWithdrawals(store, { machine: A, licenceId: 'L-one' }, () => 1000);
    }
    return write(key, value as never, options as never);
  }) as typeof store.setJSON;
  const late = await nextWithdrawals(store, { machine: A, licenceId: 'L-one' }, () => 1000);
  assert.deepEqual(raced!.withdrawn, []);
  assert.ok(late.revision > raced!.revision);
  assert.deepEqual(late.withdrawn, [], 'given back meanwhile');
});

test('a report reads only the licences of its computer, and a long history stays bounded', async () => {
  const store = await hubWithKey();
  for (let i = 0; i < MAX_KNOWN_LICENCES + 5; i++) {
    await issue(store, `L-${i}`, A, i === 0 ? { revoked: '2026-12-10T00:00:00.000Z' } : {});
    await nextWithdrawals(store, { machine: A, licenceId: `L-${i}` });
  }
  store.list = (() => { throw new Error('no scan'); }) as typeof store.list;
  const claims = await nextWithdrawals(store, { machine: A, licenceId: 'L-1' });
  assert.deepEqual(claims.withdrawn, ['L-0'], 'a withdrawn one is the last to be forgotten');
  assert.equal(((await store.get(`withdrawals/${A}`, { type: 'json' })) as WithdrawalRecord).licences.length, MAX_KNOWN_LICENCES);
});

test('without the key or with busy storage the report succeeds without a list', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const store = await hubWithKey();
  const file = await issue(store, 'L-one', A, { revoked: '2026-12-10T00:00:00.000Z' });
  delete process.env.LICENCE_KEY_SECRET;
  const locked = await report(file, A);
  assert.equal(locked.ok, true);
  assert.equal(locked.revoked, true);
  assert.equal(locked.withdrawals, undefined);
  assert.equal(store.data.has(`withdrawals/${A}`), false);

  process.env.LICENCE_KEY_SECRET = SECRET;
  const write = store.setJSON.bind(store);
  store.setJSON = (async (key: string, value: unknown, options?: object) =>
    key.startsWith('withdrawals/') ? { modified: false } : write(key, value as never, options as never)) as typeof store.setJSON;
  const busy = await report(file, A);
  assert.equal(busy.ok, true);
  assert.equal(busy.withdrawals, undefined);
});

test('a missing licence key is never made for the list', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const { withdrawalsForReport } = await import('../netlify/lib/licence-withdrawals.mts');
  const answer = await withdrawalsForReport(store, { valid: true, id: 'L-one', machine: A }, null, { machine: A, claimedLegacy: null, provenLegacy: null });
  assert.equal(answer, null);
  assert.equal(store.data.size, 0);
});
