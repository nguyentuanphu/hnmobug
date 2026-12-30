import assert from 'node:assert/strict';
import test from 'node:test';
import consoleHandler from '../netlify/functions/console.mts';
import { createSession, readAuthenticatedAccount, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { createServerSession, endServerSessions } from '../netlify/lib/server-sessions.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.66' };

function extractCookies(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of res.headers.getSetCookie()) {
    const [nv] = h.split(';');
    const i = nv.indexOf('=');
    if (i > 0) out[nv.slice(0, i).trim()] = nv.slice(i + 1).trim();
  }
  return out;
}

test('Console logout, re-login rotation, and forget-device immediately invalidate stale session cookies', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevSlug = process.env.CONSOLE_SLUG;
  const prevSess = process.env.SESSION_SECRET;
  const prevLic = process.env.LICENCE_KEY_SECRET;
  try {
    process.env.CONSOLE_SLUG = 'demo-console';
    process.env.SESSION_SECRET = 's'.repeat(40);
    process.env.LICENCE_KEY_SECRET = 'k'.repeat(40);

    const totpSecret = 'JBSWY3DPEHPK3PXP';
    const password = 'correct-horse-battery-staple';
    await store.setJSON('config/console', {
      passwordHash: hashPassword(password),
      totpSecret,
      made: new Date().toISOString(),
    });

    // 1. First login
    const code = totpCode(totpSecret, Math.floor(Date.now() / 30_000));
    const login1 = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Console': '1' },
      body: JSON.stringify({ password, code }),
    }), CTX);
    assert.equal(login1.status, 200);
    const c1 = extractCookies(login1);
    assert.ok(c1.hnmo_session && c1.hnmo_device);
    const cookieHeader1 = `hnmo_session=${c1.hnmo_session}; hnmo_device=${c1.hnmo_device}`;

    // Verify cookie1 works before logout
    const stateOk = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/state', {
      method: 'GET',
      headers: { 'X-Console': '1', Cookie: cookieHeader1 },
    }), CTX);
    assert.equal(stateOk.status, 200);

    // 2. Logout -> replaying cookie1 MUST immediately fail with 401
    const logoutRes = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/logout', {
      method: 'POST',
      headers: { 'X-Console': '1', Cookie: cookieHeader1 },
    }), CTX);
    assert.equal(logoutRes.status, 200);

    const replayAfterLogout = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/state', {
      method: 'GET',
      headers: { 'X-Console': '1', Cookie: cookieHeader1 },
    }), CTX);
    assert.equal(replayAfterLogout.status, 401);

    // 3. Re-login on trusted device -> issues new sessionVersion; cookie1 still 401; cookie2 works
    const login2 = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Console': '1', Cookie: `hnmo_device=${c1.hnmo_device}` },
      body: JSON.stringify({ password }),
    }), CTX);
    assert.equal(login2.status, 200);
    const c2 = extractCookies(login2);
    const cookieHeader2 = `hnmo_session=${c2.hnmo_session}; hnmo_device=${c2.hnmo_device}`;
    assert.equal((await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/state', {
      method: 'GET',
      headers: { 'X-Console': '1', Cookie: cookieHeader1 },
    }), CTX)).status, 401);

    // 4. forget-device immediately revokes cookie2 (401)
    const devEntry = await store.list({ prefix: 'devices/' });
    const deviceId = devEntry.blobs[0].key.slice('devices/'.length);
    const forgetRes = await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/forget-device', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Console': '1', Cookie: cookieHeader2 },
      body: JSON.stringify({ device: deviceId }),
    }), CTX);
    assert.equal(forgetRes.status, 200);

    assert.equal((await consoleHandler(new Request('https://hnmo.au/c/demo-console/api/state', {
      method: 'GET',
      headers: { 'X-Console': '1', Cookie: cookieHeader2 },
    }), CTX)).status, 401);
  } finally {
    useStoreForTests(null);
    if (prevSlug === undefined) delete process.env.CONSOLE_SLUG; else process.env.CONSOLE_SLUG = prevSlug;
    if (prevSess === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevSess;
    if (prevLic === undefined) delete process.env.LICENCE_KEY_SECRET; else process.env.LICENCE_KEY_SECRET = prevLic;
  }
});

test('Account sessions and host server tokens fail closed immediately on endServerSessions or account disable', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevHash = process.env.ACCOUNT_HASH_SALT;
  const prevPii = process.env.ACCOUNT_PII_SECRET;
  const prevSess = process.env.ACCOUNT_SESSION_SECRET;
  try {
    process.env.ACCOUNT_HASH_SALT = 'h'.repeat(32);
    process.env.ACCOUNT_PII_SECRET = 'p'.repeat(40);
    process.env.ACCOUNT_SESSION_SECRET = 'a'.repeat(40);

    const now = new Date('2026-12-29T00:00:00Z');
    const account = await upsertVerifiedAccount(store, { email: 'owner@example.com', method: 'email', ip: '203.0.113.1' }, now);
    const machine = 'a1b2c3d4e5f60708';

    const srv = await createServerSession(store, { accountId: account.id, machine, clientType: 'server', ip: '203.0.113.1' }, now);
    const web = await createSession(store, account.id, 'web', '203.0.113.1', now);

    assert.ok(await readAuthenticatedAccount(new Request('https://hnmo.au/api/account/me', {
      headers: { Authorization: `Bearer ${srv.bearerToken}` },
    }), store, now));
    assert.ok(await readAuthenticatedAccount(new Request('https://hnmo.au/api/account/me', {
      headers: { Authorization: `Bearer ${web.bearerToken}` },
    }), store, now));

    // Revoke server sessions -> bearer token fails immediately before TTL expiry
    await endServerSessions(store, machine, account.id, true, now);
    assert.equal(await readAuthenticatedAccount(new Request('https://hnmo.au/api/account/me', {
      headers: { Authorization: `Bearer ${srv.bearerToken}` },
    }), store, now), null);

    // Disable account -> web session fails immediately before TTL expiry
    await store.setJSON(`accounts/${account.id}`, { ...account, disabledAt: now.toISOString() });
    assert.equal(await readAuthenticatedAccount(new Request('https://hnmo.au/api/account/me', {
      headers: { Authorization: `Bearer ${web.bearerToken}` },
    }), store, now), null);
  } finally {
    useStoreForTests(null);
    if (prevHash === undefined) delete process.env.ACCOUNT_HASH_SALT; else process.env.ACCOUNT_HASH_SALT = prevHash;
    if (prevPii === undefined) delete process.env.ACCOUNT_PII_SECRET; else process.env.ACCOUNT_PII_SECRET = prevPii;
    if (prevSess === undefined) delete process.env.ACCOUNT_SESSION_SECRET; else process.env.ACCOUNT_SESSION_SECRET = prevSess;
  }
});
