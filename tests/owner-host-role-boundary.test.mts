import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore } from './memory-store.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import {
  assertHostSession,
  assertHubOwnerSession,
  normalizeCanonicalEmailForRole,
} from '../netlify/lib/role-boundary.mts';
import consoleHandler from '../netlify/functions/console.mts';

test('assertHubOwnerSession rejects Host sessions even with matching owner email, and rejects missing/tampered roles', () => {
  const nowMs = 1_800_000_000_000;
  const hostWithOwnerEmail = {
    role: 'host',
    accountId: 'acc_1',
    canonicalEmail: 'owner@gmail.com',
    deviceId: 'dev_1',
    trusted: true,
    exp: nowMs + 60_000,
  };

  const hostAsOwner = assertHubOwnerSession(hostWithOwnerEmail, { nowMs });
  assert.equal(hostAsOwner.ok, false);
  if (!hostAsOwner.ok) assert.equal(hostAsOwner.status, 403);

  assert.equal(assertHubOwnerSession(null, { nowMs }).ok, false);
  assert.equal(assertHubOwnerSession({ deviceId: 'd1', trusted: true, exp: nowMs + 60_000 }, { nowMs }).ok, false);
  assert.equal(assertHubOwnerSession({ role: 'superadmin', deviceId: 'd1', trusted: true, exp: nowMs + 60_000 }, { nowMs }).ok, false);
  assert.equal(assertHubOwnerSession({ role: 'owner', deviceId: 'd1', trusted: false, exp: nowMs + 60_000 }, { nowMs }).ok, false);
  assert.equal(assertHubOwnerSession({ role: 'owner', deviceId: 'd1', trusted: true, exp: nowMs - 1 }, { nowMs }).ok, false);

  const reqNoCsrf = new Request('https://hub.example/c/slug/api/hosts', { method: 'POST' });
  const noCsrf = assertHubOwnerSession({ role: 'owner', deviceId: 'd1', trusted: true, exp: nowMs + 60_000 }, { req: reqNoCsrf, nowMs });
  assert.equal(noCsrf.ok, false);

  const reqWithCsrf = new Request('https://hub.example/c/slug/api/hosts', {
    method: 'POST',
    headers: { 'X-Console': '1' },
  });
  const okOwner = assertHubOwnerSession({ role: 'owner', deviceId: 'd1', trusted: true, exp: nowMs + 60_000 }, { req: reqWithCsrf, nowMs });
  assert.equal(okOwner.ok, true);
});

test('assertHostSession and normalizeCanonicalEmailForRole isolate host scope and fold Gmail aliases', () => {
  const nowMs = 1_800_000_000_000;
  assert.equal(
    normalizeCanonicalEmailForRole('  Owner.Name+billing@Gmail.Com  '),
    normalizeCanonicalEmailForRole('ownername@gmail.com'),
  );

  const ownerAsHost = assertHostSession({ role: 'owner', deviceId: 'd1', trusted: true, exp: nowMs + 60_000 }, { nowMs });
  assert.equal(ownerAsHost.ok, false);

  const validHost = assertHostSession(
    { role: 'host', accountId: 'acc_9', canonicalEmail: 'Host.User+1@gmail.com', exp: nowMs + 60_000 },
    { nowMs },
  );
  assert.equal(validHost.ok, true);
  if (validHost.ok) {
    assert.equal(validHost.principal.canonicalEmail, 'hostuser@gmail.com');
  }
});

test('Console SuperAdmin endpoint rejects Host hnmo_account cookie with 401/403', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevSlug = process.env.CONSOLE_SLUG;
  process.env.CONSOLE_SLUG = 'test-console-slug-1234';

  try {
    const res = await consoleHandler(
      new Request('https://hub.example/c/test-console-slug-1234/api/hosts', {
        method: 'POST',
        headers: {
          Cookie: 'hnmo_account=fake-host-session.sig',
          'X-Console': '1',
        },
      }),
      { ip: '203.0.113.10' },
    );
    assert.equal(res.status, 401);
  } finally {
    if (prevSlug === undefined) delete process.env.CONSOLE_SLUG;
    else process.env.CONSOLE_SLUG = prevSlug;
    useStoreForTests(null);
  }
});
