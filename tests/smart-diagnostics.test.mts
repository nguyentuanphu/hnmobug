import test from 'node:test';
import assert from 'node:assert/strict';

import smartDiagnosticsFn, {
  SMART_DIAGNOSTICS_REGISTRY_KEY,
} from '../netlify/functions/smart-diagnostics.mts';
import { DEFAULT_GUIDES_MANIFEST } from '../netlify/lib/guides-manifest.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import {
  defaultOwnerSwitchRegistryState,
  updateOwnerSwitchRegistryCas,
} from '../netlify/lib/owner-switch-registry.mts';
import {
  evaluateSmartDiagnostics,
  MAX_DIAGNOSTIC_PAYLOAD_BYTES,
} from '../netlify/lib/smart-diagnostics.mts';
import { memoryStore } from './memory-store.mts';

test('HBX-AF-03: POST /api/smart-diagnostics defaults OFF (403), rejects >10KB & unredacted PII (422), and scores g01..g30 findings', async () => {
  const store = memoryStore();
  useStoreForTests(store);

  const goodBody = JSON.stringify({
    schemaVersion: 1,
    seasonCode: 's6.3',
    flags: {
      uncOrClientFolderCollision: true,
      fat32OrReadOnlySave: false,
      blockedCookies: true,
    },
  });

  // Default OFF -> 403
  const disabledRes = await smartDiagnosticsFn(
    new Request('https://hnmo.au/api/smart-diagnostics', {
      method: 'POST',
      body: goodBody,
    }),
  );
  assert.equal(disabledRes.status, 403);

  // Enable hub-brain:smart-diagnostics in registry
  const enabled = updateOwnerSwitchRegistryCas({
    current: defaultOwnerSwitchRegistryState(),
    expectedRevision: 0,
    updates: { 'hub-brain:smart-diagnostics': true },
  });
  assert.equal(enabled.ok, true);
  if (enabled.ok) {
    await store.setJSON(SMART_DIAGNOSTICS_REGISTRY_KEY, enabled.state as never);
  }

  // > 10 KB rejected (413)
  const oversized = JSON.stringify({
    schemaVersion: 1,
    seasonCode: 's6.3',
    flags: {},
    notes: 'x'.repeat(MAX_DIAGNOSTIC_PAYLOAD_BYTES + 100),
  });
  const bigRes = await smartDiagnosticsFn(
    new Request('https://hnmo.au/api/smart-diagnostics', {
      method: 'POST',
      body: oversized,
    }),
  );
  assert.equal(bigRes.status, 413);

  // Unredacted IPv4 / email / Windows path rejected (422)
  for (const leaky of [
    JSON.stringify({ schemaVersion: 1, seasonCode: 's6', flags: {}, notes: 'host 192.168.1.50 failed' }),
    JSON.stringify({ schemaVersion: 1, seasonCode: 's6', flags: {}, notes: 'user@example.com' }),
    JSON.stringify({ schemaVersion: 1, seasonCode: 's6', flags: {}, notes: 'E:\\HNMO\\save failed' }),
  ]) {
    const leakRes = await smartDiagnosticsFn(
      new Request('https://hnmo.au/api/smart-diagnostics', {
        method: 'POST',
        body: leaky,
      }),
    );
    assert.equal(leakRes.status, 422);
  }

  // Valid redacted diagnostic returns 0..100 healthScore and valid g01..g30 videoGuideId
  const okRes = await smartDiagnosticsFn(
    new Request('https://hnmo.au/api/smart-diagnostics', {
      method: 'POST',
      body: goodBody,
    }),
  );
  assert.equal(okRes.status, 200);
  const okBody = (await okRes.json()) as {
    healthScore: number;
    findings: Array<{ findingCode: string; videoGuideId: string }>;
  };
  assert.equal(okBody.healthScore, 62);
  assert.equal(okBody.findings.length, 2);

  const validGuideIds = new Set(DEFAULT_GUIDES_MANIFEST.guides.map((g) => g.guideId));
  for (const f of okBody.findings) {
    assert.ok(validGuideIds.has(f.videoGuideId));
  }

  // Direct pure call sanity check
  const direct = evaluateSmartDiagnostics(goodBody);
  assert.equal(direct.ok, true);

  useStoreForTests(null);
});
