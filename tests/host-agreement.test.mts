// The host agreement: its exact wordings, the acceptances servers send in, the owner's console and the public pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { createSession, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import { HOST_AGREEMENT_PREFIX, HOST_AGREEMENT_WORDINGS, type AcceptanceRecord } from '../netlify/lib/host-agreement.mts';
import { buildConsoleHostsEnrichment, deleteHostAccount, recordMachineAccountLink, unlinkHostLink } from '../netlify/lib/host-links.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { deleteMachine } from '../netlify/lib/limits.mts';
import consoleFn from '../netlify/functions/console.mts';
import portalFn from '../netlify/functions/account-portal.mts';
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ??= 'agreement-test-secret-0123456789abcdef0123456';
process.env.SESSION_SECRET ??= 'agreement-test-session-0123456789abcdef01234';
process.env.CONSOLE_SLUG ??= 'agreement-test-slug-0123456789';
const ROOT = join(import.meta.dirname, '..');
const TEXTS = join(ROOT, 'docs', 'host-agreement');
const VERSION = '2026-12-24';
const PINNED = {
  en: '7fccd7d3dc2c4a47b0133516e3b6764a52676cc88792d0b43d3bc470d8b779f1',
  vi: '5f37174efca18f71e9fbc2808e7d3595603c319acdbc426a8c7309ea87e4b076',
};
const CTX = { ip: '198.51.100.7' } as never;
const A = 'a1a1a1a1a1a1a1a1', B = 'b2b2b2b2b2b2b2b2';

const acceptance = (more: Record<string, unknown> = {}) => ({
  id: randomUUID(), acceptedAt: '2026-12-24T01:02:03.1234567Z', version: VERSION, language: 'vi', textHash: PINNED.vi, via: 'google', ...more,
});

