import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createHeartbeatLedgerEntry,
  evaluateOfflineGrace,
  recordHeartbeatRefresh,
} from '../netlify/lib/offline-grace-ledger.mts';

const HOUR_MS = 60 * 60 * 1000;

test('HUB-110-OFFLINE-GRACE-LEDGER: Online -> 48h GraceWarning -> 73h GraceExpired Free-tier fallback -> rapid reconnect recovery', () => {
  const t0 = new Date('2026-12-29T00:00:00.000Z');
  let entry = createHeartbeatLedgerEntry('0123456789abcdef', 'paid', t0);

  // Normal heartbeat refresh at +6h
  const refresh = recordHeartbeatRefresh(entry, new Date(t0.getTime() + 6 * HOUR_MS));
  assert.equal(refresh.ok, true);
  if (!refresh.ok) return;
  entry = refresh.entry;
  assert.equal(refresh.evaluation.state, 'Online');
  assert.equal(refresh.evaluation.effectiveTier, 'paid');

  // 48h offline -> GraceWarning
  const warnEval = evaluateOfflineGrace(entry, new Date(entry.lastHeartbeatMs + 48 * HOUR_MS));
  assert.equal(warnEval.state, 'GraceWarning');
  assert.equal(warnEval.effectiveTier, 'paid');
  assert.equal(warnEval.preserveHostData, true);
  assert.ok(warnEval.bannerEn.includes('24h'));
  assert.ok(warnEval.bannerVi.includes('24 giờ'));

  // 73h offline -> GraceExpired graceful Free-tier fallback without deleting host data
  const expiredEval = evaluateOfflineGrace(entry, new Date(entry.lastHeartbeatMs + 73 * HOUR_MS));
  assert.equal(expiredEval.state, 'GraceExpired');
  assert.equal(expiredEval.effectiveTier, 'free');
  assert.equal(expiredEval.preserveHostData, true);
  assert.ok(expiredEval.bannerEn.includes('Free-tier'));
  assert.ok(expiredEval.bannerVi.includes('miễn phí'));

  // Rapid reconnect recovery at +74h restores paid tier immediately
  const recovered = recordHeartbeatRefresh(entry, new Date(entry.lastHeartbeatMs + 74 * HOUR_MS));
  assert.equal(recovered.ok, true);
  if (!recovered.ok) return;
  assert.equal(recovered.evaluation.state, 'Online');
  assert.equal(recovered.evaluation.effectiveTier, 'paid');
});

test('HUB-110-OFFLINE-GRACE-LEDGER: rejects backward system-clock rollback tampering', () => {
  const t0 = new Date('2026-12-29T12:00:00.000Z');
  const entry = createHeartbeatLedgerEntry('0123456789abcdef', 'paid', t0);

  // Roll clock back 2 hours beyond skew tolerance
  const tamperedTime = new Date(t0.getTime() - 2 * HOUR_MS);
  const evalTamper = evaluateOfflineGrace(entry, tamperedTime);
  assert.equal(evalTamper.state, 'ClockTampered');
  assert.equal(evalTamper.effectiveTier, 'free');
  assert.equal(evalTamper.preserveHostData, true);
  assert.ok(evalTamper.bannerEn.includes('rollback'));
  assert.ok(evalTamper.bannerVi.includes('tua ngược'));

  const refreshTamper = recordHeartbeatRefresh(entry, tamperedTime);
  assert.equal(refreshTamper.ok, false);
  if (!refreshTamper.ok) {
    assert.equal(refreshTamper.error, 'clock_rollback_tamper');
    assert.equal(refreshTamper.evaluation.effectiveTier, 'free');
  }
});
