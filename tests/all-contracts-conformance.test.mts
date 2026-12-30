// HUB-110-SCHEMA-MATRIX: Unified Hub contract-schema conformance suite validating live outputs of
// DirectoryEntryV2, CanaryRollout, HubBackupV1, RemoteAdminCommand/StepUp, StripeStatus, HealthDiagnostics, and AuditChain
// (zero external network calls; tests both valid pass and missing/invalid-field fail-closed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import healthFn from '../netlify/functions/health.mts';
import {
  CANARY_AUDIT_KEY,
  stagePilotRelease,
  startPilotRelease,
} from '../netlify/lib/canary-rollout.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { readConsoleDiagnostics } from '../netlify/lib/diagnostics.mts';
import { cleanDirectoryInput, listPublicDirectory, upsertDirectoryEntry } from '../netlify/lib/directory.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import {
  BACKUP_AUDIT_KEY,
  exportHubBackup,
  HUB_BACKUP_SCHEMA_VERSION,
  verifyHubBackup,
} from '../netlify/lib/hub-backup.mts';
import { makeLicenceKey } from '../netlify/lib/keys.mts';
import { readPaymentPolicy, savePaymentPolicyWithAudit } from '../netlify/lib/payment-policy.mts';
import { issueConsoleCanaryStepUpToken } from '../netlify/lib/step-up.mts';
import {
  CONSOLE_SECURITY_AUDIT_KEY,
  verifyAllHubAuditChains,
} from '../netlify/lib/audit-chain.mts';
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.SESSION_SECRET ??= 's'.repeat(40);

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const MACHINE_16_RE = /^[0-9a-f]{16}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

function validateContract(
  obj: unknown,
  requiredKeys: readonly string[],
  checks: Record<string, (v: unknown) => boolean>,
): { ok: true } | { ok: false; reason: string } {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, reason: 'not_object' };
  const rec = obj as Record<string, unknown>;
  for (const k of requiredKeys) {
    if (!(k in rec)) return { ok: false, reason: `missing_${k}` };
  }
  for (const [k, fn] of Object.entries(checks)) {
    if (!fn(rec[k])) return { ok: false, reason: `invalid_${k}` };
  }
  return { ok: true };
}

