// The owner's sign-in to the console: Google for one account, short sessions, the confirmation of important actions, and
// the record of them. Mostly attacks: each must be refused, and must leave nothing behind.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';

Object.assign(process.env, {
  SESSION_SECRET: 's'.repeat(40),
  LICENCE_KEY_SECRET: 'k'.repeat(40),
  CONSOLE_SLUG: 'a1b2c3d4e5f6a7b8',
  HUB_KEY: 'h'.repeat(32),
  GOOGLE_CLIENT_ID: 'hub-client.apps.example',
  GOOGLE_CLIENT_SECRET: '<test-value-1>',
});
for (const name of ['OWNER_GOOGLE_SUB', 'CONSOLE_PASSWORD_LOGIN', 'CONSOLE_PASSWORD_HASH', 'CONSOLE_TOTP_SECRET', 'HUB_ORIGIN']) delete process.env[name];

const { useStoreForTests } = await import('../netlify/lib/hub.mts');
const { memoryStore } = await import('./memory-store.mts');
const { default: consoleFn } = await import('../netlify/functions/console.mts');
const { handleOwnerAuth } = await import('../netlify/functions/owner-auth.mts');
const { clearJwksCacheForTests } = await import('../netlify/lib/accounts.mts');
const { hashPassword, sign, totpCode, unsign } = await import('../netlify/lib/auth.mts');
const { CONSOLE_POST_ACTIONS, actionLevel } = await import('../netlify/lib/console-actions.mts');
const owner = await import('../netlify/lib/owner-auth.mts');
const { savePushSubscription } = await import('../netlify/lib/push.mts');
const { notifyOwnerSignIn } = await import('../netlify/lib/notify.mts');
const { buildKeysAndSecretsInventory } = await import('../netlify/lib/keys-secrets.mts');

const SUB = '112233445566778899001';
const OTHER_SUB = '998877665544332211009';
const EMAIL = 'owner@example.com';
const PASSWORD = '<test-value-2>';
const TOTP = 'JBSWY3DPEHPK3PXP';
const SLUG = process.env.CONSOLE_SLUG!;
const BASE = `https://hub.example/c/${SLUG}`;
const CTX = { ip: '203.0.113.9' };
const MIN = 60_000;

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const strangerRsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWK = { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'g1', alg: 'RS256' };
const idToken = (claims: Record<string, unknown>, key = rsa.privateKey): string => {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'g1' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${head}.${body}.${createSign('RSA-SHA256').update(`${head}.${body}`).sign(key).toString('base64url')}`;
};

type Jar = Map<string, string>;
const cookieOf = (jar: Jar): string => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
const keep = (jar: Jar, res: Response): Response => {
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const i = pair.indexOf('=');
    if (/Max-Age=0\b/.test(line)) jar.delete(pair.slice(0, i)); else jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
  return res;
};
const read = <T,>(jar: Jar, name: string): T => unsign<T>(decodeURIComponent(jar.get(name) ?? ''))!;

function setup(t: TestContext, env: Record<string, string> = { OWNER_GOOGLE_SUB: SUB }, password = true) {
  const store = memoryStore();
  useStoreForTests(store);
  clearJwksCacheForTests();
  Object.assign(process.env, env);
  if (password) store.data.set('config/console', JSON.stringify({ passwordHash: hashPassword(PASSWORD), totpSecret: TOTP, made: '' }));
  // Nothing in these tests may reach a real server: Google is a function here, and all else fails.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  t.after(() => {
    useStoreForTests(null);
    globalThis.fetch = realFetch;
    delete process.env.OWNER_GOOGLE_SUB;
    delete process.env.CONSOLE_PASSWORD_LOGIN;
  });
  const post = async (jar: Jar, action: string, body: unknown = {}, ip = CTX.ip) => keep(jar, await consoleFn(new Request(`${BASE}/api/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Console': '1', Cookie: cookieOf(jar) }, body: JSON.stringify(body),
  }), { ip }));
  const state = async (jar: Jar) => keep(jar, await consoleFn(new Request(`${BASE}/api/state`, { headers: { 'X-Console': '1', Cookie: cookieOf(jar) } }), CTX));

  /** The browser goes to Google and comes back. `claims` changes what Google says, `sent` what the browser brings. */
  const google = async (jar: Jar, start: Response, claims: Record<string, unknown> = {}, sent: { jar?: Jar; state?: string; code?: string; key?: typeof rsa.privateKey } = {}) => {
    const { url } = await start.json() as { url: string };
    const query = new URL(url).searchParams;
    const seen: { calls: number; body?: URLSearchParams } = { calls: 0 };
    const answers = (async (to: string, init?: RequestInit) => {
      if (String(to).includes('/certs')) return Response.json({ keys: [JWK] });
      seen.calls++;
      seen.body = init?.body as URLSearchParams;
      const now = Math.floor(Date.now() / 1000);
      return Response.json({ id_token: idToken({
        iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID, sub: SUB, email: EMAIL, email_verified: true,
        nonce: query.get('nonce'), iat: now, exp: now + 3600, auth_time: now - 5, ...claims,
      }, sent.key) });
    }) as unknown as typeof fetch;
    // What a browser does after the way through another site: only the Lax cookie of this path is sent.
    const from = sent.jar ?? jar;
    const tx = from.get('hnmo_owner_tx');
    const back = `https://hub.example/api/owner-auth/callback?${new URLSearchParams({ state: sent.state ?? query.get('state')!, code: sent.code ?? 'code-1' })}`;
    const go = async () => keep(from, await handleOwnerAuth(new Request(back, { headers: tx ? { Cookie: `hnmo_owner_tx=${tx}` } : {} }), CTX, answers));
    const res = await go();
    return { res, query, seen, go, tx, back, answers };
  };
  const signInGoogle = async (jar: Jar = new Map()) => {
    const { res } = await google(jar, await post(jar, 'google-start'));
    assert.equal(res.status, 303);
    return jar;
  };
  // The step of the start, so that a test which runs over the edge of 30 seconds means the same code.
  const step = Math.floor(Date.now() / 30_000);
  const code = (shift = 0) => totpCode(TOTP, step + shift);
  const signInPassword = async (jar: Jar = new Map(), shift = 0) => {
    const res = await post(jar, 'login', { password: PASSWORD, code: code(shift) });
    assert.equal(res.status, 200);
    return jar;
  };
  const audit = () => owner.listOwnerAudit(store);
  return { store, post, state, google, signInGoogle, signInPassword, code, audit };
}

