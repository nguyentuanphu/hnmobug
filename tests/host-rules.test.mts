import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { buildSignedFeaturePolicy, readFeaturePolicy, saveSeasonSwitchWithAudit, verifySignedFeaturePolicy } from '../netlify/lib/features.mts';
import { HOST_FUNCTION_GROUPS, HOST_FUNCTION_KEYS, TEST_BOTS_FEATURE_ID, hostRulesFor, normalizeHostRules } from '../netlify/lib/host-rules.mts';
import { licenceKeys, useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey } from '../netlify/lib/keys.mts';
import consoleFn from '../netlify/functions/console.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const A = 'aa11bb22cc33dd44', B = '55ee66ff77001122';
const NONE = { features: {}, players: null, bots: null };

async function console_(t: { after: (fn: () => void) => void }) {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => { useStoreForTests(null); usePurgerForTests(null); });
  await store.setJSON('keys/licence', makeLicenceKey());
  await store.setJSON('devices/dev1', { id: 'dev1' });
  const exp = Date.now() + 3_600_000;
  const session = 'hnmo_session=' + signSession({ d: 'dev1', exp }), device = 'hnmo_device=' + signSession({ d: 'dev1', exp });
  const send = (body: unknown, cookie = session + '; ' + device) => consoleFn(new Request(`https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/host-rules`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Console': '1', Cookie: cookie }, body: JSON.stringify(body),
  }), { ip: '203.0.113.42' });
  return { store, send, session };
}

// The same list stands in HNMO (HostFeatureKeys.cs, HostFeatureRules.cs); a server refuses nothing it doesn't know, so
// a typing error here would be a switch without effect.
test('the functions and their defaults are those HNMO knows', () => {
  const off = ['cash-shop', 'coin-top-up', 'bank', 'escrow', 'public-web-address', 'own-domain', 'open-ports', 'remote-control', 'remote-admin-panel', 'live-view', 'test-bots', 'api-keys', 'assistant', 'game-data-editing', 'community-pages', 'item-auction', 'web-market', 'own-brand', 'activity-history', 'duplicate-items-page', 'charts', 'offline-training', 'vip', 'daily-check-in', 'coin-quests', 'advanced-anti-cheat', 'several-seasons'];
  const on = ['tailscale', 'phone-play', 'rates', 'own-events', 'gifts', 'bots', 'admin-team', 'castle-siege', 'guild-war'];
  const all = HOST_FUNCTION_GROUPS.flatMap((g) => g.functions);
  assert.deepEqual(all.filter((f) => !f.offline).map((f) => f.key).sort(), off.sort());
  assert.deepEqual(all.filter((f) => f.offline).map((f) => f.key).sort(), on.sort());
  assert.equal(new Set(HOST_FUNCTION_KEYS).size, all.length);
  for (const f of all) assert.ok(f.name.en && f.name.vi, f.key);
});

test('without a switch the policy looks as before, so older and newer servers keep their defaults', async (t) => {
  const { store } = await console_(t);
  const policy = await buildSignedFeaturePolicy(store, A);
  assert.equal('hostRules' in policy, false);
  assert.equal(JSON.parse(Buffer.from(policy.payload!, 'base64').toString()).hostRules, undefined);
  assert.deepEqual(normalizeHostRules({ hosts: { bad: { features: { vip: true } }, [A]: { features: { nonsense: true, vip: 'yes' }, players: -1 } }, offline: 7 }), { offline: NONE, linked: NONE, hosts: {} });
});

