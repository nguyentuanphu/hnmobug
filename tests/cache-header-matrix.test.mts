import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { memoryStore } from './memory-store.mts';
import { json, useStoreForTests } from '../netlify/lib/hub.mts';
import accountPortal from '../netlify/functions/account-portal.mts';
import accountAuth from '../netlify/functions/account-auth.mts';
import consoleHandler from '../netlify/functions/console.mts';
import adminAuth from '../netlify/functions/admin-auth.mts';
import hvrAuth from '../netlify/functions/hvr-auth.mts';
import updateFile from '../netlify/functions/update-file.mts';
import demoHandler from '../netlify/functions/demo.mts';
import loginHandler from '../netlify/functions/login.mts';

test('hub.mts json() helper sets Cache-Control: no-store', () => {
  const res = json({ ok: true });
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
});

test('Authenticated, console, account, demo, login, and token-issuing endpoints emit Cache-Control: no-store', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevSlug = process.env.CONSOLE_SLUG;
  process.env.CONSOLE_SLUG = 'test-console-slug-1234';

  try {
    const cases: Array<{ name: string; run: () => Promise<Response> }> = [
      {
        name: 'account-portal GET /account',
        run: () => accountPortal(new Request('https://hub.example/account')),
      },
      {
        name: 'account-auth POST /api/account-auth/start',
        run: () => accountAuth(new Request('https://hub.example/api/account-auth/start', { method: 'POST', body: '{}' })),
      },
      {
        name: 'console GET /c/<slug>/',
        run: () => consoleHandler(new Request('https://hub.example/c/test-console-slug-1234/'), { ip: '203.0.113.10' }),
      },
      {
        name: 'admin-auth POST /api/admin-auth/start',
        run: () => adminAuth(new Request('https://hub.example/api/admin-auth/start', { method: 'POST', body: '{}' })),
      },
      {
        name: 'hvr-auth POST /api/hvr-auth/start',
        run: () => hvrAuth(new Request('https://hub.example/api/hvr-auth/start', { method: 'POST', body: '{}' }), { ip: '203.0.113.10' }),
      },
      {
        name: 'update-file GET /api/update-file',
        run: () => updateFile(new Request('https://hub.example/api/update-file'), { ip: '203.0.113.10' }),
      },
      {
        name: 'demo GET /demo/',
        run: () => demoHandler(new Request('https://hub.example/demo/')),
      },
      {
        name: 'login GET /login',
        run: () => loginHandler(new Request('https://hub.example/login')),
      },
    ];

    for (const c of cases) {
      const res = await c.run();
      assert.equal(res.headers.get('Cache-Control'), 'no-store', `${c.name} must emit Cache-Control: no-store`);
    }
  } finally {
    if (prevSlug === undefined) delete process.env.CONSOLE_SLUG;
    else process.env.CONSOLE_SLUG = prevSlug;
    useStoreForTests(null);
  }
});

test('All auth, account, console, and token-issuing function modules declare no-store or hub json()', () => {
  const sensitiveFiles = [
    'account-auth.mts',
    'account-portal.mts',
    'admin-auth.mts',
    'console.mts',
    'demo.mts',
    'hub-link-key.mts',
    'hvr-auth.mts',
    'licence-heartbeat.mts',
    'licence-packages.mts',
    'login.mts',
    'update-check.mts',
    'update-file.mts',
  ];
  for (const file of sensitiveFiles) {
    const src = readFileSync(join(process.cwd(), 'netlify', 'functions', file), 'utf8');
    assert.ok(
      src.includes('no-store') || /\bjson\s*\(/.test(src),
      `${file} must emit Cache-Control: no-store`,
    );
  }
});
