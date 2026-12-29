// HUB-110-03: Dedicated server page (/s/<slug>), HTML escaping, 0 GitHub links, and sticky self-service ranking opt-out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { RANKING_OPT_OUT_PREFIX } from '../netlify/lib/server-page.mts';
import directoryFn from '../netlify/functions/directory.mts';
import requestFn from '../netlify/functions/report.mts';
import serverPageFn from '../netlify/functions/server-page.mts';
import subdomainsFn from '../netlify/functions/subdomains.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.99' };
const MACHINE_A = '1234567890abcdef';

const post = (path: string, body: unknown) =>
  new Request(`https://hnmo.au${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function makeAuth(machine: string, token: string) {
  const res = await requestFn(post('/api/request', { machine, name: 'Host', players: 50, token }), CTX);
  const body = (await res.json()) as { request: string };
  return { machine, request: body.request, token };
}

test('HUB-110-03 /s/<slug> renders escaped HTML with 0 GitHub links and enforces sticky self-service ranking opt-out', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const authA = await makeAuth(MACHINE_A, 'a'.repeat(32));
  assert.equal((await directoryFn(post('/api/directory', {
    ...authA, code: 'dragon', name: 'Dragon Realm', connectUrl: 'https://dragon.example.com',
  }), CTX)).status, 200);
  assert.equal((await subdomainsFn(post('/api/subdomains', {
    ...authA, code: 'dragon', slug: 'dragon', targetConnectUrl: 'https://dragon.example.com',
  }), CTX)).status, 200);

  const pub1 = await serverPageFn(post('/api/server-page', {
    ...authA,
    slug: 'dragon',
    code: 'dragon',
    name: 'Dragon <script>alert(1)</script>',
    description: { en: 'Balanced realm', vi: 'Server cân bằng' },
    seasons: ['s6'],
    region: 'SEA',
    playUrl: 'https://dragon.example.com',
    news: [{ id: 'n1', title: { en: 'Launch', vi: 'Khai mở' }, summary: { en: 'Welcome', vi: 'Chào mừng' } }],
    eventSchedule: [{ eventKey: 'bc', label: { en: 'Blood Castle', vi: 'Huyết Lâu' }, realm: 's6', scheduleUtc: '00:00' }],
    topRankings: [
      { rank: 1, displayName: 'AliceHero', realm: 's6', level: 400, resets: 10, classCode: 'DK' },
      { rank: 2, displayName: 'BobMage', realm: 's6', level: 390, resets: 8, classCode: 'DW' },
    ],
  }), CTX);
  assert.equal(pub1.status, 200);

  const page1 = await serverPageFn(new Request('https://hnmo.au/s/dragon'), CTX);
  assert.equal(page1.status, 200);
  const html1 = await page1.text();
  assert.doesNotMatch(html1, /<script>alert\(1\)<\/script>/);
  assert.match(html1, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html1, /github\.com/i);
  assert.match(html1, /AliceHero/);
  assert.match(html1, /BobMage/);

  // Self-service player opt-out for AliceHero (no host permission needed, raw name NOT stored in suppression set)
  const optOutRes = await serverPageFn(post('/api/server-page/ranking-opt-out', {
    slug: 'dragon',
    realm: 's6',
    displayName: 'AliceHero',
    action: 'opt-out',
  }), CTX);
  assert.equal(optOutRes.status, 200);
  const storedSuppression = JSON.stringify(await store.get(`${RANKING_OPT_OUT_PREFIX}dragon`, { type: 'json' }));
  assert.doesNotMatch(storedSuppression, /AliceHero/i);

  // Page immediately hides AliceHero and renumbers BobMage to #1 without placeholder
  const html2 = await (await serverPageFn(new Request('https://hnmo.au/s/dragon'), CTX)).text();
  assert.doesNotMatch(html2, /AliceHero/);
  assert.match(html2, /<tr><td>1<\/td><td>BobMage<\/td>/);

  // Host re-uploads snapshot including AliceHero -> still hidden (sticky!)
  assert.equal((await serverPageFn(post('/api/server-page', {
    ...authA,
    slug: 'dragon',
    code: 'dragon',
    name: 'Dragon Realm',
    description: { en: 'Balanced realm', vi: 'Server cân bằng' },
    seasons: ['s6'],
    region: 'SEA',
    topRankings: [
      { rank: 1, displayName: 'AliceHero', realm: 's6', level: 400, resets: 11, classCode: 'DK' },
      { rank: 2, displayName: 'BobMage', realm: 's6', level: 395, resets: 9, classCode: 'DW' },
    ],
  }), CTX)).status, 200);

  const html3 = await (await serverPageFn(new Request('https://hnmo.au/s/dragon'), CTX)).text();
  assert.doesNotMatch(html3, /AliceHero/);
  assert.match(html3, /<tr><td>1<\/td><td>BobMage<\/td>/);
});
