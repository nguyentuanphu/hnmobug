// /account?confirm=computer: a host confirms the new computer of a server, alone once in 90 days, else with the owner's yes.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign as edSign } from 'node:crypto';
import { createSession, passesAccountCsrf } from '../netlify/lib/accounts.mts';
import { confirmComputerPage } from '../netlify/lib/account-pages.mts';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import {
  COMPUTER_CONFIRM_AUDIT_KEY, confirmComputer, confirmViews, finish, readComputerConfirm, saveOwnerOnly,
  type ComputerConfirmAuditEntry, type ComputerConfirmRecord, type ConfirmView,
} from '../netlify/lib/computer-confirm.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import { sydneyDay } from '../netlify/lib/day.mts';
import { useStoreForTests, type LicenceRecord } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { buildHeartbeatProofMessage, LEGACY_CUTOVER_KEY, verifyHeartbeatLease, type SignedHeartbeatLease } from '../netlify/lib/licence-concurrency.mts';
import { checkLicence } from '../netlify/lib/license.mts';
import accountFn from '../netlify/functions/account-portal.mts';
import consoleFn from '../netlify/functions/console.mts';
import heartbeatFn from '../netlify/functions/licence-heartbeat.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HNMO_ACCOUNTS_SECRET ??= 'x'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');
process.env.HUB_URL ??= 'https://hnmo.au';

const OLD = '1111222233334444';
const NEW = '5555666677778888';
const THIRD = '9999aaaabbbbcccc';
const NAMED = 'deadbeefcafe0001';
const ID = 'L-confirm-1';
const DAY = 24 * 3600 * 1000;
const PAGE = 'https://hnmo.au/account?confirm=computer';
const API = 'https://hnmo.au/api/account/confirm-computer';

const clientKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { bootId: randomUUID(), spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), privateKey };
};
type ClientKey = ReturnType<typeof clientKey>;

let tick = 0;
const beat = async (machine: string, licence: string, key: ClientKey, legacyMachine: string | null = null, id = ID) => {
  const { bootId } = key;
  const sentAtUtc = new Date(Date.now() + ++tick).toISOString();
  const message = buildHeartbeatProofMessage({ licenceId: id, machine, legacyMachine, bootId, sentAtUtc, hasRealMachineId: true });
  const res = await heartbeatFn(new Request('https://hnmo.au/api/licence-heartbeat', {
    method: 'POST',
    body: JSON.stringify({
      licenceId: id, licence, machine, ...(legacyMachine ? { legacyMachine } : {}), bootId, sentAtUtc, hasRealMachineId: true,
      proof: { pubKeySpki: key.spki, signature: edSign(null, message, key.privateKey).toString('base64') },
    }),
  }));
  return { status: res.status, body: (await res.json()) as SignedHeartbeatLease & { error?: string } };
};

const world = async (t: TestContext, licence: Partial<LicenceRecord> = {}) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  await store.setJSON(LEGACY_CUTOVER_KEY, { legacyCutoverUtc: '2026-12-15T00:00:00Z', setAt: '2026-12-15T00:00:00Z', source: 'console' });
  const body = { licensee: 'Rong Lua', maxPlayers: 40, expires: null, machine: OLD, issued: '2026-12-20T00:00:00.000Z', id: ID, revision: 3, features: ['payments-vip'], seasons: ['s6' as const] };
  const file = signLicence(body, privatePem(key));
  await store.setJSON(`licences/${ID}`, { ...body, requestId: null, accountId: 'acc-owner-1', revoked: null, legacyAllowed: false, file, ...licence });
  await store.set(`machine-licences/${OLD}`, ID);
  for (const id of ['acc-owner-1', 'acc-other-1']) {
    await store.setJSON(`accounts/${id}`, { id, emailSealed: null, emailHash: id, canonicalEmailHash: id, googleSubHash: null, displayName: null, verifiedMethods: ['email'], createdAt: body.issued, lastLoginAt: body.issued, deletedAt: null });
    // The other account has it in its list too: the account written in the licence decides.
    await store.setJSON(`account-licences/${id}`, { accountId: id, licenceIds: [ID] });
  }
  await store.setJSON(`setups/${NEW}`, { machine: NEW, game: { name: 'May moi' }, host: { name: 'A' }, at: body.issued });
  const oldKey = clientKey();
  assert.equal((await beat(OLD, file, oldKey)).body.status, 'active');
  const licenceNow = async () => (await store.get(`licences/${ID}`, { type: 'json' })) as LicenceRecord;
  const record = async () => (await readComputerConfirm(store, ID)) as ComputerConfirmRecord;
  const audit = async () => ((await store.get(COMPUTER_CONFIRM_AUDIT_KEY, { type: 'json' })) ?? []) as ComputerConfirmAuditEntry[];
  const views = async (account = 'acc-owner-1', now = new Date()) => confirmViews(store, account, now);
  const refTo = async (index = 0) => (await views())[0].waiting[index].ref;
  return { store, key, file, oldKey, licenceNow, record, audit, views, refTo };
};

