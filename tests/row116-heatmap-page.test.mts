import assert from 'node:assert/strict';
import test from 'node:test';
import { handleWorldHeatmapPageRequest } from '../netlify/lib/world-heatmap-page.mts';

test('Row 116: heatmap page fails closed (403) without owner verification', async () => {
  const res = await handleWorldHeatmapPageRequest(new Request('https://hnmo.au/console/heatmap'));
  assert.equal(res.status, 403);
});

test('Row 116: owner receives EN/VI counts-only SVG heatmap with no raw IPs', async () => {
  const nowMs = Date.parse('2027-01-01T12:00:00Z');
  const samples = [
    { countryCode: 'VN', activePlayers: 12, lastSeenIso: '2027-01-01T10:00:00Z' },
    { countryCode: 'VN', activePlayers: 8, lastSeenIso: '2027-01-01T11:00:00Z' },
    { countryCode: 'VN', activePlayers: 5, lastSeenIso: '2027-01-01T11:30:00Z' },
  ];

  const enRes = await handleWorldHeatmapPageRequest(
    new Request('https://hnmo.au/console/heatmap?window=48h&lang=en'),
    { isOwnerVerified: async () => true, loadSamples: async () => samples, nowMs },
  );
  assert.equal(enRes.status, 200);
  const enHtml = await enRes.text();
  assert.match(enHtml, /World Heatmap \(Counts Only\)/);
  assert.match(enHtml, /id="heatmap-svg"/);
  assert.match(enHtml, /No raw IPs stored/);
  assert.match(enHtml, /25/);

  const viRes = await handleWorldHeatmapPageRequest(
    new Request('https://hnmo.au/console/heatmap?window=7d&lang=vi'),
    { isOwnerVerified: async () => true, loadSamples: async () => [], nowMs },
  );
  assert.equal(viRes.status, 200);
  const viHtml = await viRes.text();
  assert.match(viHtml, /Bản đồ nhiệt Thế giới/);
  assert.match(viHtml, /id="heatmap-empty"/);
});