/** What may change when an action was refused: nothing. The counters of the limits are no side effect of an action. */
const snapshot = (store: ReturnType<typeof memoryStore>) => JSON.stringify([...store.data].filter(([k]) => !k.startsWith('limits/')).sort());

test('Google sign-in: only the allowed account number; the state, nonce, PKCE and cookies are as they should be', async (t) => {
  const { post, state, google, audit, store } = setup(t);
  const jar: Jar = new Map();
  const start = await post(jar, 'google-start');
  const line = start.headers.getSetCookie().find((c) => c.startsWith('hnmo_owner_tx='))!;
  assert.match(line, /Path=\/api\/owner-auth\/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
  const { res, query, seen } = await google(jar, start);
  assert.equal(query.get('code_challenge_method'), 'S256');
  assert.equal(query.get('redirect_uri'), 'https://hub.example/api/owner-auth/callback');
  assert.equal(JSON.stringify([...query]).includes(SLUG), false, 'Google is not told where the console is');
  assert.ok((seen.body!.get('code_verifier') ?? '').length >= 43);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), `/c/${SLUG}/`);
  for (const c of res.headers.getSetCookie().filter((x) => !x.startsWith('hnmo_owner_tx'))) assert.match(c, /HttpOnly; Secure; SameSite=Strict$/);
  assert.equal((await state(jar)).status, 200);

  const everything = [...store.data.values()].join('\n') + decodeURIComponent(cookieOf(jar)).split('.').map((p) => Buffer.from(p, 'base64url').toString()).join('\n');
  for (const secret of [SUB, EMAIL, CTX.ip]) assert.equal(everything.includes(secret), false, 'no account number, e-mail or address is stored');
  assert.deepEqual((await audit()).map((e) => [e.event, e.method, e.newDevice]), [['sign-in', 'google', true]]);
});

test('Google sign-in refuses: another account, the same e-mail with another number, a wrong token', async (t) => {
  const { post, google, state, audit, store } = setup(t);
  const now = Math.floor(Date.now() / 1000);
  for (const [name, claims, reason, key] of [
    ['another account', { sub: OTHER_SUB, email: 'else@example.com' }, 'wrong-account'],
    ['the owner\'s e-mail, another number', { sub: OTHER_SUB, email: EMAIL }, 'wrong-account'],
    ['the number with one more digit', { sub: `${SUB}0` }, 'wrong-account'],
    ['a nonce of another sign-in', { nonce: 'n'.repeat(43) }, 'id-token'],
    ['no nonce', { nonce: undefined }, 'id-token'],
    ['a token for another app', { aud: 'other-client' }, 'id-token'],
    ['another issuer', { iss: 'https://accounts.example.com' }, 'id-token'],
    ['an expired token', { exp: now - 120 }, 'id-token'],
    ['a token signed by someone else', {}, 'id-token', strangerRsa.privateKey],
  ] as [string, Record<string, unknown>, string, typeof rsa.privateKey?][]) {
    const jar: Jar = new Map();
    const { res } = await google(jar, await post(jar, 'google-start'), claims, key ? { key } : {});
    assert.equal(res.status, 403, name);
    assert.deepEqual([...jar.keys()], [], `${name}: no cookie`);
    assert.equal((await state(jar)).status, 401, name);
    assert.equal((await audit())[0].reason, reason, name);
  }
  assert.equal([...store.data.keys()].some((k) => k.startsWith('devices/')), false, 'no browser became known');
});