const cookieOf = async (store: ReturnType<typeof memoryStore>, account: string) =>
  `hnmo_account=${(await createSession(store, account, 'web', '198.51.100.9')).cookieValue}`;
const press = (cookie: string, ref: unknown, headers: Record<string, string> = { Origin: 'https://hnmo.au' }) =>
  accountFn(new Request(API, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: JSON.stringify({ ref }) }));

const consoleApi = async () => {
  const base = `https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/`;
  const send = (action: string, body: unknown, cookie = '') => consoleFn(new Request(base + action, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { 'Content-Type': 'application/json', 'X-Console': '1', cookie },
  }), { ip: '198.51.100.5' });
  const login = await send('login', { password: 'correct horse battery', code: totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000)) });
  assert.equal(login.status, 200);
  const cookies = login.headers.getSetCookie().map((c) => c.split(';')[0]);
  return {
    send: (action: string, body?: unknown) => send(action, body, cookies.join('; ')),
    sendWithoutDevice: (action: string, body?: unknown) => send(action, body, cookies.filter((c) => !c.startsWith('hnmo_device')).join('; ')),
  };
};

test('a new computer is confirmed by its host: the licence moves, the new computer gets it, the old one is retired', async (t) => {
  const { store, key, file, oldKey, licenceNow, audit, views } = await world(t);
  const newKey = clientKey();
  const refused = await beat(NEW, file, newKey);
  assert.deepEqual([refused.status, refused.body.error], [403, 'machine-mismatch']);

  const cookie = await cookieOf(store, 'acc-owner-1');
  const shown = await (await accountFn(new Request(API, { headers: { cookie } }))).text();
  const view = (JSON.parse(shown) as { licences: ConfirmView[] }).licences[0];
  assert.deepEqual([view.licensee, view.waiting.length, view.waiting[0].name, view.waiting[0].state, view.waiting[0].same, view.asksOwner], ['Rong Lua', 1, 'May moi', 'ready', false, false]);
  assert.ok(view.waiting[0].lastSeen && view.current.lastSeen);
  for (const secret of [OLD, NEW, ID, newKey.spki, 'maxPlayers']) assert.ok(!shown.includes(secret), 'names and times only');

  const answer = await press(cookie, view.waiting[0].ref);
  assert.equal(answer.status, 200);
  const done = (await answer.json()) as { result: string; licences: ConfirmView[] };
  assert.equal(done.result, 'done');
  assert.deepEqual([done.licences[0].done?.name, done.licences[0].waiting.length], ['May moi', 0]);

  const now = await licenceNow();
  assert.deepEqual([now.machine, now.revision, now.maxPlayers, now.accountId, now.revoked], [NEW, 4, 40, 'acc-owner-1', null]);
  assert.deepEqual(now.clientPubKeySpki, { [NEW]: newKey.spki });
  const parsed = checkLicence(now.file, sydneyDay(), key.publicPem);
  assert.ok(parsed.valid && parsed.machine === NEW && parsed.revision === 4 && parsed.features?.includes('payments-vip'));
  assert.equal(await store.get(`machine-licences/${NEW}`), ID);
  assert.equal(await store.get(`machine-licences/${OLD}`), null);

  // The new computer still has the old file: its next heartbeat brings the new one, in the format servers check already.
  const first = (await beat(NEW, file, newKey)).body;
  assert.equal(verifyHeartbeatLease(first, key.publicPem), true);
  assert.deepEqual([first.status, first.withdrawnExtras, first.concurrentFlag, first.revision, first.migratedLicence], ['active', false, false, 4, now.file]);
  const second = (await beat(NEW, now.file, newKey)).body;
  assert.deepEqual([second.status, second.migratedLicence], ['active', undefined]);
  // Another key on the new computer's id gets nothing.
  assert.equal((await beat(NEW, file, clientKey())).status, 403);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await beat(NEW, now.file, newKey);

  // The old computer hears it signed, with a lower revision than the new computer's.
  const old = (await beat(OLD, file, oldKey)).body;
  assert.equal(verifyHeartbeatLease(old, key.publicPem), true);
  assert.deepEqual([old.status, old.withdrawnExtras, old.revision, old.migratedLicence], ['withdrawn-extras', true, 3, undefined]);
  assert.ok(old.noticeEn && old.noticeVi && old.noticeEn !== old.noticeVi);
  assert.equal((await views())[0].waiting.length, 0, 'the old computer does not wait');

  const log = await audit();
  assert.deepEqual(log.map((e) => [e.action, e.by, e.licenceId, e.accountId, e.from, e.to]), [['confirmed', 'host', ID, 'acc-owner-1', OLD, NEW]]);
});

