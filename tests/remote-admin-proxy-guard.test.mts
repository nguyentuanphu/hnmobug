import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_REMOTE_ADMIN_TTL_MS,
  evaluateRemoteAdminProxyRequest,
  issueRemoteAdminConsentToken,
  revokeHostRemoteAdminConsent,
  type RemoteAdminHostState,
  type RemoteAdminProxyAuditEntry,
} from '../netlify/lib/remote-admin-proxy-guard.mts';

const HOST_ID = '0123456789abcdef';

test('HUB-110-REMOTE-ADMIN-PROXY-GUARD: allows valid opt-in session, blocks disallowed routes, and emits audit entries', () => {
  const host: RemoteAdminHostState = {
    hostId: HOST_ID,
    remoteAdminEnabled: true,
    tunnelOnline: true,
    revokedEpoch: 1,
  };
  const t0 = new Date('2026-12-29T19:10:00.000Z');
  const token = issueRemoteAdminConsentToken(host, 'owner@hnmo.au', DEFAULT_REMOTE_ADMIN_TTL_MS, t0);
  assert.ok(token);

  const auditLog: RemoteAdminProxyAuditEntry[] = [];

  const allowed = evaluateRemoteAdminProxyRequest({
    host,
    token,
    route: '/api/admin/realms',
    auditLog,
    now: new Date(t0.getTime() + 60_000),
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.status, 200);

  for (const badRoute of [
    '/api/admin/fs/read',
    '/api/admin/secret-export',
    '/api/admin/../secrets',
    '/api/admin/unknown',
  ]) {
    const blocked = evaluateRemoteAdminProxyRequest({
      host,
      token,
      route: badRoute,
      auditLog,
      now: new Date(t0.getTime() + 60_000),
    });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.status, 403);
      assert.equal(blocked.error, 'route_blocked');
    }
  }

  assert.equal(auditLog.length, 5);
  assert.equal(auditLog[0].status, 'allowed');
  assert.equal(auditLog[0].hostId, HOST_ID);
  assert.equal(auditLog[1].status, 'denied');
  assert.equal(auditLog[1].reason, 'route_blocked');
});

test('HUB-110-REMOTE-ADMIN-PROXY-GUARD: enforces opt-out, offline tunnel, expiry, and instant host revocation', () => {
  const baseHost: RemoteAdminHostState = {
    hostId: HOST_ID,
    remoteAdminEnabled: true,
    tunnelOnline: true,
    revokedEpoch: 1,
  };
  const t0 = new Date('2026-12-29T19:10:00.000Z');
  const token = issueRemoteAdminConsentToken(baseHost, 'support@hnmo.au', DEFAULT_REMOTE_ADMIN_TTL_MS, t0);
  assert.ok(token);

  // Opt-out refusal
  const optOut = evaluateRemoteAdminProxyRequest({
    host: { ...baseHost, remoteAdminEnabled: false },
    token,
    route: '/api/admin/status',
    now: t0,
  });
  assert.equal(optOut.ok, false);
  if (!optOut.ok) assert.equal(optOut.error, 'remote_admin_opt_out');

  // Offline tunnel fail-closed
  const offline = evaluateRemoteAdminProxyRequest({
    host: { ...baseHost, tunnelOnline: false },
    token,
    route: '/api/admin/status',
    now: t0,
  });
  assert.equal(offline.ok, false);
  if (!offline.ok) {
    assert.equal(offline.status, 503);
    assert.equal(offline.error, 'tunnel_offline');
  }

  // Expired token refusal
  const expired = evaluateRemoteAdminProxyRequest({
    host: baseHost,
    token,
    route: '/api/admin/status',
    now: new Date(t0.getTime() + DEFAULT_REMOTE_ADMIN_TTL_MS + 1),
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) {
    assert.equal(expired.status, 401);
    assert.equal(expired.error, 'consent_expired');
  }

  // Instant host revoke
  const revoked = revokeHostRemoteAdminConsent(baseHost, token);
  const afterRevoke = evaluateRemoteAdminProxyRequest({
    host: revoked.host,
    token, // even if caller still presents old unmutated token object, revokedEpoch mismatch rejects it
    route: '/api/admin/status',
    now: new Date(t0.getTime() + 1000),
  });
  assert.equal(afterRevoke.ok, false);
  if (!afterRevoke.ok) {
    assert.equal(afterRevoke.status, 401);
    assert.equal(afterRevoke.error, 'consent_revoked');
  }
});