test('Google sign-in refuses: a replayed answer, a foreign browser, a changed state, an old start', async (t) => {
  const { post, google, store } = setup(t);
  const jar: Jar = new Map();
  const first = await google(jar, await post(jar, 'google-start'));
  assert.equal(first.res.status, 303);
  const replay = await handleOwnerAuth(new Request(first.back, { headers: { Cookie: `hnmo_owner_tx=${first.tx}` } }), CTX, first.answers);
  assert.equal(replay.status, 403, 'the same state and code again');
  assert.equal(first.seen.calls, 1, 'the code is not sent to Google twice');
  assert.equal(replay.headers.getSetCookie().some((c) => c.startsWith('hnmo_session')), false);

  // The attacker starts and sends the owner the address: the owner's browser never started, so nothing is signed in there.
  const attacker: Jar = new Map();
  const start = await post(attacker, 'google-start');
  const copy = start.clone();
  const noCookie = await google(attacker, start, {}, { jar: new Map() });
  assert.equal(noCookie.res.status, 403);
  assert.equal(noCookie.seen.calls, 0);
  assert.equal((await noCookie.res.text()).includes(SLUG), false, 'the refusal does not tell where the console is');
  // Nor with the cookie of a start of its own.
  const own: Jar = new Map();
  await post(own, 'google-start');
  assert.equal((await google(attacker, copy.clone(), {}, { jar: own })).res.status, 403);
  // A made-up or unsigned cookie with the right state.
  const { url } = await copy.json() as { url: string };
  const state = new URL(url).searchParams.get('state')!;
  const forged = Buffer.from(JSON.stringify({ k: 'owner-tx', s: state, b: 'x', exp: Date.now() + MIN })).toString('base64url') + '.AAAA';
  for (const bad of [forged, sign({ k: 'owner-tx', s: state, b: 'x'.repeat(43), exp: Date.now() + MIN }), sign({ k: 'device', s: state, b: 'x', exp: Date.now() + MIN, d: 'y' })]) {
    const res = await handleOwnerAuth(new Request(`https://hub.example/api/owner-auth/callback?state=${state}&code=c`, { headers: { Cookie: `hnmo_owner_tx=${bad}` } }), CTX);
    assert.equal(res.status, 403);
  }

  const late: Jar = new Map();
  const lateStart = await post(late, 'google-start');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * MIN });
  assert.equal((await google(late, lateStart)).res.status, 403, 'older than ten minutes');
  t.mock.timers.reset();
  assert.equal([...store.data.keys()].filter((k) => k.startsWith('devices/')).length, 1, 'only the first one signed in');
});

test('two answers with one state at the same moment sign in once', async (t) => {
  const { post, store } = setup(t);
  const jar: Jar = new Map();
  const { url } = await (await post(jar, 'google-start')).json() as { url: string };
  const query = new URL(url).searchParams;
  let calls = 0;
  const send = (async (to: string) => {
    if (String(to).includes('/certs')) return Response.json({ keys: [JWK] });
    calls++;
    const now = Math.floor(Date.now() / 1000);
    return Response.json({ id_token: idToken({ iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID, sub: SUB, email: EMAIL, email_verified: true, nonce: query.get('nonce'), exp: now + 60 }) });
  }) as unknown as typeof fetch;
  const back = () => handleOwnerAuth(new Request(`https://hub.example/api/owner-auth/callback?state=${query.get('state')}&code=c`, { headers: { Cookie: `hnmo_owner_tx=${jar.get('hnmo_owner_tx')}` } }), CTX, send);
  assert.deepEqual((await Promise.all([back(), back(), back()])).map((r) => r.status).sort(), [303, 403, 403]);
  assert.equal(calls, 1);
  assert.equal([...store.data.keys()].filter((k) => k.startsWith('devices/')).length, 1);
});

test('OWNER_GOOGLE_SUB missing or not a number: Google is off, and the password still opens the console', async (t) => {
  for (const sub of ['', 'owner@example.com', `${SUB},${OTHER_SUB}`, `${SUB} ${OTHER_SUB}`, '12', '*']) {
    const { post, signInPassword } = setup(t, { OWNER_GOOGLE_SUB: sub });
    const jar: Jar = new Map();
    const start = await post(jar, 'google-start');
    assert.equal(start.status, 409, JSON.stringify(sub));
    assert.equal(jar.size, 0);
    await signInPassword(jar);
  }
});

test('with none of the new settings the password signs in as before, and a session from before keeps working', async (t) => {
  const { post, state, signInPassword, store } = setup(t, {});
  const jar = await signInPassword();
  const session = read<{ exp: number; max?: number }>(jar, 'hnmo_session');
  assert.ok(session.exp > Date.now() + 29 * 86_400_000);
  assert.equal(session.max, undefined);
  assert.equal((await state(jar)).status, 200);
  assert.equal((await post(jar, 'login', { password: PASSWORD })).status, 200, 'a known browser needs no code');

  await store.setJSON('devices/old', { id: 'old', name: '', added: '', lastSeen: '' });
  const old: Jar = new Map([['hnmo_session', sign({ exp: Date.now() + 86_400_000, d: 'old' })], ['hnmo_device', sign({ exp: Date.now() + 86_400_000, d: 'old' })]]);
  assert.equal((await state(old)).status, 200);
  assert.equal((await post(old, 'latest', { tag: '' })).status, 403, 'but an important action asks for the confirmation');

  // The new cookies say what they are for: the one which only marks a known browser does not open a session.
  assert.equal((await state(new Map([['hnmo_device', jar.get('hnmo_device')!], ['hnmo_session', jar.get('hnmo_device')!]]))).status, 401);
});