test('signed out: the page is the sign-in that comes back here, the API says so', async (t) => {
  const { store } = await world(t);
  const out = await (await accountFn(new Request(PAGE))).text();
  assert.match(out, /const NEXT_PATH = "\/account\?confirm=computer"/);
  assert.match(out, /confirm your computer/);
  assert.equal((await accountFn(new Request(API))).status, 401);
  assert.equal((await press('', 'a'.repeat(32))).status, 401);
  const signedIn = await (await accountFn(new Request(PAGE, { headers: { cookie: await cookieOf(store, 'acc-owner-1') } }))).text();
  assert.match(signedIn, /This is my computer now/);
  assert.match(signedIn, /Đây là máy của tôi/);
});

test('the request must come from the page itself and name a waiting computer', async (t) => {
  const { store, file, refTo, licenceNow } = await world(t);
  await beat(NEW, file, clientKey());
  const ref = await refTo();
  const cookie = await cookieOf(store, 'acc-owner-1');
  assert.equal((await press(cookie, ref, { Origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await press(cookie, ref, {})).status, 403);
  assert.equal(passesAccountCsrf(new Request(API, { method: 'POST', headers: { Origin: 'https://hnmo.au' } })), true);
  assert.equal((await press(cookie, NEW)).status, 400);
  assert.equal(((await (await press(cookie, 'a'.repeat(32))).json()) as { result: string }).result, 'changed');
  assert.equal((await accountFn(new Request(API, { method: 'POST', headers: { Origin: 'https://hnmo.au', cookie }, body: '{' }))).status, 400);
  assert.equal((await accountFn(new Request(API, { method: 'POST', headers: { Origin: 'https://hnmo.au', cookie }, body: 'null' }))).status, 400);
  assert.equal((await licenceNow()).machine, OLD);
});

test('only the account of the licence sees or confirms its computers', async (t) => {
  const { store, file, refTo, views, licenceNow } = await world(t);
  await beat(NEW, file, clientKey());
  const ref = await refTo();
  assert.deepEqual(await views('acc-other-1'), []);
  const answer = (await (await press(await cookieOf(store, 'acc-other-1'), ref)).json()) as { result: string; licences: unknown[] };
  assert.deepEqual([answer.result, answer.licences], ['changed', []]);
  assert.equal((await licenceNow()).machine, OLD);
});

test('two presses at once, or two computers at once, give one result', async (t) => {
  const { store, file, refTo, views, licenceNow, audit, record } = await world(t);
  await beat(NEW, file, clientKey());
  const ref = await refTo();
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => confirmComputer(store, 'acc-owner-1', ref))), ['done', 'done', 'done']);
  assert.equal((await licenceNow()).revision, 4);
  assert.equal((await audit()).length, 1);
  assert.equal(await confirmComputer(store, 'acc-owner-1', ref), 'done', 'a later repeat says the same');
  assert.equal((await licenceNow()).revision, 4);

  await store.delete(`computer-confirm/${ID}`);
  const file2 = (await licenceNow()).file;
  await beat(OLD, file2, clientKey());
  await beat(THIRD, file2, clientKey());
  const refs = (await views())[0].waiting.map((w) => w.ref);
  assert.equal(refs.length, 2);
  const results = await Promise.all(refs.map((r) => confirmComputer(store, 'acc-owner-1', r)));
  assert.deepEqual(results.sort(), ['changed', 'done']);
  assert.equal((await licenceNow()).revision, 5);
  assert.equal((await record()).open, null, 'the other press does not become a request');
});

