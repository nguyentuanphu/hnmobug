// The hub, without Netlify: the licence check, sign-in, the console's licences, licence requests and their answer, the
// weekly report and its limit, and how bug reports group into issues. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as edSign } from 'node:crypto';
import { checkLicence } from '../netlify/lib/license.mts';
import { createSession, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { checkPassword, checkTotp, hashPassword, sign, totpCode, unsign } from '../netlify/lib/auth.mts';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { cleanRequest, cleanWeekly } from '../netlify/lib/report.mts';
import { listJson, READ_AT_ONCE, useStoreForTests } from '../netlify/lib/hub.mts';
import { addSeen, bugIssue, bugKey, noMention, readSeen, summaryBody, withSeen } from '../tools/reports-to-issues.mts';
import { memoryStore } from './memory-store.mts';
import consoleFn from './confirmed-console.mts';
import requestFn from '../netlify/functions/report.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import setupFn from '../netlify/functions/setup.mts';
import latestFn from '../netlify/functions/latest.mts';

process.env.SESSION_SECRET = 's'.repeat(40);
process.env.LICENCE_KEY_SECRET = 'k'.repeat(40);
process.env.CONSOLE_SLUG = 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH = hashPassword('correct horse battery');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const licenceFile = (body: object, key = privateKey) => {
  const payload = Buffer.from(JSON.stringify(body));
  return JSON.stringify({ payload: payload.toString('base64'), signature: edSign(null, payload, key).toString('base64') });
};
const MACHINE = '8e5abdd396d53501';
const ctx = { ip: '203.0.113.9' };
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://hub.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('a licence signed with one of the keys is known; a forged, broken or expired one is not', () => {
  const good = checkLicence(licenceFile({ licensee: 'Friends server', maxPlayers: 50, expires: '2027-01-01', machine: 'abc123', id: 'L-1' }), '2026-11-20', pem);
  assert.deepEqual(good, { valid: true, licensee: 'Friends server', maxPlayers: 50, expires: '2027-01-01', machine: 'abc123', id: 'L-1', folders: 1 });
  const other = generateKeyPairSync('ed25519');
  const otherPem = other.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  assert.equal(checkLicence(licenceFile({ licensee: 'B', maxPlayers: 9 }, other.privateKey), '2026-11-20', [otherPem, pem]).valid, true, 'either key');
  assert.deepEqual(checkLicence(licenceFile({ licensee: 'Forged', maxPlayers: 999 }, other.privateKey), '2026-11-20', pem), { valid: false, reason: 'signature' });
  assert.deepEqual(checkLicence('{"payload": 1}', '2026-11-20', pem), { valid: false, reason: 'broken' });
  assert.deepEqual(checkLicence(licenceFile({ licensee: 'Old', maxPlayers: 20, expires: '2026-11-19' }), '2026-11-20', pem), { valid: false, reason: 'expired' });
  assert.deepEqual(checkLicence(null, '2026-11-20', pem), { valid: false, reason: 'none' });
  assert.equal(checkLicence(licenceFile({ licensee: 'x', maxPlayers: 1 }), '2026-11-20').valid, false, 'the HNMO build key in the repository reads, and a throwaway key is not it');
});