test('turning a setting on ends 30-day sessions; taking away what a session depended on ends that session', async (t) => {
  const { state, signInPassword, signInGoogle, store } = setup(t, {});
  const old = await signInPassword();
  process.env.OWNER_GOOGLE_SUB = SUB;
  assert.equal((await state(old)).status, 401, 'Google set up: 30-day sessions end');

  store.data.delete('auth/code-used/sign-in');
  const byPassword = await signInPassword();
  const byGoogle = await signInGoogle();
  assert.equal((await state(byPassword)).status, 200);
  process.env.CONSOLE_PASSWORD_LOGIN = 'off';
  assert.equal((await state(byPassword)).status, 401, 'password off');
  assert.equal((await state(byGoogle)).status, 200);
  for (const sub of [OTHER_SUB, '', 'nonsense']) {
    process.env.OWNER_GOOGLE_SUB = sub;
    assert.equal((await state(byGoogle)).status, 401, `another or no account: ${sub}`);
  }
  process.env.OWNER_GOOGLE_SUB = SUB;
  process.env.CONSOLE_PASSWORD_LOGIN = 'on';
  assert.equal((await state(byPassword)).status, 200);
  store.data.set('config/console', JSON.stringify({ passwordHash: hashPassword('a new password here'), totpSecret: TOTP, made: '' }));
  assert.equal((await state(byPassword)).status, 401, 'a new password ends the sessions of the old one');
});

test('password off: no sign-in, no first use, no confirmation with it; a typo in the setting counts as off', async (t) => {
  for (const mode of ['off', 'OFF', 'fasle', '0']) {
    const { post, signInGoogle, code } = setup(t, { OWNER_GOOGLE_SUB: SUB, CONSOLE_PASSWORD_LOGIN: mode });
    assert.equal((await post(new Map(), 'login', { password: PASSWORD, code: code() })).status, 403, mode);
    const jar = await signInGoogle();
    assert.deepEqual([(await post(jar, 'step-up', { password: PASSWORD, code: code() })).status, jar.has('hnmo_stepup')], [403, false], mode);
    assert.deepEqual(await (await post(jar, 'latest', {})).json(), { error: 'step-up', google: true, password: false });
  }
  const { post, store } = setup(t, { OWNER_GOOGLE_SUB: SUB, CONSOLE_PASSWORD_LOGIN: 'off' }, false);
  const body = { hubKey: process.env.HUB_KEY, password: '<test-value-3>' };
  assert.equal((await post(new Map(), 'setup', body)).status, 403);
  delete process.env.CONSOLE_PASSWORD_LOGIN;
  assert.equal((await post(new Map(), 'setup', body)).status, 403, 'with Google a password is only made when it was asked for');
  assert.equal(store.data.has('config/console'), false);
  process.env.CONSOLE_PASSWORD_LOGIN = 'on';
  assert.equal((await post(new Map(), 'setup', body)).status, 200);
});

test('with the settings used, a password sign-in needs the code every time, and a code works once', async (t) => {
  const { post, code, signInPassword } = setup(t);
  const jar = await signInPassword();
  assert.deepEqual(await (await post(jar, 'login', { password: PASSWORD })).json(), { needCode: true });
  assert.equal((await post(jar, 'login', { password: PASSWORD, code: code() })).status, 401, 'the code was used');
  assert.equal((await post(new Map(), 'login', { password: PASSWORD, code: code(-1) })).status, 401, 'nor an earlier one');
  assert.equal((await post(jar, 'login', { password: PASSWORD, code: code(1) })).status, 200);
});

test('a short session: renewed while used, over after an hour unused, and never past 8 hours', async (t) => {
  const { state, signInGoogle } = setup(t);
  const begin = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: begin });
  const jar = await signInGoogle();
  const unused = new Map(jar);
  const first = jar.get('hnmo_session');
  assert.ok(read<{ exp: number }>(jar, 'hnmo_session').exp <= begin + 60 * MIN);
  let ends = 0;
  for (let at = 20; at < 9 * 60; at += 20) {
    t.mock.timers.setTime(begin + at * MIN);
    const res = await state(jar);
    if (res.status === 401) { ends = at; break; }
    assert.ok(read<{ exp: number }>(jar, 'hnmo_session').exp <= begin + 8 * 60 * MIN, 'no renewal goes past the end');
  }
  assert.equal(ends, 8 * 60 + 20);
  assert.notEqual(jar.get('hnmo_session'), first, 'it was renewed on the way');
  t.mock.timers.setTime(begin + 61 * MIN);
  assert.equal((await state(unused)).status, 401);
  t.mock.timers.reset();
});

test('signing out ends the session, also for a copy of the cookies', async (t) => {
  for (const env of [{ OWNER_GOOGLE_SUB: SUB }, {}]) {
    const { post, state, signInPassword } = setup(t, env as Record<string, string>);
    const jar = await signInPassword();
    const copy = new Map(jar);
    assert.equal((await post(jar, 'logout')).status, 200);
    assert.equal(jar.has('hnmo_session'), false);
    assert.equal((await state(copy)).status, 401);
    delete process.env.OWNER_GOOGLE_SUB;
  }
});

