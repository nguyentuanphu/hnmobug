import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { sign, SESSION_DAYS } from '../netlify/lib/auth.mts';
import { upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { OWNER_SWITCH_REGISTRY } from '../netlify/lib/owner-switch-registry.mts';
import { MASTER_6TAB_OWNER_SWITCH_REGISTRY } from '../netlify/lib/hub-brain-expansion-ui.mts';
import { CANARY_PILOT_KEY } from '../netlify/lib/canary-rollout.mts';
import { memoryStore } from './memory-store.mts';
import consoleFn from '../netlify/functions/console.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const SLUG = process.env.CONSOLE_SLUG;
const CTX = { ip: '203.0.113.9' };
const DAY = 86400_000;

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

test('QOL-AD-01: inspect_equipment and events_table_reminders exist in Tab 2 registries with DEFAULT OFF', () => {
  for (const key of ['inspect_equipment', 'events_table_reminders']) {
    const def = OWNER_SWITCH_REGISTRY.find((s) => s.key === key);
    assert.ok(def, `${key} missing from OWNER_SWITCH_REGISTRY`);
    assert.equal(def.tab, 2);
    assert.equal(def.defaultValue, false);
    assert.equal(def.signingDomain, 'HNMO-FEATURE-POLICY-V1\n');

    const tab2 = MASTER_6TAB_OWNER_SWITCH_REGISTRY.find((t) => t.tabOrder === 2)!;
    const uiDef = tab2.switches.find((s) => s.key === key);
    assert.ok(uiDef, `${key} missing from MASTER_6TAB_OWNER_SWITCH_REGISTRY Tab 2`);
    assert.equal(uiDef.defaultOff, true);
  }
});

test('Canary & Staged Release UI: script injection, Google-linked tester allowlist, revoke lease, audit log, and promote', async (t) => {
  const { store, req } = await setupAuthedStore(t);

  const pageRes = await req('', 'GET');
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.match(pageHtml, /<script src="\/console\/canary\.js" defer><\/script>/);

  const machineId = '0123456789abcdef';
  const unlinkedId = 'fedcba9876543210';

  await store.setJSON(CANARY_PILOT_KEY, {
    schemaVersion: 1,
    status: 'pilot',
    revision: 1,
    tag: '1.1.0',
    manifestSha256: 'a'.repeat(64),
    signatureVerified: true,
    signatureKeyId: '0123456789abcdef',
    r2Prefix: 'releases/1.1.0-rc1',
    testMachineIds: [],
    stagedAt: '2026-12-30T10:00:00Z',
    stagedBy: 'mine',
    pilotStartedAt: '2026-12-30T10:01:00Z',
    pilotStartedBy: 'mine',
    promotedAt: null,
    promotedBy: null,
    withdrawnAt: null,
    withdrawnBy: null,
  });

  const acc = await upsertVerifiedAccount(store as never, {
    email: 'tester@example.com',
    method: 'google',
  });
  await store.setJSON(`host-links/${machineId}`, {
    machine: machineId,
    accountId: acc.id,
    linkedAt: '2026-12-30T09:00:00Z',
    revokedAt: null,
  });
  await store.setJSON('audit/canary-downloads', [
    {
      timestamp: '2026-12-30T10:05:00Z',
      machineIdHash: createHash('sha256').update(machineId).digest('hex'),
      accountHash: createHash('sha256').update(acc.id).digest('hex'),
      versionTag: '1.1.0-rc1',
      artifactName: 'HNMO-canary.zip',
      outcome: 'issued',
    },
  ]);

  // Reject unlinked machine
  const badAdd = await req('canary-tester', 'POST', { op: 'add', machineId: unlinkedId });
  assert.equal(badAdd.status, 409);

  // Add Google-linked machine
  const goodAdd = await req('canary-tester', 'POST', {
    op: 'add',
    machineId,
    accountEmail: 'tester@example.com',
  });
  assert.equal(goodAdd.status, 200);

  const stateRes = await req('canary-state', 'GET');
  assert.equal(stateRes.status, 200);
  const state = await stateRes.json() as {
    pilot: { status: string; tag: string };
    testers: Array<{ machineId: string; machineIdHash: string; linkedAccount: string; leaseRevoked: boolean }>;
    downloadAudit: Array<{ outcome: string }>;
  };
  assert.equal(state.pilot.status, 'pilot');
  assert.equal(state.testers.length, 1);
  assert.equal(state.testers[0].machineId, machineId);
  assert.equal(state.testers[0].linkedAccount, 't***@example.com');
  assert.equal(state.testers[0].leaseRevoked, false);
  assert.equal(state.downloadAudit.length, 1);

  // Revoke lease for tester
  const revRes = await req('canary-tester', 'POST', { op: 'revoke', machineId });
  assert.equal(revRes.status, 200);
  const revCfg = (await store.get('config/canary-leases', { type: 'json' })) as { revokedMachineHashes: string[]; revision: number };
  assert.ok(revCfg.revokedMachineHashes.includes(createHash('sha256').update(machineId).digest('hex')));
  assert.equal(revCfg.revision, 2);

  // Promote requires confirmPromote: true AND stepUpToken
  assert.equal((await req('canary-promote', 'POST', { confirmPromote: false })).status, 400);
  const stepRes = await req('canary-step-up', 'POST', { purpose: 'canary-promote', tag: '1.1.1-rc.1' });
  assert.equal(stepRes.status, 200);
  const stepJson = await stepRes.json() as { stepUpToken: string };
  const promRes = await req('canary-promote', 'POST', { confirmPromote: true, stepUpToken: stepJson.stepUpToken });
  assert.equal(promRes.status, 200);
  const promJson = await promRes.json() as { ok: boolean; pilot: { status: string } };
  assert.equal(promJson.ok, true);
  assert.equal(promJson.pilot.status, 'promoted');

  // Verify public/console/canary.js has EN/VI strings and 0 GitHub links
  const jsSource = readFileSync(new URL('../public/console/canary.js', import.meta.url), 'utf8');
  assert.equal(/github\.com/i.test(jsSource), false);
  const sandbox: { HnmoCanaryConsole?: { CANARY_STRINGS: { en: Record<string, string>; vi: Record<string, string> } } } = {};
  runInNewContext(jsSource, sandbox);
  assert.ok(sandbox.HnmoCanaryConsole?.CANARY_STRINGS.en.promoteBtn);
  assert.ok(sandbox.HnmoCanaryConsole?.CANARY_STRINGS.vi.promoteBtn);
});