test('password, authenticator code (RFC 6238) and signed cookies', () => {
  assert.equal(checkPassword('correct horse battery'), true);
  assert.equal(checkPassword('wrong'), false);
  assert.equal(totpCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082', 'the RFC test vector at 59 s');
  assert.equal(checkTotp('287082', 59_000), true);
  assert.equal(checkTotp('287082', 59_000 + 120_000), false, 'an old code is refused');
  const token = sign({ d: 'x', exp: 5 });
  assert.deepEqual(unsign(token), { d: 'x', exp: 5 });
  assert.equal(unsign(token.slice(0, -2) + 'AA'), null, 'a changed cookie is refused');
});

test('the licence key signs licences HNMO can read; its private half is stored encrypted', () => {
  const key = makeLicenceKey();
  assert.equal(key.data.includes('PRIVATE'), false);
  const file = signLicence({ licensee: 'Minh', maxPlayers: 40, expires: null, machine: MACHINE, issued: '2026-11-20T00:00:00Z', id: 'L-x' }, privatePem(key));
  const parsed = checkLicence(file, '2026-11-20', key.publicPem);
  assert.equal(parsed.valid && parsed.maxPlayers, 40);
});

test('what a weekly report and a request keep', () => {
  const weekly = cleanWeekly({ version: '1.0', players: { peak: 12.4, limit: 10, accounts: 30, graceStarted: '2026-11-20T07:00:00.0000000Z' }, health: { integrity: 'evil' }, features: { season9: true, plugins: ['A', 5] }, bugs: [{ text: 'short' }, { text: 'Twisting Slash shows no effect', category: 'skill' }], email: 'x@y' })!;
  assert.equal(weekly.players.peak, 12);
  assert.equal(weekly.players.graceStarted, '2026-11-20T07:00:00.0000000Z');
  assert.equal(cleanWeekly({ players: { graceStarted: '<script>' } })!.players.graceStarted, null);
  assert.equal(weekly.health.integrity, 'unknown');
  assert.deepEqual(weekly.features.plugins, ['A']);
  assert.equal(weekly.bugs.length, 1);
  assert.equal(JSON.stringify(weekly).includes('x@y'), false);
  assert.equal(cleanRequest({ name: 'Minh', token: 'short' }), null, 'a request needs a long secret');
});

test('the console: password, then the code on a new browser; issuing a licence answers the request', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const base = `/c/${process.env.CONSOLE_SLUG}`;
  assert.equal((await consoleFn(new Request('https://hub.example/c/other/'), ctx)).status, 404, 'another path shows the public 404 page');
  assert.equal((await consoleFn(new Request(`https://hub.example${base}/`), ctx)).status, 200);
  assert.equal((await consoleFn(new Request(`https://hub.example${base}/api/state`), ctx)).status, 401);
  const h = { 'X-Console': '1' };
  assert.equal((await consoleFn(post(`${base}/api/login`, { password: 'nope' }, h), ctx)).status, 401);
  assert.equal((await consoleFn(post(`${base}/api/login`, { password: 'correct horse battery' }), ctx)).status, 403, 'no header: refused');
  assert.deepEqual(await (await consoleFn(post(`${base}/api/login`, { password: 'correct horse battery' }, h), ctx)).json(), { needCode: true });
  const code = totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000));
  const signedIn = await consoleFn(post(`${base}/api/login`, { password: 'correct horse battery', code }, h), ctx);
  assert.equal(signedIn.status, 200);
  const jar = signedIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  assert.match(jar, /hnmo_device=.*hnmo_session=/);
  const as = { ...h, cookie: jar };

  // A server asks for a licence; the owner issues it; the server fetches it with its secret.
  const token = 'tok_' + 'x'.repeat(30);
  const asked = await (await requestFn(post('/api/request', { machine: MACHINE, name: 'Minh', players: 40, token, version: '1.0' }), ctx)).json() as { request: string };
  assert.ok(asked.request);
  assert.equal((await consoleFn(post(`${base}/api/issue`, { request: asked.request, licensee: 'Minh', maxPlayers: 40, machine: MACHINE }, as), ctx)).status, 400, 'no licence key yet');
  const made = await (await consoleFn(post(`${base}/api/make-key`, {}, as), ctx)).json() as { publicPem: string };
  assert.match(made.publicPem, /BEGIN PUBLIC KEY/);
  const issued = await (await consoleFn(post(`${base}/api/issue`, { request: asked.request, licensee: 'Minh', maxPlayers: 40, machine: MACHINE }, as), ctx)).json() as { licence: { id: string; file: string } };
  assert.equal((await requestFn(post('/api/licence', { machine: MACHINE, request: asked.request, token: 'tok_wrong' + 'x'.repeat(30) }), ctx)).status, 404, 'another secret gets nothing');
  const answer = await (await requestFn(post('/api/licence', { machine: MACHINE, request: asked.request, token }), ctx)).json() as { status: string; licence: string };
  assert.equal(answer.status, 'issued');
  assert.equal(answer.licence, issued.licence.file);
  assert.equal(checkLicence(answer.licence, '2026-11-20', made.publicPem).valid, true);

  // The state lists it all, never the request's secret.
  const state = await (await consoleFn(new Request(`https://hub.example${base}/api/state`, { headers: as }), ctx)).json() as Record<string, unknown[]>;
  assert.equal(state.requests.length, 1);
  assert.equal(JSON.stringify(state).includes('tokenHash'), false);

  // The weekly report: once in six days; a withdrawn licence is told.
  const weekly = { machine: MACHINE, version: '1.0', licence: answer.licence, players: { peak: 30, limit: 40 }, bugs: [{ text: 'Twisting Slash shows no effect', category: 'skill' }] };
  const first = await (await weeklyFn(post('/api/weekly', weekly), ctx)).json() as { ok: boolean; bugs: number; revoked: boolean };
  assert.deepEqual([first.ok, first.bugs, first.revoked], [true, 1, false]);
  assert.equal((await weeklyFn(post('/api/weekly', weekly), ctx)).status, 429, 'not twice in a week');
  const host = JSON.parse(store.data.get(`hosts/${MACHINE}`)!);
  assert.equal(host.licensee, 'Minh');
  assert.equal([...store.data.keys()].filter((k) => k.startsWith('pending/')).length, 1);
  await consoleFn(post(`${base}/api/revoke`, { licence: issued.licence.id }, as), ctx);
  host.lastSeen = new Date(Date.now() - 7 * 86400_000).toISOString();
  store.data.set(`hosts/${MACHINE}`, JSON.stringify(host));
  const second = await (await weeklyFn(post('/api/weekly', weekly), ctx)).json() as { revoked: boolean };
  assert.equal(second.revoked, true);

  // Removing the browser ends its session.
  const devices = (state.devices as { id: string }[]);
  await consoleFn(post(`${base}/api/forget-device`, { device: devices[0].id }, as), ctx);
  assert.equal((await consoleFn(new Request(`https://hub.example${base}/api/state`, { headers: as }), ctx)).status, 401);
  useStoreForTests(null);
});

