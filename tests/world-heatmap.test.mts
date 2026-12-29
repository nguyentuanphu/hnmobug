import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateWorldHeatmap,
  readOwnerWorldHeatmap,
  type HostTelemetrySample,
} from '../netlify/lib/world-heatmap.mts';

test('aggregateWorldHeatmap enforces k-anonymity bucketing, time windows, intensity 0..1, and zero raw IPs/coords', () => {
  const nowMs = Date.parse('2026-12-29T12:00:00Z');
  const recentIso = '2026-12-29T10:00:00Z';
  const staleIso = '2026-12-25T10:00:00Z';

  const samples: HostTelemetrySample[] = [
    // 3 hosts in Sydney, AU (>= k=3 -> kept at town level)
    { countryCode: 'AU', nearestTown: 'Sydney', activePlayers: 50, lastSeenIso: recentIso },
    { countryCode: 'AU', nearestTown: 'Sydney', activePlayers: 30, lastSeenIso: recentIso },
    { countryCode: 'AU', nearestTown: 'Sydney', activePlayers: 20, lastSeenIso: recentIso },
    // 1 host in Hobart, AU + 2 in Melbourne, AU (< k=3 each -> fold into AU country bucket of 3)
    { countryCode: 'AU', nearestTown: 'Hobart', activePlayers: 5, lastSeenIso: recentIso },
    { countryCode: 'AU', nearestTown: 'Melbourne', activePlayers: 10, lastSeenIso: recentIso },
    { countryCode: 'AU', nearestTown: 'Melbourne', activePlayers: 15, lastSeenIso: recentIso },
    // 1 host in SG (< k=3 -> folds into GLOBAL:OTHER)
    { countryCode: 'SG', nearestTown: 'Singapore', activePlayers: 12, lastSeenIso: recentIso },
    // Stale > 48h -> excluded from 48h window
    { countryCode: 'VN', nearestTown: 'Hanoi', activePlayers: 99, lastSeenIso: staleIso },
  ];

  const report = aggregateWorldHeatmap(samples, { window: '48h', kThreshold: 3, nowMs });
  assert.equal(report.totalHosts, 7);
  assert.equal(report.totalPlayers, 142);

  const sydney = report.buckets.find((b) => b.bucketKey === 'AU:sydney');
  assert.ok(sydney);
  assert.equal(sydney.hostCount, 3);
  assert.equal(sydney.anonymized, false);
  assert.equal(sydney.intensity, 1);

  const auFallback = report.buckets.find((b) => b.bucketKey === 'AU:*');
  assert.ok(auFallback);
  assert.equal(auFallback.hostCount, 3);
  assert.equal(auFallback.anonymized, true);

  const globalOther = report.buckets.find((b) => b.bucketKey === 'GLOBAL:OTHER');
  assert.ok(globalOther);
  assert.equal(globalOther.hostCount, 1);
  assert.equal(globalOther.labelEn, 'Other regions');
  assert.equal(globalOther.labelVi, 'Khu vực khác');

  for (const b of report.buckets) {
    assert.ok(b.intensity >= 0 && b.intensity <= 1);
    assert.equal('ip' in b, false);
    assert.equal('lat' in b, false);
    assert.equal('lon' in b, false);
  }
});

test('aggregateWorldHeatmap handles empty/single-host edge cases and readOwnerWorldHeatmap enforces owner-only RBAC', () => {
  const nowMs = Date.parse('2026-12-29T12:00:00Z');
  const empty = aggregateWorldHeatmap([], { window: '7d', nowMs });
  assert.equal(empty.totalHosts, 0);
  assert.deepEqual(empty.buckets, []);

  const single = aggregateWorldHeatmap(
    [{ countryCode: 'VN', nearestTown: 'Ho Chi Minh', activePlayers: 8, lastSeenIso: '2026-12-29T11:00:00Z' }],
    { window: '48h', kThreshold: 3, nowMs },
  );
  assert.equal(single.totalHosts, 1);
  assert.equal(single.buckets[0]?.bucketKey, 'GLOBAL:OTHER');
  assert.equal(single.buckets[0]?.intensity, 1);

  // Host session rejected by owner-only guard
  const denied = readOwnerWorldHeatmap(
    { role: 'host', accountId: 'acc_1', canonicalEmail: 'owner@gmail.com', exp: nowMs + 60_000 },
    [],
    { nowMs },
  );
  assert.equal(denied.ok, false);

  const allowed = readOwnerWorldHeatmap(
    { role: 'owner', deviceId: 'dev_1', trusted: true, exp: nowMs + 60_000 },
    [],
    { nowMs },
  );
  assert.equal(allowed.ok, true);
});
