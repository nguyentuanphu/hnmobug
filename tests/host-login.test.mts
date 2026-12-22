import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { buildSignedFeaturePolicy, verifySignedFeaturePolicy } from '../netlify/lib/features.mts';
import { issueAccountHostLinkReceipt, readHostLink, recordMachineAccountLink, refreshHostLinkReceipt, unlinkHostLink } from '../netlify/lib/host-links.mts';
import {
  buildHostLoginClaim,
  checkHostLoginPatch,
  cleanHostLoginDays,
  DEFAULT_HOST_LOGIN_DAYS,
  normalizeHostLoginConfig,
  readHostLoginConfig,
  saveHostLoginConfig,
} from '../netlify/lib/host-login.mts';
import { upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { licenceKeys, useStoreForTests } from '../netlify/lib/hub.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import consoleFn from '../netlify/functions/console.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.ACCOUNT_SESSION_SECRET ??= 'a'.repeat(40);
process.env.ACCOUNT_PII_SECRET ??= 'p'.repeat(40);
process.env.ACCOUNT_HASH_SALT ??= 'h'.repeat(32);

const CTX = { ip: '203.0.113.42' };
const M = 'aa11bb22cc33dd44';
const DAY = 86_400_000;
const T0 = Date.parse('2027-01-01T00:00:00.000Z');
const at = (days: number) => new Date(T0 + days * DAY);
const iso = (days: number) => at(days).toISOString();

const fresh = (t: { after(fn: () => void): void }) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  return store;
};
const signIn = (store: ReturnType<typeof memoryStore>, day: number, signedInAt?: string) =>
  recordMachineAccountLink(store, { machine: M, accountId: 'acc1', method: 'email', purpose: 'account', ...(signedInAt ? { signedInAt } : {}) }, at(day));
const claim = (store: ReturnType<typeof memoryStore>, day: number) => buildHostLoginClaim(store, M, null, at(day));

test('the steps need whole days, rising, at least 7 apart; the defaults are 23/30/44/51', () => {
  assert.deepEqual(DEFAULT_HOST_LOGIN_DAYS, { early: 23, remind: 30, restrict: 44, lock: 51 });
  assert.deepEqual(cleanHostLoginDays({ early: 7, remind: 14, restrict: 21, lock: 28 }), { early: 7, remind: 14, restrict: 21, lock: 28 });
  for (const bad of [
    { early: 6, remind: 30, restrict: 44, lock: 51 },
    { early: 23, remind: 29, restrict: 44, lock: 51 },
    { early: 23, remind: 30, restrict: 36, lock: 51 },
    { early: 23, remind: 30, restrict: 44, lock: 50 },
    { early: 23.5, remind: 31, restrict: 44, lock: 51 },
    { early: '23', remind: 30, restrict: 44, lock: 51 },
    { early: 23, remind: 30, restrict: 44 },
    { early: 23, remind: 30, restrict: 44, lock: 99999 },
    null, [], 'x',
  ]) assert.equal(cleanHostLoginDays(bad), null, JSON.stringify(bad));
});

test('missing or broken settings read as off with the default days', () => {
  for (const raw of [null, 'x', [], {}, { enabled: true }, { enabled: 'yes', enabledAt: iso(0) }, { enabled: true, enabledAt: 'nonsense' }]) {
    const config = normalizeHostLoginConfig(raw);
    assert.equal(config.enabled, false, JSON.stringify(raw));
    assert.deepEqual(config.days, DEFAULT_HOST_LOGIN_DAYS);
  }
  assert.deepEqual(normalizeHostLoginConfig({ enabled: true, enabledAt: iso(0), days: { early: 1, remind: 2, restrict: 3, lock: 4 } }).days, DEFAULT_HOST_LOGIN_DAYS);
});

test('switch off (the default): the signed policy has no claim and nothing is stored', async (t) => {
  const store = fresh(t);
  const policy = await buildSignedFeaturePolicy(store, M, [], at(0));
  assert.equal('hostLogin' in policy, false);
  assert.equal(await store.get(`host-login-first/${M}`), null);
});

test('the claim is inside the signature and carries the changed days', async (t) => {
  const store = fresh(t);
  await saveHostLoginConfig(store, { enabled: true, days: { early: 10, remind: 20, restrict: 30, lock: 40 } }, at(0));
  await signIn(store, 1);
  const policy = await buildSignedFeaturePolicy(store, M, [], at(2));
  assert.deepEqual(policy.hostLogin, {
    enabled: true, exempt: false, paid: false, countFrom: iso(1), signedInAt: iso(1), days: { early: 10, remind: 20, restrict: 30, lock: 40 },
  });
  const pems = await licenceKeys(store);
  assert.equal(verifySignedFeaturePolicy(policy, pems, at(2)), true);
  assert.deepEqual(JSON.parse(Buffer.from(policy.payload!, 'base64').toString()).hostLogin, policy.hostLogin);
  assert.equal(verifySignedFeaturePolicy({ ...policy, hostLogin: { ...policy.hostLogin!, exempt: true } }, pems, at(2)), false);
  const { hostLogin: _dropped, ...without } = policy;
  assert.equal(verifySignedFeaturePolicy(without, pems, at(2)), false);
});