test('browser trust lasts 365 days from each successful sign-in', async (context) => {
  const store = memoryStore();
  useStoreForTests(store);
  context.after(() => useStoreForTests(null));
  const day = 86400_000;
  const start = Date.now();
  let now = start;
  context.mock.method(Date, 'now', () => now);
  const base = `/c/${process.env.CONSOLE_SLUG}`;
  const login = (password: string, device?: string, code?: string) =>
    consoleFn(post(`${base}/api/login`, { password, code }, { 'X-Console': '1', cookie: device ?? '' }), ctx);
  const password = 'correct horse battery';
  const code = totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(start / 30_000));
  const first = await login(password, undefined, code);
  assert.deepEqual(await first.json(), { ok: true });
  const [deviceCookie, sessionCookie] = first.headers.getSetCookie();
  assert.match(deviceCookie, /Max-Age=31536000; HttpOnly; Secure; SameSite=Strict/);
  assert.match(sessionCookie, /Max-Age=2592000; HttpOnly; Secure; SameSite=Strict/);
  const device = unsign<{ exp: number; d: string }>(deviceCookie.split(';')[0].split('=')[1])!;
  assert.equal(device.exp, start + 365 * day);

  const returning = start + 20 * day;
  now = returning;
  const oldCookie = `hnmo_device=${sign({ d: device.d, exp: start + 30 * day })}`;
  const wrong = await login('wrong', oldCookie);
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.headers.getSetCookie(), []);
  const renewed = await login(password, oldCookie);
  assert.deepEqual(await renewed.json(), { ok: true });
  const [renewedCookie] = renewed.headers.getSetCookie();
  assert.match(renewedCookie, /Max-Age=31536000;/);
  assert.deepEqual(unsign(renewedCookie.split(';')[0].split('=')[1]), { k: 'device', exp: returning + 365 * day, d: device.d });
  assert.equal([...store.data.keys()].filter((key) => key.startsWith('devices/')).length, 1);

  now = returning + 365 * day + 1;
  const expired = await login(password, renewedCookie.split(';')[0]);
  assert.deepEqual(await expired.json(), { needCode: true });
  assert.deepEqual(expired.headers.getSetCookie(), []);
});

test('first use: the hub key proves it is the developer; the password and authenticator key are set once', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const saved = { hash: process.env.CONSOLE_PASSWORD_HASH, totp: process.env.CONSOLE_TOTP_SECRET };
  delete process.env.CONSOLE_PASSWORD_HASH;
  delete process.env.CONSOLE_TOTP_SECRET;
  process.env.HUB_KEY = 'h'.repeat(64);
  try {
    const base = `/c/${process.env.CONSOLE_SLUG}`;
    const h = { 'X-Console': '1' };
    assert.deepEqual(await (await consoleFn(new Request(`https://hub.example${base}/api/status`), ctx)).json(), { configured: false, google: false, password: false });
    assert.equal((await consoleFn(post(`${base}/api/login`, { password: 'whatever long one' }, h), ctx)).status, 409, 'nothing to sign in with yet');
    assert.equal((await consoleFn(post(`${base}/api/setup`, { hubKey: 'wrong', password: 'a fine long password' }, h), ctx)).status, 401);
    assert.equal((await consoleFn(post(`${base}/api/setup`, { hubKey: 'h'.repeat(64), password: 'short' }, h), ctx)).status, 400);
    const made = await (await consoleFn(post(`${base}/api/setup`, { hubKey: 'h'.repeat(64), password: 'a fine long password' }, h), ctx)).json() as { totpSecret: string; otpauth: string };
    assert.match(made.otpauth, /^otpauth:\/\/totp\//);
    assert.equal((await consoleFn(post(`${base}/api/setup`, { hubKey: 'h'.repeat(64), password: 'another long password' }, h), ctx)).status, 409, 'set once');
    assert.equal(JSON.stringify([...store.data.values()]).includes('a fine long password'), false, 'only the hash is kept');
    const code = totpCode(made.totpSecret, Math.floor(Date.now() / 30_000));
    const signedIn = await consoleFn(post(`${base}/api/login`, { password: 'a fine long password', code }, h), ctx);
    assert.equal(signedIn.status, 200);
    assert.deepEqual(await (await consoleFn(new Request(`https://hub.example${base}/api/status`), ctx)).json(), { configured: true, google: false, password: true });
  } finally {
    process.env.CONSOLE_PASSWORD_HASH = saved.hash;
    process.env.CONSOLE_TOTP_SECRET = saved.totp;
    useStoreForTests(null);
  }
});

test('the same bug from two servers is one issue that counts both', () => {
  const now = '2026-11-20T05:00:00Z';
  const bug = (text: string) => ({ id: 'B1', category: 'skill', text, server: '', place: '', status: '', info: '', reply: '', character: '', created: '' });
  const a = { kind: 'bug' as const, receivedAt: now, machine: 'aaaaaaaa', version: '1.0', licensee: 'Friends server', licenceProblem: null, bug: bug('Twisting Slash shows no effect!') };
  const b = { ...a, machine: 'bbbbbbbb', version: '1.1', licensee: null, bug: bug('twisting slash   shows no effect') };
  assert.equal(bugKey('skill', a.bug.text), bugKey('skill', b.bug.text));
  const issue = bugIssue(a, bugKey('skill', a.bug.text), addSeen(null, a));
  assert.deepEqual(issue.labels, ['bug-report', 'bug', 'area:skill', 'licensed']);
  const body = withSeen(issue.body, addSeen(readSeen(issue.body), b));
  assert.match(body, /Seen 2 times on 2 servers/);
  assert.equal(noMention('ask @admin'), 'ask @​admin');
  const summary = summaryBody([{ number: 1, title: '[skill] a', body: '', state: 'open', labels: [{ name: 'bug' }, { name: 'area:skill' }], updated_at: new Date().toISOString() }], '2026-11-21', new Date());
  assert.match(summary, /Open bugs: 1 \(skill 1\)/);
});

