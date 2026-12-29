import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyBillingEvent,
  createHostBillingState,
} from '../netlify/lib/billing-invoice-guard.mts';
import {
  createCanaryRolloutGuardState,
  promoteCanaryToStable,
  resolveChannelManifestForHost,
  stageOrPatchCanary,
  verifyCanaryGuardAuditChain,
} from '../netlify/lib/canary-rollout-guard.mts';
import {
  createHeartbeatLedgerEntry,
  evaluateOfflineGrace,
  recordHeartbeatRefresh,
} from '../netlify/lib/offline-grace-ledger.mts';
import {
  DEFAULT_REMOTE_ADMIN_TTL_MS,
  evaluateRemoteAdminProxyRequest,
  issueRemoteAdminConsentToken,
  revokeHostRemoteAdminConsent,
  type RemoteAdminHostState,
  type RemoteAdminProxyAuditEntry,
} from '../netlify/lib/remote-admin-proxy-guard.mts';
import { evaluateSeasonEntitlement } from '../netlify/lib/season-entitlement-matrix.mts';

const HOST_ID = 'abcdef0123456789';
const OTHER_HOST_ID = '9876543210fedcba';
const KEY_ID = '0123456789abcdef';
const SHA_108 = 'a'.repeat(64);
const SHA_110_RC1 = 'b'.repeat(64);
const HOUR_MS = 60 * 60 * 1000;

