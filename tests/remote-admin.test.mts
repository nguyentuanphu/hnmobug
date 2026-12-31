import assert from 'node:assert/strict';
import { createPublicKey, verify as edVerify } from 'node:crypto';
import test from 'node:test';

import remoteAdminFn from '../netlify/functions/remote-admin.mts';
import { createSession, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { ensureLicenceKey, useStoreForTests } from '../netlify/lib/hub.mts';
import { keyIdOf, privatePem } from '../netlify/lib/keys.mts';
import {
  RHA_AUDIT_PREFIX,
  RHA_CMD_SIGN_DOMAIN,
  signHostAuthToken,
} from '../netlify/lib/remote-admin.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ||= 'test-session-secret-at-least-32-chars-long-ok';
process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const HOST_A = '0123456789abcdef';
const HOST_B = 'fedcba9876543210';

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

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
        headers: { authorization: `Bearer ${tokenB}`, 'content-type': 'application/json' },
        body: JSON.stringify({ hostId: HOST_A, action: 'status_telemetry', params: {} }),
      }),
    );
    assert.equal(crossRes.status, 403);

    // 2. Excluded Giftcode / CashShop / Revenue scope rejected (422)
    const excludedRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/command', {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenA}`, 'content-type': 'application/json' },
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
        headers: { authorization: `Bearer ${tokenA}`, 'content-type': 'application/json' },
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
          headers: { authorization: `Bearer ${tokenA}`, 'content-type': 'application/json' },
          body: JSON.stringify({ hostId: HOST_A, action: item.action, params: item.params, ttlSeconds: 120 }),
        }),
      );
      assert.equal(qRes.status, 202);
      assert.equal(qRes.headers.get('cache-control'), 'no-store');
    }

    // 5. Host poll with signed Bearer token using shared doc-* Ed25519 key
    const key = await ensureLicenceKey(store);
    const hostTokenA = signHostAuthToken({
      hostId: HOST_A,
      accountId: ownerA.id,
      privateKeyPem: privatePem(key),
      publicKeyPem: key.publicPem,
    });

    const pollRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/poll', {
        method: 'GET',
        headers: { authorization: `Bearer ${hostTokenA}` },
      }),
    );
    assert.equal(pollRes.status, 200);
    const pollJson = (await pollRes.json()) as {
      ok: boolean;
      hostId: string;
      commands: Array<{
        kid: string;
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
      Buffer.concat([Buffer.from(RHA_CMD_SIGN_DOMAIN, 'utf8'), Buffer.from(canonicalJson(firstCmd.payload), 'utf8')]),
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

    // 8. POST /api/remote-admin/token issues signed hostToken for linked host owner and rejects cross-host/unauth
    const unauthTokRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hostId: HOST_A }),
      }),
    );
    assert.equal(unauthTokRes.status, 401);

    const crossTokRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/token', {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenB}`, 'content-type': 'application/json' },
        body: JSON.stringify({ hostId: HOST_A }),
      }),
    );
    assert.equal(crossTokRes.status, 403);

    const issueTokRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/token', {
        method: 'POST',
        headers: { authorization: `Bearer ${tokenA}`, 'content-type': 'application/json' },
        body: JSON.stringify({ hostId: HOST_A }),
      }),
    );
    assert.equal(issueTokRes.status, 200);
    assert.equal(issueTokRes.headers.get('cache-control'), 'no-store');
    const tokJson = (await issueTokRes.json()) as {
      ok: boolean;
      hostId: string;
      hostToken: string;
      kid: string;
    };
    assert.equal(tokJson.ok, true);
    assert.equal(tokJson.hostId, HOST_A);
    assert.equal(tokJson.kid, keyIdOf(key.publicPem));

    const pollWithIssuedRes = await remoteAdminFn(
      new Request('https://hnmo.au/api/remote-admin/poll', {
        method: 'GET',
        headers: { authorization: `Bearer ${tokJson.hostToken}` },
      }),
    );
    assert.equal(pollWithIssuedRes.status, 200);
  } finally {
    useStoreForTests(null);
  }
});