test('a licence seen on two computers is flagged for review (never auto-withdrawn); the old and new id of one computer count once; giving it back allows more', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const base = `/c/${process.env.CONSOLE_SLUG}`;
  const h = { 'X-Console': '1' };
  const code = totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000));
  const signedIn = await consoleFn(post(`${base}/api/login`, { password: 'correct horse battery', code }, h), ctx);
  const jar = signedIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const as = { ...h, cookie: jar };
  await consoleFn(post(`${base}/api/make-key`, {}, as), ctx);
  const OLD = 'aaaaaaaaaaaaaaaa', NEW = 'bbbbbbbbbbbbbbbb', OTHER = 'cccccccccccccccc';
  assert.equal((await consoleFn(post(`${base}/api/issue`, { licensee: 'Shared', maxPlayers: 30 }, as), ctx)).status, 400, 'machine id required');
  const issued = await (await consoleFn(post(`${base}/api/issue`, { licensee: 'Shared', maxPlayers: 30, machine: OLD }, as), ctx)).json() as { licence: { id: string; file: string } };
  const weekly = (machine: string, legacyMachine?: string) => ({ machine, legacyMachine, version: '1.1', licence: issued.licence.file, players: { peak: 3, limit: 30 } });

  // One computer: first under its old id, then (after the update) its real id with the old one beside it.
  assert.equal((await (await weeklyFn(post('/api/weekly', weekly(OLD)), ctx)).json() as { revoked: boolean }).revoked, false);
  const moved = await (await weeklyFn(post('/api/weekly', weekly(NEW, OLD)), ctx)).json() as { revoked: boolean; error?: string };
  assert.equal(moved.error, 'too soon', 'the same server under its new id: still once in six days');
  const host = JSON.parse(store.data.get(`hosts/${OLD}`)!);
  host.lastSeen = new Date(Date.now() - 7 * 86400_000).toISOString();
  store.data.set(`hosts/${OLD}`, JSON.stringify(host));
  assert.equal((await (await weeklyFn(post('/api/weekly', weekly(NEW, OLD)), ctx)).json() as { revoked: boolean }).revoked, false, 'old and new id: one computer');
  assert.equal(store.data.has(`hosts/${OLD}`), false, 'its record moved to the new id');
  assert.equal(JSON.parse(store.data.get(`hosts/${NEW}`)!).weeks.length, 2);

  // Another computer with the same licence: flagged for review, NEVER auto-withdrawn.
  const shared = await (await weeklyFn(post('/api/weekly', weekly(OTHER)), ctx)).json() as { revoked: boolean };
  assert.equal(shared.revoked, false);
  type Lic = { id: string; revoked: string | null; revokedReason?: string; sharedFlaggedAt?: string | null; sharedFlagReason?: string | null; manyComputers?: boolean; computers: { machine: string }[] };
  const state = async () => (await (await consoleFn(new Request(`https://hub.example${base}/api/state`, { headers: { cookie: jar, 'X-Console': '1' } }), ctx)).json() as { licences: Lic[] }).licences[0];
  const flagged = await state();
  assert.equal(flagged.revoked, null);
  assert.ok(flagged.sharedFlaggedAt);
  assert.match(flagged.sharedFlagReason!, /seen on 2 computers: bbbbbbbbbbbbbbbb, cccccccccccccccc/);
  assert.deepEqual(flagged.computers.map((c) => c.machine), [NEW, OTHER]);

  // Owner explicitly withdraws extras, then gives it back: more computers are fine for it from then on.
  await consoleFn(post(`${base}/api/revoke`, { licence: issued.licence.id, scope: 'extras' }, as), ctx);
  assert.ok((await state()).revoked);
  await consoleFn(post(`${base}/api/revoke`, { licence: issued.licence.id, undo: true }, as), ctx);
  const back = await state();
  assert.equal(back.revoked, null);
  assert.equal(back.manyComputers, true);
  const otherHost = JSON.parse(store.data.get(`hosts/${OTHER}`)!);
  otherHost.lastSeen = new Date(Date.now() - 7 * 86400_000).toISOString();
  store.data.set(`hosts/${OTHER}`, JSON.stringify(otherHost));
  assert.equal((await (await weeklyFn(post('/api/weekly', weekly(OTHER)), ctx)).json() as { revoked: boolean }).revoked, false);
  useStoreForTests(null);
});

test('the first-setup report keeps the system, the game, the host and the IP with its country; a licence fetch takes the old id', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const report = {
    machine: 'dddddddddddddddd', legacyMachine: 'eeeeeeeeeeeeeeee', version: '1.2',
    system: { os: 'Microsoft Windows 10.0.22631', arch: 'X64', cpu: 'Intel(R) Core(TM) i7-9700', cores: 8, ramGb: 15.94, freeDiskGb: 120.4, dotnet: '.NET 10.0.0' },
    game: { name: 'HenryN Mu Online', servers: [0, 1], seasons: ['s6', 'arena', 'classic', 'evil'], publicAddress: 'mu.example.net', language: 'vi-VN' },
    host: { name: 'Minh', contact: 'zalo 0900' },
    password: 'never kept',
  };
  const geo = { ...ctx, geo: { country: { code: 'VN', name: 'Vietnam' }, city: 'Hue\u0000', subdivision: { name: 'Thua Thien Hue' } } };
  assert.equal((await setupFn(post('/api/setup', { machine: 'x' }), geo)).status, 400);
  assert.equal((await setupFn(post('/api/setup', report), geo)).status, 200);
  const kept = JSON.parse(store.data.get('setups/dddddddddddddddd')!);
  assert.equal(kept.ip, '203.0.113.9');
  assert.equal(kept.country, 'VN · Vietnam');
  assert.equal(kept.city, 'Hue, Thua Thien Hue');
  assert.equal(kept.legacyMachine, 'eeeeeeeeeeeeeeee');
  assert.equal(kept.system.ramGb, 15.9);
  assert.deepEqual(kept.game.seasons, ['s6', 'arena', 'classic']);
  assert.deepEqual(kept.host, { name: 'Minh', contact: 'zalo 0900' });
  assert.equal(JSON.stringify(kept).includes('never kept'), false);
  assert.equal((await setupFn(post('/api/setup', report), geo)).status, 200);
  assert.equal(JSON.parse(store.data.get('setups/dddddddddddddddd')!).times, 2);
  await setupFn(post('/api/setup', report), geo);
  assert.equal((await setupFn(post('/api/setup', report), geo)).status, 429, 'three a day per computer');

  // A request made under the old id: its answer is fetched after the update with the new id and the old one beside it.
  const token = 'tok_' + 'y'.repeat(30);
  const asked = await (await requestFn(post('/api/request', { machine: 'eeeeeeeeeeeeeeee', name: 'Minh', players: 20, token }), ctx)).json() as { request: string };
  assert.equal((await requestFn(post('/api/licence', { machine: 'dddddddddddddddd', request: asked.request, token }), ctx)).status, 404, 'without the old id: another computer');
  const answer = await (await requestFn(post('/api/licence', { machine: 'dddddddddddddddd', legacyMachine: 'eeeeeeeeeeeeeeee', request: asked.request, token }), ctx)).json() as { status: string };
  assert.equal(answer.status, 'open');
  useStoreForTests(null);
});

