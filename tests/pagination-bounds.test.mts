import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import directoryHandler from '../netlify/functions/directory.mts';
import { cleanDirectoryInput, upsertDirectoryEntry } from '../netlify/lib/directory.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import {
  linearTextMatches,
  MAX_PAGE_LIMIT,
  MAX_SEARCH_QUERY_LEN,
  normalizeSearchQuery,
  parsePagination,
  parseSortField,
} from '../netlify/lib/pagination.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.95' };

function listMtsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) listMtsFiles(full, out);
    else if (name.endsWith('.mts')) out.push(full);
  }
  return out;
}

test('No netlify/*.mts file constructs dynamic new RegExp(...) from user input', () => {
  for (const file of listMtsFiles(join(process.cwd(), 'netlify'))) {
    const src = readFileSync(file, 'utf8');
    assert.equal(/\bnew\s+RegExp\s*\(/.test(src), false, `Forbidden dynamic new RegExp() in ${file}`);
  }
});

test('parsePagination, parseSortField, and normalizeSearchQuery enforce strict bounds and linear matching', () => {
  assert.deepEqual(parsePagination(new URLSearchParams('limit=500&offset=10')), { ok: true, limit: MAX_PAGE_LIMIT, offset: 10 });
  assert.deepEqual(parsePagination(new URLSearchParams('limit=0')), { ok: false, error: 'invalid_limit' });
  assert.deepEqual(parsePagination(new URLSearchParams('limit=-5')), { ok: false, error: 'invalid_limit' });
  assert.deepEqual(parsePagination(new URLSearchParams('limit=abc')), { ok: false, error: 'invalid_limit' });
  assert.deepEqual(parsePagination(new URLSearchParams('offset=-1')), { ok: false, error: 'invalid_offset' });
  assert.deepEqual(parsePagination(new URLSearchParams('offset=999999')), { ok: false, error: 'invalid_offset' });

  assert.deepEqual(parseSortField('name', ['players', 'updated', 'name'] as const, 'players'), { ok: true, field: 'name' });
  assert.deepEqual(parseSortField('__proto__', ['players', 'updated', 'name'] as const, 'players'), { ok: false, error: 'invalid_sort' });

  const redosInput = '(a+)+$'.repeat(30);
  const norm = normalizeSearchQuery(redosInput);
  assert.equal(norm.length, MAX_SEARCH_QUERY_LEN);
  assert.equal(linearTextMatches('Dragon Server', norm), false);
  assert.equal(linearTextMatches('Dragon Server (S6)', normalizeSearchQuery('dragon')), true);
});

test('GET /api/directory enforces pagination clamping, sort allowlist, and linear search', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const now = new Date();
    const a = cleanDirectoryInput({ code: 'alpha-s6', name: 'Alpha MU', connectUrl: 'https://alpha.example.com', onlinePlayers: 10 }, '1111111111111111');
    const b = cleanDirectoryInput({ code: 'beta-s9', name: 'Beta MU', connectUrl: 'https://beta.example.com', onlinePlayers: 50 }, '2222222222222222');
    const c = cleanDirectoryInput({ code: 'gamma-s6', name: 'Gamma MU', connectUrl: 'https://gamma.example.com', onlinePlayers: 30 }, '3333333333333333');
    assert.ok(a && b && c);
    await upsertDirectoryEntry(store, '1111111111111111', a, now);
    await upsertDirectoryEntry(store, '2222222222222222', b, now);
    await upsertDirectoryEntry(store, '3333333333333333', c, now);

    // Invalid limit / offset / sort -> 400
    assert.equal((await directoryHandler(new Request('https://hnmo.au/api/directory?limit=-1'), CTX)).status, 400);
    assert.equal((await directoryHandler(new Request('https://hnmo.au/api/directory?offset=-5'), CTX)).status, 400);
    assert.equal((await directoryHandler(new Request('https://hnmo.au/api/directory?sort=evil'), CTX)).status, 400);

    // Limit clamped to 100, sort=name, offset=1 -> Beta MU, Gamma MU
    const pageRes = await directoryHandler(new Request('https://hnmo.au/api/directory?limit=999&offset=1&sort=name'), CTX);
    assert.equal(pageRes.status, 200);
    const pageBody = (await pageRes.json()) as { servers: { code: string }[]; total: number; limit: number; offset: number };
    assert.equal(pageBody.limit, 100);
    assert.equal(pageBody.offset, 1);
    assert.equal(pageBody.total, 3);
    assert.deepEqual(pageBody.servers.map((s) => s.code), ['beta-s9', 'gamma-s6']);

    // Substring filter q=beta
    const qRes = await directoryHandler(new Request('https://hnmo.au/api/directory?q=beta'), CTX);
    assert.equal(qRes.status, 200);
    const qBody = (await qRes.json()) as { servers: { code: string }[] };
    assert.deepEqual(qBody.servers.map((s) => s.code), ['beta-s9']);
  } finally {
    useStoreForTests(null);
  }
});