// Bodies which would do something if the gate let them through.
const MACHINE = '00000000000000aa';
const BODIES: Record<string, unknown> = {
  'latest': { tag: '1.2.3' }, 'latest-resume': {}, 'hvr-latest': { tag: '' }, 'hvr-latest-resume': {},
  'test-release': { action: 'release', tag: '1.2.3' }, 'tester': { machine: MACHINE, on: true }, 'download-policy': { client: false },
  'licence-commerce': { packages: [] }, 'shop-payos': { payos: null }, 'shop-bank': { bank: null }, 'shop-donate': { donate: { enabled: true } },
  'shop-order-paid': { order: 'o-1' }, 'issue': { licensee: 'Minh', maxPlayers: 40, machine: MACHINE },
  'grant-licences': { machines: [MACHINE], batch: 'batch-0001', grant: { maxPlayers: 10, seasons: ['s6'], features: [], folders: 1, expires: null } },
  'revoke': { licence: 'L-1' }, 'delete-licence': { licence: 'L-1' }, 'legacy-cutover': { legacyCutoverUtc: '2026-12-20T00:00:00Z' },
  'limits-enforce': { enforce: true }, 'features-policy': { globalDisable: ['directory'] }, 'host-features': { machine: MACHINE, enable: [], disable: ['directory'] },
  'host-rules': { machine: MACHINE, host: {} }, 'seasons': { season: 's9', action: 'emergency-stop', scope: 'global', confirmEmergencyStop: true, reasonEn: 'Stop now please', reasonVi: 'Dung ngay' },
  'confirm-computer': { licence: 'L-1', id: 'c-1', decision: 'approve' }, 'confirm-computer-switch': { ownerOnly: true },
  'reset-client-key': { licence: 'L-1', machine: MACHINE }, 'developer-machine': { machine: MACHINE, on: true },
  'host-account-action': { accountId: 'acc-00000001', action: 'delete' }, 'delete-machine': { machine: MACHINE }, 'forget': { kind: 'machine', id: MACHINE },
  'make-key': {}, 'make-release-key': { replace: true }, 'managed-key': { purpose: 'hvr', action: 'rotate' }, 'retire-release-publish-key': {},
  'push-unsubscribe': { id: 'p-1' },
  'canary-tester': { op: 'add', machineId: MACHINE }, 'pilot-release': { action: 'pilot', tag: '1.1.0' }, 'canary-promote': { confirmPromote: true },
  'dev-qa-toggle': { enabled: true }, 'dev-qa-issue': { devGoogleEmail: 'dev@example.com', targetHostId: MACHINE }, 'dev-qa-revoke': { leaseId: 'l-1' },
  'payment-policy': { mode: 'payos' }, 'hub-backup': { op: 'create' }, 'maintenance-mode': { enabled: false },
};
const seed = (store: ReturnType<typeof memoryStore>) => {
  const rows: Record<string, unknown> = {
    'config/latest': { tag: '1.0.0', url: '', notes: '', published: '', highWaterTag: '1.0.1', frozen: true },
    'config/hvr-latest': { tag: '1.0.0', notes: '', published: '', frozen: true },
    [`hosts/${MACHINE}`]: { machine: MACHINE }, [`setups/${MACHINE}`]: { machine: MACHINE },
    'licences/L-1': { id: 'L-1', machine: MACHINE, licensee: 'Minh', maxPlayers: 5, revoked: null, clientPubKeySpki: { [MACHINE]: 'x' } },
    'accounts/acc-00000001': { id: 'acc-00000001' }, 'shop-orders/o-1': { id: 'o-1', status: 'awaiting-transfer' }, 'push-subs/p-1': { id: 'p-1' },
    'config/bank': { x: 1 }, 'config/payos': { x: 1 },
  };
  for (const [k, v] of Object.entries(rows)) store.data.set(k, JSON.stringify(v));
};

test('every important action without a valid confirmation is refused before anything changes', async (t) => {
  const { post, signInGoogle, signInPassword, code, store } = setup(t);
  seed(store);
  const jar = await signInGoogle();
  const session = read<{ d: string; sid: string }>(jar, 'hnmo_session');
  const other = await signInPassword();
  assert.equal((await post(other, 'step-up', { password: PASSWORD, code: code() })).status, 200);
  const b = (await owner.dependsOn(store, 'google'))!;
  const good = { k: 'step-up', exp: Date.now() + 4 * MIN, d: session.d, s: session.sid, m: 'google', b };
  const proofs: [string, string | null][] = [
    ['none', null],
    ['of another session', other.get('hnmo_stepup')!],
    ['expired', sign({ ...good, exp: Date.now() - 1 })],
    ['valid for longer than one can be', sign({ ...good, exp: Date.now() + 60 * MIN })],
    ['for this browser but another session', sign({ ...good, s: 'other' })],
    ['for this session but another browser', sign({ ...good, d: 'other' })],
    ['for another account', sign({ ...good, b: 'x'.repeat(43) })],
    ['of an unknown kind', sign({ ...good, m: 'magic' })],
    ['the session cookie itself', jar.get('hnmo_session')!],
    ['the browser cookie', jar.get('hnmo_device')!],
    ['changed by hand', `${sign(good).slice(0, -3)}AAA`],
  ];
  const important = Object.entries(CONSOLE_POST_ACTIONS).filter(([, level]) => level === 'step-up').map(([action]) => action);
  assert.deepEqual(Object.keys(BODIES).sort(), [...important].sort(), 'this test has a body for each');
  const before = snapshot(store);
  for (const action of important) {
    for (const [name, proof] of proofs) {
      const with_ = new Map(jar);
      with_.delete('hnmo_stepup');
      if (proof) with_.set('hnmo_stepup', proof);
      const res = await post(with_, action, BODIES[action]);
      assert.equal(res.status, 403, `${action}: ${name}`);
      assert.deepEqual(await res.json(), { error: 'step-up', google: true, password: true }, `${action}: ${name}`);
    }
  }
  assert.equal(snapshot(store), before);
  // The same request with the right one gets through the gate.
  const right = new Map(jar).set('hnmo_stepup', sign(good));
  assert.equal((await post(right, 'confirm-computer-switch', { ownerOnly: true })).status, 200);
  assert.notEqual(snapshot(store), before);
});

