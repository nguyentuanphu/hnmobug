import test from 'node:test';
import assert from 'node:assert/strict';

import { createHostBillingState } from '../netlify/lib/billing-invoice-guard.mts';
import {
  executeHostMigration,
  type LicenceHostBindingState,
  type SignedMigrationIntent,
} from '../netlify/lib/host-migration-precheck.mts';

const PC_HOST = '1111222233334444';
const VPS_HOST = 'aaaa222233334444';
const KEY_ID = '0123456789abcdef';

function makeBinding(activeHostIds: string[] = [PC_HOST]): LicenceHostBindingState {
  return {
    licenceKeyId: 'lic_110_pro',
    activeHostIds,
    revokedHostIds: [],
    billing: createHostBillingState(PC_HOST, 'Pro'),
    realms: [
      { id: 'r1', season: 'S6.3' },
      { id: 'r2', season: 'S9' },
    ],
  };
}

function makeIntent(overrides: Partial<SignedMigrationIntent> = {}): SignedMigrationIntent {
  const t0 = new Date('2026-12-29T20:00:00.000Z').getTime();
  return {
    intentId: 'mig_1',
    licenceKeyId: 'lic_110_pro',
    fromHostId: PC_HOST,
    toHostId: VPS_HOST,
    issuedAtMs: t0,
    expiresAtMs: t0 + 15 * 60 * 1000,
    signatureVerified: true,
    signatureKeyId: KEY_ID,
    ...overrides,
  };
}

test('HUB-110-HOST-MIGRATION-PRECHECK: clean PC->VPS migration revokes old host and preserves billing & realms', () => {
  const t0 = new Date('2026-12-29T20:05:00.000Z');
  const res = executeHostMigration({
    binding: makeBinding(),
    intent: makeIntent(),
    toHostHandshakeOk: true,
    now: t0,
  });

  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.status, 'migrated');
  assert.deepEqual(res.binding.activeHostIds, [VPS_HOST]);
  assert.deepEqual(res.binding.revokedHostIds, [PC_HOST]);
  assert.equal(res.binding.billing.hostId, VPS_HOST);
  assert.equal(res.binding.billing.effectiveTier, 'Pro');
  assert.equal(res.binding.realms.length, 2);
});

test('HUB-110-HOST-MIGRATION-PRECHECK: rejects duplicate active hosts and expired/unsigned migration tokens, and rolls back on handshake failure', () => {
  const t0 = new Date('2026-12-29T20:05:00.000Z');

  // Duplicate active hosts sharing one licence key
  const dup = executeHostMigration({
    binding: makeBinding([PC_HOST, VPS_HOST]),
    intent: makeIntent(),
    toHostHandshakeOk: true,
    now: t0,
  });
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.error, 'duplicate_active_host');

  // Expired migration token
  const expired = executeHostMigration({
    binding: makeBinding(),
    intent: makeIntent({ expiresAtMs: t0.getTime() - 1000 }),
    toHostHandshakeOk: true,
    now: t0,
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.error, 'migration_token_expired');

  // Unsigned intent
  const unsigned = executeHostMigration({
    binding: makeBinding(),
    intent: makeIntent({ signatureVerified: false, signatureKeyId: null }),
    toHostHandshakeOk: true,
    now: t0,
  });
  assert.equal(unsigned.ok, false);
  if (!unsigned.ok) assert.equal(unsigned.error, 'unsigned_intent_rejected');

  // Rollback if new host fails handshake
  const rollback = executeHostMigration({
    binding: makeBinding(),
    intent: makeIntent(),
    toHostHandshakeOk: false,
    now: t0,
  });
  assert.equal(rollback.ok, true);
  if (rollback.ok) {
    assert.equal(rollback.status, 'rolled_back');
    assert.deepEqual(rollback.binding.activeHostIds, [PC_HOST]);
    assert.deepEqual(rollback.binding.revokedHostIds, []);
  }

  // Invalid window (expiresAtMs <= issuedAtMs)
  const badWindow = executeHostMigration({
    binding: makeBinding(),
    intent: makeIntent({ issuedAtMs: t0.getTime(), expiresAtMs: t0.getTime() }),
    toHostHandshakeOk: true,
    now: t0,
  });
  assert.equal(badWindow.ok, false);
  if (!badWindow.ok) assert.equal(badWindow.error, 'invalid_migration_window');

  // Far-future issuedAtMs (> nowMs + 5m skew tolerance)
  const futureIssued = executeHostMigration({
    binding: makeBinding(),
    intent: makeIntent({
      issuedAtMs: t0.getTime() + 10 * 60 * 1000,
      expiresAtMs: t0.getTime() + 25 * 60 * 1000,
    }),
    toHostHandshakeOk: true,
    now: t0,
  });
  assert.equal(futureIssued.ok, false);
  if (!futureIssued.ok) assert.equal(futureIssued.error, 'future_issued_at');
});
