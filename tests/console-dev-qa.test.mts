import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { sign, SESSION_DAYS } from '../netlify/lib/auth.mts';
import { memoryStore } from './memory-store.mts';
import consoleFn from '../netlify/functions/console.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const SLUG = process.env.CONSOLE_SLUG;
const CTX = { ip: '203.0.113.9' };
const DAY = 86400_000;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

async function setupAuthedStore(t: test.TestContext) {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('devices/mine', { id: 'mine', name: 'owner-browser', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });
  const req = (action: string, method: 'GET' | 'POST' = 'GET', body?: unknown) =>
    consoleFn(
      new Request(`https://hub.example/c/${SLUG}${action ? `/api/${action}` : '/'}`, {
        method,
        headers: {
          Cookie: cookie,
          'X-Console': '1',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      CTX,
    );
  return { store, req };
}

test('console HTML includes /console/dev-qa.js script and dev-qa defaults OFF', async (t) => {
  const { req } = await setupAuthedStore(t);

  const pageRes = await req('', 'GET');
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.match(pageHtml, /<script src="\/console\/dev-qa\.js" defer><\/script>/);

  const stateRes = await req('dev-qa', 'GET');
  assert.equal(stateRes.status, 200);
  const state = await stateRes.json() as {
    ok: boolean;
    featureSwitchEnabled: boolean;
    policyRevision: number;
    leases: unknown[];
    reports: unknown[];
  };
  assert.equal(state.ok, true);
  assert.equal(state.featureSwitchEnabled, false);
  assert.equal(state.policyRevision, 0);
  assert.deepEqual(state.leases, []);
  assert.deepEqual(state.reports, []);
});

test('dev-qa toggle, Ed25519 lease issuance, validation, and instant revoke', async (t) => {
  const { req } = await setupAuthedStore(t);

  const toggleRes = await req('dev-qa-toggle', 'POST', { enabled: true });
  assert.equal(toggleRes.status, 200);
  const toggled = await toggleRes.json() as { featureSwitchEnabled: boolean; policyRevision: number };
  assert.equal(toggled.featureSwitchEnabled, true);
  assert.equal(toggled.policyRevision, 1);

  // Validation failures
  assert.equal((await req('dev-qa-issue', 'POST', { devGoogleEmail: 'bad', targetHostId: '0123456789abcdef', ttl: '24h' })).status, 400);
  assert.equal((await req('dev-qa-issue', 'POST', { devGoogleEmail: 'dev@example.com', targetHostId: 'xyz', ttl: '24h' })).status, 400);
  assert.equal((await req('dev-qa-issue', 'POST', { devGoogleEmail: 'dev@example.com', targetHostId: '0123456789abcdef', ttl: '30d' })).status, 400);
  assert.equal((await req('dev-qa-issue', 'POST', { devGoogleEmail: 'dev@example.com', targetHostId: '0123456789abcdef', ttl: '24h', maxVisibleBots: 9 })).status, 400);
  assert.equal((await req('dev-qa-issue', 'POST', { devGoogleEmail: 'dev@example.com', targetHostId: '0123456789abcdef', ttl: '24h', maxSwarmBots: 99 })).status, 400);

  // Valid lease issuance
  const issueRes = await req('dev-qa-issue', 'POST', {
    devGoogleEmail: 'QA.Dev@Example.com',
    targetHostId: '0123456789ABCDEF',
    targetOrigin: 'https://staging.hnmo.example:8443/path',
    ttl: '7d',
    maxVisibleBots: 4,
    maxSwarmBots: 25,
    allowIsolatedTestSpeedMultiplier: false,
  });
  assert.equal(issueRes.status, 200);
  const issued = await issueRes.json() as {
    ok: boolean;
    policyRevision: number;
    lease: { devGoogleMasked: string; targetOriginLabel: string };
    envelope: {
      schemaVersion: number;
      domain: string;
      kid: string;
      signatureBase64Url: string;
      payload: Record<string, unknown>;
    };
  };
  assert.equal(issued.ok, true);
  assert.equal(issued.policyRevision, 2);
  assert.equal(issued.envelope.schemaVersion, 1);
  assert.equal(issued.envelope.domain, 'HNMO-DEV-QA-LEASE-V1');
  assert.equal(issued.envelope.payload.ttlSeconds, 604800);
  assert.equal(issued.envelope.payload.targetHostId, '0123456789abcdef');
  assert.equal(issued.envelope.payload.maxVisibleBots, 4);
  assert.equal(issued.envelope.payload.maxSwarmBots, 25);
  assert.equal(issued.envelope.payload.revoked, false);
  assert.equal(
    issued.envelope.payload.devGoogleIdHash,
    createHash('sha256').update('qa.dev@example.com', 'utf8').digest('hex'),
  );
  assert.equal(JSON.stringify(issued.envelope).includes('Example.com'), false, 'no raw email inside signed envelope');
  assert.equal(issued.lease.devGoogleMasked, 'q***@example.com');
  assert.equal(issued.lease.targetOriginLabel, 'https://staging.hnmo.example:8443');

  // Verify raw Ed25519 signature using keyInfo from GET /api/dev-qa
  const stateAfterIssue = await (await req('dev-qa', 'GET')).json() as {
    keyInfo: { kid: string; publicKeyPem: string };
    leases: Array<{ envelope: { payload: { leaseId: string } } }>;
  };
  assert.equal(stateAfterIssue.leases.length, 1);
  const signedBytes = Buffer.from(`HNMO-DEV-QA-LEASE-V1\n${canonicalJson(issued.envelope.payload)}`, 'utf8');
  const sigValid = cryptoVerify(
    null,
    signedBytes,
    createPublicKey(stateAfterIssue.keyInfo.publicKeyPem),
    Buffer.from(issued.envelope.signatureBase64Url, 'base64url'),
  );
  assert.equal(sigValid, true);

  // Instant revoke
  const leaseId = String(issued.envelope.payload.leaseId);
  const revokeRes = await req('dev-qa-revoke', 'POST', { leaseId });
  assert.equal(revokeRes.status, 200);
  const revoked = await revokeRes.json() as { ok: boolean; leaseId: string; policyRevision: number };
  assert.equal(revoked.ok, true);
  assert.equal(revoked.leaseId, leaseId);
  assert.equal(revoked.policyRevision, 3);

  const stateAfterRevoke = await (await req('dev-qa', 'GET')).json() as {
    revokedLeaseIds: string[];
    leases: Array<{ envelope: { payload: { revoked: boolean } } }>;
  };
  assert.ok(stateAfterRevoke.revokedLeaseIds.includes(leaseId));
  assert.equal(stateAfterRevoke.leases[0].envelope.payload.revoked, true);
});

test('private QA reports scrub PII/GitHub links, cap packets <= 10, and client module helpers work in EN/VI', async (t) => {
  const { store, req } = await setupAuthedStore(t);

  await store.setJSON('dev-qa/reports/rep-1', {
    reportId: 'rep-1',
    leaseId: 'dqb_0123456789abcdef',
    scenarioId: 'all-maps-npc-merchant-sweep',
    clientKind: 'desktop',
    seasonCode: 'classic',
    buildVersion: '1.1.0-rc1',
    startedAtUtc: '2026-12-30T10:00:00Z',
    endedAtUtc: '2026-12-30T10:02:00Z',
    status: 'FAIL',
    counts: { total: 6, passed: 5, failed: 1, p0: 1, p1: 0, p2: 0 },
    findings: [
      {
        severity: 'P0',
        code: 'NPC_COUNTER_BLOCKED',
        messageEn: 'Failed at https://github.com/org/repo for user@example.com',
        messageVi: 'Lỗi tại quầy Devias cho user@example.com',
        mapId: 2,
        coords: { x: 225, y: 41 },
        screenshotRef: 'data:image/png;base64,iVBORw0KGgo=',
        lastPacketsRedacted: Array.from({ length: 14 }, (_, i) => ({
          opcode: `0x${i.toString(16)}`,
          direction: 'C2S',
          bytes: 12,
          offsetMs: i * 10,
          preview: '<redacted>',
        })),
      },
    ],
  });

  const stateRes = await req('dev-qa', 'GET');
  assert.equal(stateRes.status, 200);
  const state = await stateRes.json() as {
    reports: Array<{
      findings: Array<{ messageEn: string; messageVi: string; lastPacketsRedacted: unknown[] }>;
    }>;
  };
  assert.equal(state.reports.length, 1);
  const finding = state.reports[0].findings[0];
  assert.equal(finding.lastPacketsRedacted.length, 10);
  assert.equal(finding.messageEn.includes('github.com'), false);
  assert.equal(finding.messageEn.includes('user@example.com'), false);
  assert.equal(finding.messageVi.includes('user@example.com'), false);

  // Verify public/console/dev-qa.js helpers & 0 GitHub links
  const jsSource = readFileSync(new URL('../public/console/dev-qa.js', import.meta.url), 'utf8');
  assert.equal(/github\.com/i.test(jsSource), false, 'public/console/dev-qa.js must contain 0 GitHub links');

  const sandbox: { HnmoDevQaConsole?: {
    DEV_QA_STRINGS: { en: Record<string, string>; vi: Record<string, string> };
    formatPacketsTail: (pkts: unknown[]) => unknown[];
    filterReports: (reps: unknown[], st: string, sev: string) => unknown[];
    buildCopyReportText: (rep: unknown) => string;
  } } = {};
  runInNewContext(jsSource, sandbox);
  const devQaUi = sandbox.HnmoDevQaConsole!;
  assert.ok(devQaUi.DEV_QA_STRINGS.en.tabLabel);
  assert.ok(devQaUi.DEV_QA_STRINGS.vi.tabLabel);
  assert.equal(devQaUi.formatPacketsTail(new Array(15).fill({ opcode: '0x01' })).length, 10);
  assert.equal(devQaUi.filterReports(state.reports, 'FAIL', 'P0').length, 1);
  assert.equal(devQaUi.filterReports(state.reports, 'PASS', 'all').length, 0);
  const copied = devQaUi.buildCopyReportText(state.reports[0]);
  assert.match(copied, /NPC_COUNTER_BLOCKED/);
});