test('switches for both kinds and for one host reach only the servers they are for', async (t) => {
  const { store, send } = await console_(t);
  const kinds = await send({ offline: { features: { 'cash-shop': true, bank: false, gifts: false }, players: 5, bots: 0 }, linked: { features: { 'live-view': false, vip: true }, players: null, bots: 50 } });
  assert.equal(kinds.status, 200);
  assert.equal((await send({ machine: A, host: { features: { vip: true, 'castle-siege': false }, players: 8, bots: null } })).status, 200);

  const a = await buildSignedFeaturePolicy(store, A), b = await buildSignedFeaturePolicy(store, B);
  // What equals the default isn't kept: a default which changes later then counts again.
  assert.deepEqual(a.hostRules, {
    offline: { features: { 'cash-shop': true, gifts: false }, players: 5, bots: 0 },
    linked: { features: { 'live-view': false }, players: null, bots: 50 },
    host: { features: { vip: true, 'castle-siege': false }, players: 8, bots: null },
  });
  assert.equal(b.hostRules!.host, null);
  assert.doesNotMatch(Buffer.from(b.payload!, 'base64').toString(), new RegExp(A));

  const pems = await licenceKeys(store);
  assert.equal(verifySignedFeaturePolicy(a, pems), true);
  assert.equal(verifySignedFeaturePolicy({ ...a, hostRules: { ...a.hostRules!, host: null } }, pems), false);

  // Saving a season switch keeps them, and an empty set takes a host out again.
  await saveSeasonSwitchWithAudit(store, { action: 'turn-on', season: 's9' } as never, 'dev1');
  const before = await readFeaturePolicy(store);
  assert.equal(before.hostRules.hosts[A].players, 8);
  assert.equal((await send({ machine: A, host: NONE })).status, 200);
  const after = await readFeaturePolicy(store);
  assert.deepEqual(after.hostRules.hosts, {});
  assert.equal(after.hostRules.offline.players, 5);
  assert.ok(after.revision > before.revision);
});

test('the test bots open for a single host only, and the policy then names them', async (t) => {
  const { store, send } = await console_(t);
  const refused = await send({ offline: NONE, linked: { ...NONE, features: { 'test-bots': true } } });
  assert.equal(refused.status, 400);
  assert.equal((await buildSignedFeaturePolicy(store, A)).enabledFeatures.includes(TEST_BOTS_FEATURE_ID), false);

  assert.equal((await send({ machine: A, host: { ...NONE, features: { 'test-bots': true } } })).status, 200);
  const a = await buildSignedFeaturePolicy(store, A);
  assert.equal(a.enabledFeatures.includes(TEST_BOTS_FEATURE_ID), true);
  assert.equal(verifySignedFeaturePolicy(a, await licenceKeys(store)), true);
  assert.equal((await buildSignedFeaturePolicy(store, B)).enabledFeatures.includes(TEST_BOTS_FEATURE_ID), false);
});

test('a former id of the computer gives only what is proven, but what is off stays off', () => {
  const config = normalizeHostRules({ hosts: { [B]: { features: { vip: true, gifts: false }, players: 9 } } });
  assert.deepEqual(hostRulesFor(config, A, { restrict: B })!.host, { features: { gifts: false }, players: null, bots: null });
  assert.deepEqual(hostRulesFor(config, A, { grant: B })!.host, { features: { vip: true, gifts: false }, players: 9, bots: null });
  assert.equal(hostRulesFor(config, A), undefined);
});

test('wrong values and a browser which is not trusted are refused, and nothing is saved', async (t) => {
  const { store, send, session } = await console_(t);
  for (const body of [
    {}, { offline: NONE }, { offline: NONE, linked: 'x' }, { machine: 'nonsense', host: NONE }, { machine: A }, { machine: A, host: { ...NONE, features: { unknown: true } } },
    { machine: A, host: { ...NONE, features: { vip: 1 } } }, { machine: A, host: { ...NONE, players: 0 } }, { machine: A, host: { ...NONE, bots: 1.5 } }, { machine: A, host: { ...NONE, players: 1e9 } },
  ]) assert.equal((await send(body)).status, 400, JSON.stringify(body));
  assert.equal((await send({ machine: A, host: NONE }, session)).status, 403);
  assert.equal((await readFeaturePolicy(store)).revision, 0);
});
