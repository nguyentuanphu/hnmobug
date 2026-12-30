// HUB-110-13 + HUB-110-13-CONFORMANCE: Canary / Live-Test Hosts Rollout
// End-to-end conformance: schema state machine (staged -> pilot -> promoted | withdrawn), strict 16-hex allowlist,
// stable-host isolation, instant rollback, mandatory single-use stepUpToken on promote/withdraw, CAS revision_conflict,
// and tamper-evident SHA-256 hash-chained audit log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  CANARY_AUDIT_KEY,
  promotePilotToLatest,
  readCanaryAudit,
  readPilotRelease,
  setPilotTestMachineIds,
  stagePilotRelease,
  startPilotRelease,
  verifyCanaryAuditChain,
  withdrawPilotRelease,
} from '../netlify/lib/canary-rollout.mts';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { readLatest } from '../netlify/lib/latest-state.mts';
import consoleFn from '../netlify/functions/console.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HNMO_ACCOUNTS_SECRET ??= 'x'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');

const PILOT_MACHINE = '1111222233334444';
const OTHER_MACHINE = '5555666677778888';
const KEY_ID = 'abcdef0123456789';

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

function setupCanaryFixture(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  const prevUpdates = process.env.UPDATES_URL;
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  process.env.UPDATE_TOKEN_SECRET = 'update-token-secret-for-tests-123456';
  const manifest109Bytes = JSON.stringify({ version: '1.0.9', files: [{ path: 'HNMO.exe', sha256: 'a'.repeat(64), size: 10 }] });
  const manifest110Bytes = JSON.stringify({ version: '1.1.0', files: [{ path: 'HNMO.exe', sha256: 'b'.repeat(64), size: 12 }] });
  const manifest111Bytes = JSON.stringify({ version: '1.1.1', files: [{ path: 'HNMO.exe', sha256: 'c'.repeat(64), size: 14 }] });
  const sha110 = createHash('sha256').update(manifest110Bytes, 'utf8').digest('hex');
  const sha111 = createHash('sha256').update(manifest111Bytes, 'utf8').digest('hex');

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/releases/1.0.9/manifest.json')) return new Response(manifest109Bytes, { status: 200 });
    if (url.endsWith('/releases/1.1.0/manifest.json')) return new Response(manifest110Bytes, { status: 200 });
    if (url.endsWith('/releases/1.1.1/manifest.json')) return new Response(manifest111Bytes, { status: 200 });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    globalThis.fetch = origFetch;
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
  });

  return { store, sha110, sha111 };
}