test('the weekly report names the MU and its host; test machines are told apart, by the server or the developer', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const base = `/c/${process.env.CONSOLE_SLUG}`;
  const code = totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000));
  const signedIn = await consoleFn(post(`${base}/api/login`, { password: 'correct horse battery', code }, { 'X-Console': '1' }), ctx);
  const jar = signedIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const as = { 'X-Console': '1', cookie: jar };
  const REAL = '1111222233334444', DEV = '5555666677778888';
  await weeklyFn(post('/api/weekly', { machine: REAL, version: '1.0', game: { name: 'Mu Rồng Vàng' }, host: { name: 'Minh', contact: 'zalo 0900' } }), ctx);
  await weeklyFn(post('/api/weekly', { machine: DEV, version: '1.0', test: true }), ctx);
  type Host = { machine: string; test: boolean; latest: { game: { name: string }; host: { name: string; contact: string } } };
  const hosts = async () => (await (await consoleFn(new Request(`https://hub.example${base}/api/state`, { headers: as }), ctx)).json() as { hosts: Host[] }).hosts;
  let list = await hosts();
  const real = list.find((h) => h.machine === REAL)!;
  assert.deepEqual([real.test, real.latest.game.name, real.latest.host.name, real.latest.host.contact], [false, 'Mu Rồng Vàng', 'Minh', 'zalo 0900']);
  assert.equal(list.find((h) => h.machine === DEV)!.test, true, 'the server said it is a test machine');

  // The developer's mark wins, for one or several at once, and survives the next report.
  await consoleFn(post(`${base}/api/mark`, { machines: [REAL, DEV], test: true }, as), ctx);
  assert.deepEqual((await hosts()).map((h) => h.test), [true, true]);
  await consoleFn(post(`${base}/api/mark`, { machine: DEV, test: false }, as), ctx);
  list = await hosts();
  assert.equal(list.find((h) => h.machine === DEV)!.test, false, 'marked real although the server says test');
  assert.equal((await consoleFn(post(`${base}/api/mark`, { machine: 'nope', test: true }, as), ctx)).status, 400);
  useStoreForTests(null);
});

