import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RELAY_COMMAND_TTL_MS,
  RELAY_AUDIT_RETENTION_MS,
  createOutboundRelaySession,
  enqueueRelayCommand,
  pollOutboundRelayCommands,
  revokeRelaySession,
} from '../netlify/lib/remote-admin-relay-contract.mts';

const HOST_ID = '0123456789abcdef';

test('HUB-110-REMOTE-ADMIN-RELAY-CONTRACT: allowlists commands, deduplicates idempotencyKey, expires TTL, and enforces outbound-only poll', () => {
  const t0 = new Date('2026-12-29T23:50:00.000Z');
  let session = createOutboundRelaySession(HOST_ID, 'owner@hnmo.au', undefined, t0);
  assert.ok(session);
  assert.equal(session.outboundHttpsOnly, true);

  // Disallowed command rejected fail-closed
  const badCmd = enqueueRelayCommand({
    session,
    commandType: 'shell.exec',
    idempotencyKey: 'idem-bad-1',
    now: t0,
  });
  assert.equal(badCmd.ok, false);
  if (!badCmd.ok) {
    assert.equal(badCmd.status, 403);
    assert.equal(badCmd.error, 'command_not_allowlisted');
  }

  // Enqueue allowlisted command + idempotencyKey deduplication
  const q1 = enqueueRelayCommand({
    session,
    commandType: 'status.get',
    idempotencyKey: 'idem-status-1',
    now: t0,
  });
  assert.equal(q1.ok, true);
  if (!q1.ok) return;
  session = q1.session;

  const q1Dup = enqueueRelayCommand({
    session,
    commandType: 'status.get',
    idempotencyKey: 'idem-status-1',
    now: t0,
  });
  assert.equal(q1Dup.ok, true);
  if (q1Dup.ok) {
    assert.equal(q1Dup.deduplicated, true);
    assert.equal(q1Dup.command.commandId, q1.command.commandId);
  }

  // Enqueue a second command that will expire before poll
  const q2 = enqueueRelayCommand({
    session,
    commandType: 'logs.tail',
    idempotencyKey: 'idem-logs-short',
    ttlMs: 2000,
    now: t0,
  });
  assert.equal(q2.ok, true);
  if (!q2.ok) return;
  session = q2.session;

  // Outbound poll at +5s delivers status.get and marks logs.tail expired
  const poll = pollOutboundRelayCommands({
    session,
    hostId: HOST_ID,
    now: new Date(t0.getTime() + 5000),
  });
  assert.equal(poll.ok, true);
  if (!poll.ok) return;
  assert.equal(poll.commands.length, 1);
  assert.equal(poll.commands[0].commandType, 'status.get');
  assert.equal(poll.session.queue[1].status, 'expired');
});

test('HUB-110-REMOTE-ADMIN-RELAY-CONTRACT: immediate session revoke blocks enqueue/poll and prunes >30d audit entries', () => {
  const t0 = new Date('2026-12-29T23:50:00.000Z');
  let session = createOutboundRelaySession(HOST_ID, 'owner@hnmo.au', undefined, t0);
  assert.ok(session);

  // Inject an old >30d audit entry to verify retention pruning
  session = {
    ...session,
    audit: [
      {
        timestampMs: t0.getTime() - RELAY_AUDIT_RETENTION_MS - 1000,
        timestamp: new Date(t0.getTime() - RELAY_AUDIT_RETENTION_MS - 1000).toISOString(),
        sessionId: session.sessionId,
        hostId: HOST_ID,
        actor: 'owner@hnmo.au',
        action: 'session.created',
        reason: 'old',
      },
      ...session.audit,
    ],
  };

  session = revokeRelaySession(session, 'owner@hnmo.au', 'incident_revoke', new Date(t0.getTime() + 1000));
  assert.equal(session.revoked, true);
  assert.equal(session.audit.some((a) => a.reason === 'old'), false);

  const enqueueAfterRevoke = enqueueRelayCommand({
    session,
    commandType: 'realm.list',
    idempotencyKey: 'idem-after-revoke',
    now: new Date(t0.getTime() + 2000),
  });
  assert.equal(enqueueAfterRevoke.ok, false);
  if (!enqueueAfterRevoke.ok) assert.equal(enqueueAfterRevoke.error, 'session_revoked');

  const pollAfterRevoke = pollOutboundRelayCommands({
    session,
    hostId: HOST_ID,
    now: new Date(t0.getTime() + 2000),
  });
  assert.equal(pollAfterRevoke.ok, false);
  if (!pollAfterRevoke.ok) assert.equal(pollAfterRevoke.error, 'session_revoked');
  assert.ok(DEFAULT_RELAY_COMMAND_TTL_MS > 0);
});