test('a second time in 90 days waits for the owner, who approves or refuses in the console', async (t) => {
  const { store, file, refTo, views, licenceNow, audit } = await world(t);
  await beat(NEW, file, clientKey());
  assert.equal(await confirmComputer(store, 'acc-owner-1', await refTo()), 'done');
  const thirdKey = clientKey();
  await beat(THIRD, (await licenceNow()).file, thirdKey);
  assert.equal((await views())[0].asksOwner, true);
  const ref = await refTo();
  assert.equal(await confirmComputer(store, 'acc-owner-1', ref), 'owner');
  assert.equal(await confirmComputer(store, 'acc-owner-1', ref), 'owner');
  assert.equal((await licenceNow()).machine, NEW, 'nothing changes before the answer');
  assert.equal((await views())[0].waiting[0].state, 'owner');

  const { send, sendWithoutDevice } = await consoleApi();
  type Shown = { computerConfirm: { ownerOnly: boolean; open: { id: string; licence: string; from: string; to: string }[]; audit: unknown[] } };
  const state = (await (await send('state')).json()) as Shown;
  assert.equal(JSON.stringify(state.computerConfirm).includes(thirdKey.spki), false);
  const [open] = state.computerConfirm.open;
  assert.deepEqual([state.computerConfirm.open.length, open.licence, open.from, open.to], [1, ID, NEW, THIRD]);
  assert.equal((await sendWithoutDevice('confirm-computer', { licence: ID, id: open.id, decision: 'approve' })).status, 403);
  assert.equal((await send('confirm-computer', { licence: ID, id: open.id, decision: 'maybe' })).status, 400);
  assert.equal((await send('confirm-computer', { licence: ID, id: open.id, decision: 'refuse' })).status, 200);
  assert.equal((await send('confirm-computer', { licence: ID, id: open.id, decision: 'approve' })).status, 409, 'answered once');
  assert.equal((await views())[0].waiting[0].state, 'refused');
  assert.equal(await confirmComputer(store, 'acc-owner-1', ref), 'refused');
  assert.equal((await licenceNow()).machine, NEW);

  // Another computer, approved this time.
  const fourth = '0123456789abcdef', fourthKey = clientKey();
  await beat(fourth, (await licenceNow()).file, fourthKey);
  const next = (await views())[0].waiting.find((w) => w.state === 'ready')!;
  assert.equal(await confirmComputer(store, 'acc-owner-1', next.ref), 'owner');
  const waiting = ((await (await send('state')).json()) as Shown).computerConfirm.open[0];
  assert.equal((await send('confirm-computer', { licence: ID, id: waiting.id, decision: 'approve' })).status, 200);
  assert.equal((await licenceNow()).machine, fourth);
  assert.ok((await beat(fourth, file, fourthKey)).body.migratedLicence, 'also with the file of the first computer');
  assert.deepEqual((await audit()).map((e) => e.action), ['approved', 'asked', 'refused', 'asked', 'confirmed']);
});

