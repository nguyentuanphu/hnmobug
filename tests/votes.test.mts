// HUB-110-06: Player ratings & votes with 30-day rotating salt window (NOT daily), Turnstile guard & sanitized comments.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { useTurnstileVerifierForTests } from '../netlify/lib/turnstile.mts';
import { computeVoterHash, currentVoteWindowId, getOrCreateWindowSalt, sanitizeVoteComment } from '../netlify/lib/votes.mts';
import directoryFn from '../netlify/functions/directory.mts';
import requestFn from '../netlify/functions/report.mts';
import votesFn from '../netlify/functions/votes.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.105' };
const MACHINE_A = '1234567890abcdef';

const post = (path: string, body: unknown) =>
  new Request(`https://hnmo.au${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function makeAuth(machine: string, token: string) {
  const res = await requestFn(post('/api/request', { machine, name: 'Host', players: 50, token }), CTX);
  const body = (await res.json()) as { request: string };
  return { machine, request: body.request, token };
}

test('HUB-110-06 30-day rotating salt window stays stable within 30d and rotates after 30d', async () => {
  const store = memoryStore();
  const baseMs = 693 * 30 * 24 * 3600_000;
  const day1 = new Date(baseMs + 1 * 24 * 3600_000);
  const day10 = new Date(baseMs + 11 * 24 * 3600_000);
  const day35 = new Date(baseMs + 35 * 24 * 3600_000);

  const w1 = currentVoteWindowId(day1);
  const w10 = currentVoteWindowId(day10);
  const w35 = currentVoteWindowId(day35);
  assert.equal(w1, w10, 'same 30-day window within 10 days');
  assert.notEqual(w1, w35, 'rotates to a new window after 30 days');

  const salt1 = await getOrCreateWindowSalt(store, w1);
  const salt35 = await getOrCreateWindowSalt(store, w35);
  assert.notEqual(salt1, salt35);
  assert.equal(
    computeVoterHash(salt1, 'dragon', '203.0.113.105'),
    computeVoterHash(salt1, 'dragon', '203.0.113.105'),
  );
  assert.equal(sanitizeVoteComment('<b>Great</b>   server!\x00'), 'Great server!');
});

test('HUB-110-06 Turnstile guard, 1 editable vote per 30d window, and CDN-cached summary without raw IPs', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  process.env.TURNSTILE_SECRET_KEY = 'secret-key-for-tests';
  useTurnstileVerifierForTests(async ({ token }) => ({
    success: token.startsWith('good-token'),
    action: 'server_vote',
    hostname: 'hnmo.au',
    challenge_ts: new Date().toISOString(),
  }));
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    useTurnstileVerifierForTests(null);
  });

  const authA = await makeAuth(MACHINE_A, 'a'.repeat(32));
  assert.equal((await directoryFn(post('/api/directory', {
    ...authA, code: 'dragon', name: 'Dragon Realm', connectUrl: 'https://dragon.example.com',
  }), CTX)).status, 200);

  // Bad Turnstile rejected 403
  const bad = await votesFn(post('/api/votes', {
    serverCode: 'dragon', stars: 5, comment: 'Awesome', challengeToken: 'bad-token-12345',
  }), CTX);
  assert.equal(bad.status, 403);

  // First vote
  const v1 = await votesFn(post('/api/votes', {
    serverCode: 'dragon', stars: 4, comment: '<i>Fun</i> realm', challengeToken: 'good-token-11111',
  }), CTX);
  assert.equal(v1.status, 200);
  const b1 = (await v1.json()) as { edited: boolean; summary: { totalVotes: number; averageStars: number; comments: { comment: string }[] } };
  assert.equal(b1.edited, false);
  assert.equal(b1.summary.totalVotes, 1);
  assert.equal(b1.summary.averageStars, 4);
  assert.equal(b1.summary.comments[0].comment, 'Fun realm');

  // Same voter edits within 30d window -> totalVotes stays 1, averageStars updates to 5
  const v2 = await votesFn(post('/api/votes', {
    serverCode: 'dragon', stars: 5, comment: 'Updated 5 stars', challengeToken: 'good-token-22222',
  }), CTX);
  assert.equal(v2.status, 200);
  const b2 = (await v2.json()) as { edited: boolean; summary: { totalVotes: number; averageStars: number } };
  assert.equal(b2.edited, true);
  assert.equal(b2.summary.totalVotes, 1);
  assert.equal(b2.summary.averageStars, 5);

  // Public summary never exposes voter IP or hash
  const getRes = await votesFn(new Request('https://hnmo.au/api/votes/dragon'), CTX);
  assert.equal(getRes.status, 200);
  assert.doesNotMatch(await getRes.text(), /203\.0\.113\.105/);
});
