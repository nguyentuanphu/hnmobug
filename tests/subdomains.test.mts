// HUB-110-02: Path-first /s/<slug>, strict slug validation, homoglyph/lookalike rejection & 30-day cooldown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { cleanSlug, damerauLevenshtein, toConfusableSkeleton } from '../netlify/lib/subdomains.mts';
import directoryFn from '../netlify/functions/directory.mts';
import requestFn from '../netlify/functions/report.mts';
import subdomainsFn from '../netlify/functions/subdomains.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.88' };
const MACHINE_A = '1234567890abcdef';
const MACHINE_B = 'fedcba0987654321';

const post = (path: string, body: unknown, method = 'POST') =>
  new Request(`https://hnmo.au${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function makeAuth(machine: string, token: string) {
  const res = await requestFn(post('/api/request', { machine, name: 'Host', players: 50, token }), CTX);
  const body = (await res.json()) as { request: string };
  return { machine, request: body.request, token };
}

test('HUB-110-02 rejects reserved words, hnm0-s6, xn--*, double hyphens, and non-ASCII', () => {
  for (const bad of ['api', 'hnm0-s6', 'xn--dragon', 'bad--slug', 'ab', '-dragon', 'dragon-', 'drаgon', 'hnmo-vip', 'my-official']) {
    assert.equal(cleanSlug(bad), null, `expected reject for ${bad}`);
  }
  assert.equal(cleanSlug('Dragon'), 'dragon');
  assert.equal(toConfusableSkeleton('dr4g0n'), 'dragon');
  assert.equal(damerauLevenshtein('dragon', 'drgaon'), 1);
});

test('HUB-110-02 path-first /s/<slug> claim, lookalike block (dr4gon vs dragon), and 30d release cooldown', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const authA = await makeAuth(MACHINE_A, 'a'.repeat(32));
  const authB = await makeAuth(MACHINE_B, 'b'.repeat(32));

  assert.equal((await directoryFn(post('/api/directory', {
    ...authA, code: 'dragon', name: 'Dragon Realm', connectUrl: 'https://dragon.example.com',
  }), CTX)).status, 200);
  assert.equal((await directoryFn(post('/api/directory', {
    ...authB, code: 'phoenix', name: 'Phoenix Realm', connectUrl: 'https://phoenix.example.com',
  }), CTX)).status, 200);

  // Machine A claims 'dragon' -> path-first /s/dragon, pending-review
  const claimA = await subdomainsFn(post('/api/subdomains', {
    ...authA, code: 'dragon', slug: 'dragon', targetConnectUrl: 'https://dragon.example.com',
  }), CTX);
  assert.equal(claimA.status, 200);
  const bodyA = (await claimA.json()) as { addressForm: string; fqdn: null; pathUrl: string; status: string };
  assert.equal(bodyA.addressForm, 'path');
  assert.equal(bodyA.fqdn, null);
  assert.equal(bodyA.pathUrl, 'https://hnmo.au/s/dragon');
  assert.equal(bodyA.status, 'pending-review');

  // Machine B cannot claim lookalike 'dr4gon'
  const lookalikeB = await subdomainsFn(post('/api/subdomains', {
    ...authB, code: 'phoenix', slug: 'dr4gon', targetConnectUrl: 'https://phoenix.example.com',
  }), CTX);
  assert.equal(lookalikeB.status, 409);

  // Machine A releases 'dragon' -> enters 30d cooldown, Machine B still blocked from claiming 'dragon'
  const delA = await subdomainsFn(post('/api/subdomains', authA, 'DELETE'), CTX);
  assert.equal(delA.status, 200);
  const hijackB = await subdomainsFn(post('/api/subdomains', {
    ...authB, code: 'phoenix', slug: 'dragon', targetConnectUrl: 'https://phoenix.example.com',
  }), CTX);
  assert.equal(hijackB.status, 409);
});