test('a confirmation with Google needs a sign-in to Google from the last minutes', async (t) => {
  const { post, google, signInGoogle, audit } = setup(t);
  const now = () => Math.floor(Date.now() / 1000);
  const jar = await signInGoogle();
  for (const [claims, reason] of [
    [{ auth_time: undefined }, 'no-auth-time'], [{ auth_time: null }, 'no-auth-time'], [{ auth_time: String(now()) }, 'no-auth-time'],
    [{ auth_time: now() - 6 * 60 }, 'old-auth-time'], [{ auth_time: 0 }, 'old-auth-time'], [{ auth_time: now() + 600 }, 'old-auth-time'],
    [{ sub: OTHER_SUB }, 'wrong-account'], [{ nonce: 'other' }, 'id-token'],
  ] as [Record<string, unknown>, string][]) {
    const { res } = await google(jar, await post(jar, 'step-up-google'), claims);
    assert.equal(res.status, 403, reason);
    assert.equal(jar.has('hnmo_stepup'), false, reason);
    const [last] = await audit();
    assert.deepEqual([last.event, last.reason], ['step-up-refused', reason]);
    assert.equal((await post(jar, 'confirm-computer-switch', { ownerOnly: true })).status, 403);
  }
  const { res, query } = await google(jar, await post(jar, 'step-up-google'));
  assert.equal(query.get('max_age'), '0');
  assert.deepEqual(JSON.parse(query.get('claims')!), { id_token: { auth_time: { essential: true } } });
  assert.equal(res.status, 200);
  assert.match(res.headers.getSetCookie().find((c) => c.startsWith('hnmo_stepup='))!, new RegExp(`Path=/c/${SLUG}; Max-Age=300; HttpOnly; Secure; SameSite=Strict$`));
  assert.equal((await post(jar, 'confirm-computer-switch', { ownerOnly: true })).status, 200);

  // A sign-in's answer never counts as a confirmation, and the confirmation ends with its time.
  const second = await signInGoogle();
  assert.equal(second.has('hnmo_stepup'), false);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 5 * MIN + 1000 });
  assert.equal((await post(jar, 'confirm-computer-switch', { ownerOnly: false })).status, 403, 'after five minutes');
  t.mock.timers.reset();
});

test('a confirmation started in one browser and finished in another counts in neither', async (t) => {
  const { post, google, signInGoogle } = setup(t);
  const thief = await signInGoogle();
  const ownerJar = await signInGoogle();
  const { res } = await google(thief, await post(thief, 'step-up-google'), {}, { jar: ownerJar });
  assert.equal(res.status, 403);
  assert.deepEqual([thief.has('hnmo_stepup'), ownerJar.has('hnmo_stepup')], [false, false]);
});

test('a confirmation with the password: both parts, each code once, ten tries, only in a known browser', async (t) => {
  const { post, signInPassword, code, audit } = setup(t);
  const jar = await signInPassword();
  assert.equal((await post(new Map([['hnmo_session', jar.get('hnmo_session')!]]), 'step-up', { password: PASSWORD, code: code() })).status, 403, 'not without the browser cookie');
  assert.equal((await post(new Map(), 'step-up', { password: PASSWORD, code: code() })).status, 401);
  assert.equal((await post(jar, 'step-up', { password: PASSWORD })).status, 403, 'no code, although the browser is known');
  assert.equal((await post(jar, 'step-up', { password: '<test-value-4>', code: code() })).status, 403);
  assert.equal((await post(jar, 'step-up', { password: PASSWORD, code: code() })).status, 200);
  const other = await signInPassword(new Map(), 1);
  assert.equal((await post(other, 'step-up', { password: PASSWORD, code: code() })).status, 403, 'the code was used');
  assert.deepEqual((await audit()).filter((e) => e.event.startsWith('step-up')).map((e) => [e.event, e.reason]), [
    ['step-up-refused', 'code'], ['step-up', undefined], ['step-up-refused', 'password'], ['step-up-refused', 'code']]);
  for (let i = 0; i < 9; i++) await post(other, 'step-up', { password: '<test-value-4>', code: '000000' });
  assert.equal((await post(other, 'step-up', { password: PASSWORD, code: code(1) })).status, 429, 'also with the right ones');
  assert.equal((await post(jar, 'step-up', { password: PASSWORD, code: code(1) })).status, 200, 'another browser is not locked');
});