test('the newest release: set in the console, read by HNMO servers at /api/latest, none while the link is empty', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const base = `/c/${process.env.CONSOLE_SLUG}`;
  const code = totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000));
  const signedIn = await consoleFn(post(`${base}/api/login`, { password: 'correct horse battery', code }, { 'X-Console': '1' }), ctx);
  const as = { 'X-Console': '1', cookie: signedIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
  assert.equal((await latestFn(new Request('https://hub.example/api/latest'))).status, 404, 'none yet');
  assert.equal((await latestFn(new Request('https://hub.example/download'))).status, 503, 'no archive when no release is published');
  assert.equal((await consoleFn(post(`${base}/api/latest`, { tag: '1.0.0', url: 'http://plain.example/HNMO.zip' }, as), ctx)).status, 400, 'https only');
  assert.equal((await consoleFn(post(`${base}/api/latest`, { tag: 'v1' }, as), ctx)).status, 400, 'a version like 1.0.0');
  const prevUpdates = process.env.UPDATES_URL;
  delete process.env.UPDATES_URL;
  await consoleFn(post(`${base}/api/latest`, { tag: '1.2.0', notes: 'Arena' }, as), ctx);
  process.env.UPDATES_URL = 'https://updates.example/';
  const fromStorage = await (await latestFn(new Request('https://hub.example/api/latest'))).json() as Record<string, string>;
  assert.equal(fromStorage.html_url, 'https://updates.example/releases/1.2.0/HNMO.zip', 'no link: the release\'s own zip');
  assert.equal(fromStorage.manifest_url, '');
  assert.equal(fromStorage.files_url, '');
  delete process.env.UPDATES_URL;
  await consoleFn(post(`${base}/api/latest`, { tag: '1.2.0', url: 'https://downloads.example/HNMO.zip', notes: 'Arena' }, as), ctx);
  process.env.UPDATES_URL = 'https://updates.example/';
  const latest = await (await latestFn(new Request('https://hub.example/api/latest'))).json() as Record<string, string>;
  assert.equal(latest.tag_name, '1.2.0');
  assert.equal(latest.html_url, 'https://downloads.example/HNMO.zip');
  assert.equal(latest.body, 'Arena');
  assert.ok(latest.published_at);
  // Signed-out server archive request redirects to /account?next=...
  const gatedRedirect = await latestFn(new Request('https://hub.example/download'));
  assert.equal(gatedRedirect.status, 302);
  assert.equal(gatedRedirect.headers.get('location'), 'https://hub.example/account?next=%2Fdownload');
  const hostAcc = await upsertVerifiedAccount(store, { email: 'dl-hub@example.com', method: 'email' });
  const { cookieValue: hostSess } = await createSession(store, hostAcc.id, 'web', ctx.ip);
  const hostCookieHeader = { Cookie: `hnmo_account=${encodeURIComponent(hostSess)}` };
  for (const method of ['GET', 'HEAD']) {
    const download = await latestFn(new Request('https://hub.example/download', { method, headers: hostCookieHeader }));
    assert.equal(download.status, 302);
    assert.equal(download.headers.get('location'), 'https://updates.example/releases/1.2.0/HNMO-windows-x64.zip', 'default /download serves Windows x64 per-OS package');
  }
  for (const [os, file] of [
    ['linux', 'HNMO-linux-x64.deb'],
    ['deb', 'HNMO-linux-x64.deb'],
    ['linux-tar', 'HNMO-linux-x64.tar.gz'],
    ['linux-arm64', 'HNMO-linux-arm64.deb'],
    ['linux-arm64-tar', 'HNMO-linux-arm64.tar.gz'],
    ['windows', 'HNMO-windows-x64.zip'],
    ['all', 'HNMO.zip'],
    ['nonsense', 'HNMO-windows-x64.zip'],
  ]) {
    const perSystem = await latestFn(new Request(`https://hub.example/download?os=${os}`, { headers: hostCookieHeader }));
    assert.equal(perSystem.status, 302);
    assert.equal(perSystem.headers.get('location'), `https://updates.example/releases/1.2.0/${file}`, `?os=${os}`);
  }
  // 1.2.0 without verified macosTag must fail closed (503 macOS version coming soon).
  for (const macOs of ['macos', 'mac']) {
    const macPending = await latestFn(new Request(`https://hub.example/download?os=${macOs}`));
    assert.equal(macPending.status, 503, `?os=${macOs} without macosTag`);
  }
  // The desktop game client: sent to the release's HNMO-client.zip only when the storage has it.
  assert.equal(latest.client_url, 'https://hub.example/download?os=client');
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  try {
    for (const [present, status] of [[false, 503], [true, 302]] as const) {
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        asked.push(`${init?.method} ${String(input)}`);
        return new Response(null, { status: present ? 200 : 404, headers: present ? { 'content-length': '1300000000' } : {} });
      }) as typeof fetch;
      const client = await latestFn(new Request('https://hub.example/download?os=client'));
      assert.equal(client.status, status, `client zip ${present ? 'stored' : 'not stored'}`);
      if (present) assert.equal(client.headers.get('location'), 'https://updates.example/releases/1.2.0/HNMO-client.zip');
      else assert.match(await client.text(), /desktop game client/);
    }
    globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
    assert.equal((await latestFn(new Request('https://hub.example/download?os=client'))).status, 503, 'storage not answering: not a broken link');
    // #569 (14 Dec 2026): a legacy release without per-OS packages (1.0.6) answers 404 for them; Windows and Linux x64 fall
    // back to that release's HNMO.zip / HNMO-linux.deb, macOS serves HNMO-macos.zip once verified present, and arm64/tar.gz are unavailable.
    await store.setJSON('config/latest', { tag: '1.0.6', url: 'https://downloads.example/HNMO.zip', notes: 'Legacy', published: '2026-12-14T00:00:00Z' });
    const legacy = new Set(['HNMO.zip', 'HNMO-macos.zip', 'HNMO-linux.deb', 'HNMO-client.zip']);
    globalThis.fetch = (async (input: string | URL | Request) => {
      const name = String(input).split('/').pop() || '';
      return new Response(null, { status: legacy.has(name) ? 200 : 404, headers: { 'content-length': '900' } });
    }) as typeof fetch;
    for (const [os, file] of [['', 'HNMO.zip'], ['windows', 'HNMO.zip'], ['nonsense', 'HNMO.zip'], ['linux', 'HNMO-linux.deb'], ['deb', 'HNMO-linux.deb'], ['macos', 'HNMO-macos.zip'], ['mac', 'HNMO-macos.zip'], ['all', 'HNMO.zip']]) {
      for (const method of ['GET', 'HEAD']) {
        const res = await latestFn(new Request(`https://hub.example/download${os ? '?os=' + os : ''}`, { method, headers: hostCookieHeader }));
        assert.equal(res.status, 302, `legacy ${os || 'default'} ${method}`);
        assert.equal(res.headers.get('location'), `https://updates.example/releases/1.0.6/${file}`, `legacy ${os || 'default'}`);
      }
    }
    for (const os of ['linux-tar', 'linux-arm64', 'linux-arm64-tar']) {
      assert.equal((await latestFn(new Request(`https://hub.example/download?os=${os}`, { headers: hostCookieHeader }))).status, 503, `legacy ${os}: none, not x64`);
    }
    await store.setJSON('config/latest', { tag: '1.2.0', url: 'https://downloads.example/HNMO.zip', notes: 'Arena', published: '2026-12-15T00:00:00Z', macosTag: '1.2.0' });
    // A per-OS release answers 200 for its own names: they are used as they are.
    globalThis.fetch = (async () => new Response(null, { status: 200, headers: { 'content-length': '900' } })) as typeof fetch;
    for (const [os, file] of [['windows', 'HNMO-windows-x64.zip'], ['linux', 'HNMO-linux-x64.deb'], ['linux-arm64', 'HNMO-linux-arm64.deb']]) {
      assert.equal((await latestFn(new Request(`https://hub.example/download?os=${os}`, { headers: hostCookieHeader }))).headers.get('location'), `https://updates.example/releases/1.2.0/${file}`, `per-OS ${os}`);
    }
    // Storage not answering (not a 404): keep the per-OS name rather than guess.
    globalThis.fetch = (async () => new Response(null, { status: 503 })) as typeof fetch;
    assert.equal((await latestFn(new Request('https://hub.example/download?os=windows', { headers: hostCookieHeader }))).headers.get('location'), 'https://updates.example/releases/1.2.0/HNMO-windows-x64.zip', 'storage 503');
    // J8: the signed manifest and its signature, the same way (only when stored).
    assert.equal(latest.client_manifest_url, 'https://hub.example/download?os=client-manifest');
    assert.equal(latest.client_signature_url, 'https://hub.example/download?os=client-signature');
    globalThis.fetch = (async () => new Response(null, { status: 200, headers: { 'content-length': '400' } })) as typeof fetch;
    for (const [os, file] of [['client-manifest', 'HNMO-client.manifest.json'], ['client-signature', 'HNMO-client.manifest.json.sig']]) {
      const res = await latestFn(new Request(`https://hub.example/download?os=${os}`));
      assert.equal(res.status, 302, os);
      assert.equal(res.headers.get('location'), `https://updates.example/releases/1.2.0/${file}`, os);
    }
    // As the CDN really answers (brotli JSON): a 200 with no length is stored for the manifest and its signature...
    globalThis.fetch = (async () => new Response(null, { status: 200 })) as typeof fetch;
    for (const os of ['client-manifest', 'client-signature']) {
      assert.equal((await latestFn(new Request(`https://hub.example/download?os=${os}`))).status, 302, `${os} without a length`);
    }
    // ...but not for the zip (negative control), and a 404 is never stored.
    assert.equal((await latestFn(new Request('https://hub.example/download?os=client'))).status, 503, 'zip without a length');
    globalThis.fetch = (async () => new Response(null, { status: 404 })) as typeof fetch;
    assert.equal((await latestFn(new Request('https://hub.example/download?os=client-manifest'))).status, 503, 'manifest 404');
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(asked, ['HEAD https://updates.example/releases/1.2.0/HNMO-client.zip', 'HEAD https://updates.example/releases/1.2.0/HNMO-client.zip']);
  process.env.UPDATES_URL = 'https://github.com/example/releases';
  assert.equal((await latestFn(new Request('https://hub.example/download'))).status, 503, 'no repository link for the website download');
  await consoleFn(post(`${base}/api/latest`, { tag: '' }, as), ctx);
  delete process.env.UPDATES_URL;
  assert.equal((await latestFn(new Request('https://hub.example/api/latest'))).status, 404, 'cleared');
  useStoreForTests(null);
});

