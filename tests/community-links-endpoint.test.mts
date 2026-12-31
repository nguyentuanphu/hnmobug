import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMMUNITY_LINKS_BLOB_KEY,
  handleCommunityLinksRequest,
  type CommunityLinksStoreLike,
} from '../netlify/lib/community-links-guard.mts';

function makeMemoryStore(initial: Record<string, unknown> = {}): CommunityLinksStoreLike {
  const data = new Map<string, string>(
    Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]),
  );
  return {
    async get(key: string) {
      const raw = data.get(key);
      return raw === undefined ? null : JSON.parse(raw);
    },
  };
}

test('GET /api/community-links returns empty cacheable JSON when unconfigured and rejects POST', async () => {
  const store = makeMemoryStore();
  const res = await handleCommunityLinksRequest(new Request('https://hnmo.au/api/community-links'), store);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=60');
  assert.deepEqual(await res.json(), {});

  const postRes = await handleCommunityLinksRequest(
    new Request('https://hnmo.au/api/community-links', { method: 'POST' }),
    store,
  );
  assert.equal(postRes.status, 405);
});

test('GET /api/community-links returns only enabled, allowlisted Discord and Zalo links', async () => {
  const store = makeMemoryStore({
    [COMMUNITY_LINKS_BLOB_KEY]: {
      discordEnabled: true,
      discordUrl: 'https://discord.gg/hnmo-test',
      zaloEnabled: true,
      zaloUrl: 'https://zalo.me/g/hnmo123',
    },
  });
  const res = await handleCommunityLinksRequest(new Request('https://hnmo.au/api/community-links'), store);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    discordUrl: 'https://discord.gg/hnmo-test',
    zaloUrl: 'https://zalo.me/g/hnmo123',
  });
});
