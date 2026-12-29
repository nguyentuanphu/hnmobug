import assert from 'node:assert/strict';
import test from 'node:test';
import consoleHandler from '../netlify/functions/console.mts';
import {
  ACCOUNT_ABSOLUTE_DAYS,
  ACCOUNT_MAX_CLOCK_SKEW_MS,
  readAuthenticatedAccount,
  signAccountValue,
  upsertVerifiedAccount,
} from '../netlify/lib/accounts.mts';
import { ABSOLUTE_SESSION_DAYS, MAX_CLOCK_SKEW_MS, SESSION_DAYS, sign, unsign } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { createServerSession, renewSession } from '../netlify/lib/server-sessions.mts';
import { memoryStore } from './memory-store.mts';

const CTX = { ip: '203.0.113.80' };

test('Console session enforces idle timeout, absolute max lifetime cap, clamping on renewal, and clock-skew rejection', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevSlug = process.env.CONSOLE_SLUG;
  const prevSess = process.env.SESSION_SECRET;
  const prevLic = process.env.LICENCE_KEY_SECRET;
  try {
    process.env.CONSOLE_SLUG = 'demo-console';
    process.env.SESSION_SECRET = 's'.repeat(40);
    process.env.LICENCE_KEY_SECRET = 'k'.repeat(40);

    const deviceId = 'dev-timeout-1';
    const now = Date.now();
    await store.setJSON(`devices/${deviceId}`, { id: deviceId, added: new Date(now).toISOString() });
    const devCookie = sign({ exp: now + 365 * 86400_000, d: deviceId });

    const callState = (sessToken: string) =>
      consoleHandler(new Request('https://hnmo.au/c/demo-console/api/state', {
        method: 'GET',
        headers: { 'X-Console': '1', Cookie: `hnmo_session=${sessToken}; hnmo_device=${devCookie}` },
      }), CTX);

    // 1. Active within idle & absolute cap -> 200 and renewal clamps to absExp
    const absSoon = now + 5 * 86400_000;
    const activeNearCap = sign({ exp: now + 2 * 86400_000, d: deviceId, iat: now - 10_000, absExp: absSoon });
    const okRes = await callState(activeNearCap);
    assert.equal(okRes.status, 200);
    const setCookie = okRes.headers.get('set-cookie') || '';
    const m = /hnmo_session=([^;]+)/.exec(setCookie);
    assert.ok(m, 'expected sliding renewal Set-Cookie');
    const renewed = unsign<{ exp: number; absExp: number }>(decodeURIComponent(m[1]));
    assert.ok(renewed);
    assert.equal(renewed.exp, absSoon, 'renewed exp must clamp at absExp');
    assert.equal(renewed.absExp, absSoon);

    // 2. Expired idle (exp < now) -> 401
    const expiredIdle = sign({ exp: now - 1000, d: deviceId, iat: now - 60_000, absExp: now + ABSOLUTE_SESSION_DAYS * 86400_000 });
    assert.equal((await callState(expiredIdle)).status, 401);

    // 3. Expired absolute cap (absExp <= now even though exp > now) -> 401
    const expiredAbs = sign({ exp: now + SESSION_DAYS * 86400_000, d: deviceId, iat: now - 1000, absExp: now - 1000 });
    assert.equal((await callState(expiredAbs)).status, 401);

    // 4. Future-dated iat beyond MAX_CLOCK_SKEW_MS -> 401
    const futureSkew = sign({ exp: now + 3600_000, d: deviceId, iat: now + MAX_CLOCK_SKEW_MS + 10_000, absExp: now + 10 * 86400_000 });
    assert.equal((await callState(futureSkew)).status, 401);
  } finally {
    useStoreForTests(null);
    if (prevSlug === undefined) delete process.env.CONSOLE_SLUG; else process.env.CONSOLE_SLUG = prevSlug;
    if (prevSess === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevSess;
    if (prevLic === undefined) delete process.env.LICENCE_KEY_SECRET; else process.env.LICENCE_KEY_SECRET = prevLic;
  }
});