test('the console reads its records in parallel, all of them, in order', async () => {
  const store = memoryStore();
  for (let i = 0; i < 40; i++) await store.setJSON(`hosts/${String(i).padStart(2, '0')}`, { n: i });
  await store.setJSON('requests/x', { n: -1 });
  const data = store.data;
  let inFlight = 0;
  let most = 0;
  store.get = (async (key: string) => {
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight--;
    const value = data.get(key);
    return value === undefined ? null : JSON.parse(value);
  }) as typeof store.get;
  const values = await listJson<{ n: number }>(store, 'hosts/');
  assert.deepEqual(values.map((v) => v.n), Array.from({ length: 40 }, (_, i) => i));
  assert.equal(most, READ_AT_ONCE, 'one at a time made the console slow');
});

test('licence packages can be changed and orders reviewed only through the authenticated console', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const path = '/c/' + process.env.CONSOLE_SLUG + '/api/licence-commerce';
    const headers = { 'X-Console': '1' };
    const body = { packages: [{ id: 'test', kind: 'plan', name: { en: 'Fictional', vi: 'Thử' }, description: { en: 'Fictional', vi: 'Thử' },
      maxPlayers: 50, seasons: ['s6'], billing: 'year', durationDays: 366, prices: { vnd: 150000 }, order: 1, active: true }] };
    assert.equal((await consoleFn(post(path, body, headers), ctx)).status, 401);
    assert.equal((await consoleFn(new Request('https://hub.example' + path), ctx)).status, 401);
    await store.setJSON('devices/fictional', { id: 'fictional' });
    const token = sign({ d: 'fictional', exp: Date.now() + 60_000 });
    const Cookie = 'hnmo_session=' + token;
    assert.equal((await consoleFn(post(path, body, { Cookie }), ctx)).status, 403);
    assert.equal((await consoleFn(post(path, body, { ...headers, Cookie }), ctx)).status, 200);
    const response = await consoleFn(new Request('https://hub.example' + path, { headers: { Cookie } }), ctx);
    const answer = await response.json() as Record<string, unknown>;
    assert.deepEqual(answer.packages, body.packages);
    assert.deepEqual(answer.orders, []);
    assert.deepEqual(answer.shopOrders, []);
    assert.equal(answer.bank, null);
    assert.equal((answer.providers as Record<string, boolean>).bank, false);
    assert.equal((await consoleFn(post(path, { packages: [{ ...body.packages[0], prices: { eur: 5 } }] }, { ...headers, Cookie }), ctx)).status, 400);
  } finally {
    useStoreForTests(null);
  }
});

