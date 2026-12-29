// HUB-110-AUDIT-VERIFIER: Unified tamper-evident audit-chain verifier tests covering modified payload,
// deleted entry, reordered entry, forged prevHash, and Console verify-audit endpoint with zero raw secrets/PII.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import consoleFn from '../netlify/functions/console.mts';
import {
  CONSOLE_SECURITY_AUDIT_KEY,
  computeConsoleSecurityAuditHash,
  GENESIS_AUDIT_HASH,
  verifyAllHubAuditChains,
  verifyHashChain,
  type ConsoleSecurityAuditEntry,
} from '../netlify/lib/audit-chain.mts';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import { CANARY_AUDIT_KEY, stagePilotRelease, startPilotRelease, type CanaryAuditEntry } from '../netlify/lib/canary-rollout.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { BACKUP_AUDIT_KEY, exportHubBackup, restoreHubBackup } from '../netlify/lib/hub-backup.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HNMO_ACCOUNTS_SECRET ??= 'x'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');

async function consoleSession() {
  const base = `https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/`;
  const send = (action: string, body?: unknown, cookies: string[] = []) => consoleFn(new Request(base + action, {
    ...(body === undefined ? { method: 'GET' } : { method: 'POST', body: JSON.stringify(body) }),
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

function makeConsoleSecChain(count: number): ConsoleSecurityAuditEntry[] {
  const newestFirst: ConsoleSecurityAuditEntry[] = [];
  let prevHash = GENESIS_AUDIT_HASH;
  for (let i = 0; i < count; i += 1) {
    const base = {
      timestamp: `2026-12-29T12:0${i}:00.000Z`,
      by: `device-${i}`,
      action: 'policy-change',
      target: `target-${i}`,
      prevHash,
    };
    const entryHash = computeConsoleSecurityAuditHash(base);
    newestFirst.unshift({ ...base, entryHash });
    prevHash = entryHash;
  }
  return newestFirst;
}

test('HUB-110-AUDIT-VERIFIER detects modified payload, deleted entry, reordered entry, and forged prevHash', () => {
  const intact = makeConsoleSecChain(3);
  const intactReport = verifyHashChain(intact, computeConsoleSecurityAuditHash);
  assert.deepEqual(intactReport, {
    valid: true,
    checkedCount: 3,
    firstBrokenIndex: null,
    headHash: intact[0].entryHash,
  });

  // 1. Modified payload at chronological index 1 (newestFirst index 1)
  const modified = structuredClone(intact);
  modified[1].target = 'tampered-target';
  const modReport = verifyHashChain(modified, computeConsoleSecurityAuditHash);
  assert.equal(modReport.valid, false);
  assert.equal(modReport.firstBrokenIndex, 1);
  assert.equal(modReport.checkedCount, 2);

  // 2. Deleted middle entry (chronological index 1 removed -> index 2's prevHash mismatches index 0's entryHash)
  const deleted = [intact[0], intact[2]];
  const delReport = verifyHashChain(deleted, computeConsoleSecurityAuditHash);
  assert.equal(delReport.valid, false);
  assert.equal(delReport.firstBrokenIndex, 1);

  // 3. Reordered entries
  const reordered = [intact[1], intact[0], intact[2]];
  const reordReport = verifyHashChain(reordered, computeConsoleSecurityAuditHash);
  assert.equal(reordReport.valid, false);
  assert.equal(reordReport.firstBrokenIndex, 1);

  // 4. Forged prevHash on genesis entry (chronological index 0)
  const forgedPrev = structuredClone(intact);
  forgedPrev[2].prevHash = 'f'.repeat(64);
  const forgedReport = verifyHashChain(forgedPrev, computeConsoleSecurityAuditHash);
  assert.equal(forgedReport.valid, false);
  assert.equal(forgedReport.firstBrokenIndex, 0);
  assert.equal(forgedReport.checkedCount, 1);
});

test('HUB-110-AUDIT-VERIFIER Console verify-audit verifies all Hub streams with zero raw secrets/PII', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  const sha = createHash('sha256').update('manifest-1.1.0').digest('hex');
  await stagePilotRelease(store, {
    tag: '1.1.0',
    manifestSha256: sha,
    signatureVerified: true,
    signatureKeyId: 'abcdef0123456789',
    testMachineIds: ['1111222233334444'],
    by: 'device-1',
  });
  await startPilotRelease(store, '1.1.0', 'device-1', new Date(), 1);

  const manifest = await exportHubBackup(store, 'device-1');
  await restoreHubBackup(store, manifest, 'device-1', { dryRun: true });
  await store.setJSON(CONSOLE_SECURITY_AUDIT_KEY, makeConsoleSecChain(2));

  const api = await consoleSession();
  const res = await api.send('verify-audit');
  assert.equal(res.status, 200);
  const body = (await res.json()) as Awaited<ReturnType<typeof verifyAllHubAuditChains>> & { ok: boolean };
  assert.equal(body.ok, true);
  assert.equal(body.allValid, true);
  assert.equal(body.streams[CANARY_AUDIT_KEY].valid, true);
  assert.equal(body.streams[CANARY_AUDIT_KEY].checkedCount, 2);
  assert.equal(body.streams[BACKUP_AUDIT_KEY].valid, true);
  assert.equal(body.streams[BACKUP_AUDIT_KEY].checkedCount, 2);
  assert.equal(body.streams[CONSOLE_SECURITY_AUDIT_KEY].valid, true);
  assert.equal(body.streams[CONSOLE_SECURITY_AUDIT_KEY].checkedCount, 2);

  // Tamper backup audit stream and re-check via Console
  const rawBackupAudit = (await store.get(BACKUP_AUDIT_KEY, { type: 'json' })) as any[];
  rawBackupAudit[0].manifestSha256 = 'deadbeef';
  await store.setJSON(BACKUP_AUDIT_KEY, rawBackupAudit);

  const resTampered = await api.send('verify-audit');
  assert.equal(resTampered.status, 200);
  const bodyTampered = (await resTampered.json()) as Awaited<ReturnType<typeof verifyAllHubAuditChains>> & { ok: boolean };
  assert.equal(bodyTampered.allValid, false);
  assert.equal(bodyTampered.streams[BACKUP_AUDIT_KEY].valid, false);
  assert.equal(bodyTampered.streams[BACKUP_AUDIT_KEY].firstBrokenIndex, 1);
  assert.equal(bodyTampered.streams[CANARY_AUDIT_KEY].valid, true);
});