test('after 90 days the host confirms alone again', async (t) => {
  const { store, file, refTo, licenceNow, record } = await world(t);
  await beat(NEW, file, clientKey());
  await confirmComputer(store, 'acc-owner-1', await refTo());
  await beat(THIRD, (await licenceNow()).file, clientKey());
  await store.setJSON(`computer-confirm/${ID}`, { ...(await record()), selfAt: new Date(Date.now() - 91 * DAY).toISOString() });
  assert.equal(await confirmComputer(store, 'acc-owner-1', await refTo()), 'done');
  assert.equal((await licenceNow()).machine, THIRD);
});

test('with the owner\'s switch on, every confirmation waits for the owner', async (t) => {
  const { store, file, refTo, views, licenceNow, audit } = await world(t);
  const { send, sendWithoutDevice } = await consoleApi();
  assert.equal((await sendWithoutDevice('confirm-computer-switch', { ownerOnly: true })).status, 403);
  assert.equal((await send('confirm-computer-switch', { ownerOnly: 'yes' })).status, 400);
  assert.equal((await send('confirm-computer-switch', { ownerOnly: true })).status, 200);
  await beat(NEW, file, clientKey());
  assert.equal((await views())[0].asksOwner, true);
  assert.equal(await confirmComputer(store, 'acc-owner-1', await refTo()), 'owner');
  assert.equal((await licenceNow()).machine, OLD);
  await saveOwnerOnly(store, false, 'device');
  assert.deepEqual((await audit()).map((e) => [e.action, e.ownerOnly]), [['switch', false], ['asked', undefined], ['switch', true]]);
});