test('Account & server sessions enforce idle expiry, absolute cap clamping, and clock-skew rejection', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevHash = process.env.ACCOUNT_HASH_SALT;
  const prevPii = process.env.ACCOUNT_PII_SECRET;
  const prevSess = process.env.ACCOUNT_SESSION_SECRET;
  try {
    process.env.ACCOUNT_HASH_SALT = 'h'.repeat(32);
    process.env.ACCOUNT_PII_SECRET = 'p'.repeat(40);
    process.env.ACCOUNT_SESSION_SECRET = 'a'.repeat(40);

    const t0 = new Date('2026-01-01T00:00:00Z');
    const account = await upsertVerifiedAccount(store, { email: 'timeout@example.com', method: 'email', ip: '203.0.113.1' }, t0);
    const machine = 'a1b2c3d4e5f60708';
    const srv = await createServerSession(store, { accountId: account.id, machine, clientType: 'server', ip: '203.0.113.1' }, t0);

    // 1. Active within idle (10 days after t0)
    const t10 = new Date(t0.getTime() + 10 * 86_400_000);
    const auth10 = await readAuthenticatedAccount(new Request('https://hnmo.au/api/account/me', {
      headers: { Authorization: `Bearer ${srv.bearerToken}` },
    }), store, t10);
    assert.ok(auth10);

    // 2. Expired idle (31 days after t0)
    const t31 = new Date(t0.getTime() + 31 * 86_400_000);
    assert.equal(await readAuthenticatedAccount(new Request('https://hnmo.au/api/account/me', {
      headers: { Authorization: `Bearer ${srv.bearerToken}` },
    }), store, t31), null);

    // 3. Sliding renewal near ACCOUNT_ABSOLUTE_DAYS (350d): clamps expiresAt to createdAt + 365d
    const tNearCap = new Date(t0.getTime() + (ACCOUNT_ABSOLUTE_DAYS - 10) * 86_400_000);
    const nearExp = tNearCap.getTime() + 5 * 86_400_000;
    await store.setJSON(`account-sessions/${srv.session.id}`, {
      ...srv.session,
      expiresAt: new Date(nearExp).toISOString(),
    });
    const nearToken = signAccountValue({ sid: srv.session.id, aid: account.id, exp: nearExp });
    const authNear = await readAuthenticatedAccount(new Request('https://hnmo.au/api/account/me', {
      headers: { Authorization: `Bearer ${nearToken}` },
    }), store, tNearCap);
    assert.ok(authNear);
    const renewedToken = await renewSession(store, authNear, machine, tNearCap);
    assert.ok(renewedToken);
    const storedAfterRenew = await store.get(`account-sessions/${srv.session.id}`, { type: 'json' }) as { expiresAt: string };
    assert.equal(Date.parse(storedAfterRenew.expiresAt), t0.getTime() + ACCOUNT_ABSOLUTE_DAYS * 86_400_000);

    // 4. Past absolute cap (365d + 1s): rejected even if expiresAt was extended further
    const tPastCap = new Date(t0.getTime() + ACCOUNT_ABSOLUTE_DAYS * 86_400_000 + 1000);
    await store.setJSON(`account-sessions/${srv.session.id}`, {
      ...srv.session,
      expiresAt: new Date(tPastCap.getTime() + 86_400_000).toISOString(),
    });
    const pastToken = signAccountValue({ sid: srv.session.id, aid: account.id, exp: tPastCap.getTime() + 86_400_000 });
    assert.equal(await readAuthenticatedAccount(new Request('https://hnmo.au/api/account/me', {
      headers: { Authorization: `Bearer ${pastToken}` },
    }), store, tPastCap), null);

    // 5. Clock-skew rejection: createdAt > now + ACCOUNT_MAX_CLOCK_SKEW_MS
    await store.setJSON(`account-sessions/${srv.session.id}`, {
      ...srv.session,
      createdAt: new Date(t0.getTime() + ACCOUNT_MAX_CLOCK_SKEW_MS + 10_000).toISOString(),
      expiresAt: new Date(t0.getTime() + 10 * 86_400_000).toISOString(),
    });
    assert.equal(await readAuthenticatedAccount(new Request('https://hnmo.au/api/account/me', {
      headers: { Authorization: `Bearer ${srv.bearerToken}` },
    }), store, t0), null);
  } finally {
    useStoreForTests(null);
    if (prevHash === undefined) delete process.env.ACCOUNT_HASH_SALT; else process.env.ACCOUNT_HASH_SALT = prevHash;
    if (prevPii === undefined) delete process.env.ACCOUNT_PII_SECRET; else process.env.ACCOUNT_PII_SECRET = prevPii;
    if (prevSess === undefined) delete process.env.ACCOUNT_SESSION_SECRET; else process.env.ACCOUNT_SESSION_SECRET = prevSess;
  }
});
