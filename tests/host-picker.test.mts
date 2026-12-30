import assert from 'node:assert/strict';
import test from 'node:test';

import hostPickerFn from '../netlify/functions/host-picker.mts';
import { OWNER_CONSOLE_AUDIENCE, sign } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ||= 'test-session-secret-at-least-32-chars-long-ok';
process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

test('GET /api/console/host-picker enforces owner-only auth and returns joined host picker items', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    // 1. Unauthenticated -> 401
    const res401 = await hostPickerFn(new Request('https://hnmo.au/api/console/host-picker', { method: 'GET' }));
    assert.equal(res401.status, 401);

    // 2. Untrusted device -> 403
    const now = Date.now();
    await store.setJSON('devices/dev-owner-hp', {
      id: 'dev-owner-hp',
      name: 'test-browser',
      added: now,
      lastSeen: now,
      sessionVersion: 1,
    });
    const sessionToken = sign({
      exp: now + 60_000,
      d: 'dev-owner-hp',
      aud: OWNER_CONSOLE_AUDIENCE,
      sv: 1,
      iat: now,
      absExp: now + 120_000,
    });
    const res403 = await hostPickerFn(
      new Request('https://hnmo.au/api/console/host-picker', {
        method: 'GET',
        headers: { cookie: `hnmo_session=${sessionToken}` },
      }),
    );
    assert.equal(res403.status, 403);

    // 3. Seed two hosts + directory entry + setup
    await store.setJSON('hosts/0123456789abcdef', {
      machine: '0123456789abcdef',
      firstSeen: '2026-12-20T00:00:00Z',
      lastSeen: new Date().toISOString(),
      licensee: 'Host Alpha',
      licenceId: 'lic_1',
      licenceExpires: null,
      licenceProblem: null,
      latest: {
        players: { peak: 50, limit: 500, accounts: 100, characters: 150, online: 42, graceStarted: null },
        test: false,
        game: { name: 'Alpha MU Online' },
      },
      bugsSent: 0,
      weeks: [],
    });
    await store.setJSON('directory-codes/alpha', {
      code: 'alpha',
      machine: '0123456789abcdef',
      name: 'Alpha MU Online',
      description: 'Main realm',
      connectUrl: 'https://alpha.example.com/play',
      websiteUrl: 'https://alpha.example.com/portal',
      region: 'AU',
      seasons: ['s6'],
      onlinePlayers: 42,
      maxPlayers: 500,
      listed: true,
      lastSeenAt: '2026-12-30T22:01:00Z',
    });
    await store.setJSON('setups/fedcba9876543210', {
      machine: 'fedcba9876543210',
      at: '2026-12-29T10:00:00Z',
      test: true,
      game: { name: 'Staging Canary Realm' },
    });

    const trustToken = sign({ exp: now + 60_000, d: 'dev-owner-hp' });
    const res200 = await hostPickerFn(
      new Request('https://hnmo.au/api/console/host-picker', {
        method: 'GET',
        headers: { cookie: `hnmo_session=${sessionToken}; hnmo_device=${trustToken}` },
      }),
    );
    assert.equal(res200.status, 200);
    assert.equal(res200.headers.get('cache-control'), 'no-store');
    const body = (await res200.json()) as {
      ok: boolean;
      count: number;
      hosts: Array<{
        hostId: string;
        machineId: string;
        serverName: string;
        websiteOrigin: string | null;
        ownerEmail: string | null;
        lastSeenAt: string | null;
        status: string;
        isTest: boolean;
      }>;
    };
    assert.equal(body.ok, true);
    assert.equal(body.count, 2);
    assert.equal(body.hosts[0].hostId, '0123456789abcdef');
    assert.equal(body.hosts[0].machineId, '0123456789abcdef');
    assert.equal(body.hosts[0].serverName, 'Alpha MU Online');
    assert.equal(body.hosts[0].websiteOrigin, 'https://alpha.example.com');
    assert.equal(body.hosts[0].status, 'online');
    assert.equal(body.hosts[1].hostId, 'fedcba9876543210');
    assert.equal(body.hosts[1].status, 'offline');
    assert.equal(body.hosts[1].isTest, true);

    // 4. Filters (?onlineOnly=1, ?testOnly=1, ?q=alpha)
    const onlineRes = await hostPickerFn(
      new Request('https://hnmo.au/api/console/host-picker?onlineOnly=1', {
        method: 'GET',
        headers: { cookie: `hnmo_session=${sessionToken}; hnmo_device=${trustToken}` },
      }),
    );
    const onlineJson = (await onlineRes.json()) as { count: number; hosts: Array<{ hostId: string }> };
    assert.equal(onlineJson.count, 1);
    assert.equal(onlineJson.hosts[0].hostId, '0123456789abcdef');

    const testRes = await hostPickerFn(
      new Request('https://hnmo.au/api/console/host-picker?testOnly=1', {
        method: 'GET',
        headers: { cookie: `hnmo_session=${sessionToken}; hnmo_device=${trustToken}` },
      }),
    );
    const testJson = (await testRes.json()) as { count: number; hosts: Array<{ hostId: string }> };
    assert.equal(testJson.count, 1);
    assert.equal(testJson.hosts[0].hostId, 'fedcba9876543210');
  } finally {
    useStoreForTests(null);
  }
});