test('the same computer with a new key is confirmed too, but not while the old key still reports', async (t) => {
  const { store, file, oldKey, views, refTo, licenceNow, record } = await world(t);
  const newKey = clientKey();
  assert.equal((await beat(OLD, file, newKey)).body.error, 'proof-key-mismatch');
  assert.deepEqual((await views())[0].waiting.map((w) => w.same), [true]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await beat(OLD, file, oldKey);
  assert.equal((await views())[0].waiting.length, 0);

  await store.delete(`licence-boots/${ID}`);
  assert.equal(await confirmComputer(store, 'acc-owner-1', await refTo()), 'done');
  assert.deepEqual((await licenceNow()).clientPubKeySpki, { [OLD]: newKey.spki });
  assert.equal(await store.get(`machine-licences/${OLD}`), ID);
  assert.deepEqual((await record()).retired, []);
  assert.equal((await beat(OLD, file, newKey)).body.status, 'active');
  assert.equal((await beat(OLD, file, oldKey)).status, 403);
});

test('a withdrawn, ended or changed licence is not moved, and the try is not counted', async (t) => {
  const { store, file, refTo, views, licenceNow, record } = await world(t);
  await beat(NEW, file, clientKey());
  const ref = await refTo();
  const licence = await licenceNow();
  await store.setJSON(`licences/${ID}`, { ...licence, revoked: new Date().toISOString() });
  assert.deepEqual(await views(), []);
  assert.equal(await confirmComputer(store, 'acc-owner-1', ref), 'changed');
  await store.setJSON(`licences/${ID}`, { ...licence, expires: '2020-01-01' });
  assert.equal(await confirmComputer(store, 'acc-owner-1', ref), 'changed');

  // Decided, then the licence went to another computer before the decision was carried out.
  await store.setJSON(`licences/${ID}`, { ...licence, machine: THIRD });
  const at = new Date().toISOString();
  const waiting = (await record()).waiting[0];
  await store.setJSON(`computer-confirm/${ID}`, { ...(await record()), selfAt: at, done: { machine: NEW, pubKey: waiting.pubKey, id: 'd1', from: OLD, accountId: 'acc-owner-1', at, by: 'host', ref, applied: false } });
  assert.equal(await finish(store, ID), false);
  assert.deepEqual([(await record()).done, (await record()).selfAt, (await licenceNow()).machine], [null, null, THIRD]);
});

test('a confirmation that was interrupted is finished by the next look at the page', async (t) => {
  const { store, file, refTo, views, licenceNow, record, audit } = await world(t);
  await beat(NEW, file, clientKey());
  const at = new Date().toISOString();
  const { pubKey } = (await record()).waiting[0];
  await store.setJSON(`computer-confirm/${ID}`, { ...(await record()), selfAt: at, done: { machine: NEW, pubKey, id: 'd2', from: OLD, accountId: 'acc-owner-1', at, by: 'host', ref: await refTo(), applied: false } });
  assert.equal((await views())[0].done?.name, 'May moi');
  assert.deepEqual([(await licenceNow()).machine, (await licenceNow()).revision, (await audit()).length], [NEW, 4, 1]);
});

test('only computers that prove themselves with the licence\'s own file wait, and not for long', async (t) => {
  const { store, key, file, views, record } = await world(t);
  const foreign = signLicence({ licensee: 'x', maxPlayers: 1, expires: null, machine: OLD, issued: new Date().toISOString(), id: ID, revision: 9 }, privatePem(makeLicenceKey()));
  assert.equal((await beat(NEW, foreign, clientKey())).status, 403);
  const elsewhere = signLicence({ licensee: 'x', maxPlayers: 1, expires: null, machine: THIRD, issued: new Date().toISOString(), id: ID, revision: 1 }, privatePem(key));
  assert.equal((await beat(NEW, elsewhere, clientKey())).status, 403);
  assert.equal(await record(), null);
  for (let i = 0; i < 12; i++) await beat('00000000000000' + String(i).padStart(2, '0'), file, clientKey());
  assert.equal((await record()).waiting.length, 8);
  assert.equal((await views('acc-owner-1', new Date(Date.now() + 15 * DAY)))[0].waiting.length, 0);
  await store.delete(`computer-confirm/${ID}`);
});

test('a licence that moved from a computer-name id before: its own computer stays confirmed and a new one can be', async (t) => {
  const { file, refTo, key, oldKey, licenceNow } = await world(t, { legacyRetired: true, migratedFromLegacy: NAMED, migratedToMachine: OLD, migratedAt: '2026-12-20T00:00:00Z' });
  // Servers keep sending the old id of the computer, also after the move.
  assert.equal((await beat(OLD, file, oldKey, NAMED)).body.status, 'active');
  const newKey = clientKey();
  assert.equal((await beat(NEW, file, newKey, NAMED)).body.error, 'machine-mismatch');
  assert.equal(await confirmComputer((await import('../netlify/lib/hub.mts')).hub(), 'acc-owner-1', await refTo()), 'done');
  const lease = (await beat(NEW, file, newKey, NAMED)).body;
  assert.equal(verifyHeartbeatLease(lease, key.publicPem), true);
  assert.deepEqual([lease.status, lease.migratedLicence], ['active', (await licenceNow()).file]);
  assert.equal((await beat(NEW, (await licenceNow()).file, newKey, NAMED)).body.status, 'active');
  assert.equal((await beat(OLD, file, oldKey, NAMED)).body.status, 'withdrawn-extras');
});

test('the page has both languages, no plan wording and no ids; the console shows waiting computers first', () => {
  const page = confirmComputerPage({ maskedEmail: 'h***@example.com' });
  assert.doesNotMatch(page, /server-plan|Server plan|Gói máy chủ|10 players|10 người|free trial|paid|trả phí|github/i);
  const script = page.match(/<script>([\s\S]*?)<\/script>/)![1];
  new Function(script);
  const texts = new Function(script.slice(script.indexOf('const S ='), script.indexOf('const list =')) + 'return S;')() as Record<string, Record<string, string>>;
  assert.deepEqual(Object.keys(texts.en), Object.keys(texts.vi));
  for (const key of ['done', 'owner', 'refused']) assert.notEqual(texts.en[key], texts.vi[key]);
  const html = consolePage('/c/x');
  assert.match(html, /el\('div', \{\}, newComputersBox\(\), el\('h2', \{ text: t\('requests'\)/);
  assert.ok(html.indexOf("say('homeComputers'") < html.indexOf("say('homeRequests'"));
});