test('HUB-110-13 stages pilot release without touching config/latest, serves only testMachineIds, and promotes via CAS + audit', async (t) => {
  const { store, sha110 } = setupCanaryFixture(t);
  await store.setJSON('config/latest', { tag: '1.0.9', published: '2026-12-28T00:00:00.000Z', notes: 'Public 1.0.9', url: '' });

  // 1. Invalid machine ID rejected with invalid_machine_id
  const badIds = await stagePilotRelease(store, {
    tag: '1.1.0',
    manifestSha256: sha110,
    signatureVerified: true,
    signatureKeyId: KEY_ID,
    testMachineIds: ['not-hex'],
    by: 'device-admin-1',
  });
  assert.equal(badIds.ok, false);
  if (!badIds.ok) assert.equal(badIds.error, 'invalid_machine_id');

  // 2. Stage 1.1.0 -> staged (not yet active on update-check)
  const staged = await stagePilotRelease(store, {
    tag: '1.1.0',
    manifestSha256: sha110,
    signatureVerified: true,
    signatureKeyId: KEY_ID,
    notes: 'Canary 1.1.0',
    testMachineIds: [PILOT_MACHINE],
    by: 'device-admin-1',
  });
  assert.equal(staged.ok, true);
  if (!staged.ok) return;
  assert.equal(staged.pilot.status, 'staged');
  assert.equal(staged.pilot.revision, 1);

  // Start pilot -> status becomes 'pilot', revision 2
  const started = await startPilotRelease(store, '1.1.0', 'device-admin-1', new Date(), 1);
  assert.equal(started.ok, true);
  assert.equal((await readLatest(store))?.tag, '1.0.9');

  // 3. Pilot machine gets 1.1.0; non-pilot machine stays strictly isolated on 1.0.9
  const pilotRes = await updateCheckFn(new Request('https://hnmo.au/api/update-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machineId: PILOT_MACHINE, version: '1.0.9' }),
  }), { ip: '203.0.113.10' });
  assert.equal(pilotRes.status, 200);
  const pilotBody = (await pilotRes.json()) as { manifestVersion: string; pilot?: boolean };
  assert.equal(pilotBody.manifestVersion, '1.1.0');
  assert.equal(pilotBody.pilot, true);

  const otherRes = await updateCheckFn(new Request('https://hnmo.au/api/update-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machineId: OTHER_MACHINE, version: '1.0.9' }),
  }), { ip: '203.0.113.11' });
  assert.equal(otherRes.status, 200);
  const otherBody = (await otherRes.json()) as { manifestVersion: string; pilot?: boolean };
  assert.equal(otherBody.manifestVersion, '1.0.9');
  assert.equal(otherBody.pilot, undefined);

  // 4. Stale expectedRevision rejected with 409 revision_conflict
  const staleUpdate = await setPilotTestMachineIds(store, [PILOT_MACHINE, OTHER_MACHINE], 'device-admin-1', new Date(), 1);
  assert.equal(staleUpdate.ok, false);
  if (!staleUpdate.ok) {
    assert.equal(staleUpdate.error, 'revision_conflict');
    assert.equal(staleUpdate.status, 409);
  }

  // 5. Update allowlist + Promote / Publish via CAS + tamper-evident audit chain
  const updated = await setPilotTestMachineIds(store, [PILOT_MACHINE, OTHER_MACHINE], 'device-admin-1', new Date(), 2);
  assert.equal(updated.ok, true);
  const promoted = await promotePilotToLatest(store, '1.1.0', 'device-admin-1', new Date(), 3);
  assert.equal(promoted.ok, true);
  assert.equal((await readLatest(store))?.tag, '1.1.0');
  assert.equal((await readPilotRelease(store))?.status, 'promoted');

  const audit = await readCanaryAudit(store);
  assert.equal(audit[0].action, 'promoted');
  assert.equal(audit[0].tag, '1.1.0');
  assert.equal(verifyCanaryAuditChain(audit), true);
});