test('switching the password off, or another account, ends the confirmations given with it', async (t) => {
  const { post, google, signInGoogle, code } = setup(t);
  const jar = await signInGoogle();
  assert.equal((await post(jar, 'step-up', { password: PASSWORD, code: code() })).status, 200);
  process.env.CONSOLE_PASSWORD_LOGIN = 'off';
  assert.equal((await post(jar, 'confirm-computer-switch', { ownerOnly: true })).status, 403);
  await google(jar, await post(jar, 'step-up-google'));
  assert.equal((await post(jar, 'confirm-computer-switch', { ownerOnly: true })).status, 200);
  const start = await post(jar, 'step-up-google');
  process.env.OWNER_GOOGLE_SUB = OTHER_SUB;
  assert.equal((await google(jar, start, { sub: OTHER_SUB })).res.status, 403, 'the account changed on the way');
});

test('every POST action of the console is classified, and one that is not does not run', async (t) => {
  const source = readFileSync(new URL('../netlify/functions/console.mts', import.meta.url), 'utf8');
  const cut = source.indexOf('async function handleAction(');
  assert.ok(cut > 0);
  const named = (text: string) => [...text.matchAll(/(?<![\w.])action === '([a-z.-]+)'/g)].map((m) => m[1]);
  // In front of the gate: an action whose condition says GET only answers; the others change something.
  const lines = source.slice(0, cut).split('\n');
  const reads = new Set(lines.filter((l) => l.includes("'GET'")).flatMap(named));
  const front = lines.flatMap(named).filter((name) => !reads.has(name));
  const found = new Set([...front, ...named(source.slice(cut))]);
  assert.ok(found.size > 45, 'the search still finds the actions');
  assert.deepEqual([...found].sort(), Object.keys(CONSOLE_POST_ACTIONS).sort());

  for (const action of ['latest', 'latest-resume', 'hvr-latest', 'hvr-latest-resume', 'test-release', 'licence-commerce', 'shop-payos', 'shop-bank', 'shop-donate', 'features-policy',
    'confirm-computer', 'confirm-computer-switch', 'issue', 'grant-licences', 'revoke', 'managed-key', 'make-key', 'make-release-key', 'seasons', 'download-policy']) {
    assert.equal(actionLevel(action, {}), 'step-up', action);
  }
  assert.equal(actionLevel('grant-licences', { preview: true }), 'session');
  for (const preview of ['true', 1, {}, null]) assert.equal(actionLevel('grant-licences', { preview }), 'step-up');
  for (const action of ['toString', '__proto__', 'constructor', 'new-action']) assert.equal(actionLevel(action, {}), null);

  const { post, signInPassword } = setup(t);
  assert.equal((await post(await signInPassword(), 'new-action')).status, 404);
});

test('the record: what was done and how it ended, without secrets; the console shows it', async (t) => {
  const { post, signInPassword, code, store } = setup(t);
  const jar = await signInPassword();
  await post(jar, 'step-up', { password: PASSWORD, code: code() });
  await post(jar, 'latest', { tag: 'not a version', notes: 'free text' });
  await post(jar, 'shop-payos', { payos: { clientId: 'payos-client', apiKey: 'payos-secret', checksumKey: 'payos-sum' } });
  await post(jar, 'delete-machine', { machine: MACHINE });
  const get = (headers: Record<string, string>) => consoleFn(new Request(`${BASE}/api/owner-audit`, { headers }), CTX);
  assert.equal((await get({ 'X-Console': '1' })).status, 401);
  assert.equal((await get({ 'X-Console': '1', Cookie: `hnmo_session=${jar.get('hnmo_session')}` })).status, 403);
  const { audit } = await (await get({ 'X-Console': '1', Cookie: cookieOf(jar) })).json() as { audit: { event: string; action?: string; target?: string; status?: number }[] };
  assert.deepEqual(audit.filter((e) => e.event === 'action').map((e) => [e.action, e.target, e.status]).reverse(), [['latest', undefined, 400], ['shop-payos', undefined, 400], ['delete-machine', MACHINE, 200]]);
  const text = ['audit/owner-console', 'audit/owner-console-refused'].map((k) => store.data.get(k) ?? '').join('');
  for (const secret of [PASSWORD, SUB, EMAIL, CTX.ip, 'payos-secret', 'free text', jar.get('hnmo_session')!]) assert.equal(text.includes(secret), false);
});

