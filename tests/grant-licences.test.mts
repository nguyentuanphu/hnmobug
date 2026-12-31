// The owner gives licences from the console: one host or many at once (24 Dec 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { sydneyDay } from '../netlify/lib/day.mts';
import { licenceKeys, useStoreForTests, type LicenceRecord } from '../netlify/lib/hub.mts';
import { makeLicenceKey } from '../netlify/lib/keys.mts';
import { checkLicence } from '../netlify/lib/license.mts';
import { activeLicence } from '../netlify/lib/shop.mts';
import consoleFn from './confirmed-console.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ??= 'grant-test-secret-0123456789abcdef0123456789';
process.env.SESSION_SECRET ??= 'grant-test-session-0123456789abcdef012345678';
process.env.CONSOLE_SLUG ??= 'grant-test-slug-0123456789';
const CTX = { ip: '198.51.100.7', geo: { country: { code: 'AU' } } } as never;
const A = 'a1a1a1a1a1a1a1a1', B = 'b2b2b2b2b2b2b2b2', C = 'c3c3c3c3c3c3c3c3';
const GRANT = { package: 'standard-year', maxPlayers: 200, expires: null as string | null, folders: 1, seasons: ['s6', 's9'], features: ['payments-vip'] };

async function setup(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => { useStoreForTests(null as never); usePurgerForTests(null as never); });
  await store.setJSON('keys/licence', makeLicenceKey());
  await store.setJSON('devices/dev1', { id: 'dev1' });
  const token = signSession({ d: 'dev1', exp: Date.now() + 3600_000 });
  const cookie = `hnmo_session=${token}; hnmo_device=${token}`;
  const call = async (action: string, body: unknown) => {
    const res = await consoleFn(new Request(`https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Console': '1', Cookie: cookie }, body: JSON.stringify(body) }), CTX);
    return { status: res.status, body: await res.json() as { error?: string; results: { machine: string; state: string; less: boolean; waiting?: boolean; licence?: string; now: { maxPlayers: number } | null }[] } };
  };
  const ask = async (machine: string) => {
    const token2 = machine.repeat(3).slice(0, 43);
    const res = await requestFn(new Request('https://hnmo.au/api/request', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine, version: '1.0.8', name: 'Host ' + machine.slice(0, 2), contact: 'x@example.com', players: 50, message: '', token: token2 }) }), CTX);
    const out = await res.json() as { request?: string; error?: string };
    assert.ok(out.request, JSON.stringify(out));
    return async () => (await (await requestFn(new Request('https://hnmo.au/api/licence', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine, request: out.request, token: token2 }) }), CTX)).json()) as { status: string; licence?: string };
  };
  const signed = async (file: string) => { const l = checkLicence(file, sydneyDay(), await licenceKeys(store)); assert.equal(l.valid, true); return l; };
  return { store, call, ask, signed };
}

test('two hosts at once: the one that asked gets it on its next question, the other with its next request', async (t) => {
  const { store, call, ask, signed } = await setup(t);
  const pollA = await ask(A);
  assert.equal((await pollA()).status, 'open');
  const { status, body } = await call('grant-licences', { machines: [A, B, A], grant: GRANT, batch: 'batch-0001' });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.results.map((r) => [r.machine, r.state, r.waiting]), [[A, 'given', false], [B, 'given', true]]);

  const answerA = await pollA();
  assert.equal(answerA.status, 'issued');
  const fileA = await signed(answerA.licence!);
  assert.equal((fileA as unknown as { maxPlayers: number }).maxPlayers, 200);
  const pollB = await ask(B);
  const answerB = await pollB();
  assert.equal(answerB.status, 'issued');
  await signed(answerB.licence!);
  assert.notEqual(answerA.licence, answerB.licence);
  assert.equal((await activeLicence(store, B))?.machine, B);
});

test('the same press twice gives one licence, and a later one changes it instead of adding a second', async (t) => {
  const { store, call } = await setup(t);
  const first = await call('grant-licences', { machines: [A], grant: GRANT, batch: 'batch-0001' });
  const again = await call('grant-licences', { machines: [A], grant: GRANT, batch: 'batch-0001' });
  assert.equal(again.body.results[0].licence, first.body.results[0].licence);
  assert.equal((await activeLicence(store, A))?.revision, 1);
  const more = await call('grant-licences', { machines: [A], grant: { ...GRANT, maxPlayers: 500, folders: 3 }, batch: 'batch-0002' });
  assert.equal(more.body.results[0].licence, first.body.results[0].licence);
  const now = await activeLicence(store, A);
  assert.equal(now?.revision, 2);
  assert.equal(now?.maxPlayers, 500);
  assert.equal(now?.folders, 3);
  assert.equal((await store.list({ prefix: 'licences/' })).blobs.length, 1);
});

test('a licence issued by hand is changed too, and its host gets the new file with the next request', async (t) => {
  const { store, call, ask } = await setup(t);
  const poll = await ask(A);
  const req = (await store.list({ prefix: 'requests/' })).blobs[0].key.slice('requests/'.length);
  const issued = await call('issue', { request: req, licensee: 'HN', maxPlayers: 50, expires: null, machine: A }) as unknown as { body: { licence: LicenceRecord } };
  assert.equal((await poll()).status, 'issued');
  const given = await call('grant-licences', { machines: [A], grant: GRANT, batch: 'batch-0003' });
  assert.equal(given.body.results[0].licence, issued.body.licence.id);
  assert.equal(given.body.results[0].waiting, true);
  const next = await (await ask(A))();
  assert.equal(next.status, 'issued');
  assert.notEqual(next.licence, issued.body.licence.file);
});

test('preview writes nothing and names the hosts that would get less; a withdrawn licence is never brought back', async (t) => {
  const { store, call } = await setup(t);
  const made = await call('grant-licences', { machines: [A], grant: GRANT, batch: 'batch-0001' });
  const before = (await store.list()).blobs.length;
  const look = await call('grant-licences', { machines: [A, C], grant: { ...GRANT, maxPlayers: 20 }, preview: true });
  assert.deepEqual(look.body.results.map((r) => [r.machine, r.less, r.now?.maxPlayers ?? null]), [[A, true, 200], [C, false, null]]);
  const same = await call('grant-licences', { machines: [A], grant: GRANT, preview: true });
  assert.equal(same.body.results[0].less, false);
  assert.equal((await store.list()).blobs.length, before);
  await call('revoke', { licence: made.body.results[0].licence });
  const fresh = await call('grant-licences', { machines: [A], grant: GRANT, batch: 'batch-0004' });
  assert.equal(fresh.body.results[0].state, 'given');
  assert.notEqual(fresh.body.results[0].licence, made.body.results[0].licence);
  assert.ok(((await store.get(`licences/${made.body.results[0].licence}`, { type: 'json' })) as LicenceRecord).revoked);
});

test('wrong input changes nothing', async (t) => {
  const { store, call } = await setup(t);
  // The owner's record gets a line for each important action, also for a refused one; nothing else may appear.
  const entries = async () => (await store.list()).blobs.filter((b) => b.key !== 'audit/owner-console').length;
  const before = await entries();
  for (const body of [
    { machines: [], grant: GRANT, batch: 'batch-0001' }, { machines: ['nope'], grant: GRANT, batch: 'batch-0001' },
    { machines: [A], grant: { ...GRANT, maxPlayers: 0 }, batch: 'batch-0001' }, { machines: [A], grant: { ...GRANT, seasons: [] }, batch: 'batch-0001' },
    { machines: [A], grant: { ...GRANT, expires: '2020-01-01' }, batch: 'batch-0001' }, { machines: [A], grant: { ...GRANT, expires: '2027-02-31' }, batch: 'batch-0001' },
    { machines: [A], grant: { ...GRANT, folders: 51 }, batch: 'batch-0001' }, { machines: [A], grant: GRANT, batch: '' },
  ]) assert.equal((await call('grant-licences', body)).status, 400, JSON.stringify(body));
  assert.equal(await entries(), before);
});

test('a host that bought more since the question keeps it', async (t) => {
  const { store, call } = await setup(t);
  await call('grant-licences', { machines: [A], grant: GRANT, batch: 'batch-0001' });
  const look = await call('grant-licences', { machines: [A], grant: { ...GRANT, maxPlayers: 250 }, preview: true });
  const now = look.body.results[0].now as unknown as { id: string; revision: number };
  await call('grant-licences', { machines: [A], grant: { ...GRANT, maxPlayers: 300, folders: 2 }, batch: 'batch-0002' });
  const press = await call('grant-licences', { machines: [A], grant: { ...GRANT, maxPlayers: 250 }, batch: 'batch-0003', seen: { [A]: `${now.id}:${now.revision}` } });
  assert.equal(press.body.results[0].state, 'error');
  assert.equal((press.body.results[0] as unknown as { error: string }).error, 'licence-changed');
  assert.equal((await activeLicence(store, A))?.maxPlayers, 300);
});

test('two presses at the same moment make one licence', async (t) => {
  const { store, call } = await setup(t);
  const both = await Promise.all(['batch-0001', 'batch-0002'].map((batch) => call('grant-licences', { machines: [A], grant: GRANT, batch, seen: { [A]: '' } })));
  assert.equal(both.filter((r) => r.body.results[0].state === 'given').length, 1);
  assert.equal((await store.list({ prefix: 'licences/' })).blobs.length, 1);
});

test('a waiting licence that has ended is not handed out: the request stays open', async (t) => {
  const { store, call, ask } = await setup(t);
  const made = await call('grant-licences', { machines: [A], grant: GRANT, batch: 'batch-0001' });
  const key = `licences/${made.body.results[0].licence}`;
  await store.setJSON(key, { ...(await store.get(key, { type: 'json' })) as LicenceRecord, expires: '2026-01-01' });
  assert.equal((await (await ask(A))()).status, 'open');
});

test('the requests are read once however many hosts there are, and the audit entry comes first', async (t) => {
  const { store, call } = await setup(t);
  for (let i = 0; i < 20; i++) await store.setJSON(`requests/r${i}`, { id: `r${i}`, at: '2026-12-24T00:00:00Z', machine: (i + 16).toString(16).repeat(8), status: 'open' });
  let reads = 0;
  const get = store.get.bind(store);
  store.get = ((key: string, o: never) => { if (key.startsWith('requests/')) reads++; return get(key, o); }) as typeof store.get;
  const machines = Array.from({ length: 10 }, (_, i) => (i + 160).toString(16).repeat(8));
  const { body } = await call('grant-licences', { machines, grant: { ...GRANT, package: '' }, batch: 'batch-0001' });
  assert.ok(body.results.every((r) => r.state === 'given'));
  assert.ok(reads <= 40, String(reads));
  const audit = (await store.list({ prefix: 'audit/grant-' })).blobs;
  assert.equal(audit.length, 1);
  assert.equal(((await store.get(audit[0].key, { type: 'json' })) as { results: unknown[] }).results.length, 10);
  assert.equal(((await store.get(`licences/${body.results[0].licence}`, { type: 'json' })) as { package: string }).package, 'console');
});

test('a new request is told to ask again within the hour, an old one every six hours', async () => {
  const { pollInfo } = await import('../netlify/lib/shop.mts');
  const now = new Date('2026-12-24T00:00:00Z');
  const request = (hours: number) => ({ id: 'r', at: new Date(now.getTime() - hours * 3600_000).toISOString(), status: 'open' }) as never;
  assert.equal((await pollInfo(memoryStore() as never, request(1), now)).retryAfterSeconds, 3300);
  assert.equal((await pollInfo(memoryStore() as never, request(7), now)).retryAfterSeconds, 21_600);
});

test('a linked server fetches what it was given without a request; nobody else gets it', async (t) => {
  const { store, call, signed } = await setup(t);
  const { createSession } = await import('../netlify/lib/accounts.mts');
  const { recordMachineAccountLink, unlinkHostLink } = await import('../netlify/lib/host-links.mts');
  const portalFn = (await import('../netlify/functions/account-portal.mts')).default;
  const day = 86_400_000;
  const token = async (id: string) => {
    await store.setJSON(`accounts/${id}`, { id });
    return (await createSession(store, id, 'server' as never, '198.51.100.7')).bearerToken;
  };
  const [owner, other] = [await token('acc-owner'), await token('acc-other')];
  const fetchIt = async (bearer: string | null, body: unknown = { machine: A }) => {
    const res = await portalFn(new Request('https://hnmo.au/api/account/host-licence', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HNMO-Account': '1', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) }), CTX);
    return { status: res.status, body: await res.json() as { state?: string; licence?: string; revision?: number; id?: string } };
  };
  const link = (accountId: string, at: number) => recordMachineAccountLink(store, { machine: A, accountId, method: 'google', purpose: 'account' }, new Date(at));

  assert.equal((await fetchIt(null)).status, 403, 'neither signed in nor from the site');
  assert.equal((await fetchIt(owner)).status, 409, 'not linked');
  assert.equal((await fetchIt(owner, null)).status, 400);
  await link('acc-owner', Date.now() - day);
  assert.equal((await fetchIt(other)).status, 409, 'linked to somebody else');
  assert.equal((await fetchIt(owner)).body.state, 'none');

  // The owner sees which account gets it; when that changes before the press, nothing is given.
  const look = (await call('grant-licences', { machines: [A, B], grant: GRANT, preview: true })).body.results as unknown as { account: { id: string } | null }[];
  assert.deepEqual(look.map((r) => r.account?.id ?? null), ['acc-owner', null]);
  assert.equal((await call('grant-licences', { machines: [A], grant: GRANT, batch: 'batch-0000', accounts: { [A]: 'acc-other' } })).body.results[0].state, 'error');
  assert.equal((await fetchIt(owner)).body.state, 'none');

  await call('grant-licences', { machines: [A], grant: GRANT, batch: 'batch-0001', accounts: { [A]: 'acc-owner' } });
  const first = (await fetchIt(owner)).body;
  assert.equal(first.state, 'new');
  assert.equal((await signed(first.licence!) as unknown as { maxPlayers: number }).maxPlayers, 200);
  const have = { machine: A, haveId: first.id, haveRevision: first.revision };
  assert.deepEqual([(await fetchIt(owner, have)).body.state, (await fetchIt(owner, have)).body.licence], ['current', undefined]);

  // The owner changes the plan: the next question brings it.
  await call('grant-licences', { machines: [A], grant: { ...GRANT, maxPlayers: 500 }, batch: 'batch-0002' });
  const next = (await fetchIt(owner, have)).body;
  assert.deepEqual([next.state, next.id, next.revision], ['new', first.id, 2]);

  // Another account takes the computer: it never gets the first one's licence, not even after a later change.
  await unlinkHostLink(store, 'acc-owner', A, new Date());
  assert.equal((await fetchIt(owner)).status, 409);
  await link('acc-other', Date.now() - day);
  assert.equal((await fetchIt(other)).body.state, 'other-account');
  await call('grant-licences', { machines: [A], grant: { ...GRANT, maxPlayers: 600 }, batch: 'batch-0003' });
  const taken = (await fetchIt(other)).body;
  assert.deepEqual([taken.state, taken.licence], ['other-account', undefined]);
  const seen = (await call('grant-licences', { machines: [A], grant: GRANT, preview: true })).body.results as unknown as { account: unknown; otherAccount: boolean }[];
  assert.deepEqual([seen[0].account, seen[0].otherAccount], [null, true]);
});

test('a linked server keeps its sign-in as long as it asks; an ended one never comes back', async (t) => {
  const { store } = await setup(t);
  const { ACCOUNT_SESSION_DAYS, createSession, readAuthenticatedAccount } = await import('../netlify/lib/accounts.mts');
  const { renewSession } = await import('../netlify/lib/server-sessions.mts');
  const { recordMachineAccountLink } = await import('../netlify/lib/host-links.mts');
  const portalFn = (await import('../netlify/functions/account-portal.mts')).default;
  const day = 86_400_000;
  await store.setJSON('accounts/acc-1', { id: 'acc-1' });
  await recordMachineAccountLink(store, { machine: A, accountId: 'acc-1', method: 'google', purpose: 'account' }, new Date(Date.now() - 40 * day));
  const bearer = (token: string) => new Request('https://hnmo.au/api/account/host-licence', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-HNMO-Account': '1', Authorization: `Bearer ${token}` }, body: JSON.stringify({ machine: A }) });
  const ask = async (token: string) => (await (await portalFn(bearer(token), CTX)).json()) as { ok?: boolean; accountToken?: string };

  const fresh = await createSession(store, 'acc-1', 'desktop', '198.51.100.7');
  assert.equal((await ask(fresh.bearerToken)).accountToken, undefined, 'the first half: nothing to renew');

  const old = await createSession(store, 'acc-1', 'desktop', '198.51.100.7', new Date(Date.now() - 20 * day));
  const { accountToken } = await ask(old.bearerToken);
  assert.ok(accountToken && accountToken !== old.bearerToken);
  const later = new Date(Date.now() + 29 * day);
  assert.equal((await readAuthenticatedAccount(bearer(accountToken), store, later))?.account.id, 'acc-1');
  assert.equal(await readAuthenticatedAccount(bearer(old.bearerToken), store, later), null, 'the old token keeps its own end');
  assert.equal(await readAuthenticatedAccount(bearer(accountToken), store, new Date(Date.now() + (ACCOUNT_SESSION_DAYS + 1) * day)), null);

  // Signed out between the reading and the renewal.
  const auth = await readAuthenticatedAccount(bearer(accountToken), store, later);
  await store.delete(`account-sessions/${old.session.id}`);
  assert.equal(await renewSession(store, auth!, A, later), null);
  assert.equal(await store.get(`account-sessions/${old.session.id}`, { type: 'json' }), null);
});

test('a licence without an account is not handed to whoever links the computer', async (t) => {
  const { store, call } = await setup(t);
  const { licenceForLinkedHost } = await import('../netlify/lib/shop.mts');
  const { recordMachineAccountLink } = await import('../netlify/lib/host-links.mts');
  await call('grant-licences', { machines: [B], grant: GRANT, batch: 'batch-0001' });
  await recordMachineAccountLink(store, { machine: B, accountId: 'acc-late', method: 'google', purpose: 'account' }, new Date(0));
  assert.deepEqual(await licenceForLinkedHost(store, { machine: B, accountId: 'acc-late' }, null), { state: 'other-account' });

  // Given again after the link: now it is meant for that account.
  await call('grant-licences', { machines: [B], grant: { ...GRANT, maxPlayers: 300 }, batch: 'batch-0002' });
  assert.equal((await licenceForLinkedHost(store, { machine: B, accountId: 'acc-late' }, null)).state, 'new');
});

test('a server asks for a licence with its account only; the owner reads the address, and the licence belongs to the account', async (t) => {
  const { store, call } = await setup(t);
  const { createSession, upsertVerifiedAccount } = await import('../netlify/lib/accounts.mts');
  const { recordMachineAccountLink } = await import('../netlify/lib/host-links.mts');
  const day = 86_400_000;
  const account = await upsertVerifiedAccount(store as never, { email: 'host.one@example.com', method: 'google', googleSub: 'g-1' });
  const bearer = (await createSession(store as never, account.id, 'server' as never, '198.51.100.7')).bearerToken;
  const askWith = async (machine: string, authorization: string) => {
    const res = await requestFn(new Request('https://hnmo.au/api/request', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HNMO-Account': '1', Authorization: authorization },
      body: JSON.stringify({ machine, version: '1.0.9', name: 'HNMO host', contact: '', players: 0, message: '', token: 't'.repeat(32) }) }), CTX);
    return { status: res.status, body: await res.json() as { request?: string } };
  };
  assert.equal((await askWith(A, 'Bearer wrong')).status, 401);
  assert.equal((await askWith(A, `Bearer ${bearer}`)).status, 409, 'this computer is not linked to the account');
  const link = (machine: string, accountId: string, at: number) => recordMachineAccountLink(store, { machine, accountId, method: 'google', purpose: 'account' }, new Date(at));
  await link(A, account.id, Date.now() - day);
  const asked = await askWith(A, `Bearer ${bearer}`);
  assert.equal(asked.status, 200);

  const session = signSession({ d: 'dev1', exp: Date.now() + 3600_000 });
  const listed = await consoleFn(new Request(`https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/state`, { headers: { 'X-Console': '1', Cookie: `hnmo_session=${session}; hnmo_device=${session}` } }), CTX);
  const state = await listed.json() as { requests: { id: string; accountId?: string; accountEmail?: string; tokenHash?: string }[] };
  assert.deepEqual(state.requests.map((r) => [r.id, r.accountId, r.accountEmail, r.tokenHash]), [[asked.body.request, account.id, 'host.one@example.com', undefined]]);

  // The question before a grant names the address, not a code; a licence of another account is told apart from "not linked".
  type Look = { account: { email: string } | null; otherAccount: boolean }[];
  const look = async () => (await call('grant-licences', { machines: [A], grant: GRANT, preview: true })).body.results as unknown as Look;
  assert.equal((await look())[0].account?.email, 'host.one@example.com');
  const issued = await call('issue', { request: asked.body.request, licensee: 'Host One', maxPlayers: 50, machine: A });
  assert.equal((issued.body as unknown as { licence: { accountId?: string } }).licence.accountId, account.id);
  await call('grant-licences', { machines: [B], grant: GRANT, batch: 'batch-0001' });
  assert.deepEqual((await call('grant-licences', { machines: [B], grant: GRANT, preview: true })).body.results.map((r) => (r as unknown as Look[0]).otherAccount), [false]);
});

test('a switch of the console comes with the licence, or alone for a server without an account', async (t) => {
  const { store, call } = await setup(t);
  const { default: portalFn } = await import('../netlify/functions/account-portal.mts');
  const { default: policyFn } = await import('../netlify/functions/host-policy.mts');
  const { createSession } = await import('../netlify/lib/accounts.mts');
  const { recordMachineAccountLink } = await import('../netlify/lib/host-links.mts');
  const post = (path: string, body: unknown, headers = {}) => new Request('https://hnmo.au' + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  type Answer = { featurePolicy: { machine: string; folderLimitEnforced: boolean; signature?: string }; retryAfterSeconds: number };

  await store.setJSON('accounts/acc-1', { id: 'acc-1' });
  await recordMachineAccountLink(store, { machine: A, accountId: 'acc-1', method: 'google', purpose: 'account' }, new Date(Date.now() - 86_400_000));
  const { bearerToken } = await createSession(store, 'acc-1', 'desktop', '198.51.100.7');
  const linked = async () => (await (await portalFn(post('/api/account/host-licence', { machine: A }, { 'X-HNMO-Account': '1', Authorization: `Bearer ${bearerToken}` }), CTX)).json()) as Answer;
  const offline = async () => (await (await policyFn(post('/api/host-policy', { machine: B }), CTX)).json()) as Answer;

  for (const enforce of [true, false]) {
    assert.equal((await call('limits-enforce', { enforce })).status, 200);
    for (const [answer, machine] of [[await linked(), A], [await offline(), B]] as const) {
      assert.deepEqual([answer.featurePolicy.machine, answer.featurePolicy.folderLimitEnforced, answer.retryAfterSeconds], [machine, enforce, 86_400]);
      assert.ok(answer.featurePolicy.signature);
    }
  }
  assert.equal((await policyFn(post('/api/host-policy', null), CTX)).status, 400);
});

test('servers learn from one cached answer that something changed for them', async (t) => {
  const { store, call } = await setup(t);
  const { default: markFn } = await import('../netlify/functions/host-mark.mts');
  const { machineMark } = await import('../netlify/lib/host-mark.mts');
  const { usePurgerForTests } = await import('../netlify/lib/cdn.mts');
  const purged: string[] = [];
  usePurgerForTests(async (tags) => { purged.push(...tags); });
  t.after(() => usePurgerForTests(null));
  const read = async () => (await (await markFn(new Request('https://hnmo.au/api/host-mark'))).json()) as { all: number; machines: Record<string, number> };

  const answer = await markFn(new Request('https://hnmo.au/api/host-mark'));
  assert.match(answer.headers.get('Netlify-CDN-Cache-Control') ?? '', /durable, max-age=3600/, 'no function runs for a look');
  assert.deepEqual(await read(), { all: 0, machines: {} });

  // Reading, a preview and a refused change move nothing.
  await call('grant-licences', { machines: [A], preview: true });
  await call('grant-licences', { machines: [A] });
  assert.deepEqual([await read(), purged], [{ all: 0, machines: {} }, []]);

  assert.equal((await call('limits-enforce', { enforce: false })).status, 200);
  const first = (await read()).all;
  assert.ok(first > 0);
  assert.deepEqual(purged, ['host-mark']);

  // A change for one computer moves only its mark, and the answer names no computer.
  const { markServers } = await import('../netlify/lib/host-mark.mts');
  await markServers(store as never, [A]);
  const second = await read();
  assert.equal(second.all, first);
  assert.deepEqual(Object.keys(second.machines), [machineMark(A)]);
  assert.ok(!JSON.stringify(second).includes(A));
  assert.equal((await call('limits-enforce', { enforce: true })).status, 200);
  assert.ok((await read()).all > first);
});