test('HUB-110-LAUNCH-READINESS-SMOKE-CHECK: end-to-end host lifecycle across billing, season matrix, canary, remote-admin, and offline grace', () => {
  const t0 = new Date('2026-12-29T19:00:00.000Z');

  // 1. New host onboarding on Free tier -> upgrade to Pro (5 realms + PG16 pool advisory)
  let billing = createHostBillingState(HOST_ID, 'Free');
  const freeCheck = evaluateSeasonEntitlement(billing.effectiveTier, [{ id: 's6', season: 'S6.3' }]);
  assert.equal(freeCheck.ok, true);
  if (freeCheck.ok) {
    assert.equal(freeCheck.features.canaryChannel, false);
    assert.equal(freeCheck.features.remoteAdminProxy, false);
  }

  const upgraded = applyBillingEvent(
    billing,
    { type: 'invoice_paid', invoiceId: 'in_pro_upgrade', amountCents: 4900, tier: 'Pro' },
    t0,
  );
  assert.equal(upgraded.ok, true);
  if (!upgraded.ok) return;
  billing = upgraded.state;

  const proCheck = evaluateSeasonEntitlement(billing.effectiveTier, [
    { id: 'r1', season: 'Classic' },
    { id: 'r2', season: 'S2' },
    { id: 'r3', season: 'S6.3' },
    { id: 'r4', season: 'S9' },
    { id: 'r5', season: 'Arena' },
  ]);
  assert.equal(proCheck.ok, true);
  if (!proCheck.ok) return;
  assert.equal(proCheck.features.canaryChannel, true);
  assert.equal(proCheck.features.remoteAdminProxy, true);
  assert.equal(proCheck.pg16PoolAdvisory.highRealmCountWarning, true);
  assert.equal(proCheck.pg16PoolAdvisory.recommendedMaxPoolSizePerRealm, 16);

  // 2. Canary opt-in + signed promotion
  let canaryState = createCanaryRolloutGuardState({
    initialStable: {
      version: '1.0.8',
      manifestSha256: SHA_108,
      signatureVerified: true,
      signatureKeyId: KEY_ID,
      releasedAt: '2026-12-20T00:00:00.000Z',
    },
    allowlistedHostIds: [HOST_ID],
  });
  const staged = stageOrPatchCanary(
    canaryState,
    {
      version: '1.1.0-rc.1',
      manifestSha256: SHA_110_RC1,
      signatureVerified: true,
      signatureKeyId: KEY_ID,
      releasedAt: t0.toISOString(),
    },
    'owner@hnmo.au',
    'smoke canary',
    t0,
  );
  assert.equal(staged.ok, true);
  if (!staged.ok) return;
  canaryState = staged.state;
  assert.equal(resolveChannelManifestForHost(canaryState, HOST_ID).channel, 'canary');
  assert.equal(resolveChannelManifestForHost(canaryState, OTHER_HOST_ID).channel, 'stable');

  const promoted = promoteCanaryToStable(canaryState, SHA_110_RC1, 'owner@hnmo.au', t0);
  assert.equal(promoted.ok, true);
  if (!promoted.ok) return;
  assert.equal(verifyCanaryGuardAuditChain(promoted.state.auditTrail), true);

  // 3. Failed renewal -> 7d PastDueGrace (tier preserved) -> recovery on retry payment
  const failedRenewal = applyBillingEvent(
    billing,
    { type: 'invoice_payment_failed', invoiceId: 'in_fail_1', amountCents: 4900 },
    new Date(t0.getTime() + 24 * HOUR_MS),
  );
  assert.equal(failedRenewal.ok, true);
  if (!failedRenewal.ok) return;
  assert.equal(failedRenewal.lifecycleStatus, 'PastDueGrace');
  assert.equal(failedRenewal.state.effectiveTier, 'Pro');
  assert.equal(failedRenewal.state.preserveHostData, true);

  const recoveredBilling = applyBillingEvent(
    failedRenewal.state,
    { type: 'invoice_paid', invoiceId: 'in_retry_ok', amountCents: 4900, tier: 'Pro' },
    new Date(t0.getTime() + 48 * HOUR_MS),
  );
  assert.equal(recoveredBilling.ok, true);
  if (!recoveredBilling.ok) return;
  assert.equal(recoveredBilling.lifecycleStatus, 'Active');

  // 4. Remote support opt-in -> allowed action -> instant host revoke
  const remoteHost: RemoteAdminHostState = {
    hostId: HOST_ID,
    remoteAdminEnabled: true,
    tunnelOnline: true,
    revokedEpoch: 1,
  };
  const consent = issueRemoteAdminConsentToken(remoteHost, 'support@hnmo.au', DEFAULT_REMOTE_ADMIN_TTL_MS, t0);
  assert.ok(consent);
  const auditLog: RemoteAdminProxyAuditEntry[] = [];

  const proxyAllowed = evaluateRemoteAdminProxyRequest({
    host: remoteHost,
    token: consent,
    route: '/api/admin/status',
    auditLog,
    now: new Date(t0.getTime() + 60_000),
  });
  assert.equal(proxyAllowed.ok, true);

  const revoked = revokeHostRemoteAdminConsent(remoteHost, consent);
  const proxyAfterRevoke = evaluateRemoteAdminProxyRequest({
    host: revoked.host,
    token: consent,
    route: '/api/admin/status',
    auditLog,
    now: new Date(t0.getTime() + 120_000),
  });
  assert.equal(proxyAfterRevoke.ok, false);
  if (!proxyAfterRevoke.ok) assert.equal(proxyAfterRevoke.error, 'consent_revoked');
  assert.equal(auditLog.length, 2);

  // 5. 73h offline -> graceful Free-tier fallback without deleting host data -> reconnect recovery
  const hb = createHeartbeatLedgerEntry(HOST_ID, 'paid', t0);
  const expiredGrace = evaluateOfflineGrace(hb, new Date(t0.getTime() + 73 * HOUR_MS));
  assert.equal(expiredGrace.state, 'GraceExpired');
  assert.equal(expiredGrace.effectiveTier, 'free');
  assert.equal(expiredGrace.preserveHostData, true);

  const reconnected = recordHeartbeatRefresh(hb, new Date(t0.getTime() + 74 * HOUR_MS));
  assert.equal(reconnected.ok, true);
  if (reconnected.ok) {
    assert.equal(reconnected.evaluation.state, 'Online');
    assert.equal(reconnected.evaluation.effectiveTier, 'paid');
  }
});