test('alerts: a refused sign-in and a new browser reach the phone, a stranger can not flood it, a broken one changes nothing', async (t) => {
  const { post, signInPassword, store, code } = setup(t);
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'), Buffer.from(publicKey.export({ format: 'jwk' }).y!, 'base64url')]);
  assert.ok(await savePushSubscription(store, { endpoint: 'https://push.example/one', keys: { p256dh: point.toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') } }, 'phone', new Date()));
  let sent = 0;
  globalThis.fetch = (async (to: string) => { if (String(to).startsWith('https://push.example/')) sent++; return new Response(null, { status: 201 }); }) as typeof fetch;
  for (let i = 0; i < 30; i++) await post(new Map(), 'login', { password: '<test-value-4>' }, `203.0.113.${100 + i}`);
  assert.equal(sent, 1, 'thirty refused tries, one alert');
  const jar = await signInPassword();
  assert.equal(sent, 2, 'the alert about the new browser still comes');
  await post(jar, 'login', { password: PASSWORD, code: code(1) });
  assert.equal(sent, 2, 'a known browser is no news');
  assert.equal((JSON.parse(store.data.get('audit/owner-console')!) as unknown[]).length, 2, 'refused tries are kept apart');

  // The next hour's alert, and the push service is down: refused stays refused, and right stays right.
  store.data.delete('limits/owner-alert/refused');
  globalThis.fetch = async () => { throw new Error('down'); };
  assert.equal((await post(new Map(), 'login', { password: '<test-value-4>' }, '203.0.113.7')).status, 401);
  store.data.delete('auth/code-used/sign-in');
  await signInPassword();
  const broken = { ...store, getWithMetadata: async () => { throw new Error('storage'); } } as unknown as typeof store;
  assert.deepEqual(await notifyOwnerSignIn(broken, 'refused'), { skipped: true });
  assert.equal(typeof await owner.ownerAudit(broken, { event: 'sign-in' }), 'string');
});

test('a stranger at the public address leaves no record, no alert and learns nothing', async (t) => {
  const { store } = setup(t, { OWNER_GOOGLE_SUB: SUB }, false);
  for (const query of ['', '?state=x&code=y', `?state=${'a'.repeat(32)}&code=y`, '?error=access_denied']) {
    const res = await handleOwnerAuth(new Request(`https://hub.example/api/owner-auth/callback${query}`), CTX);
    assert.equal(res.status, 403);
    assert.equal((await res.text()).includes(SLUG), false);
  }
  assert.equal([...store.data.keys()].every((k) => k.startsWith('limits/')), true);
  for (let i = 0; i < 40; i++) await handleOwnerAuth(new Request('https://hub.example/api/owner-auth/callback?state=x'), CTX);
  assert.equal((await handleOwnerAuth(new Request('https://hub.example/api/owner-auth/callback?state=x'), CTX)).status, 429);
});

test('old starts and ended sessions are cleaned up; the keys list names the settings without their values', async (t) => {
  const { post, signInPassword, store } = setup(t);
  await post(new Map(), 'google-start');
  await post(await signInPassword(), 'logout');
  const mine = () => [...store.data.keys()].filter((k) => k.startsWith('owner-auth-')).length;
  assert.equal(await owner.cleanupOwnerAuth(store), 0);
  assert.equal(mine(), 2);
  assert.equal(await owner.cleanupOwnerAuth(store, new Date(Date.now() + 9 * 60 * MIN)), 2);
  const inventory = JSON.stringify(await buildKeysAndSecretsInventory(store));
  assert.ok(inventory.includes('OWNER_GOOGLE_SUB'));
  assert.equal(inventory.includes(SUB), false);
});

test('the page: it asks for the confirmation, sends the same request again, and tells a stop from a failure', async () => {
  const { consolePage } = await import('../netlify/lib/console-page.mts');
  const { default: vm } = await import('node:vm');
  const html = consolePage('/c/x', true, { google: true, password: false });
  assert.match(html, /let signInWays = \{"google":true,"password":false\};/);
  assert.match(consolePage('/c/x'), /let signInWays = \{"google":false,"password":true\};/);
  const cut = (from: string, to: string) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));
  const sent: string[] = [];
  const answers = [[403, { error: 'step-up', google: true, password: false }], [200, { ok: true }], [403, { error: 'step-up' }], [403, { error: 'untrusted-device' }]] as [number, unknown][];
  const asked: unknown[] = [];
  let stop = false;
  const ctx = vm.createContext({
    BASE: '/c/x', showLogin: () => {}, t: (k: string) => k, JSON, Error, Object,
    fetch: async (_url: string, init: { body: string }) => { sent.push(init.body); const [status, body] = answers.shift()!; return { ok: status < 400, status, json: async () => body }; },
    askOwner: async (ways: unknown) => { asked.push(ways); if (stop) throw Object.assign(new Error('stepUpStopped'), { stepUp: true }); },
  });
  vm.runInContext(cut('async function api(', '/** The text for a failed') + cut('const failed =', '/** Tells the other') + cut('let stepUpOpen', '/** Asks the owner') + cut('function confirmOwner(', 'function askOwner(') + 'globalThis.failed = failed;', ctx);
  const page = ctx as unknown as { api: (a: string, b: unknown) => Promise<unknown>; failed: (e: unknown, k: string) => string };
  assert.deepEqual(await page.api('latest', { tag: '1.2.3', notes: 'typed' }), { ok: true });
  assert.deepEqual(sent, ['{"tag":"1.2.3","notes":"typed"}', '{"tag":"1.2.3","notes":"typed"}']);
  assert.equal(asked.length, 1);
  stop = true;
  const stopped = await page.api('shop-bank', {}).catch((e: unknown) => e);
  assert.equal(page.failed(stopped, 'invalidBank'), 'stepUpStopped');
  const other = await page.api('shop-bank', {}).catch((e: unknown) => e);
  assert.equal(page.failed(other, 'invalidBank'), 'invalidBank');
  assert.equal(sent.length, 4, 'a stop sends nothing again');
});