test('HUB-110-SCHEMA-MATRIX validates all 7 live Hub contracts and fails closed on missing/invalid fields', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  // 1. DirectoryEntryV2
  const cleanedDir = cleanDirectoryInput({
    code: 'dragons9',
    connectUrl: 'https://play.dragon-s9.example',
    name: 'Dragon S9',
    seasons: ['s9'],
    onlinePlayers: 42,
    maxPlayers: 500,
    listed: true,
  }, '1111222233334444');
  assert.ok(cleanedDir);
  await upsertDirectoryEntry(store, '1111222233334444', cleanedDir);
  const dirList = await listPublicDirectory(store);
  assert.equal(dirList.length, 1);
  const dirChecks = {
    code: (v: unknown) => typeof v === 'string' && /^[a-z0-9-]+$/.test(v),
    name: (v: unknown) => typeof v === 'string' && v.length > 0,
    connectUrl: (v: unknown) => typeof v === 'string' && v.startsWith('https://'),
    verificationTier: (v: unknown) => v === 'verified' || v === 'unverified' || v === 'community',
  };
  assert.deepEqual(
    validateContract(dirList[0], ['code', 'name', 'connectUrl', 'verificationTier'], dirChecks),
    { ok: true },
  );
  assert.deepEqual(
    validateContract({ ...dirList[0], connectUrl: 'http://bad' }, ['code', 'name', 'connectUrl', 'verificationTier'], dirChecks),
    { ok: false, reason: 'invalid_connectUrl' },
  );

  // 2. CanaryRollout
  const sha = createHash('sha256').update('manifest-1.1.0').digest('hex');
  await stagePilotRelease(store, {
    tag: '1.1.0',
    manifestSha256: sha,
    signatureVerified: true,
    signatureKeyId: 'abcdef0123456789',
    testMachineIds: ['1111222233334444'],
    by: 'device-1',
  });
  const started = await startPilotRelease(store, '1.1.0', 'device-1', new Date(), 1);
  assert.equal(started.ok, true);
  if (!started.ok) return;
  const canaryChecks = {
    schemaVersion: (v: unknown) => v === 1,
    status: (v: unknown) => v === 'staged' || v === 'pilot' || v === 'promoted' || v === 'withdrawn',
    revision: (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 1,
    tag: (v: unknown) => typeof v === 'string' && SEMVER_RE.test(v),
    manifestSha256: (v: unknown) => typeof v === 'string' && SHA256_RE.test(v),
    signatureVerified: (v: unknown) => typeof v === 'boolean',
    r2Prefix: (v: unknown) => typeof v === 'string' && /^releases\/\d+\.\d+\.\d+\/$/.test(v),
    testMachineIds: (v: unknown) => Array.isArray(v) && v.every((m) => typeof m === 'string' && MACHINE_16_RE.test(m)),
    stagedAt: (v: unknown) => typeof v === 'string' && ISO_RE.test(v),
  };
  assert.deepEqual(
    validateContract(started.pilot, ['schemaVersion', 'status', 'revision', 'tag', 'manifestSha256', 'signatureVerified', 'r2Prefix', 'testMachineIds', 'stagedAt'], canaryChecks),
    { ok: true },
  );
  assert.deepEqual(
    validateContract({ ...started.pilot, manifestSha256: 'short' }, ['schemaVersion', 'status', 'revision', 'tag', 'manifestSha256', 'signatureVerified', 'r2Prefix', 'testMachineIds', 'stagedAt'], canaryChecks),
    { ok: false, reason: 'invalid_manifestSha256' },
  );

  // 3. HubBackupV1
  const backup = await exportHubBackup(store, 'device-1');
  assert.equal(verifyHubBackup(backup).ok, true);
  const backupChecks = {
    schemaVersion: (v: unknown) => v === HUB_BACKUP_SCHEMA_VERSION,
    entryCount: (v: unknown) => typeof v === 'number' && v >= 0,
    entriesSha256: (v: unknown) => typeof v === 'string' && SHA256_RE.test(v),
    manifestSha256: (v: unknown) => typeof v === 'string' && SHA256_RE.test(v),
    entries: (v: unknown) => Array.isArray(v),
  };
  assert.deepEqual(
    validateContract(backup, ['schemaVersion', 'createdAt', 'createdBy', 'entryCount', 'entriesSha256', 'manifestSha256', 'entries'], backupChecks),
    { ok: true },
  );
  assert.equal(verifyHubBackup({ ...backup, schemaVersion: 'hub-backup-v99' }).ok, false);

  // 4. RemoteAdminCommand / StepUpToken
  const stepUp = await issueConsoleCanaryStepUpToken(store, 'device-1', 'backup-restore', backup.manifestSha256);
  const stepUpChecks = {
    ok: (v: unknown) => v === true,
    stepUpToken: (v: unknown) => typeof v === 'string' && v.includes('.'),
    expiresAt: (v: unknown) => typeof v === 'string' && ISO_RE.test(v),
    tokenId: (v: unknown) => typeof v === 'string' && v.length > 0,
  };
  assert.deepEqual(validateContract(stepUp, ['ok', 'stepUpToken', 'expiresAt', 'tokenId'], stepUpChecks), { ok: true });
  assert.deepEqual(validateContract({ ok: true }, ['ok', 'stepUpToken', 'expiresAt', 'tokenId'], stepUpChecks), { ok: false, reason: 'missing_stepUpToken' });

  // 5. StripeStatus / PaymentPolicy
  await savePaymentPolicyWithAudit(store, false, 'device-1');
  const policy = await readPaymentPolicy(store);
  const stripeChecks = {
    schemaVersion: (v: unknown) => v === 1,
    scope: (v: unknown) => v === 'hub',
    enabled: (v: unknown) => typeof v === 'boolean',
    mode: (v: unknown) => v === 'test' || v === 'live',
    enforceFeatureGates: (v: unknown) => v === false,
    webhookReplayWindowSeconds: (v: unknown) => typeof v === 'number' && v >= 30 && v <= 300,
    revision: (v: unknown) => typeof v === 'number' && v >= 0,
    inFlightWebhookHandling: (v: unknown) => v === 'verify-and-record',
  };
  assert.deepEqual(
    validateContract(policy, ['schemaVersion', 'scope', 'enabled', 'mode', 'enforceFeatureGates', 'webhookReplayWindowSeconds', 'revision', 'inFlightWebhookHandling'], stripeChecks),
    { ok: true },
  );
  assert.deepEqual(
    validateContract({ ...policy, enforceFeatureGates: true }, ['schemaVersion', 'scope', 'enabled', 'mode', 'enforceFeatureGates', 'webhookReplayWindowSeconds', 'revision', 'inFlightWebhookHandling'], stripeChecks),
    { ok: false, reason: 'invalid_enforceFeatureGates' },
  );

  // 6. HealthDiagnostics (/api/health + readConsoleDiagnostics)
  await store.setJSON('keys/licence', makeLicenceKey());
  const healthBody = await (await healthFn(new Request('https://hnmo.au/api/health'))).json();
  assert.deepEqual(
    validateContract(healthBody, ['ok', 'service'], { ok: (v) => v === true, service: (v) => v === 'hnmo-hub' }),
    { ok: true },
  );
  const diag = await readConsoleDiagnostics(store);
  const diagChecks = {
    blobsReachable: (v: unknown) => typeof v === 'boolean',
    signingKeyConfigured: (v: unknown) => typeof v === 'boolean',
    stripeConfigured: (v: unknown) => typeof v === 'boolean',
    stripePaymentEnabled: (v: unknown) => typeof v === 'boolean',
    enforceFeatureGates: (v: unknown) => v === false,
    canaryActive: (v: unknown) => typeof v === 'boolean',
  };
  assert.deepEqual(
    validateContract(diag, ['blobsReachable', 'signingKeyConfigured', 'stripeConfigured', 'stripePaymentEnabled', 'enforceFeatureGates', 'canaryActive'], diagChecks),
    { ok: true },
  );
  assert.deepEqual(
    validateContract({ ...diag, canaryActive: undefined }, ['blobsReachable', 'signingKeyConfigured', 'stripeConfigured', 'stripePaymentEnabled', 'enforceFeatureGates', 'canaryActive'], diagChecks),
    { ok: false, reason: 'invalid_canaryActive' },
  );

  // 7. AuditChain
  const auditReport = await verifyAllHubAuditChains(store);
  const auditChecks = {
    allValid: (v: unknown) => v === true,
    streams: (v: unknown) =>
      Boolean(v && typeof v === 'object' && CANARY_AUDIT_KEY in v && BACKUP_AUDIT_KEY in v && CONSOLE_SECURITY_AUDIT_KEY in v),
  };
  assert.deepEqual(validateContract(auditReport, ['allValid', 'streams'], auditChecks), { ok: true });
  assert.deepEqual(validateContract({ allValid: false, streams: {} }, ['allValid', 'streams'], auditChecks), { ok: false, reason: 'invalid_allValid' });
});
