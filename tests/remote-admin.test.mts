import assert from 'node:assert/strict';
import { createPublicKey, verify as edVerify } from 'node:crypto';
import test from 'node:test';

import remoteAdminFn from '../netlify/functions/remote-admin.mts';
import { ACCOUNT_COOKIE, createSession, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { recordMachineAccountLink } from '../netlify/lib/host-links.mts';
import { createServerSession } from '../netlify/lib/server-sessions.mts';
import { ensureLicenceKey, useStoreForTests } from '../netlify/lib/hub.mts';
import { keyIdOf } from '../netlify/lib/keys.mts';
import {
  RHA_AUDIT_PREFIX,
  RHA_CMD_SIGN_DOMAIN,
  RHA_WAIT_SECONDS,
  enqueueRemoteAdminCommand,
  pollRemoteAdminCommands,
} from '../netlify/lib/remote-admin.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ||= 'test-session-secret-at-least-32-chars-long-ok';
process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const HOST_A = '0123456789abcdef';
const HOST_B = 'fedcba9876543210';

const FOLDER = 'f1f1f1f1f1f1f1f1';
type Command = { kid: string; signatureBase64Url: string; signedText: string; payload: { commandId: string; nonce: string; action: string; hostId: string; ttlSeconds: number; expiresAtUtc: string } };

const send = async (path: string, token: string, body: unknown, method = 'POST') => {
  const res = await remoteAdminFn(new Request(`https://hnmo.au/api/remote-admin/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'x-hnmo-account': '1', 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  }));
  return { status: res.status, body: (await res.json()) as { error?: string; commands?: Command[]; entries?: Array<Record<string, any>> } };
};

async function twoHosts(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  const owner = await upsertVerifiedAccount(store, { email: 'owner@example.com', method: 'google', googleSub: 'sub-1', ip: '127.0.0.1' });
  for (const machine of [HOST_A, HOST_B]) await recordMachineAccountLink(store, { machine, accountId: owner.id, method: 'google', purpose: 'account' });
  const web = (await createSession(store, owner.id, 'web', '127.0.0.1')).bearerToken;
  const server = async (machine: string, folder = FOLDER) =>
    (await createServerSession(store, { accountId: owner.id, machine, folder, clientType: 'server', ip: '127.0.0.1' })).bearerToken;
  return { store, owner, web, server };
}

test('a server gets its commands with its own sign-in, each season once, and one season is enough to succeed', async (t) => {
  const { web, server } = await twoHosts(t);
  const token = await server(HOST_A);
  const me = { machine: HOST_A, folder: FOLDER };
  assert.equal((await send('command', web, { hostId: HOST_A, action: 'player_moderation', params: { op: 'kick', target: 'Somebody' } })).status, 202);

  const s6 = await send('poll', token, { ...me, realm: 's6' });
  assert.equal(s6.status, 200);
  assert.equal(s6.body.commands?.length, 1);
  assert.equal((await send('poll', token, { ...me, realm: 's6' })).body.commands?.length, 0, 'handed over once');
  const s9 = await send('poll', token, { ...me, realm: 's9' });
  assert.equal(s9.body.commands?.length, 1, 'the other season gets it too');

  const { commandId, nonce } = s6.body.commands![0].payload;
  const ack = (realm: string, status: string, error?: string) => send('ack', token, { ...me, realm, commandId, nonce, status, error });
  assert.equal((await ack('arena', 'succeeded')).status, 404, 'this season never got it');
  assert.equal((await ack('s6', 'succeeded')).status, 200);
  assert.equal((await ack('s6', 'failed')).status, 409, 'answered already');
  assert.equal((await ack('s9', 'failed', 'not_online')).status, 200);
  const [entry] = (await send(`audit?hostId=${HOST_A}`, web, null, 'GET')).body.entries!;
  assert.equal(entry.status, 'succeeded');
  assert.equal(entry.error, undefined);
  assert.equal(entry.answers.s9.error, 'not_online');
});

test('a server speaks for its own computer only and gives no orders', async (t) => {
  const { web, server } = await twoHosts(t);
  const token = await server(HOST_A);
  assert.equal((await send('command', web, { hostId: HOST_B, action: 'safe_restart', params: {} })).status, 202);
  const other = await send('poll', token, { machine: HOST_B, folder: FOLDER, realm: 's6' });
  assert.equal(other.status, 403);
  assert.equal((await send('command', token, { hostId: HOST_B, action: 'safe_restart', params: {} })).status, 401, 'the sign-in of a server is no person');
  assert.equal((await send(`audit?hostId=${HOST_B}`, token, null, 'GET')).status, 401);
  assert.equal((await send('poll', web, { machine: HOST_A, folder: FOLDER, realm: 's6' })).status, 401, 'a browser is no server');
});

test('another website cannot send a command with the cookie of the owner', async (t) => {
  const { store, owner } = await twoHosts(t);
  const { cookieValue } = await createSession(store, owner.id, 'web', '127.0.0.1');
  const call = (origin: string) => remoteAdminFn(new Request('https://hnmo.au/api/remote-admin/command', {
    method: 'POST', headers: { cookie: `${ACCOUNT_COOKIE}=${encodeURIComponent(cookieValue)}`, origin, 'content-type': 'text/plain' },
    body: JSON.stringify({ hostId: HOST_A, action: 'status_telemetry' }),
  }));
  assert.equal((await call('https://elsewhere.example')).status, 403);
  assert.equal((await call('https://hnmo.au')).status, 202);
});

test('a command waits for a server which asks every five minutes, and its 120 seconds start at the handover', async (t) => {
  const { store, owner } = await twoHosts(t);
  const start = new Date();
  const queue = () => enqueueRemoteAdminCommand(store, { hostId: HOST_A, accountId: owner.id, action: 'global_notice', params: { message: 'Bảo trì "10 phút" <b> 🎉' } }, start);
  await queue();
  const later = new Date(start.getTime() + 300_000);
  const [command] = await pollRemoteAdminCommands(store, { hostId: HOST_A, program: 'f:s6' }, later);
  assert.ok(command);
  assert.equal(command.payload.expiresAtUtc, new Date(later.getTime() + 120_000).toISOString());
  assert.deepEqual(JSON.parse(command.signedText), command.payload);
  const key = await ensureLicenceKey(store);
  assert.ok(edVerify(null, Buffer.from(RHA_CMD_SIGN_DOMAIN + command.signedText, 'utf8'), createPublicKey(key.publicPem), Buffer.from(command.signatureBase64Url, 'base64url')));
  assert.equal((await pollRemoteAdminCommands(store, { hostId: HOST_A, program: 'f:s9' }, new Date(start.getTime() + RHA_WAIT_SECONDS * 1000 + 1))).length, 0, 'too late');
});

test('RHA-AF-01: enforces host-owner scoping, 5 v1 actions, Ed25519 signing, TTL <= 120s, poll/ack lifecycle, nonce replay, and 30d audit', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const ownerA = await upsertVerifiedAccount(store, {
      email: 'owner.a@example.com',
      method: 'google',
      googleSub: 'sub-a',
      ip: '127.0.0.1',
    });
    const ownerB = await upsertVerifiedAccount(store, {
      email: 'owner.b@example.com',
      method: 'google',
      googleSub: 'sub-b',
      ip: '127.0.0.1',
    });

    await store.setJSON(`host-links/${HOST_A}`, {
      machine: HOST_A,
      accountId: ownerA.id,
      active: true,
      rev: 1,
    });
    await store.setJSON(`host-links/${HOST_B}`, {
      machine: HOST_B,
      accountId: ownerB.id,
      active: true,
      rev: 1,
    });

    const { bearerToken: tokenA } = await createSession(store, ownerA.id, 'web', '127.0.0.1');
    const { bearerToken: tokenB } = await createSession(store, ownerB.id, 'web', '127.0.0.1');

    // 1. Cross-host command forbidden (403)
    const crossRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/command', {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenB}`, 'x-hnmo-account': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ hostId: HOST_A, action: 'status_telemetry', params: {} }),
      }),
    );
    assert.equal(crossRes.status, 403);

    // 2. Excluded Giftcode / CashShop / Revenue scope rejected (422)
    const excludedRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/command', {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenA}`, 'x-hnmo-account': '1', 'content-type': 'application/json' },
        body: JSON.stringify({
          hostId: HOST_A,
          action: 'global_notice',
          params: { message: 'Claim giftcode VIP100 now!' },
        }),
      }),
    );
    assert.equal(excludedRes.status, 422);

    // 3. TTL > 120s rejected (400)
    const ttlRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/command', {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenA}`, 'x-hnmo-account': '1', 'content-type': 'application/json' },
        body: JSON.stringify({
          hostId: HOST_A,
          action: 'status_telemetry',
          params: {},
          ttlSeconds: 180,
        }),
      }),
    );
    assert.equal(ttlRes.status, 400);

    // 4. Queue all 5 allowed v1 actions
    const actions = [
      { action: 'status_telemetry', params: {} },
      { action: 'global_notice', params: { message: 'Maintenance in 5 minutes' } },
      { action: 'event_toggle', params: { eventId: 'blood_castle', enabled: true } },
      { action: 'player_moderation', params: { op: 'kick', target: 'BadPlayer', reason: 'spam' } },
      { action: 'safe_restart', params: { graceSeconds: 60 } },
    ] as const;

    for (const item of actions) {
      const qRes = await remoteAdminFn(
        new Request('https://hnmo.au/api/remote-admin/command', {
          method: 'POST',
          headers: { authorization: `Bearer ${tokenA}`, 'x-hnmo-account': '1', 'content-type': 'application/json' },
          body: JSON.stringify({ hostId: HOST_A, action: item.action, params: item.params, ttlSeconds: 120 }),
        }),
      );
      assert.equal(qRes.status, 202);
      assert.equal(qRes.headers.get('cache-control'), 'no-store');
    }

    // 5. Host poll with signed Bearer token using shared doc-* Ed25519 key
    const key = await ensureLicenceKey(store);
    const server = { machine: HOST_A, folder: FOLDER, realm: 's6' };
    const { bearerToken: hostTokenA } = await createServerSession(store, { accountId: ownerA.id, machine: HOST_A, folder: FOLDER, clientType: 'server', ip: '127.0.0.1' });

    const pollRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/poll', {
        method: 'POST',
        headers: { authorization: `Bearer ${hostTokenA}`, 'content-type': 'application/json' },
        body: JSON.stringify(server),
      }),
    );
    assert.equal(pollRes.status, 200);
    const pollJson = (await pollRes.json()) as {
      ok: boolean;
      hostId: string;
      commands: Array<{
        kid: string;
        signedText: string;
        signatureBase64Url: string;
        payload: { commandId: string; nonce: string; action: string; ttlSeconds: number };
      }>;
    };
    assert.equal(pollJson.ok, true);
    assert.equal(pollJson.hostId, HOST_A);
    assert.equal(pollJson.commands.length, 5);

    // Verify Ed25519 signature with shared key
    const firstCmd = pollJson.commands[0];
    assert.equal(firstCmd.kid, keyIdOf(key.publicPem));
    const sigOk = edVerify(
      null,
      Buffer.from(RHA_CMD_SIGN_DOMAIN + firstCmd.signedText, 'utf8'),
      createPublicKey(key.publicPem),
      Buffer.from(firstCmd.signatureBase64Url, 'base64url'),
    );
    assert.equal(sigOk, true);

    // 6. Ack first command (status_telemetry -> succeeded) and test nonce replay (409)
    const ackRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/ack', {
        method: 'POST',
        headers: { authorization: `Bearer ${hostTokenA}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...server,
          commandId: firstCmd.payload.commandId,
          nonce: firstCmd.payload.nonce,
          status: 'succeeded',
          result: { online: true, cpuPercent: 18, ramMb: 1024, playersOnline: 42, uptimeSeconds: 3600 },
        }),
      }),
    );
    assert.equal(ackRes.status, 200);

    const replayRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/ack', {
        method: 'POST',
        headers: { authorization: `Bearer ${hostTokenA}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...server,
          commandId: firstCmd.payload.commandId,
          nonce: firstCmd.payload.nonce,
          status: 'succeeded',
        }),
      }),
    );
    assert.equal(replayRes.status, 409);

    // 7. Audit query by owner A -> 200 (and owner B -> 403)
    const auditCross = await remoteAdminFn(
      new Request(`https://hnmo.au/api/remote-admin/audit?hostId=${HOST_A}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${tokenB}` },
      }),
    );
    assert.equal(auditCross.status, 403);

    // Inject an old (>30d) audit entry to verify auto-prune on read
    const currentAudit = (await store.get(`${RHA_AUDIT_PREFIX}${HOST_A}`, { type: 'json' })) as {
      hostId: string;
      entries: Array<Record<string, unknown>>;
    };
    currentAudit.entries.unshift({
      commandId: 'rha_old_expired',
      hostId: HOST_A,
      action: 'status_telemetry',
      nonce: 'oldnonce',
      actorAccountId: ownerA.id,
      status: 'succeeded',
      queuedAtUtc: '2026-10-01T00:00:00Z',
      ackedAtUtc: '2026-10-01T00:00:05Z',
      completedAtUtc: '2026-10-01T00:00:10Z',
    });
    await store.setJSON(`${RHA_AUDIT_PREFIX}${HOST_A}`, currentAudit);

    const auditRes = await remoteAdminFn(
      new Request(`https://hnmo.au/api/remote-admin/audit?hostId=${HOST_A}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${tokenA}` },
      }),
    );
    assert.equal(auditRes.status, 200);
    const auditJson = (await auditRes.json()) as {
      ok: boolean;
      count: number;
      entries: Array<{ commandId: string; status: string }>;
    };
    assert.equal(auditJson.ok, true);
    assert.equal(auditJson.count, 5);
    assert.equal(auditJson.entries.some((e) => e.commandId === 'rha_old_expired'), false);
    const telEntry = auditJson.entries.find((e) => e.commandId === firstCmd.payload.commandId);
    assert.equal(telEntry?.status, 'succeeded');
  } finally {
    useStoreForTests(null);
  }
});
