import assert from 'node:assert/strict';
import test from 'node:test';
import accountPortalHandler from '../netlify/functions/account-portal.mts';
import consoleHandler from '../netlify/functions/console.mts';
import { createSession, isCrossSiteMutation, passesAccountCsrf, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { sign } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.85' };

test('console.mts rejects cross-site Origin and Sec-Fetch-Site mutations with 403 csrf_origin_rejected', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevSlug = process.env.CONSOLE_SLUG;
  const prevSess = process.env.SESSION_SECRET;
  try {
    process.env.CONSOLE_SLUG = 'demo-console';
    process.env.SESSION_SECRET = 's'.repeat(40);
    const deviceId = 'dev-csrf-1';
    await store.setJSON(`devices/${deviceId}`, { id: deviceId });
    const exp = Date.now() + 3600_000;
    const cookieHeader = `hnmo_session=${sign({ exp, d: deviceId })}; hnmo_device=${sign({ exp, d: deviceId })}`;

    // 1. Cross-site Origin -> 403 csrf_origin_rejected
    const badOrigin = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/logout', {
      method: 'POST',
      headers: { 'X-Console': '1', Origin: 'https://evil.example', Cookie: cookieHeader },
    }), CTX);
    assert.equal(badOrigin.status, 403);
    assert.equal((await badOrigin.json()).error, 'csrf_origin_rejected');

    // 2. Sec-Fetch-Site: cross-site -> 403 csrf_origin_rejected
    const badFetchSite = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/logout', {
      method: 'POST',
      headers: { 'X-Console': '1', 'Sec-Fetch-Site': 'cross-site', Cookie: cookieHeader },
    }), CTX);
    assert.equal(badFetchSite.status, 403);
    assert.equal((await badFetchSite.json()).error, 'csrf_origin_rejected');

    // 3. Same-origin -> passes CSRF guard (200)
    const sameOrigin = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/logout', {
      method: 'POST',
      headers: { 'X-Console': '1', Origin: 'https://hnmo.au', 'Sec-Fetch-Site': 'same-origin', Cookie: cookieHeader },
    }), CTX);
    assert.equal(sameOrigin.status, 200);
  } finally {
    useStoreForTests(null);
    if (prevSlug === undefined) delete process.env.CONSOLE_SLUG; else process.env.CONSOLE_SLUG = prevSlug;
    if (prevSess === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevSess;
  }
});

test('account-portal.mts & passesAccountCsrf enforce Origin/Sec-Fetch-Site while allowing Bearer+X-HNMO-Account', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevHash = process.env.ACCOUNT_HASH_SALT;
  const prevPii = process.env.ACCOUNT_PII_SECRET;
  const prevSess = process.env.ACCOUNT_SESSION_SECRET;
  try {
    process.env.ACCOUNT_HASH_SALT = 'h'.repeat(32);
    process.env.ACCOUNT_PII_SECRET = 'p'.repeat(40);
    process.env.ACCOUNT_SESSION_SECRET = 'a'.repeat(40);

    const account = await upsertVerifiedAccount(store, { email: 'csrf@example.com', method: 'email', ip: '203.0.113.1' });
    const web = await createSession(store, account.id, 'web', '203.0.113.1');

    // 1. Cross-site Origin on POST /api/account/link-server -> 403 csrf
    const badOrigin = await accountPortalHandler(new Request('https://hnmo.au/api/account/link-server', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example', Cookie: `hnmo_account=${web.cookieValue}` },
      body: JSON.stringify({ machine: 'a1b2c3d4e5f60708' }),
    }), CTX);
    assert.equal(badOrigin.status, 403);
    assert.equal((await badOrigin.json()).error, 'csrf');

    // 2. Spoofed Origin + Sec-Fetch-Site: cross-site -> rejected
    assert.equal(
      passesAccountCsrf(new Request('https://hnmo.au/api/account/link-server', {
        method: 'POST',
        headers: { Origin: 'https://hnmo.au', 'Sec-Fetch-Site': 'cross-site' },
      })),
      false,
    );
    assert.equal(
      isCrossSiteMutation(new Request('https://hnmo.au/api/account/link-server', {
        method: 'POST',
        headers: { Origin: 'https://hnmo.au', 'Sec-Fetch-Site': 'same-site' },
      })),
      true,
    );

    // 3. Same-origin passes
    assert.equal(
      passesAccountCsrf(new Request('https://hnmo.au/api/account/link-server', {
        method: 'POST',
        headers: { Origin: 'https://hnmo.au', 'Sec-Fetch-Site': 'same-origin' },
      })),
      true,
    );

    // 4. Token-only CLI/server request with Bearer + X-HNMO-Account: 1 passes without Origin
    assert.equal(
      passesAccountCsrf(new Request('https://hnmo.au/api/account/link-server', {
        method: 'POST',
        headers: { Authorization: `Bearer ${web.bearerToken}`, 'X-HNMO-Account': '1' },
      })),
      true,
    );
  } finally {
    useStoreForTests(null);
    if (prevHash === undefined) delete process.env.ACCOUNT_HASH_SALT; else process.env.ACCOUNT_HASH_SALT = prevHash;
    if (prevPii === undefined) delete process.env.ACCOUNT_PII_SECRET; else process.env.ACCOUNT_PII_SECRET = prevPii;
    if (prevSess === undefined) delete process.env.ACCOUNT_SESSION_SECRET; else process.env.ACCOUNT_SESSION_SECRET = prevSess;
  }
});
