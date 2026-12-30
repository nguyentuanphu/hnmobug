import test from 'node:test';
import assert from 'node:assert/strict';

import devQaReportsFn from '../netlify/functions/dev-qa-reports.mts';
import {
  DEV_QA_CONFIG_KEY,
  DEV_QA_LEASE_TTL_24H_SEC,
  DEV_QA_LEASE_TTL_7D_SEC,
  DEV_QA_REPORTS_PREFIX,
  hashDevGoogleId,
  hashTargetOrigin,
  MAX_QA_REPORT_SCREENSHOT_BYTES,
  revokeDevQaLease,
  signDevQaLease,
  verifyDevQaLease,
} from '../netlify/lib/dev-qa-lease.mts';
import { DEFAULT_OFF_FEATURE_CATALOG } from '../netlify/lib/features.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem } from '../netlify/lib/keys.mts';
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const HOST_ID = '0123456789abcdef';
const DEV_EMAIL = 'qa.tester@example.com';

test('DQB-AF-01: dev-qa:bot-studio is registered in DEFAULT_OFF_FEATURE_CATALOG with defaultOff: true', () => {
  const meta = DEFAULT_OFF_FEATURE_CATALOG.find((f) => f.id === 'dev-qa:bot-studio');
  assert.ok(meta);
  assert.equal(meta.defaultOff, true);
});

