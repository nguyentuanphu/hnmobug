// HUB-110-BACKUP-SCHEMA: Hub state backup/export redaction, SHA-256 manifest verification,
// stepUpToken-enforced restore, and tamper-evident audit chain conformance tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import {
  exportHubBackup,
  HUB_BACKUP_SCHEMA_VERSION,
  readBackupAudit,
  restoreHubBackup,
  verifyBackupAuditChain,
  verifyHubBackup,
} from '../netlify/lib/hub-backup.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import consoleFn from '../netlify/functions/console.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HNMO_ACCOUNTS_SECRET ??= 'x'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');

async function consoleSession() {
  const base = `https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/`;
  const send = (action: string, body: unknown, cookies: string[] = []) => consoleFn(new Request(base + action, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { 'Content-Type': 'application/json', 'X-Console': '1', ...(cookies.length ? { cookie: cookies.join('; ') } : {}) },
  }), { ip: '198.51.100.5' });

  const login = await send('login', {
    password: 'correct horse battery',
    code: totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000)),
  });
  assert.equal(login.status, 200);
  const cookies = login.headers.getSetCookie().map((c) => c.split(';')[0]);
  return {
    send: (action: string, body?: unknown) => send(action, body, cookies),
  };
}

test('HUB-110-BACKUP-SCHEMA: redacts/excludes all secrets, verifies SHA-256 manifest, rejects tampering/truncation, and enforces stepUpToken on restore', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  // Seed Hub state including sensitive keys/sessions that MUST be excluded or redacted
  await store.setJSON('config/latest', { tag: '1.0.9', notes: 'Public' });
  await store.setJSON('config/payment-policy', {
    enabled: false,
    mode: 'live',
    apiKey: 'sk_live_secretvalue9999',
    webhookKey: 'whsec_secretvalue8888',
  });
  await store.setJSON('keys/licence', { privatePem: '-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----' });
  await store.setJSON('sessions/sess-1', { id: 'sess-1', token: 'raw-session-token-123' });
  await store.setJSON('account-sessions/acc-1', { id: 'acc-1', cookieValue: 'raw-cookie-123' });

  const api = await consoleSession();

  // 1. Export via Console -> excludes keys/*, sessions/*, account-sessions/* and redacts secret fields
  const exportRes = await api.send('hub-backup', { action: 'export' });
  assert.equal(exportRes.status, 200);
  const { manifest } = (await exportRes.json()) as { manifest: Awaited<ReturnType<typeof exportHubBackup>> };
  assert.equal(manifest.schemaVersion, HUB_BACKUP_SCHEMA_VERSION);
  assert.ok(manifest.excludedKeys >= 3);
  assert.ok(manifest.redactedFields >= 2);
  const exportedJson = JSON.stringify(manifest);
  assert.equal(exportedJson.includes('secretvalue9999'), false);
  assert.equal(exportedJson.includes('secretvalue8888'), false);
  assert.equal(exportedJson.includes('BEGIN PRIVATE KEY'), false);
  assert.equal(exportedJson.includes('raw-session-token-123'), false);

  // 2. Verify valid manifest + dry-run restore
  assert.equal(verifyHubBackup(manifest).ok, true);
  const dryRes = await api.send('hub-backup', { action: 'restore', dryRun: true, manifest });
  assert.equal(dryRes.status, 200);
  assert.equal(((await dryRes.json()) as { dryRun: boolean }).dryRun, true);

  // 3. Tamper & truncation fail closed
  const tampered = structuredClone(manifest);
  (tampered.entries[0].data as Record<string, unknown>).notes = 'TAMPERED';
  assert.deepEqual(verifyHubBackup(tampered), { ok: false, error: 'checksum_mismatch' });

  const truncated = structuredClone(manifest);
  truncated.entries.pop();
  assert.deepEqual(verifyHubBackup(truncated), { ok: false, error: 'truncated_backup' });

  // 4. Destructive restore without stepUpToken MUST fail 403 step-up-required
  const noStepUp = await api.send('hub-backup', { action: 'restore', dryRun: false, manifest });
  assert.equal(noStepUp.status, 403);
  assert.equal(((await noStepUp.json()) as { error: string }).error, 'step-up-required');

  // 5. Mint single-use stepUpToken -> restore succeeds; replay fails 403
  const stepRes = await api.send('backup-step-up', { manifestSha256: manifest.manifestSha256 });
  assert.equal(stepRes.status, 200);
  const { stepUpToken } = (await stepRes.json()) as { stepUpToken: string };

  await store.delete('config/latest');
  const restoreRes = await api.send('hub-backup', { action: 'restore', dryRun: false, manifest, stepUpToken });
  assert.equal(restoreRes.status, 200);
  assert.deepEqual(await store.get('config/latest', { type: 'json' }), { tag: '1.0.9', notes: 'Public' });

  const replayRes = await api.send('hub-backup', { action: 'restore', dryRun: false, manifest, stepUpToken });
  assert.equal(replayRes.status, 403);

  // 6. Verify tamper-evident audit chain
  const audit = await readBackupAudit(store);
  assert.equal(audit[0].action, 'restored');
  assert.equal(verifyBackupAuditChain(audit), true);
  const fakeAudit = structuredClone(audit);
  fakeAudit[0].by = 'tamper';
  assert.equal(verifyBackupAuditChain(fakeAudit), false);

  // Direct restoreHubBackup rejects invalid backup & logs rejection
  const directFail = await restoreHubBackup(store, tampered, 'op-1');
  assert.equal(directFail.ok, false);
  const auditAfter = await readBackupAudit(store);
  assert.equal(auditAfter[0].action, 'rejected');
  assert.equal(verifyBackupAuditChain(auditAfter), true);
});
