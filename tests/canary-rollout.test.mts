// HUB-110-13: Canary / Live-Test Hosts Rollout (pilot staging, testMachineIds allowlist, CAS Promote/Publish + audit log).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  promotePilotToLatest,
  readCanaryAudit,
  readPilotRelease,
  setPilotTestMachineIds,
  stagePilotRelease,
} from '../netlify/lib/canary-rollout.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { readLatest } from '../netlify/lib/latest-state.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import { memoryStore } from './memory-store.mts';

const PILOT_MACHINE = '1111222233334444';
const OTHER_MACHINE = '5555666677778888';

test('HUB-110-13 stages pilot release without touching config/latest, serves only testMachineIds, and promotes via CAS + audit', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  const prevUpdates = process.env.UPDATES_URL;
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  process.env.UPDATE_TOKEN_SECRET = 'update-token-secret-for-tests-123456';
  const manifest109Bytes = JSON.stringify({ version: '1.0.9', files: [{ path: 'HNMO.exe', sha256: 'a'.repeat(64), size: 10 }] });
  const manifest110Bytes = JSON.stringify({ version: '1.1.0', files: [{ path: 'HNMO.exe', sha256: 'b'.repeat(64), size: 12 }] });
  const sha110 = createHash('sha256').update(manifest110Bytes, 'utf8').digest('hex');

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/releases/1.0.9/manifest.json')) return new Response(manifest109Bytes, { status: 200 });
    if (url.endsWith('/releases/1.1.0/manifest.json')) return new Response(manifest110Bytes, { status: 200 });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    globalThis.fetch = origFetch;
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
  });

  await store.setJSON('config/latest', { tag: '1.0.9', published: '2026-12-28T00:00:00.000Z', notes: 'Public 1.0.9', url: '' });

  // 1. Stage 1.1.0 as pilot with PILOT_MACHINE in testMachineIds
  const staged = await stagePilotRelease(store, {
    tag: '1.1.0',
    manifestSha256: sha110,
    notes: 'Canary 1.1.0',
    testMachineIds: [PILOT_MACHINE],
    by: 'device-admin-1',
  });
  assert.equal(staged.ok, true);

  // Public config/latest MUST remain 1.0.9
  assert.equal((await readLatest(store))?.tag, '1.0.9');

  // 2. Pilot machine gets 1.1.0; non-pilot machine stays on 1.0.9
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

  // 3. Update allowlist + Promote / Publish via CAS + audit log
  await setPilotTestMachineIds(store, [PILOT_MACHINE, OTHER_MACHINE], 'device-admin-1');
  const promoted = await promotePilotToLatest(store, '1.1.0', 'device-admin-1');
  assert.equal(promoted.ok, true);
  assert.equal((await readLatest(store))?.tag, '1.1.0');
  assert.ok((await readPilotRelease(store))?.promotedAt);

  const audit = await readCanaryAudit(store);
  assert.equal(audit[0].action, 'promoted');
  assert.equal(audit[0].tag, '1.1.0');
});
