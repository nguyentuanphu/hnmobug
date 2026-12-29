import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore } from './memory-store.mts';
import { json, useStoreForTests } from '../netlify/lib/hub.mts';
import accountAuth from '../netlify/functions/account-auth.mts';
import adminAuth from '../netlify/functions/admin-auth.mts';
import hvrAuth from '../netlify/functions/hvr-auth.mts';
import consoleHandler from '../netlify/functions/console.mts';
import reportsHandler from '../netlify/functions/reports.mts';
import updateFile from '../netlify/functions/update-file.mts';
import bugsHandler from '../netlify/functions/bugs.mts';
import directoryHandler from '../netlify/functions/directory.mts';

test('hub.mts json() emits { error }, application/json, no-store, and nosniff on 4xx/5xx responses', async () => {
  for (const status of [400, 401, 403, 404, 405, 429, 500, 503]) {
    const res = json({ error: `err_${status}` }, status);
    assert.equal(res.status, status);
    assert.equal(res.headers.get('Content-Type'), 'application/json');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.deepEqual(await res.json(), { error: `err_${status}` });
  }
});

test('4xx JSON error responses across hub functions include { error }, application/json, no-store, and nosniff', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevSlug = process.env.CONSOLE_SLUG;
  process.env.CONSOLE_SLUG = 'test-console-slug-1234';

  try {
    const cases: Array<{ name: string; run: () => Promise<Response> }> = [
      {
        name: 'account-auth 400',
        run: () => accountAuth(new Request('https://hub.example/api/auth/client/exchange', { method: 'POST', body: '{}' })),
      },
      {
        name: 'admin-auth 400',
        run: () => adminAuth(new Request('https://hub.example/api/admin-auth/start', { method: 'POST', body: '{}' })),
      },
      {
        name: 'hvr-auth 400',
        run: () => hvrAuth(new Request('https://hub.example/api/hvr-auth/start', { method: 'POST', body: '{}' }), { ip: '203.0.113.10' }),
      },
      {
        name: 'console 401 API',
        run: () => consoleHandler(new Request('https://hub.example/c/test-console-slug-1234/api/hosts'), { ip: '203.0.113.10' }),
      },
      {
        name: 'reports 401',
        run: () => reportsHandler(new Request('https://hub.example/api/reports')),
      },
      {
        name: 'update-file 401/400',
        run: () => updateFile(new Request('https://hub.example/api/update-file'), { ip: '203.0.113.10' }),
      },
      {
        name: 'bugs 405',
        run: () => bugsHandler(new Request('https://hub.example/api/bugs', { method: 'GET' }), { ip: '203.0.113.10' }),
      },
      {
        name: 'directory 400',
        run: () => directoryHandler(new Request('https://hub.example/api/directory', { method: 'POST', body: 'not-json' }), { ip: '203.0.113.10' }),
      },
    ];

    for (const c of cases) {
      const res = await c.run();
      assert.ok(res.status >= 400 && res.status < 600, `${c.name} expected 4xx/5xx, got ${res.status}`);
      assert.equal(res.headers.get('Content-Type'), 'application/json', `${c.name} Content-Type`);
      assert.equal(res.headers.get('Cache-Control'), 'no-store', `${c.name} Cache-Control`);
      assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff', `${c.name} nosniff`);
      const body = (await res.json()) as { error?: unknown };
      assert.equal(typeof body.error, 'string', `${c.name} must return string error field`);
      assert.ok((body.error as string).length > 0, `${c.name} error field must be non-empty`);
    }
  } finally {
    if (prevSlug === undefined) delete process.env.CONSOLE_SLUG;
    else process.env.CONSOLE_SLUG = prevSlug;
    useStoreForTests(null);
  }
});