test('DQB-AF-01: signDevQaLease & verifyDevQaLease enforce TTL, bot caps, binding, clock high-water, nonce, and revoke', async () => {
  const key = makeLicenceKey();
  const now = new Date('2026-12-30T10:00:00Z');

  // Rejects invalid TTL, visible/swarm caps
  const badTtl = signDevQaLease({
    input: {
      devGoogleIdentity: DEV_EMAIL,
      targetHostId: HOST_ID,
      ttlSeconds: 3600,
      revision: 1,
      maxVisibleBots: 3,
      maxSwarmBots: 20,
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    now,
  });
  assert.equal(badTtl.ok, false);

  const badVisible = signDevQaLease({
    input: {
      devGoogleIdentity: DEV_EMAIL,
      targetHostId: HOST_ID,
      ttlSeconds: DEV_QA_LEASE_TTL_24H_SEC,
      revision: 1,
      maxVisibleBots: 6,
      maxSwarmBots: 20,
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    now,
  });
  assert.equal(badVisible.ok, false);

  const badSwarm = signDevQaLease({
    input: {
      devGoogleIdentity: DEV_EMAIL,
      targetHostId: HOST_ID,
      ttlSeconds: DEV_QA_LEASE_TTL_7D_SEC,
      revision: 1,
      maxVisibleBots: 2,
      maxSwarmBots: 51,
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    now,
  });
  assert.equal(badSwarm.ok, false);

  // Valid 24h lease
  const signed = signDevQaLease({
    input: {
      devGoogleIdentity: DEV_EMAIL,
      targetHostId: HOST_ID,
      targetOrigin: 'https://qa.hnmo.example/',
      ttlSeconds: DEV_QA_LEASE_TTL_24H_SEC,
      revision: 4,
      maxVisibleBots: 5,
      maxSwarmBots: 50,
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    now,
  });
  assert.equal(signed.ok, true);
  if (!signed.ok) return;

  assert.equal(signed.envelope.payload.allowIsolatedTestSpeedMultiplier, false);
  assert.equal(signed.envelope.payload.revoked, false);

  const okRes = verifyDevQaLease({
    envelope: signed.envelope,
    publicKeyPem: key.publicPem,
    now: new Date('2026-12-30T12:00:00Z'),
    expectedDevGoogleIdHash: hashDevGoogleId(DEV_EMAIL),
    expectedTargetHostId: HOST_ID,
    expectedTargetOriginHash: hashTargetOrigin('https://qa.hnmo.example'),
    persistedClockHighWaterUtc: '2026-12-30T11:58:00Z',
    lastAcceptedRevision: 4,
  });
  assert.equal(okRes.ok, true);

  // Clock rollback rejected
  const rollbackRes = verifyDevQaLease({
    envelope: signed.envelope,
    publicKeyPem: key.publicPem,
    now: new Date('2026-12-30T11:00:00Z'),
    persistedClockHighWaterUtc: '2026-12-30T12:00:00Z',
  });
  assert.equal(rollbackRes.ok, false);
  if (!rollbackRes.ok) assert.equal(rollbackRes.reason, 'clock_rollback_detected');

  // Replayed nonce rejected
  const replayRes = verifyDevQaLease({
    envelope: signed.envelope,
    publicKeyPem: key.publicPem,
    now: new Date('2026-12-30T12:00:00Z'),
    usedNonces: new Set([signed.envelope.payload.nonce]),
  });
  assert.equal(replayRes.ok, false);
  if (!replayRes.ok) assert.equal(replayRes.reason, 'replayed_nonce');

  // Instant revoke bumps revision and blocks lease
  const store = memoryStore();
  const cfg = await revokeDevQaLease(store, signed.envelope.payload.leaseId, now);
  assert.equal(cfg.revision, 1);
  assert.ok(cfg.revokedLeaseIds.includes(signed.envelope.payload.leaseId));

  const revokedRes = verifyDevQaLease({
    envelope: signed.envelope,
    publicKeyPem: key.publicPem,
    now: new Date('2026-12-30T12:00:00Z'),
    revokedLeaseIds: cfg.revokedLeaseIds,
  });
  assert.equal(revokedRes.ok, false);
  if (!revokedRes.ok) assert.equal(revokedRes.reason, 'lease_revoked');
});

test('DQB-AF-01: POST /api/dev-qa/reports fails closed when disabled, enforces caps/redaction, and stores private report', async () => {
  const store = memoryStore();
  useStoreForTests(store);

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);

  const signed = signDevQaLease({
    input: {
      devGoogleIdentity: DEV_EMAIL,
      targetHostId: HOST_ID,
      ttlSeconds: DEV_QA_LEASE_TTL_24H_SEC,
      revision: 1,
      maxVisibleBots: 3,
      maxSwarmBots: 15,
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
  });
  assert.equal(signed.ok, true);
  if (!signed.ok) return;

  const leaseHeader = Buffer.from(JSON.stringify(signed.envelope), 'utf8').toString('base64url');

  // Default OFF -> 403
  const disabledRes = await devQaReportsFn(
    new Request('https://hub.example/api/dev-qa/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leaseHeader}` },
      body: JSON.stringify({ reportId: 'rep_001', scenarioId: 'new-player-full-flow', clientKind: 'web', status: 'PASS' }),
    }),
  );
  assert.equal(disabledRes.status, 403);

  // Enable dev-qa:bot-studio in store
  await store.setJSON(DEV_QA_CONFIG_KEY, {
    enabled: true,
    revision: 1,
    revokedLeaseIds: [],
    alertOnP0P1: false,
    alertWebhookUrl: '',
    updatedAt: new Date().toISOString(),
  });

  // Oversized screenshot (> 2 MB) -> 400
  const bigPng = Buffer.alloc(MAX_QA_REPORT_SCREENSHOT_BYTES + 1, 1).toString('base64');
  const bigShotRes = await devQaReportsFn(
    new Request('https://hub.example/api/dev-qa/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dev-Qa-Lease': leaseHeader },
      body: JSON.stringify({
        reportId: 'rep_002',
        scenarioId: 'combat-immortal-hp0-detector',
        clientKind: 'desktop',
        status: 'FAIL',
        screenshotMime: 'image/png',
        screenshotBase64: bigPng,
      }),
    }),
  );
  assert.equal(bigShotRes.status, 400);

  // > 10 packets -> 400
  const tooManyPackets = Array.from({ length: 11 }, (_, i) => ({
    opcode: `0x${i.toString(16)}`,
    direction: 'C2S',
    byteLength: 12,
    offsetMs: i * 10,
    redactedHexPreview: 'aa bb',
  }));
  const tooManyRes = await devQaReportsFn(
    new Request('https://hub.example/api/dev-qa/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dev-Qa-Lease': leaseHeader },
      body: JSON.stringify({
        reportId: 'rep_003',
        scenarioId: 'combat-immortal-hp0-detector',
        clientKind: 'web',
        status: 'FAIL',
        findings: [{ severity: 'P0', code: 'LEASH_HEAL', messageEn: 'bad', messageVi: 'loi', mapId: 0, coords: { x: 10, y: 20 }, lastPacketsRedacted: tooManyPackets }],
      }),
    }),
  );
  assert.equal(tooManyRes.status, 400);

  // Valid report with PII/GitHub scrubbing + <= 2 MB PNG
  const validPng = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const okRes = await devQaReportsFn(
    new Request('https://hub.example/api/dev-qa/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leaseHeader}` },
      body: JSON.stringify({
        reportId: 'rep_004',
        scenarioId: 'all-maps-npc-merchant-sweep',
        clientKind: 'web',
        status: 'FAIL',
        counts: { total: 5, passed: 4, failed: 1, p0: 1, p1: 0, p2: 0 },
        screenshotMime: 'image/png',
        screenshotBase64: validPng,
        findings: [
          {
            severity: 'P0',
            code: 'NPC_UNREACHABLE',
            messageEn: 'Failed for user@example.com from 203.0.113.5 see https://github.com/org/repo',
            messageVi: 'Loi token=secret123',
            mapId: 2,
            coords: { x: 225, y: 40 },
            lastPacketsRedacted: [
              { opcode: '0x30', direction: 'C2S', byteLength: 8, offsetMs: 120, redactedHexPreview: '30 00 password=abc' },
            ],
          },
        ],
      }),
    }),
  );
  assert.equal(okRes.status, 201);
  const okJson = (await okRes.json()) as { ok: boolean; reportId: string; screenshotStored: boolean };
  assert.equal(okJson.ok, true);
  assert.equal(okJson.reportId, 'rep_004');
  assert.equal(okJson.screenshotStored, true);

  const saved = (await store.get(`${DEV_QA_REPORTS_PREFIX}${signed.envelope.payload.leaseId}/rep_004/report`, { type: 'json' })) as {
    findings: Array<{ messageEn: string; messageVi: string; lastPacketsRedacted: Array<{ redactedHexPreview: string }> }>;
  };
  assert.ok(saved);
  assert.equal(saved.findings[0].messageEn.includes('user@example.com'), false);
  assert.equal(saved.findings[0].messageEn.includes('203.0.113.5'), false);
  assert.equal(saved.findings[0].messageEn.includes('github.com'), false);
  assert.equal(saved.findings[0].messageVi.includes('secret123'), false);
  assert.equal(saved.findings[0].lastPacketsRedacted[0].redactedHexPreview.includes('abc'), false);
});

test('DQB-AF-01: console.mts uses shared doc-* documents signing key (no hub-ed25519-2026-q4)', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { keyIdOf } = await import('../netlify/lib/keys.mts');
  const consoleSrc = readFileSync(join(process.cwd(), 'netlify', 'functions', 'console.mts'), 'utf8');
  assert.equal(consoleSrc.includes('hub-ed25519-2026-q4'), false);
  assert.match(consoleSrc, /ensureLicenceKey\(store\)/);

  const key = makeLicenceKey();
  const signed = signDevQaLease({
    input: {
      devGoogleIdHash: hashDevGoogleId(DEV_EMAIL),
      targetHostId: HOST_ID,
      ttlSeconds: DEV_QA_LEASE_TTL_24H_SEC,
      maxVisibleBots: 2,
      maxSwarmBots: 10,
      revision: 1,
    },
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
  });
  assert.equal(signed.ok, true);
  if (signed.ok) {
    assert.match(signed.envelope.kid, /^[a-f0-9]{16}$/);
    assert.equal(signed.envelope.kid, keyIdOf(key.publicPem));
  }
});
