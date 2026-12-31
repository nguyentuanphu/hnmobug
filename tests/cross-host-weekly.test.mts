import assert from 'node:assert/strict';
import test from 'node:test';
import {
  handleCrossHostWeeklyRequest,
  type CrossHostWeeklyStoreLike,
} from '../netlify/lib/cross-host-weekly.mts';

function makeMemoryStore(): CrossHostWeeklyStoreLike {
  const map = new Map<string, string>();
  return {
    async get(key: string) {
      const raw = map.get(key);
      return raw === undefined ? null : JSON.parse(raw);
    },
    async setJSON(key: string, value: unknown) {
      map.set(key, JSON.stringify(value));
    },
  };
}

test('GET /api/cross-host-arena returns empty cacheable standings and POST validates privacy + displayOnly', async () => {
  const store = makeMemoryStore();
  const now = new Date('2027-01-01T04:00:00Z');

  const emptyRes = await handleCrossHostWeeklyRequest(new Request('https://hnmo.au/api/cross-host-arena'), store, now);
  assert.equal(emptyRes.status, 200);
  assert.equal(emptyRes.headers.get('Cache-Control'), 'public, max-age=300');
  const emptyBody = (await emptyRes.json()) as { weekKey: string; standings: unknown[] };
  assert.deepEqual(emptyBody.standings, []);

  // Reject private/account fields or email in serverName.
  const badPrivate = await handleCrossHostWeeklyRequest(
    new Request('https://hnmo.au/api/cross-host-arena/weekly', {
      method: 'POST',
      body: JSON.stringify({
        weekKey: emptyBody.weekKey,
        serverCode: 'valiant',
        serverName: 'Valiant',
        season: 's6',
        matches: 5,
        wins: 3,
        draws: 1,
        score: 10,
        displayOnly: true,
        playerNames: ['Alice'],
      }),
    }),
    store,
    now,
  );
  assert.equal(badPrivate.status, 400);

  const badEmail = await handleCrossHostWeeklyRequest(
    new Request('https://hnmo.au/api/cross-host-arena/weekly', {
      method: 'POST',
      body: JSON.stringify({
        weekKey: emptyBody.weekKey,
        serverCode: 'valiant',
        serverName: 'host@example.com',
        season: 's6',
        matches: 5,
        wins: 3,
        draws: 1,
        score: 10,
        displayOnly: true,
      }),
    }),
    store,
    now,
  );
  assert.equal(badEmail.status, 400);

  // Valid submission appears in sorted standings.
  const okPost = await handleCrossHostWeeklyRequest(
    new Request('https://hnmo.au/api/cross-host-arena/weekly', {
      method: 'POST',
      body: JSON.stringify({
        weekKey: emptyBody.weekKey,
        serverCode: 'valiant',
        serverName: 'Valiant S6',
        season: 's6',
        matches: 5,
        wins: 3,
        draws: 1,
        score: 10,
        displayOnly: true,
      }),
    }),
    store,
    now,
  );
  assert.equal(okPost.status, 200);

  const afterRes = await handleCrossHostWeeklyRequest(new Request('https://hnmo.au/api/cross-host-arena'), store, now);
  const afterBody = (await afterRes.json()) as { standings: Array<{ serverCode: string; score: number }> };
  assert.equal(afterBody.standings.length, 1);
  assert.equal(afterBody.standings[0].serverCode, 'valiant');
  assert.equal(afterBody.standings[0].score, 10);
});