test('a sign-in moves the count; a receipt that renews by itself and unlinking do not', async (t) => {
  const store = fresh(t);
  await saveHostLoginConfig(store, { enabled: true }, at(0));
  const account = await upsertVerifiedAccount(store, { email: 'host@example.test', method: 'email' }, at(1));
  const { privateKey } = (await import('node:crypto')).generateKeyPairSync('ed25519');
  const signingKey = { privateKey, publicPem: '', keyId: 'k1' } as never;
  const claims = (receipt: { payload: string }) => JSON.parse(Buffer.from(receipt.payload, 'base64').toString());

  const issued = await issueAccountHostLinkReceipt(store, { account, machine: M, now: at(1), signingKey });
  assert.ok(issued.ok);
  assert.equal(claims(issued.hostLink).signedInAtUtc, iso(1));

  const refreshed = await refreshHostLinkReceipt(store, { account, machine: M, now: at(25), signingKey });
  assert.equal(refreshed.status, 'ok');
  if (refreshed.status === 'ok') {
    assert.equal(claims(refreshed.hostLink).issuedAtUtc, iso(25));
    assert.equal(claims(refreshed.hostLink).signedInAtUtc, iso(1));
  }
  assert.equal((await claim(store, 26))?.countFrom, iso(1));

  await unlinkHostLink(store, account.id, M, at(27));
  assert.equal((await claim(store, 28))?.countFrom, iso(1));

  const again = await issueAccountHostLinkReceipt(store, { account, machine: M, now: at(40), signingKey });
  assert.ok(again.ok);
  assert.equal((await claim(store, 41))?.countFrom, iso(40));
});

test('linking from the website counts from the sign-in of that session and never moves the count back', async (t) => {
  const store = fresh(t);
  await saveHostLoginConfig(store, { enabled: true }, at(0));
  await signIn(store, 20, iso(12));
  assert.equal((await claim(store, 21))?.countFrom, iso(12));
  await signIn(store, 22, iso(5));
  assert.equal((await claim(store, 23))?.countFrom, iso(12));
  await signIn(store, 24, iso(99));
  assert.equal((await claim(store, 25))?.countFrom, iso(24));
});

test('a host that never signed in counts from when the hub first knew it', async (t) => {
  const store = fresh(t);
  await saveHostLoginConfig(store, { enabled: true }, at(0));
  const first = await claim(store, 3);
  assert.equal(first?.countFrom, iso(3));
  assert.equal(first?.signedInAt, null);
  assert.equal((await claim(store, 60))?.countFrom, iso(3));
  await store.setJSON(`setups/${M}`, { machine: M, firstAt: iso(2) });
  assert.equal((await claim(store, 61))?.countFrom, iso(2));
});

test('a link made before the hub kept sign-in times counts from when it was made', async (t) => {
  const store = fresh(t);
  await saveHostLoginConfig(store, { enabled: true }, at(0));
  await store.setJSON(`host-links/${M}`, { machine: M, accountId: 'acc1', active: true, rev: 1, createdAt: iso(4), updatedAt: iso(30) });
  assert.equal((await claim(store, 31))?.countFrom, iso(4));
});

test('no day before the switch was turned on counts, also when it is turned on again', async (t) => {
  const store = fresh(t);
  await signIn(store, 0);
  await saveHostLoginConfig(store, { enabled: true }, at(100));
  assert.equal((await claim(store, 101))?.countFrom, iso(100));
  await saveHostLoginConfig(store, { days: { early: 24, remind: 31, restrict: 45, lock: 52 } }, at(105));
  assert.equal((await claim(store, 106))?.countFrom, iso(100));
  await saveHostLoginConfig(store, { enabled: false }, at(110));
  assert.equal(await claim(store, 111), null);
  await saveHostLoginConfig(store, { enabled: true }, at(200));
  assert.equal((await claim(store, 201))?.countFrom, iso(200));
});

test('exemption: marked while it lasts, and the count starts again when it ends', async (t) => {
  const store = fresh(t);
  await saveHostLoginConfig(store, { enabled: true }, at(0));
  await signIn(store, 0);
  await saveHostLoginConfig(store, { exemption: { machine: M, exempt: true, note: 'friend' } }, at(5));
  assert.equal((await claim(store, 90))?.exempt, true);
  assert.equal((await readHostLoginConfig(store)).exemptions[M].note, 'friend');
  await saveHostLoginConfig(store, { exemption: { machine: M, exempt: false } }, at(91));
  const after = await claim(store, 92);
  assert.equal(after?.exempt, false);
  assert.equal(after?.countFrom, iso(91));
  assert.equal((await buildHostLoginClaim(store, '1111222233334444', null, at(92)))?.exempt, false);
});