test('the owner alone can download the filtered order CSV without buyer details', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const base = '/c/' + process.env.CONSOLE_SLUG + '/api/';
  await store.setJSON('devices/order-review-device', {});
  const cookie = 'hnmo_session=' + sign({ exp: Date.now() + 60_000, d: 'order-review-device' });
  const rejected = await consoleFn(new Request(`https://hub.example${base}licence-orders.csv`), ctx);
  assert.equal(rejected.status, 401);

  const order = {
    id: 'fictional-order', at: '2026-11-23T13:30:28Z', sessionId: 'cs_test_fictional',
    package: { id: 'test', name: '=Fictional, "package"', currency: 'aud', unitAmount: 1495, description: 'Internal catalogue metadata' },
    email: 'fictional-buyer@example.test', ip: '192.0.2.9',
  };
  await store.setJSON('licence-orders/fictional-order', order);
  await store.setJSON('licence-payments/fictional-order/event', { intent: 'pi_fictional' });
  const get = (action: string) => consoleFn(new Request(`https://hub.example${base}${action}`, { headers: { cookie } }), ctx);
  assert.equal((await get('licence-orders.csv?from=2026-02-30')).status, 400);
  assert.equal((await get('licence-orders?from=2026-11-24&to=2026-11-23')).status, 400);
  assert.equal((await get('licence-orders?status=other')).status, 400);
  assert.equal((await get('licence-orders?page=0')).status, 400);

  const overview = await (await get('licence-orders?from=2026-11-24&to=2026-11-24&status=verified')).text();
  assert.match(overview, /"id":"fictional-order"/);
  const response = await get('licence-orders.csv?from=2026-11-24&to=2026-11-24&status=verified');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.match(response.headers.get('Content-Disposition') ?? '', /^attachment; filename="hnmo-test-licence-orders-\d{4}-\d{2}-\d{2}\.csv"$/);
  const csv = await response.text();
  assert.match(csv, /2026-11-24 00:30:28 GMT\+11:00/);
  assert.match(csv, /"'=Fictional, ""package""","AUD","1495","verified"/);
  const unrelated = await (await get('licence-orders.csv?status=pending')).text();
  assert.doesNotMatch(unrelated, /fictional-order/);
  for (const output of [csv, overview]) {
    assert.doesNotMatch(output, /fictional-buyer|192\.0\.2\.9|cs_test_|pi_fictional|catalogue metadata/);
  }
});

test('weekly auto-errors require the host credential, are cleaned, acknowledged and deduplicated', async context => {
  const store = memoryStore();
  useStoreForTests(store);
  const oldKeys = process.env.AUTO_ERROR_FORWARD_KEYS;
  const key = 'fixture-only-'.padEnd(36, 'a');
  process.env.AUTO_ERROR_FORWARD_KEYS = JSON.stringify({ [MACHINE]: key });
  context.after(() => {
    if (oldKeys === undefined) delete process.env.AUTO_ERROR_FORWARD_KEYS;
    else process.env.AUTO_ERROR_FORWARD_KEYS = oldKeys;
    useStoreForTests(null);
  });

  const approval = 'a'.repeat(32);
  const classicApproval = 'c'.repeat(32);
  const sample = { kind: 'auto-error', approval, season: 's9', errorKind: 'error', fingerprint: 'error|main.js|12',
    count: 7, message: 'person@example.invalid', stack: '192.0.2.7 /home/PrivateName Bearer fakeJwt' };
  const classicSample = { ...sample, approval: classicApproval, season: 'classic' };
  const payload = { machine: MACHINE, autoErrors: [sample, sample, classicSample, { ...sample, approval: 'f'.repeat(32), fingerprint: 'error|person@example.invalid|12' }] };
  const send = async (credential: string) => {
    const response = await weeklyFn(post('/api/weekly', payload, { 'X-Hnmo-Auto-Error-Key': credential }), ctx);
    assert.equal(response.status, 200);
    return await response.json() as { autoAccepted: string[] };
  };

  const denied = await weeklyFn(post('/api/weekly', payload, { 'X-Hnmo-Auto-Error-Key': 'bad' }), ctx);
  assert.equal(denied.status, 403);
  assert.equal((await store.list({ prefix: 'pending/' })).blobs.length, 0);
  assert.equal(await store.get(`hosts/${MACHINE}`), null);
  assert.deepEqual((await send(key)).autoAccepted, [approval, classicApproval]);
  const pending = (await store.list({ prefix: 'pending/' })).blobs;
  assert.equal(pending.length, 2);
  const pendingTexts = await Promise.all(pending.map(b => store.get(b.key, { type: 'text' }) as Promise<string>));
  const raw = pendingTexts.find(t => t.includes('Automatic error (s9)'))!;
  const rawClassic = pendingTexts.find(t => t.includes('Automatic error (classic)'))!;
  assert.match(raw, /Automatic error \(s9\)/);
  assert.match(rawClassic, /Automatic error \(classic\)/);
  assert.doesNotMatch(raw + rawClassic, /example\.invalid|192\.0\.2\.7|PrivateName|fakeJwt|fixture-only/);

  for (const b of pending) {
    const txt = (await store.get(b.key, { type: 'text' })) as string;
    await store.set(b.key.replace(/^pending\//, 'done/'), txt);
    await store.delete(b.key);
  }
  await store.delete(`hosts/${MACHINE}`);
  assert.deepEqual((await send(key)).autoAccepted, [approval, classicApproval]);
  assert.equal((await store.list({ prefix: 'pending/' })).blobs.length, 0);
});