test('HUB-110-13-CONFORMANCE: instant rollback, mandatory single-use stepUpToken on promote/withdraw, and tamper detection', async (t) => {
  const { store, sha110, sha111 } = setupCanaryFixture(t);
  await store.setJSON('config/latest', { tag: '1.0.9', published: '2026-12-28T00:00:00.000Z', notes: 'Public 1.0.9', url: '' });
  const api = await consoleSession();

  // Stage and start pilot 1.1.0 via Console
  const stageRes = await api.send('pilot-release', {
    action: 'stage',
    expectedRevision: 0,
    tag: '1.1.0',
    manifestSha256: sha110,
    signatureVerified: true,
    signatureKeyId: KEY_ID,
    testMachineIds: [PILOT_MACHINE],
  });
  assert.equal(stageRes.status, 200);
  const startRes = await api.send('pilot-release', { action: 'start-pilot', expectedRevision: 1, tag: '1.1.0' });
  assert.equal(startRes.status, 200);

  // Confirm pilot is active for tester
  const beforeRollback = (await (await updateCheckFn(new Request('https://hnmo.au/api/update-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machineId: PILOT_MACHINE, version: '1.0.9' }),
  }), { ip: '203.0.113.10' })).json()) as { manifestVersion: string; pilot?: boolean };
  assert.equal(beforeRollback.manifestVersion, '1.1.0');
  assert.equal(beforeRollback.pilot, true);

  // Withdraw without stepUpToken MUST be rejected (403 step-up-required)
  const noStepUpWithdraw = await api.send('pilot-release', { action: 'withdraw', expectedRevision: 2, tag: '1.1.0' });
  assert.equal(noStepUpWithdraw.status, 403);
  assert.equal(((await noStepUpWithdraw.json()) as { error: string }).error, 'step-up-required');

  // Mint single-use stepUpToken for canary-withdraw and roll back immediately
  const withdrawStepRes = await api.send('canary-step-up', { purpose: 'canary-withdraw', tag: '1.1.0' });
  assert.equal(withdrawStepRes.status, 200);
  const withdrawToken = ((await withdrawStepRes.json()) as { stepUpToken: string }).stepUpToken;

  const withdrawRes = await api.send('pilot-release', {
    action: 'withdraw',
    expectedRevision: 2,
    tag: '1.1.0',
    reason: 'Canary regression detected',
    stepUpToken: withdrawToken,
  });
  assert.equal(withdrawRes.status, 200);

  // Replay of same withdraw stepUpToken MUST fail (403 step-up-invalid)
  const replayWithdraw = await api.send('pilot-release', {
    action: 'withdraw',
    expectedRevision: 3,
    tag: '1.1.0',
    stepUpToken: withdrawToken,
  });
  assert.equal(replayWithdraw.status, 403);

  // Instant rollback verified: tester host immediately receives stable 1.0.9 with no pilot flag
  const afterRollback = (await (await updateCheckFn(new Request('https://hnmo.au/api/update-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machineId: PILOT_MACHINE, version: '1.0.9' }),
  }), { ip: '203.0.113.10' })).json()) as { manifestVersion: string; pilot?: boolean };
  assert.equal(afterRollback.manifestVersion, '1.0.9');
  assert.equal(afterRollback.pilot, undefined);

  // Re-staging withdrawn tag 1.1.0 MUST be blocked (409 tag_withdrawn)
  const restageRes = await api.send('pilot-release', {
    action: 'stage',
    expectedRevision: 3,
    tag: '1.1.0',
    manifestSha256: sha110,
    signatureVerified: true,
    signatureKeyId: KEY_ID,
  });
  assert.equal(restageRes.status, 409);

  // Stage & pilot 1.1.1, enforce stepUpToken on promote
  const stage111 = await api.send('pilot-release', {
    action: 'stage',
    expectedRevision: 3,
    tag: '1.1.1',
    manifestSha256: sha111,
    signatureVerified: true,
    signatureKeyId: KEY_ID,
    testMachineIds: [PILOT_MACHINE],
  });
  assert.equal(stage111.status, 200);
  assert.equal((await api.send('pilot-release', { action: 'start-pilot', expectedRevision: 4, tag: '1.1.1' })).status, 200);

  const noStepUpPromote = await api.send('pilot-release', { action: 'promote', expectedRevision: 5, tag: '1.1.1' });
  assert.equal(noStepUpPromote.status, 403);

  const promoteStepRes = await api.send('canary-step-up', { purpose: 'canary-promote', tag: '1.1.1' });
  const promoteToken = ((await promoteStepRes.json()) as { stepUpToken: string }).stepUpToken;
  const promoteRes = await api.send('pilot-release', {
    action: 'promote',
    expectedRevision: 5,
    tag: '1.1.1',
    stepUpToken: promoteToken,
  });
  assert.equal(promoteRes.status, 200);
  assert.equal((await readLatest(store))?.tag, '1.1.1');

  // Verify tamper-evident audit chain passes intact and fails on any mutation
  const audit = await readCanaryAudit(store);
  assert.equal(verifyCanaryAuditChain(audit), true);
  const tampered = structuredClone(audit);
  tampered[0].by = 'attacker-device';
  assert.equal(verifyCanaryAuditChain(tampered), false);
  await store.setJSON(CANARY_AUDIT_KEY, tampered);
  assert.equal(verifyCanaryAuditChain(await readCanaryAudit(store)), false);
});
