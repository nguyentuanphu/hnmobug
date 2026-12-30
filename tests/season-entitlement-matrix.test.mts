import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HUB_PLAN_ENTITLEMENT_MATRIX,
  evaluateSeasonEntitlement,
} from '../netlify/lib/season-entitlement-matrix.mts';

test('HUB-110-SEASON-ENTITLEMENT-MATRIX: enforces Free, Starter, Pro, Enterprise quotas, season gating, and feature flags', () => {
  // Free: 1 realm, Classic/S6.3 only, no remoteAdminProxy/canaryChannel
  const freeOk = evaluateSeasonEntitlement('Free', [{ id: 'r1', season: 'S6.3' }]);
  assert.equal(freeOk.ok, true);
  if (freeOk.ok) {
    assert.deepEqual(freeOk.features, { remoteAdminProxy: false, canaryChannel: false });
    assert.equal(freeOk.pg16PoolAdvisory.highRealmCountWarning, false);
  }

  const freeOverflow = evaluateSeasonEntitlement('Free', [
    { id: 'r1', season: 'Classic' },
    { id: 'r2', season: 'S6.3' },
  ]);
  assert.equal(freeOverflow.ok, false);
  if (!freeOverflow.ok) assert.equal(freeOverflow.error, 'realm_quota_exceeded');

  // Starter: 2 realms, Classic/S2/S6.3 allowed, S9/Arena gated
  const starterOk = evaluateSeasonEntitlement('Starter', [
    { id: 'r1', season: 'Classic' },
    { id: 'r2', season: 'S2' },
  ]);
  assert.equal(starterOk.ok, true);

  const starterS9 = evaluateSeasonEntitlement('Starter', [{ id: 'r1', season: 'S9' }]);
  assert.equal(starterS9.ok, false);
  if (!starterS9.ok) {
    assert.equal(starterS9.error, 'season_not_entitled');
    assert.equal(starterS9.disallowedSeason, 'S9');
  }

  // Pro: up to 5 realms, all 5 seasons + remoteAdminProxy + canaryChannel
  assert.equal(HUB_PLAN_ENTITLEMENT_MATRIX.Pro.maxConcurrentRealms, 5);
  const proFive = evaluateSeasonEntitlement('Pro', [
    { id: 'r1', season: 'Classic' },
    { id: 'r2', season: 'S2' },
    { id: 'r3', season: 'S6.3' },
    { id: 'r4', season: 'S9' },
    { id: 'r5', season: 'Arena' },
  ]);
  assert.equal(proFive.ok, true);
  if (proFive.ok) {
    assert.deepEqual(proFive.features, { remoteAdminProxy: true, canaryChannel: true });
    assert.equal(proFive.pg16PoolAdvisory.highRealmCountWarning, true);
    assert.equal(proFive.pg16PoolAdvisory.recommendedMaxPoolSizePerRealm, 16);
    assert.ok(proFive.pg16PoolAdvisory.advisoryEn?.includes('PostgreSQL 16'));
    assert.ok(proFive.pg16PoolAdvisory.advisoryVi?.includes('PostgreSQL 16'));
  }

  // Enterprise: >5 realms triggers tighter PG16 pool advisory
  const entEight = evaluateSeasonEntitlement('Enterprise', [
    { id: 'r1', season: 'Classic' },
    { id: 'r2', season: 'S2' },
    { id: 'r3', season: 'S6.3' },
    { id: 'r4', season: 'S9' },
    { id: 'r5', season: 'Arena' },
    { id: 'r6', season: 'S6.3' },
    { id: 'r7', season: 'S9' },
    { id: 'r8', season: 'Arena' },
  ]);
  assert.equal(entEight.ok, true);
  if (entEight.ok) {
    assert.equal(entEight.pg16PoolAdvisory.highRealmCountWarning, true);
    assert.equal(entEight.pg16PoolAdvisory.recommendedMaxPoolSizePerRealm, 10);
    assert.equal(entEight.pg16PoolAdvisory.totalEstimatedConnections, 80);
  }
});