test('a licence plan is marked paid; the count starts when it ends or is withdrawn; an add-on alone is not a plan', async (t) => {
  const store = fresh(t);
  await saveHostLoginConfig(store, { enabled: true }, at(0));
  await signIn(store, 0);
  await store.set(`machine-licences/${M}`, 'L1');
  const licence = { id: 'L1', licensee: 'Host', maxPlayers: 50, expires: '2027-02-10', machine: M, issued: iso(0), requestId: null, revoked: null, file: '' };
  await store.setJSON('licences/L1', licence);
  assert.equal((await claim(store, 39))?.paid, true);
  const ended = await claim(store, 60);
  assert.equal(ended?.paid, false);
  assert.equal(ended?.countFrom, '2027-02-11T00:00:00.000Z');
  await store.setJSON('licences/L1', { ...licence, expires: null, revoked: iso(20) });
  const withdrawn = await claim(store, 60);
  assert.equal(withdrawn?.paid, false);
  assert.equal(withdrawn?.countFrom, iso(20));
  await store.setJSON('licences/L1', { ...licence, expires: null, featureAddonOnly: true });
  assert.equal((await claim(store, 60))?.paid, false);
  await store.setJSON('licences/L1', { ...licence, expires: null, machine: '9999888877776666' });
  assert.equal((await claim(store, 60))?.paid, false);
});

test('a licence without a record at the hub counts as a plan above the free player number', async (t) => {
  const store = fresh(t);
  await saveHostLoginConfig(store, { enabled: true }, at(0));
  const licence = (maxPlayers: number, machine: string | null) => ({ licence: { valid: true as const, licensee: 'Host', maxPlayers, expires: null, machine, id: null, folders: 1 }, issued: null });
  assert.equal((await buildHostLoginClaim(store, M, licence(20, M), at(1)))?.paid, true);
  assert.equal((await buildHostLoginClaim(store, M, licence(20, null), at(1)))?.paid, true);
  assert.equal((await buildHostLoginClaim(store, M, licence(10, M), at(1)))?.paid, false);
  assert.equal((await buildHostLoginClaim(store, M, licence(20, '9999888877776666'), at(1)))?.paid, false);
});

test('what the console sends is checked', () => {
  assert.deepEqual(checkHostLoginPatch({ enabled: true }), { ok: true, patch: { enabled: true } });
  for (const [body, error] of [
    [{}, 'empty'], [null, 'empty'], [{ enabled: 1 }, 'enabled'], [{ days: { early: 23, remind: 25, restrict: 44, lock: 51 } }, 'days'],
    [{ exemption: { machine: '!', exempt: true } }, 'machine'], [{ exemption: { machine: M } }, 'exempt'], [{ exemption: null }, 'machine'],
  ] as const) assert.deepEqual(checkHostLoginPatch(body), { ok: false, error });
});

test('console: sign-in and the X-Console header are needed, settings save, bad days are refused, servers get the claim', async (t) => {
  const store = fresh(t);
  await store.setJSON('devices/dev1', { id: 'dev1' });
  const cookie = ['hnmo_session', 'hnmo_device'].map((n) => `${n}=${signSession({ d: 'dev1', exp: Date.now() + 3_600_000 })}`).join('; ');
  const url = `https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/host-login`;
  const send = (body: unknown, headers: Record<string, string> = { Cookie: cookie, 'X-Console': '1' }) =>
    consoleFn(new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }), CTX);
  assert.equal((await send({ enabled: true }, { 'X-Console': '1' })).status, 401);
  assert.equal((await send({ enabled: true }, { Cookie: cookie })).status, 403);
  assert.equal((await consoleFn(new Request(url), CTX)).status, 401);
  const bad = await send({ days: { early: 23, remind: 30, restrict: 44, lock: 46 } });
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as { error: string }).error, 'days');
  assert.equal((await readHostLoginConfig(store)).updatedAt, null);

  assert.equal((await send({ enabled: true })).status, 200);
  assert.equal((await send({ exemption: { machine: M, exempt: true } })).status, 200);
  const seen = (await (await consoleFn(new Request(url, { headers: { Cookie: cookie, 'X-Console': '1' } }), CTX)).json()) as { enabled: boolean; exemptions: Record<string, { exempt: boolean }> };
  assert.equal(seen.enabled, true);
  assert.equal(seen.exemptions[M].exempt, true);

  const res = await updateCheckFn(new Request('https://hnmo.au/api/update-check', { method: 'POST', body: JSON.stringify({ machineId: M, buildStamp: 'x' }) }), CTX);
  const answer = (await res.json()) as { featurePolicy: { hostLogin?: { exempt: boolean; paid: boolean } } };
  assert.equal(answer.featurePolicy.hostLogin?.exempt, true);
  assert.equal(answer.featurePolicy.hostLogin?.paid, false);
});

test('the console page has the renewal settings in English and Vietnamese', () => {
  const html = consolePage('/c/test');
  for (const key of ['renewTitle', 'renewHint', 'renewTurnOn', 'renewEarly', 'renewRemind', 'renewRestrict', 'renewLock', 'renewMin', 'renewBad', 'renewExemptHost', 'renewExemptYes'])
    assert.equal(html.split(`${key}:'`).length - 1, 2, key);
});
