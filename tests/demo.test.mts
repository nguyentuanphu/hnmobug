// The admin panel demo (owner, 22 Dec 2026): sign-in first, five pages only, and no admin guide outside HNMO.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

Object.assign(process.env, {
  SESSION_SECRET: 's'.repeat(40),
  ACCOUNT_SESSION_SECRET: 'a'.repeat(40),
  ACCOUNT_PII_SECRET: 'p'.repeat(40),
  ACCOUNT_HASH_SALT: 'h'.repeat(32),
});
const { createSession, sanitizeNextPath, upsertVerifiedAccount } = await import('../netlify/lib/accounts.mts');
const { DEMO_PAGES, demoPath, isDemoPath } = await import('../netlify/lib/demo-pages.mts');
const { useStoreForTests } = await import('../netlify/lib/hub.mts');
const { default: demoFn, config } = await import('../netlify/functions/demo.mts');
const { memoryStore } = await import('./memory-store.mts');

const ROOT = join(import.meta.dirname, '..');
const get = (path: string, cookie = '', method = 'GET') =>
  demoFn(new Request(`https://hnmo.au${path}`, { method, headers: cookie ? { cookie } : {} }));

async function signIn(): Promise<string> {
  const store = memoryStore();
  useStoreForTests(store as never);
  const account = await upsertVerifiedAccount(store as never, { email: 'host@example.test', method: 'email' });
  const { cookieValue } = await createSession(store as never, account.id, 'web', '203.0.113.77');
  return `hnmo_account=${encodeURIComponent(cookieValue)}`;
}

test('demo: nobody sees a page without signing in, and the sign-in returns to that page', async () => {
  useStoreForTests(memoryStore() as never);
  for (const language of ['vi', 'en'] as const) {
    for (const page of DEMO_PAGES) {
      const path = demoPath(page, language);
      const res = await get(path);
      assert.equal(res.status, 302, path);
      assert.equal(res.headers.get('location'), `https://hnmo.au/account?next=${encodeURIComponent(path)}`);
      assert.equal(await res.text(), '');
      assert.equal(sanitizeNextPath(path), path);
    }
  }
  const forged = await get('/demo/', 'hnmo_account=forged');
  assert.equal(forged.status, 302);
});

test('demo: a signed-in account sees exactly the five pages in both languages', async () => {
  const cookie = await signIn();
  for (const language of ['vi', 'en'] as const) {
    for (const page of DEMO_PAGES) {
      const res = await get(demoPath(page, language), cookie);
      assert.equal(res.status, 200, demoPath(page, language));
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.match(await res.text(), new RegExp(`<html lang="${language}"`));
    }
  }
  assert.equal((await get('/demo', cookie)).headers.get('location'), 'https://hnmo.au/demo/');
  for (const hidden of ['admin-guide', 'payments', 'server-plan', 'cash-shop-catalog', '../lib/accounts.mts']) {
    const res = await get(`/demo/en/${hidden}/`, cookie);
    assert.notEqual(res.status, 200, hidden);
    assert.equal(isDemoPath(`/demo/en/${hidden}/`), false, hidden);
  }
  assert.equal((await get('/demo/_content/missing.css', cookie)).status, 404);
  assert.equal((await get('/demo/', cookie, 'POST')).status, 405);
});

test('demo: the pages are not public files, and the styles they need are', () => {
  assert.deepEqual(config, { path: ['/demo', '/demo/*'], preferStatic: true });
  const files = readdirSync(join(ROOT, 'public', 'demo'), { recursive: true }).map(String);
  assert.deepEqual(files.filter(file => file.endsWith('.html')), []);
  const expectedPages = DEMO_PAGES.map(page => `${page || 'index'}.html`).sort();
  for (const language of ['vi', 'en']) {
    const dir = join(ROOT, 'netlify', 'demo-pages', language);
    const entries = readdirSync(dir, { withFileTypes: true });
    const pages = entries.filter(e => e.isFile()).map(e => e.name).sort();
    assert.deepEqual(pages, expectedPages);
    const seasonDirs = entries.filter(e => e.isDirectory()).map(e => e.name).sort();
    assert.deepEqual(seasonDirs, ['arena', 'classic', 's9']);
    for (const rel of [...pages, ...seasonDirs.flatMap(s => expectedPages.map(p => join(s, p)))]) {
      const html = readFileSync(join(dir, rel), 'utf8');
      for (const [, href] of html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"?]+)/g)) {
        assert.ok(existsSync(join(ROOT, 'public', 'demo', href)), `${rel} needs ${href}`);
      }
    }
  }
  assert.match(readFileSync(join(ROOT, 'netlify.toml'), 'utf8'), /\[functions\."demo"\]\s+included_files = \["netlify\/demo-pages\/\*\*"\]/);
  const overlay = readFileSync(join(ROOT, 'public', 'demo', 'demo-overlay.js'), 'utf8');
  assert.match(overlay, /new Set\(\["","servers","accounts","edit-item-drops","timetable"\]\)/);
  assert.match(overlay, /href = '\/downloads\/'/);
});
