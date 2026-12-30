import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateWorldHeatmap } from '../netlify/lib/world-heatmap.mts';
import {
  HEATMAP_COLOR_SCALE,
  buildWorldHeatmapViewModel,
  mapIntensityToColorLevel,
} from '../netlify/lib/worldHeatmapViewModel.mts';

test('buildWorldHeatmapViewModel projects SVG buckets, color scale 0..4, top-10 regions, and privacy footnote', () => {
  const nowMs = Date.parse('2026-12-29T12:00:00Z');
  const recent = '2026-12-29T11:00:00Z';
  const countries = ['VN', 'AU', 'US', 'DE', 'JP', 'SG', 'GB', 'FR', 'KR', 'CA', 'BR'];
  const samples = countries.flatMap((c, idx) =>
    Array.from({ length: 3 }, () => ({
      countryCode: c,
      nearestTown: `${c}-Town`,
      activePlayers: (idx + 1) * 10,
      lastSeenIso: recent,
    })),
  );

  const report = aggregateWorldHeatmap(samples, { window: '7d', kThreshold: 3, nowMs });
  const vm = buildWorldHeatmapViewModel(report);

  assert.equal(vm.window, '7d');
  assert.deepEqual(vm.availableWindows, ['48h', '7d']);
  assert.equal(vm.privacyFootnoteEn, 'No raw IPs stored');
  assert.equal(vm.privacyFootnoteVi, 'Không lưu IP thô');
  assert.equal(vm.emptyState, false);
  assert.equal(vm.colorScale.length, 5);
  assert.deepEqual(vm.colorScale.map((c) => c.level), [0, 1, 2, 3, 4]);
  assert.equal(vm.pins.length, 11);
  assert.equal(vm.topRegions.length, 10);
  assert.ok(vm.topRegions[0].playerCount >= vm.topRegions[9].playerCount);
  assert.equal(JSON.stringify(vm).includes('http://'), false);
  assert.equal(JSON.stringify(vm).includes('https://'), false);

  assert.equal(mapIntensityToColorLevel(0), 0);
  assert.equal(mapIntensityToColorLevel(0.2), 1);
  assert.equal(mapIntensityToColorLevel(0.4), 2);
  assert.equal(mapIntensityToColorLevel(0.6), 3);
  assert.equal(mapIntensityToColorLevel(1), 4);
  assert.equal(HEATMAP_COLOR_SCALE[4].hex, '#DC2626');
});

test('buildWorldHeatmapViewModel renders localized empty state when no buckets exist', () => {
  const emptyReport = aggregateWorldHeatmap([], { window: '48h' });
  const vm = buildWorldHeatmapViewModel(emptyReport);

  assert.equal(vm.emptyState, true);
  assert.equal(vm.pins.length, 0);
  assert.equal(vm.topRegions.length, 0);
  assert.ok(vm.emptyMessageEn.length > 0);
  assert.ok(vm.emptyMessageVi.length > 0);
});
