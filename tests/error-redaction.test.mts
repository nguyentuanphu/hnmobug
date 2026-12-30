import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import consoleHandler from '../netlify/functions/console.mts';
import directoryHandler from '../netlify/functions/directory.mts';
import stripeHandler from '../netlify/functions/licence-stripe.mts';
import statisticsHandler from '../netlify/functions/statistics.mts';
import { sign } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.44' };

test('No netlify/functions/*.mts file reflects err.stack or String(err) in HTTP responses', () => {
  const fnDir = join(process.cwd(), 'netlify', 'functions');
  for (const name of readdirSync(fnDir).filter((f) => f.endsWith('.mts'))) {
    const src = readFileSync(join(fnDir, name), 'utf8');
    assert.equal(/\b(err|error)\.stack\b/.test(src), false, `Forbidden .stack reference in ${name}`);
    assert.equal(/json\([^)]*\bString\((err|e|error)\)/.test(src), false, `Forbidden String(err) in json() in ${name}`);
  }
});

test('Console managed-key 503 config error redacts env var names, paths, and stack traces', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevSlug = process.env.CONSOLE_SLUG;
  const prevSess = process.env.SESSION_SECRET;
  const prevLic = process.env.LICENCE_KEY_SECRET;
  try {
    process.env.CONSOLE_SLUG = 'demo-console';
    process.env.SESSION_SECRET = 's'.repeat(40);
    delete process.env.LICENCE_KEY_SECRET;

    const deviceId = 'dev-audit-1';
    await store.setJSON(`devices/${deviceId}`, { id: deviceId, createdAt: new Date().toISOString() });
    const exp = Date.now() + 3600_000;
    const cookieHeader = `hnmo_session=${sign({ exp, d: deviceId })}; hnmo_device=${sign({ exp, d: deviceId })}`;

    const res = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/managed-key', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Console': '1',
        Cookie: cookieHeader,
      },
      body: JSON.stringify({ purpose: 'hvr', action: 'rotate' }),
    }), CTX);
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.equal(text.includes('LICENCE_KEY_SECRET'), false);
    assert.equal(text.includes('netlify/'), false);
    assert.equal(text.includes('at '), false);
    const body = JSON.parse(text) as { error: string; message: string };
    assert.equal(body.error, 'config');
    assert.equal(body.message, 'Signing key configuration unavailable.');
  } finally {
    useStoreForTests(null);
    if (prevSlug === undefined) delete process.env.CONSOLE_SLUG; else process.env.CONSOLE_SLUG = prevSlug;
    if (prevSess === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevSess;
    if (prevLic === undefined) delete process.env.LICENCE_KEY_SECRET; else process.env.LICENCE_KEY_SECRET = prevLic;
  }
});

test('Malformed / unauthenticated 4xx/5xx responses never leak stack traces, paths, or env names', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const responses = await Promise.all([
      statisticsHandler(new Request('https://hnmo.au/api/statistics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bad',
      })),
      directoryHandler(new Request('https://hnmo.au/api/directory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bad',
      }), CTX),
      stripeHandler(new Request('https://hnmo.au/api/licence-stripe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bad',
      })),
    ]);
    for (const r of responses) {
      assert.ok(r.status >= 400);
      const body = await r.text();
      assert.equal(/SyntaxError|TypeError|at\s+\S+\s+\(|netlify\/|STRIPE_|LICENCE_KEY_SECRET/.test(body), false);
    }
  } finally {
    useStoreForTests(null);
  }
});
