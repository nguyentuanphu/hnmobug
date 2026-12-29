import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ACTIVE_SESSIONS,
  createEmptySessionRegistry,
  isSessionActive,
  registerActiveSession,
  revokeAllOtherSessions,
  revokeSingleSession,
  rotateCredentialEpoch,
} from '../netlify/lib/session-device-audit.mts';

test('revokeAllOtherSessions preserves current session and isolates owner vs host scopes', () => {
  let state = createEmptySessionRegistry(1);
  const t0 = new Date('2026-12-29T10:00:00Z');
  state = registerActiveSession(state, { rawSessionId: 'host-s1', scope: 'host', principalId: 'acc_1', userAgent: 'Chrome/130', now: t0 });
  state = registerActiveSession(state, { rawSessionId: 'host-s2', scope: 'host', principalId: 'acc_1', userAgent: 'Firefox/131', now: t0 });
  state = registerActiveSession(state, { rawSessionId: 'owner-s1', scope: 'owner', principalId: 'dev_1', userAgent: 'Edge/130', now: t0 });

  assert.equal(JSON.stringify(state).includes('host-s1'), false);
  assert.equal(isSessionActive(state, 'host-s1', 'host'), true);
  assert.equal(isSessionActive(state, 'host-s2', 'host'), true);
  assert.equal(isSessionActive(state, 'owner-s1', 'owner'), true);

  state = revokeAllOtherSessions(state, 'host-s1', 'host');
  assert.equal(isSessionActive(state, 'host-s1', 'host'), true);
  assert.equal(isSessionActive(state, 'host-s2', 'host'), false);
  assert.equal(isSessionActive(state, 'owner-s1', 'owner'), true);

  state = revokeSingleSession(state, 'host-s1', 'host');
  assert.equal(isSessionActive(state, 'host-s1', 'host'), false);
  assert.equal(isSessionActive(state, 'owner-s1', 'owner'), true);
});

test('rotateCredentialEpoch invalidates all sessions and registerActiveSession enforces MAX_ACTIVE_SESSIONS cap', () => {
  let state = createEmptySessionRegistry(1);
  for (let i = 0; i < MAX_ACTIVE_SESSIONS + 3; i += 1) {
    state = registerActiveSession(state, {
      rawSessionId: `sess-${i}`,
      scope: 'host',
      principalId: 'acc_1',
      now: new Date(1_800_000_000_000 + i * 1000),
    });
  }
  assert.equal(state.sessions.length, MAX_ACTIVE_SESSIONS);
  assert.equal(isSessionActive(state, 'sess-0', 'host'), false);
  assert.equal(isSessionActive(state, `sess-${MAX_ACTIVE_SESSIONS + 2}`, 'host'), true);

  state = rotateCredentialEpoch(state);
  assert.equal(state.credentialEpoch, 2);
  assert.equal(state.sessions.length, 0);
  assert.equal(isSessionActive(state, `sess-${MAX_ACTIVE_SESSIONS + 2}`, 'host'), false);
});