async function setup(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const host = async (email: string, machine: string | null) => {
    const account = await upsertVerifiedAccount(store, { email, method: 'google', googleSub: 'sub-' + email });
    if (machine) await link(account.id, machine);
    return { id: account.id, bearer: (await createSession(store, account.id, 'desktop', '198.51.100.7')).bearerToken };
  };
  const link = (accountId: string, machine: string) => recordMachineAccountLink(store, { machine, accountId, method: 'google', purpose: 'account' });
  const send = async (bearer: string | null, body: unknown) => {
    const res = await portalFn(new Request('https://hnmo.au/api/account/host-agreement', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HNMO-Account': '1', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: typeof body === 'string' ? body : JSON.stringify(body) }), CTX);
    return { status: res.status, body: await res.json() as { ok?: boolean; stored?: string[]; refused?: { id: string | null; reason: string }[]; error?: string } };
  };
  const records = async () => {
    const { blobs } = await store.list({ prefix: HOST_AGREEMENT_PREFIX });
    return Promise.all(blobs.map(async (b) => (await store.get(b.key, { type: 'json' })) as AcceptanceRecord));
  };
  await store.setJSON('devices/dev1', { id: 'dev1' });
  const token = signSession({ d: 'dev1', exp: Date.now() + 3600_000 });
  const csv = async (cookie = `hnmo_session=${token}; hnmo_device=${token}`) =>
    consoleFn(new Request(`https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/host-agreements.csv`, { headers: { Cookie: cookie } }), CTX);
  return { store, host, link, send, records, csv, token };
}

test('the approved wordings are unchanged, and the Hub knows every wording that is kept', () => {
  for (const language of ['en', 'vi'] as const) {
    assert.equal(createHash('sha256').update(readFileSync(join(TEXTS, `${VERSION}.${language}.txt`))).digest('hex'), PINNED[language]);
    assert.equal(HOST_AGREEMENT_WORDINGS[VERSION][language], PINNED[language]);
  }
  const known = Object.entries(HOST_AGREEMENT_WORDINGS).flatMap(([version, texts]) => Object.entries(texts).map(([language, hash]) => {
    assert.equal(createHash('sha256').update(readFileSync(join(TEXTS, `${version}.${language}.txt`))).digest('hex'), hash);
    return `${version}.${language}.txt`;
  }));
  assert.deepEqual(readdirSync(TEXTS).sort(), known.sort());
  assert.match(readFileSync(join(ROOT, '.gitattributes'), 'utf8'), /^docs\/host-agreement\/\*\.txt -text$/m);
});

test('an acceptance is stored once with what the evidence needs, and never changed', async (t) => {
  const { host, send, records } = await setup(t);
  const one = await host('one@example.com', A);
  const first = acceptance(), second = acceptance({ language: 'en', textHash: PINNED.en, via: 'command-line' });
  assert.deepEqual(await send(one.bearer, { machine: A, acceptances: [first, second] }), { status: 200, body: { ok: true, stored: [first.id, second.id], refused: [] } });
  const before = await records();
  assert.equal(before.length, 2);
  const kept = before.find((r) => r.id === first.id)!;
  assert.ok(Math.abs(Date.now() - Date.parse(kept.receivedAt)) < 60_000);
  assert.deepEqual(kept, { ...first, accountId: one.id, machine: A, receivedAt: kept.receivedAt, known: true });

  // The same id again, also with other contents: stored already, and nothing is overwritten.
  const again = await send(one.bearer, { machine: A, acceptances: [{ ...first, version: 'other', via: 'offline' }] });
  assert.deepEqual(again.body, { ok: true, stored: [first.id], refused: [] });
  assert.deepEqual(await records(), before);
});

test('the same acceptance sent twice at one moment is stored once', async (t) => {
  const { host, send, records } = await setup(t);
  const one = await host('one@example.com', A);
  const a = acceptance();
  const both = await Promise.all([1, 2].map(() => send(one.bearer, { machine: A, acceptances: [a, a] })));
  for (const r of both) assert.deepEqual(r.body, { ok: true, stored: [a.id], refused: [] });
  assert.equal((await records()).length, 1);
});

test('an id of somebody else is refused without a word about it, and stays theirs', async (t) => {
  const { host, link, send, records } = await setup(t);
  const one = await host('one@example.com', A), two = await host('two@example.com', B);
  const a = acceptance(), own = acceptance();
  await send(one.bearer, { machine: A, acceptances: [a] });
  const taken = await send(two.bearer, { machine: B, acceptances: [a, own] });
  assert.deepEqual(taken, { status: 200, body: { ok: true, stored: [own.id], refused: [{ id: a.id, reason: 'not-accepted' }] } });
  assert.equal((await records()).find((r) => r.id === a.id)?.accountId, one.id);
  // Another computer of the same account is not the one that sent it either.
  await link(one.id, 'c3c3c3c3c3c3c3c3');
  assert.deepEqual(await send(one.bearer, { machine: 'c3c3c3c3c3c3c3c3', acceptances: [a] }), { status: 403, body: { error: 'other-machine' } });
  const third = await host('one@example.com', 'c3c3c3c3c3c3c3c3');
  assert.deepEqual((await send(third.bearer, { machine: 'c3c3c3c3c3c3c3c3', acceptances: [a] })).body.stored, []);
});

test('only a signed-in account with this computer linked to it can store', async (t) => {
  const { host, send, records, store } = await setup(t);
  const one = await host('one@example.com', A), two = await host('two@example.com', null);
  const body = { machine: A, acceptances: [acceptance()] };
  assert.equal((await send(null, body)).status, 403, 'neither signed in nor from the site');
  assert.equal((await send('wrong', body)).status, 401);
  assert.equal((await send(two.bearer, body)).status, 409, 'linked to somebody else');
  assert.equal((await send(one.bearer, { ...body, machine: B })).status, 409, 'not linked at all');
  await unlinkHostLink(store, one.id, A);
  assert.equal((await send(one.bearer, body)).status, 409, 'not linked any more');
  assert.equal((await records()).length, 0);
});

test('a bad entry is refused with its id and a reason, and the good ones next to it are stored', async (t) => {
  const { host, send, records } = await setup(t);
  const one = await host('one@example.com', A);
  const cases: [string, Record<string, unknown>][] = [
    ['id', { id: 'x' }], ['id', { id: randomUUID() + '/..' }], ['id', { id: 1 }], ['id', { id: 'y'.repeat(500) }],
    ['acceptedAt', { acceptedAt: '2026-12-24' }], ['acceptedAt', { acceptedAt: '2026-12-24T01:02:03+07:00' }], ['acceptedAt', { acceptedAt: '2026-02-31T01:02:03Z' }],
    ['acceptedAt', { acceptedAt: '2026-12-24T25:02:03Z' }], ['acceptedAt', { acceptedAt: 1 }],
    ['version', { version: '' }], ['version', { version: '=1+1' }], ['version', { version: 'v'.repeat(33) }], ['language', { language: 'fr' }], ['language', { language: ['en'] }],
    ['textHash', { textHash: PINNED.vi.slice(1) }], ['textHash', { textHash: 'g'.repeat(64) }], ['via', { via: 'phone' }], ['via', { via: undefined }], ['opened', { opened: 'yes' }],
  ];
  for (const [reason, more] of cases) {
    const good = acceptance(), bad = acceptance(more);
    const id = typeof bad.id === 'string' ? bad.id.slice(0, 64) : null;
    assert.deepEqual(await send(one.bearer, { machine: A, acceptances: [bad, good] }), { status: 200, body: { ok: true, stored: [good.id], refused: [{ id, reason }] } });
  }
  assert.deepEqual((await send(one.bearer, { machine: A, acceptances: [null, 'x'] })).body, { ok: true, stored: [], refused: [{ id: null, reason: 'entry' }, { id: null, reason: 'entry' }] });
  assert.equal((await records()).length, cases.length);

  // Corrected and sent again later, it is stored; more than 20 at once: the rest waits for the next time.
  const late = acceptance({ via: 'phone' });
  await send(one.bearer, { machine: A, acceptances: [late] });
  assert.deepEqual((await send(one.bearer, { machine: A, acceptances: [{ ...late, via: 'update' }] })).body, { ok: true, stored: [late.id], refused: [] });
  const many = Array.from({ length: 21 }, () => acceptance({ via: 'command-line', opened: true }));
  const first = (await send(one.bearer, { machine: A, acceptances: many })).body;
  assert.equal(first.stored?.length, 20);
  assert.deepEqual(first.refused, [{ id: many[20].id, reason: 'too-many' }]);
});

test('only a body that cannot be read is refused as a whole', async (t) => {
  const { host, send, records } = await setup(t);
  const one = await host('one@example.com', A);
  for (const acceptances of [undefined, null, {}, 'x', 1]) assert.deepEqual(await send(one.bearer, { machine: A, acceptances }), { status: 400, body: { error: 'invalid-acceptances' } });
  assert.equal((await send(one.bearer, { machine: 'nope', acceptances: [acceptance()] })).status, 400);
  assert.equal((await send(one.bearer, 'null')).status, 400);
  assert.equal((await send(one.bearer, '{')).status, 400);
  assert.equal((await send(one.bearer, { machine: A, acceptances: [acceptance()], more: 'x'.repeat(20_000) })).status, 413);
  assert.equal((await records()).length, 0);
  assert.deepEqual(await send(one.bearer, { machine: A, acceptances: [] }), { status: 200, body: { ok: true, stored: [], refused: [] } });
});

test('whether the text was opened is stored; a field the Hub does not know is ignored', async (t) => {
  const { host, send, records } = await setup(t);
  const one = await host('one@example.com', A);
  for (const [sent, kept] of [[true, true], [false, false], [undefined, undefined], [null, undefined]] as const) {
    const a = acceptance({ opened: sent, later: { any: 'thing' } });
    assert.deepEqual((await send(one.bearer, { machine: A, acceptances: [a], more: 1 })).body, { ok: true, stored: [a.id], refused: [] });
    const record = (await records()).find((r) => r.id === a.id)!;
    assert.equal(record.opened, kept);
    assert.equal('opened' in record, kept !== undefined);
    assert.equal('later' in record, false);
  }
});

test('a server that never stops sending is held back for the day', async (t) => {
  const { host, send } = await setup(t);
  const one = await host('one@example.com', A);
  const body = { machine: A, acceptances: [acceptance()] };
  for (let i = 0; i < 48; i++) assert.equal((await send(one.bearer, body)).status, 200);
  assert.equal((await send(one.bearer, body)).status, 429);
});

test('a wording the Hub does not know is stored too, and marked', async (t) => {
  const { host, send, records } = await setup(t);
  const one = await host('one@example.com', A);
  for (const more of [{ version: '2030-01-01' }, { textHash: PINNED.en }, { textHash: '0'.repeat(64) }, { version: 'constructor' }]) {
    const a = acceptance(more);
    assert.deepEqual((await send(one.bearer, { machine: A, acceptances: [a] })).body.stored, [a.id]);
    assert.equal((await records()).find((r) => r.id === a.id)?.known, false, JSON.stringify(more));
  }
});

test('the console list shows the newest acceptance of the present owner without reading the acceptances', async (t) => {
  const { store, host, link, send } = await setup(t);
  const one = await host('one@example.com', A);
  await store.setJSON(`setups/${A}`, { machine: A, at: '2026-12-24T00:00:00Z', game: { name: 'Realm' } });
  const list = async () => (await buildConsoleHostsEnrichment(store, '2026-12-24')).byMachine[A].agreement;
  const former = async () => (await buildConsoleHostsEnrichment(store, '2026-12-24')).byMachine[A].agreementOfFormer;
  assert.equal(await list(), null);
  await send(one.bearer, { machine: A, acceptances: [acceptance({ acceptedAt: '2026-12-24T02:00:00Z', via: 'update', opened: true }), acceptance({ acceptedAt: '2026-12-23T02:00:00Z' })] });
  await send(one.bearer, { machine: A, acceptances: [acceptance({ acceptedAt: '2026-12-22T02:00:00Z' })] });
  let back = false;
  const get = store.get.bind(store);
  store.get = ((key: string, o: never) => { assert.ok(!key.startsWith('host-agreement') || back, 'no extra read'); return get(key, o); }) as typeof store.get;
  const shown = await list();
  assert.deepEqual({ ...shown, receivedAt: '' }, { acceptedAt: '2026-12-24T02:00:00Z', receivedAt: '', version: VERSION, language: 'vi', via: 'update', opened: true, known: true });
  assert.equal(await former(), false);

  // Linked again by the same account: still there. Taken over by another account: that one has not accepted.
  await link(one.id, A);
  assert.equal((await list())?.via, 'update');
  await unlinkHostLink(store, one.id, A);
  assert.equal(await list(), null);
  assert.equal(await former(), true);
  const two = await host('two@example.com', A);
  assert.equal((await list()), null);
  assert.equal(await former(), true, 'the console says that evidence of the former account exists');
  assert.equal((await store.get(`host-links/${A}`, { type: 'json' }) as { accountId: string }).accountId, two.id);
  // Also after the former account was erased.
  await deleteHostAccount(store, one.id, 'dev1');
  assert.equal(await former(), true);
  // The second account accepts, loses the computer to a third and gets it back: its own acceptance shows again.
  back = true;
  await send(two.bearer, { machine: A, acceptances: [acceptance({ via: 'offline' })] });
  assert.equal((await list())?.via, 'offline');
  await unlinkHostLink(store, two.id, A);
  const three = await host('three@example.com', A);
  assert.equal(await list(), null);
  await unlinkHostLink(store, three.id, A);
  await link(two.id, A);
  assert.equal((await list())?.via, 'offline');
});

test('erasing the account and the computer keeps the acceptances, without address or name', async (t) => {
  const { store, host, send, records, csv } = await setup(t);
  const [one, two] = [await host('one@example.com', A), await host('two@example.com', B)];
  await send(one.bearer, { machine: A, acceptances: [acceptance()] });
  await send(two.bearer, { machine: B, acceptances: [acceptance()] });
  const before = await records();
  assert.deepEqual(Object.keys(before[0]).sort(), ['acceptedAt', 'accountId', 'id', 'known', 'language', 'machine', 'receivedAt', 'textHash', 'version', 'via']);

  await deleteMachine(store, A);
  assert.equal((await deleteHostAccount(store, one.id, 'dev1')).ok, true);
  const was = process.env.HNMO_ACCOUNT_SELF_DELETE;
  process.env.HNMO_ACCOUNT_SELF_DELETE = '1';
  t.after(() => { if (was === undefined) delete process.env.HNMO_ACCOUNT_SELF_DELETE; else process.env.HNMO_ACCOUNT_SELF_DELETE = was; });
  const res = await portalFn(new Request('https://hnmo.au/api/account/me', { method: 'DELETE',
    headers: { 'Content-Type': 'application/json', 'X-HNMO-Account': '1', Authorization: `Bearer ${two.bearer}` }, body: '{"confirm":"DELETE"}' }), CTX);
  assert.equal(res.status, 200);

  assert.deepEqual(await records(), before);
  // The number still leads to the one-way code of the address, so the owner can match a person who comes forward.
  const left = await store.get(`accounts/${one.id}`, { type: 'json' }) as { emailSealed: unknown; displayName: unknown; emailHash: string };
  assert.deepEqual([left.emailSealed, left.displayName, /^[0-9a-f]+$/.test(left.emailHash)], [null, null, true]);
  const text = await (await csv()).text();
  assert.equal(text.match(/\(account deleted\)/g)?.length, 2);
  assert.doesNotMatch(text, /@example\.com/);
});

test('the owner downloads every acceptance as a CSV that no spreadsheet runs', async (t) => {
  const { store, host, send, csv, token } = await setup(t);
  const one = await host('one@example.com', A), two = await host('=cmd@example.com', B);
  await store.setJSON(`setups/${A}`, { machine: A, game: { name: 'Old' } });
  await store.setJSON(`hosts/${A}`, { machine: A, latest: { game: { name: 'Rồng "Lửa", 1' } } });
  await store.setJSON(`setups/${B}`, { machine: B, game: { name: '=HYPERLINK("http://x.example")' } });
  const a = acceptance({ opened: true }), b = acceptance({ version: 'later', via: 'offline' });
  await send(one.bearer, { machine: A, acceptances: [a] });
  await send(two.bearer, { machine: B, acceptances: [b] });

  assert.equal((await csv('')).status, 401);
  assert.equal((await csv(`hnmo_session=${token}`)).status, 403, 'not a trusted device');
  const res = await csv();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type')!, /^text\/csv/);
  assert.match(res.headers.get('content-disposition')!, /^attachment; filename="hnmo-host-agreements-\d{4}-\d{2}-\d{2}\.csv"$/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const lines = bytes.toString('utf8').slice(1).trimEnd().split('\r\n');
  assert.equal(lines.length, 3);
  const rowA = lines.find((l) => l.includes(a.id))!, rowB = lines.find((l) => l.includes(b.id))!;
  assert.ok(rowA.startsWith('"one@example.com","Rồng ""Lửa"", 1","2026-12-24T01:02:03.1234567Z","2026-12-24 12:02:03 GMT+11:00",'), rowA);
  assert.ok(rowA.includes(`"${VERSION}","vi","google","yes","${PINNED.vi}","yes","${one.id}","${A}"`), rowA);
  assert.ok(rowB.startsWith(`"'=cmd@example.com","'=HYPERLINK(""http://x.example"")",`), rowB);
  assert.ok(rowB.includes(`"later","vi","offline","unknown","${PINNED.vi}","no"`), rowB);
});

test('the console page has the line for each host and one download, in both languages', () => {
  const page = consolePage('/c/test-console-slug-1234');
  const box = /function agreementBox\(a, former, linked\) \{[\s\S]*?\n\}/.exec(page)?.[0];
  assert.ok(box);
  const T = page.slice(page.indexOf('const T = {'));
  const words = (lang: string) => {
    const lines = [...T.matchAll(/^ {4}(agreement:.*),$/gm)].map((m) => m[1]);
    assert.equal(lines.length, 2);
    return `({ ${lines[lang === 'en' ? 0 : 1]} })`;
  };
  const show = (lang: string, a: unknown, former = false, linked = true): string => vm.runInNewContext(
    `const W = ${words(lang)}; const t = (k) => { if (W[k] === undefined) throw new Error(k); return W[k]; }; const when = (x) => x;
     const el = (tag, attrs, ...kids) => [attrs.text, ...kids].filter(Boolean).join('|'); ${box}; agreementBox(${JSON.stringify(a)}, ${former}, ${linked})`);
  const a = { acceptedAt: 'T1', receivedAt: 'T2', version: VERSION, language: 'vi', via: 'command-line', opened: true, known: true };
  assert.equal(show('en', a), 'Host agreement: accepted T1|Version 2026-12-24, Vietnamese, on the command line|Opened the text|Received by the Hub T2');
  assert.equal(show('vi', a), 'Cam kết của chủ server: đã đồng ý T1|Phiên bản 2026-12-24, tiếng Việt, bằng dòng lệnh|Đã mở xem nội dung|Hub nhận lúc T2');
  assert.match(show('en', { ...a, known: false }), /not one the Hub knows/);
  assert.match(show('en', { ...a, opened: false }), /Did not open the text/);
  assert.match(show('vi', { ...a, opened: undefined }), /Không rõ có mở xem nội dung hay không/);
  assert.match(show('en', null, true), /^Host agreement: the present account has not accepted yet\|A former account .* in the CSV/);
  assert.match(show('vi', null, true), /tài khoản hiện tại chưa đồng ý\|Tài khoản trước .* CSV/);
  assert.match(show('en', null, true, false), /no account is linked now\|A former account/);
  assert.match(show('en', null), /^Host agreement: not received yet/);
  assert.match(show('vi', null), /chưa nhận được/);
  assert.equal(page.split('/api/host-agreements.csv').length, 2);
});

test('the terms carry every line of the agreement in both languages; the privacy page says what is recorded', () => {
  const plain = (s: string) => s.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
  // Every element of the section: its English text and the Vietnamese the language switch shows instead.
  const section = (page: string) => {
    const html = readFileSync(join(ROOT, 'public', page, 'index.html'), 'utf8');
    const part = /<section class="guide-section" id="host-agreement">([\s\S]*?)<\/section>/.exec(html)?.[1];
    assert.ok(part, page);
    return [...part.matchAll(/<(h2|h3|p|li)\b[^>]*? data-vi="([^"]*)">([^<]*)<\/\1>/g)].map((m) => ({ vi: plain(m[2]), en: plain(m[3]) }));
  };
  const terms = section('terms');
  const read = (language: string) => readFileSync(join(TEXTS, `${VERSION}.${language}.txt`), 'utf8').trimEnd().split('\n');
  const [en, vi] = [read('en'), read('vi')];
  assert.deepEqual([en.length, vi.length], [12, 12]);
  en.forEach((line, i) => assert.ok(terms.some((x) => x.en === line && x.vi === vi[i]), line));
  assert.ok(terms.some((x) => /when creating the admin account/.test(x.en) && x.en.includes(VERSION) && /khi tạo tài khoản admin/.test(x.vi) && x.vi.includes(VERSION)));

  const privacy = section('privacy');
  const all = { en: privacy.map((x) => x.en).join('\n'), vi: privacy.map((x) => x.vi).join('\n') };
  for (const re of [/account, the server, the date and time, the language, the version/, /whether the text was opened/, /how it was accepted/, /evidence/, /sign-in name of the local admin account with the acceptance; that name is not sent to the Hub/, /own computer/, /HNMO Hub/, /only the owner/, /after the account or the server is deleted, for as long as it is needed to establish or defend legal claims/]) assert.match(all.en, re);
  for (const re of [/tài khoản Hub, server, ngày giờ, ngôn ngữ, phiên bản/, /có mở xem nội dung/, /cách đồng ý/, /bằng chứng/, /tên đăng nhập của tài khoản admin .* không được gửi lên Hub/, /trên máy của chủ server/, /HNMO Hub/, /chỉ chủ sở hữu/, /cả sau khi tài khoản hoặc server bị xóa/, /yêu cầu pháp lý/]) assert.match(all.vi, re);
});

test('buildConsoleHostsEnrichment reads maxPlayers from stored LicenceRecord entries (paid and trial)', async () => {
  const store = memoryStore();
  const paidMachine = '1111111111111111';
  const trialMachine = '2222222222222222';
  await store.setJSON(`hosts/${paidMachine}`, { machine: paidMachine, lastSeen: '2026-12-28T09:00:00Z', licenceId: 'lic-paid' });
  await store.setJSON(`hosts/${trialMachine}`, { machine: trialMachine, lastSeen: '2026-12-28T09:00:00Z', licenceId: 'lic-trial' });
  const paidLicence: import('../netlify/lib/hub.mts').LicenceRecord & { package?: string } = {
    id: 'lic-paid',
    licensee: 'Paid Realm',
    maxPlayers: 50,
    expires: '2027-06-01',
    machine: paidMachine,
    issued: '2026-12-28T00:00:00Z',
    requestId: null,
    revoked: null,
    file: 'fake',
  };
  const trialLicence: import('../netlify/lib/hub.mts').LicenceRecord & { package?: string } = {
    id: 'lic-trial',
    licensee: 'Trial Realm',
    maxPlayers: 20,
    expires: '2027-01-04',
    machine: trialMachine,
    issued: '2026-12-28T00:00:00Z',
    requestId: null,
    revoked: null,
    file: 'fake',
    package: 'trial-7d',
  };
  await store.setJSON('licences/lic-paid', paidLicence);
  await store.setJSON('licences/lic-trial', trialLicence);

  const enriched = await buildConsoleHostsEnrichment(store, '2026-12-28');
  assert.equal(enriched.byMachine[paidMachine]?.plan.kind, 'paid');
  assert.equal(enriched.byMachine[paidMachine]?.plan.maxPlayers, 50);
  assert.equal(enriched.byMachine[trialMachine]?.plan.kind, 'trial');
  assert.equal(enriched.byMachine[trialMachine]?.plan.maxPlayers, 20);
});
