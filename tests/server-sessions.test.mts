// The sign-in of a linked server: one folder of one computer each, renewed while it is used, ended by a new sign-in or by unlinking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_COOKIE, createSession, readAuthenticatedAccount, type AccountSession } from '../netlify/lib/accounts.mts';
import { deleteHostAccount, disableHostAccount, recordMachineAccountLink, unlinkHostLink } from '../netlify/lib/host-links.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { createServerSession, SERVER_SESSIONS_PER_MACHINE } from '../netlify/lib/server-sessions.mts';
import portalFn from '../netlify/functions/account-portal.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ??= 'server-sessions-test-secret-0123456789abcdef';
const CTX = { ip: '198.51.100.7' } as never;
const A = 'a1a1a1a1a1a1a1a1', B = 'b2b2b2b2b2b2b2b2';
const F = 'f1f1f1f1f1f1f1f1', G = 'f2f2f2f2f2f2f2f2';
const DAY = 86_400_000;

async function setup(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  for (const id of ['acc-one-1', 'acc-two-2']) await store.setJSON(`accounts/${id}`, { id, emailHash: id, verifiedMethods: ['google'] });
  const link = (machine: string, accountId = 'acc-one-1') =>
    recordMachineAccountLink(store, { machine, accountId, method: 'google', purpose: 'account' }, new Date(Date.now() - 60 * DAY));
  const signIn = async (machine: string, daysAgo = 0, accountId = 'acc-one-1', folder: string | null = F) =>
    createServerSession(store, { accountId, machine, folder, clientType: 'server', ip: '198.51.100.7' }, new Date(Date.now() - daysAgo * DAY));
  const post = async (path: string, token: string, body: unknown, fn: typeof requestFn = portalFn) => {
    const res = await fn(new Request(`https://hnmo.au${path}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HNMO-Account': '1', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), CTX);
    return { status: res.status, body: await res.json() as { accountToken?: string; error?: string; rev?: number; linked?: boolean } };
  };
  const ask = (token: string, machine = A, folder: string | undefined = F) => post('/api/account/host-licence', token, { machine, folder });
  const session = async (id: string) => (await store.get(`account-sessions/${id}`, { type: 'json' })) as AccountSession | null;
  return { store, link, signIn, post, ask, session };
}

test('an answer that got lost: the old token brings a working one again', async (t) => {
  const { store, link, signIn, ask } = await setup(t);
  await link(A);
  const { bearerToken } = await signIn(A, 20);
  const lost = (await ask(bearerToken)).body.accountToken;
  assert.ok(lost);
  const again = await ask(bearerToken);
  assert.ok(again.body.accountToken, 'asked again with the old token');
  const later = new Date(Date.now() + 25 * DAY);
  const signedIn = await readAuthenticatedAccount(new Request('https://hnmo.au/', { headers: { Authorization: `Bearer ${again.body.accountToken}` } }), store, later);
  assert.equal(signedIn?.account.id, 'acc-one-1');
  assert.equal((await ask(again.body.accountToken)).body.accountToken, undefined, 'a new token is not renewed again');
});

test('two questions at once both end with a working token', async (t) => {
  const { store, link, signIn, ask } = await setup(t);
  await link(A);
  const { bearerToken } = await signIn(A, 20);

  // Both read the session before either writes it.
  const read = store.getWithMetadata.bind(store) as (key: string, options?: unknown) => Promise<unknown>;
  let waiting = 0;
  let open!: () => void;
  const both = new Promise<void>((resolve) => { open = resolve; });
  store.getWithMetadata = (async (key: string, options?: unknown) => {
    const found = await read(key, options);
    if (key.startsWith('account-sessions/') && waiting < 2) {
      if (++waiting === 2) open();
      await both;
    }
    return found;
  }) as never;
  const answers = await Promise.all([ask(bearerToken), ask(bearerToken)]);
  assert.equal(waiting, 2);
  for (const { body } of answers) {
    assert.ok(body.accountToken);
    assert.equal((await ask(body.accountToken)).status, 200);
  }
});

test("a browser's session is never renewed, neither as a cookie nor as a bearer token", async (t) => {
  const { store, link, ask, session } = await setup(t);
  await link(A);
  const web = await createSession(store, 'acc-one-1', 'web', '198.51.100.7', new Date(Date.now() - 20 * DAY));
  const asBearer = await ask(web.bearerToken);
  assert.deepEqual([asBearer.status, asBearer.body.accountToken], [200, undefined]);
  const asCookie = await portalFn(new Request('https://hnmo.au/api/account/host-licence', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', Cookie: `${ACCOUNT_COOKIE}=${web.cookieValue}` }, body: JSON.stringify({ machine: A }) }), CTX);
  assert.equal(asCookie.status, 200);
  assert.equal(((await asCookie.json()) as { accountToken?: string }).accountToken, undefined);
  assert.deepEqual(await session(web.session.id), web.session, 'nor does it last longer or get a computer');
});

test('a server session serves its own computer only, also when another one is linked to the same account', async (t) => {
  const { store, link, signIn, post, ask } = await setup(t);
  await link(A);
  await link(B);
  const { bearerToken } = await signIn(A);
  assert.equal((await ask(bearerToken, A)).status, 200);
  const folder = F;
  for (const path of ['/api/account/host-licence', '/api/account/host-link/refresh', '/api/account/unlink-server', '/api/account/link-server']) {
    const refused = await post(path, bearerToken, { machine: B, folder });
    assert.deepEqual([refused.status, refused.body.error], [403, 'other-machine'], path);
  }
  const request = await post('/api/request', bearerToken, { machine: B, version: '1.0.9', name: 'Host', contact: '', players: 0, message: '', token: 't'.repeat(32) }, requestFn);
  assert.equal(request.status, 403);
  const status = await portalFn(new Request(`https://hnmo.au/api/account/host-link?machine=${B}`, { headers: { Authorization: `Bearer ${bearerToken}` } }), CTX);
  assert.equal(status.status, 403);
  await store.setJSON('licences/L-B', { id: 'L-B', machine: B, file: '{}' });
  await store.setJSON('account-licences/acc-one-1', { licenceIds: ['L-B'] });
  const file = await portalFn(new Request('https://hnmo.au/api/account/licence/L-B', { headers: { Authorization: `Bearer ${bearerToken}` } }), CTX);
  assert.equal(file.status, 403);
});

test('a session from before gets its computer at the first use, once, and only a linked one', async (t) => {
  const { store, link, ask, session } = await setup(t);
  await link(A);
  await link(B, 'acc-two-2');
  const old = await createSession(store, 'acc-one-1', 'desktop', '198.51.100.7', new Date(Date.now() - 20 * DAY));
  assert.equal((await ask(old.bearerToken, B)).status, 409, "somebody else's computer");
  assert.equal((await session(old.session.id))?.machine, undefined);
  const first = await ask(old.bearerToken, A);
  assert.equal(first.status, 200);
  assert.ok(first.body.accountToken, 'renewed in the same answer');
  assert.equal((await session(old.session.id))?.machine, A);
  await link('c3c3c3c3c3c3c3c3');
  assert.equal((await ask(old.bearerToken, 'c3c3c3c3c3c3c3c3')).status, 403);
});

test('the first use of a new sign-in ends the older sessions of its folder and no others', async (t) => {
  const { store, link, signIn, ask, session } = await setup(t);
  await link(A);
  await link(B);
  const used = await createSession(store, 'acc-one-1', 'desktop', '198.51.100.7', new Date(Date.now() - 3 * DAY));
  const unused = await createSession(store, 'acc-one-1', 'desktop', '198.51.100.7', new Date(Date.now() - 2 * DAY));
  const web = await createSession(store, 'acc-one-1', 'web', '198.51.100.7');
  assert.equal((await ask(used.bearerToken)).status, 200);
  const [first, other] = [await signIn(A, 1), await signIn(B, 1)];
  assert.equal((await ask(used.bearerToken)).status, 200, 'the new one has not arrived yet');
  assert.equal((await ask(first.bearerToken)).status, 200);
  assert.equal((await ask(used.bearerToken)).status, 401);
  const second = await signIn(A);
  assert.equal((await ask(second.bearerToken)).status, 200);
  assert.equal((await ask(first.bearerToken)).status, 401);
  assert.equal((await ask(other.bearerToken, B)).status, 200);
  assert.equal((await ask(web.bearerToken)).status, 200);
  assert.equal((await ask(unused.bearerToken)).status, 401, 'one from before the sign-in cannot take the computer any more');
  assert.ok((await session(unused.session.id))?.endedAt);

  // Two at once never end each other: the later one stays, whichever is used first.
  const [x, y] = await Promise.all([signIn(A), signIn(A)]);
  await Promise.all([ask(x.bearerToken), ask(y.bearerToken)]);
  assert.deepEqual([(await ask(x.bearerToken)).status, (await ask(y.bearerToken)).status].sort(), [200, 401]);
});

test('two folders of one computer keep their sign-ins side by side; unlinking the computer ends both', async (t) => {
  const { store, link, signIn, post, ask, session } = await setup(t);
  await link(A);
  const [f, g] = [await signIn(A), await signIn(A, 0, 'acc-one-1', G)];
  for (let i = 0; i < 2; i++) {
    assert.equal((await ask(f.bearerToken, A, F)).status, 200);
    assert.equal((await ask(g.bearerToken, A, G)).status, 200);
  }
  const again = await signIn(A);
  assert.equal((await ask(again.bearerToken, A, F)).status, 200);
  assert.equal((await ask(f.bearerToken, A, F)).status, 401);
  assert.equal((await ask(g.bearerToken, A, G)).status, 200, 'the other folder goes on');

  const wrong = await ask(g.bearerToken, A, F);
  assert.deepEqual([wrong.status, wrong.body.error], [403, 'other-folder']);
  const request = await post('/api/request', g.bearerToken, { machine: A, folder: F, name: 'Host', token: 't'.repeat(32) }, requestFn);
  assert.deepEqual([request.status, request.body.error], [403, 'other-folder']);

  // Without a folder: it gets the first one it names, and then keeps it.
  const old = await createSession(store, 'acc-one-1', 'desktop', '198.51.100.7');
  const H = 'f3f3f3f3f3f3f3f3';
  assert.equal((await post('/api/account/host-licence', old.bearerToken, { machine: A })).status, 200);
  assert.equal((await session(old.session.id))?.folder, undefined);
  assert.equal((await ask(old.bearerToken, A, H)).status, 200);
  assert.equal((await session(old.session.id))?.folder, H);
  assert.equal((await ask(old.bearerToken, A, G)).status, 403);

  assert.equal((await post('/api/account/unlink-server', again.bearerToken, { machine: A, folder: F })).status, 200);
  for (const [token, folder] of [[again.bearerToken, F], [g.bearerToken, G], [old.bearerToken, H]]) {
    assert.equal((await ask(token, A, folder)).body.error, 'not-linked');
  }
});

test('the list of a computer has a limit: never used sign-ins end first, then the one used longest ago', async (t) => {
  const { store, link, signIn, ask, session } = await setup(t);
  await link(A);
  const folderOf = (i: number): string => i.toString(16).padStart(16, '0');
  const all = [];
  for (let i = 0; i < SERVER_SESSIONS_PER_MACHINE; i++) all.push(await signIn(A, 1, 'acc-one-1', folderOf(i)));
  for (let i = 0; i < all.length; i++) if (i !== 5) assert.equal((await ask(all[i].bearerToken, A, folderOf(i))).status, 200);
  await store.setJSON(`account-sessions/${all[9].session.id}`, { ...(await session(all[9].session.id)), lastSeenAt: new Date(Date.now() - DAY).toISOString() });
  for (const ends of [5, 9]) {
    const more = await signIn(A, 0, 'acc-one-1', folderOf(1000 + ends));
    assert.equal((await ask(more.bearerToken, A, folderOf(1000 + ends))).status, 200);
    assert.ok((await session(all[ends].session.id))?.endedAt);
  }
  assert.equal((await store.list({ prefix: 'account-sessions/' })).blobs.length, SERVER_SESSIONS_PER_MACHINE + 2);
  assert.equal(((await store.get(`server-sessions/${A}`, { type: 'json' })) as { entries: unknown[] }).entries.length, SERVER_SESSIONS_PER_MACHINE);
});

test('an ended session is not renewed, not even when it ends during the question', async (t) => {
  const { store, link, signIn, ask } = await setup(t);
  await link(A);
  const { bearerToken, session } = await signIn(A, 20);
  const read = store.getWithMetadata.bind(store) as (key: string, options?: unknown) => Promise<unknown>;
  let ended = false;
  store.getWithMetadata = (async (key: string, options?: unknown) => {
    const found = await read(key, options);
    if (!ended && key === `account-sessions/${session.id}`) {
      ended = true;
      await ask((await signIn(A)).bearerToken);
    }
    return found;
  }) as never;
  assert.equal((await ask(bearerToken)).body.accountToken, undefined);
  assert.equal(ended, true);
  assert.equal((await ask(bearerToken)).status, 401);
});

test('unlinking ends the sessions of that computer; its server is told that the link is gone', async (t) => {
  const { store, link, signIn, post, ask } = await setup(t);
  await link(A);
  await link(B);
  const [a, b] = [await signIn(A), await signIn(B)];
  assert.equal((await post('/api/account/unlink-server', a.bearerToken, { machine: A })).status, 200);
  const refresh = await post('/api/account/host-link/refresh', a.bearerToken, { machine: A });
  assert.deepEqual([refresh.status, refresh.body.error, refresh.body.linked, refresh.body.rev], [409, 'not-linked', false, 2]);
  assert.equal((await post('/api/account/link-server', a.bearerToken, { machine: A, folder: F })).status, 401, 'it can do nothing else');
  assert.equal((await ask(b.bearerToken, B)).status, 200);

  // Linked again with a new sign-in: the ended one stays ended.
  await link(A);
  const again = await signIn(A);
  assert.equal((await ask(a.bearerToken)).status, 401);
  assert.equal((await ask(again.bearerToken)).status, 200);

  // A try that stopped after the unlinking is finished by the next one.
  const list = await store.get(`server-sessions/${A}`, { type: 'json' });
  await unlinkHostLink(store, 'acc-one-1', A);
  await store.setJSON(`server-sessions/${A}`, list);
  await store.setJSON(`account-sessions/${again.session.id}`, again.session);
  await unlinkHostLink(store, 'acc-one-1', A);
  assert.equal(await readAuthenticatedAccount(new Request('https://hnmo.au/', { headers: { Authorization: `Bearer ${again.bearerToken}` } }), store), null);
});

test('the owner switching an account off or erasing it ends the sessions of its servers', async (t) => {
  const { link, signIn, ask, store, session } = await setup(t);
  await link(A);
  await link(B, 'acc-two-2');
  const [one, two] = [await signIn(A), await signIn(B, 0, 'acc-two-2')];
  assert.equal((await disableHostAccount(store, 'acc-one-1', 'dev-1')).ok, true);
  assert.equal((await ask(one.bearerToken)).status, 401);
  assert.equal(await session(one.session.id), null);
  assert.equal((await ask(two.bearerToken, B)).status, 200);
  assert.equal((await deleteHostAccount(store, 'acc-two-2', 'dev-1')).ok, true);
  assert.equal((await ask(two.bearerToken, B)).status, 401);
  assert.equal(await session(two.session.id), null);
});

test('an open request keeps its first account, and one of a computer linked to somebody else gets none', async (t) => {
  const { store, link, post } = await setup(t);
  const [one, two] = [await createSession(store, 'acc-one-1', 'web', '198.51.100.7'), await createSession(store, 'acc-two-2', 'web', '198.51.100.7')];
  const open = (id: string, more: object = {}) => store.setJSON(`requests/${id}`, { id, machine: A, status: 'open', at: new Date().toISOString(), ...more });
  const accountOf = async (id: string) => ((await store.get(`requests/${id}`, { type: 'json' })) as { accountId?: string }).accountId;
  const linkServer = (token: string, request: string, machine = A) => post('/api/account/link-server', token, { machine, folder: F, request });

  await open('req-first', { machine: B, accountId: 'acc-one-1' });
  await linkServer(two.bearerToken, 'req-first', B);
  assert.equal(await accountOf('req-first'), 'acc-one-1');
  await link(A);
  await open('req-second');
  await linkServer(two.bearerToken, 'req-second');
  assert.equal(await accountOf('req-second'), undefined);
  await linkServer(one.bearerToken, 'req-second');
  assert.equal(await accountOf('req-second'), 'acc-one-1');
});
