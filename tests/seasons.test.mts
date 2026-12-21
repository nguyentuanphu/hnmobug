import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { generateKeyPairSync } from 'node:crypto';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import {
  buildConsoleSeasonView,
  buildSignedFeaturePolicy,
  evaluateSeasonSwitches,
  FEATURE_POLICY_DOMAIN,
  listSeasonSwitchAuditSafe,
  parseIsoUtcTimestamp,
  readFeaturePolicy,
  saveFeaturePolicy,
  saveSeasonSwitchWithAudit,
  SEASON_SWITCH_AUDIT_KEY,
  SIGNED_SEASON_ACTOR,
  validateSeasonSwitchInput,
  verifySignedFeaturePolicy,
  type SeasonSwitchAuditEntry,
  type SignedFeaturePolicy,
} from '../netlify/lib/features.mts';
import { licenceKeys, useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem, signPayload } from '../netlify/lib/keys.mts';
import consoleFn from '../netlify/functions/console.mts';
import reportFn from '../netlify/functions/report.mts';
import setupFn from '../netlify/functions/setup.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const CTX = { ip: '203.0.113.55' };
const MACHINE_A = 'aa11bb22cc33dd44';
const MACHINE_B = 'bb22cc33dd44ee55';
const MACHINE_C = 'cc33dd44ee55ff66';
const LEGACY_A = '1122334455667788';
const DEVICE_ID = 'dev-owner-seasons-1';

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://hnmo.au${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://hnmo.au${path}`, { method: 'GET', headers });

function setupEnv(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  const makeKey = makeLicenceKey();
  t.after(() => {
    usePurgerForTests(null);
    useStoreForTests(null);
  });
  return { store, makeKey, slug: process.env.CONSOLE_SLUG! };
}

async function createCookies(store: ReturnType<typeof memoryStore>, deviceId = DEVICE_ID) {
  await store.setJSON(`devices/${deviceId}`, { id: deviceId });
  const exp = Date.now() + 3600_000;
  const sessionOnly = 'hnmo_session=' + signSession({ d: deviceId, exp });
  const trustedBoth = `${sessionOnly}; hnmo_device=` + signSession({ d: deviceId, exp });
  return { sessionOnly, trustedBoth };
}

const futureIso = (hours = 24) => new Date(Date.now() + hours * 3600_000).toISOString();

test('auth, CSRF header, and trusted device checks enforced on GET and POST /api/seasons', async (t) => {
  const { store, slug } = setupEnv(t);
  const { sessionOnly, trustedBoth } = await createCookies(store);

  // Unauthenticated
  assert.equal((await consoleFn(get(`/c/${slug}/api/seasons`, { 'X-Console': '1' }), CTX)).status, 401);
  assert.equal((await consoleFn(post(`/c/${slug}/api/seasons`, { season: 's6', action: 'turn-on' }, { 'X-Console': '1' }), CTX)).status, 401);

  // Missing X-Console header
  assert.equal((await consoleFn(get(`/c/${slug}/api/seasons`, { Cookie: trustedBoth }), CTX)).status, 403);
  assert.equal((await consoleFn(post(`/c/${slug}/api/seasons`, { season: 's6', action: 'turn-on' }, { Cookie: trustedBoth }), CTX)).status, 403);

  // Signed in session without trusted device cookie
  assert.equal((await consoleFn(get(`/c/${slug}/api/seasons`, { Cookie: sessionOnly, 'X-Console': '1' }), CTX)).status, 403);
  assert.equal((await consoleFn(post(`/c/${slug}/api/seasons`, { season: 's6', action: 'turn-on' }, { Cookie: sessionOnly, 'X-Console': '1' }), CTX)).status, 403);

  // Mismatched trusted device cookie
  await store.setJSON('devices/dev-other', { id: 'dev-other' });
  const mismatched = `${sessionOnly}; hnmo_device=` + signSession({ d: 'dev-other', exp: Date.now() + 3600_000 });
  assert.equal((await consoleFn(get(`/c/${slug}/api/seasons`, { Cookie: mismatched, 'X-Console': '1' }), CTX)).status, 403);
  assert.equal((await consoleFn(post(`/c/${slug}/api/seasons`, { season: 's6', action: 'turn-on' }, { Cookie: mismatched, 'X-Console': '1' }), CTX)).status, 403);

  // Valid owner session + trusted device + X-Console header succeeds
  const okGet = await consoleFn(get(`/c/${slug}/api/seasons`, { Cookie: trustedBoth, 'X-Console': '1' }), CTX);
  assert.equal(okGet.status, 200);
  const body = (await okGet.json()) as { seasons: string[]; rules: Array<{ season: string; active: boolean; expired: boolean; rule: unknown }>; audit: unknown[] };
  assert.deepEqual(body.seasons, ['s6', 's9', 'arena', 'classic']);
  assert.equal(body.rules.length, 4);
  assert.ok(body.rules.every((r) => !r.active && !r.expired && r.rule === null));
  assert.deepEqual(body.audit, []);
});

test('EN/VI validation, scope/machineIds validation, until parsing, and confirmEmergencyStop guard', async (t) => {
  const { store, slug } = setupEnv(t);
  const { trustedBoth } = await createCookies(store);
  const headers = { Cookie: trustedBoth, 'X-Console': '1' };

  // Invalid season / action / scope
  assert.equal((await consoleFn(post(`/c/${slug}/api/seasons`, { season: 's10', action: 'turn-off', scope: 'global', reasonEn: 'a', reasonVi: 'b' }, headers), CTX)).status, 400);
  assert.equal((await consoleFn(post(`/c/${slug}/api/seasons`, { season: 's6', action: 'kill', scope: 'global', reasonEn: 'a', reasonVi: 'b' }, headers), CTX)).status, 400);
  assert.equal((await consoleFn(post(`/c/${slug}/api/seasons`, { season: 's6', action: 'turn-off', scope: 'all', reasonEn: 'a', reasonVi: 'b' }, headers), CTX)).status, 400);

  // Missing / blank / oversized EN & VI reasons
  for (const bad of [
    { reasonEn: '', reasonVi: 'Bảo trì' },
    { reasonEn: '   ', reasonVi: 'Bảo trì' },
    { reasonEn: 'Maintenance', reasonVi: '' },
    { reasonEn: 'Maintenance', reasonVi: '   \n\t  ' },
    { reasonEn: 'a'.repeat(301), reasonVi: 'Bảo trì' },
    { reasonEn: 'Maintenance', reasonVi: 'b'.repeat(301) },
  ]) {
    const res = await consoleFn(post(`/c/${slug}/api/seasons`, { season: 's6', action: 'turn-off', scope: 'global', ...bad }, headers), CTX);
    assert.equal(res.status, 400);
  }

  // Per-host scope requires valid non-empty machineIds
  for (const badIds of [undefined, [], ['not-a-hex-id'], [MACHINE_A, 'bad']]) {
    const res = await consoleFn(post(`/c/${slug}/api/seasons`, {
      season: 's6', action: 'turn-off', scope: 'hosts', machineIds: badIds, reasonEn: 'Maint', reasonVi: 'Bảo trì',
    }, headers), CTX);
    assert.equal(res.status, 400);
  }

  // Invalid / past / ambiguous / rollover until timestamps rejected
  for (const badUntil of [
    '2026-12-22',
    '2026-12-22T06:00:00',
    '2026-02-31T00:00:00Z',
    '2020-01-01T00:00:00Z',
    'not-a-date',
  ]) {
    const res = await consoleFn(post(`/c/${slug}/api/seasons`, {
      season: 's6', action: 'turn-off', scope: 'global', reasonEn: 'Maint', reasonVi: 'Bảo trì', until: badUntil,
    }, headers), CTX);
    assert.equal(res.status, 400);
  }
  assert.equal(parseIsoUtcTimestamp('2026-12-22T17:00:00+11:00'), '2026-12-22T06:00:00.000Z');
  assert.equal(parseIsoUtcTimestamp('2026-02-29T00:00:00Z'), null);

  // Emergency stop without explicit confirmEmergencyStop: true rejected
  for (const badConfirm of [undefined, false, 'true', 1]) {
    const res = await consoleFn(post(`/c/${slug}/api/seasons`, {
      season: 's9',
      action: 'emergency-stop',
      scope: 'global',
      reasonEn: 'Critical fix',
      reasonVi: 'Sửa lỗi khẩn',
      confirmEmergencyStop: badConfirm,
    }, headers), CTX);
    assert.equal(res.status, 400);
    const errJson = (await res.json()) as { error: string };
    assert.equal(errJson.error, 'confirm-required');
  }

  // Control chars cleaned while preserving Vietnamese diacritics
  const now = new Date('2026-12-21T05:00:00.000Z');
  const parsed = validateSeasonSwitchInput({
    season: 'classic',
    action: 'turn-off',
    scope: 'global',
    machineIds: [MACHINE_A], // forced to [] when global
    reasonEn: '  Planned\u0007\nupgrade  ',
    reasonVi: '  Nâng cấp\tđịnh kỳ  ',
    until: '2026-12-22T17:00:00+11:00',
  }, now);
  assert.equal(parsed.ok, true);
  if (parsed.ok && parsed.input.action !== 'turn-on') {
    assert.deepEqual(parsed.input.machineIds, []);
    assert.equal(parsed.input.reasonEn, 'Planned upgrade');
    assert.equal(parsed.input.reasonVi, 'Nâng cấp định kỳ');
    assert.equal(parsed.input.until, '2026-12-22T06:00:00.000Z');
  }
});

test('global turn-off vs emergency-stop, per-host isolation & non-leakage, legacy match, until expiry, turn back on, and audit log', async (t) => {
  const { store, makeKey, slug } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  const { trustedBoth } = await createCookies(store);
  const headers = { Cookie: trustedBoth, 'X-Console': '1' };

  // Seed existing commercial feature kill-switch so we verify preservation
  await saveFeaturePolicy(store, { enforceFeatureGates: false, globalDisable: ['directory'] });
  const untilS6 = futureIso(2);

  // 1) Per-host turn-off for S6 targeting [MACHINE_A, MACHINE_B]
  const turnOffRes = await consoleFn(post(`/c/${slug}/api/seasons`, {
    season: 's6',
    action: 'turn-off',
    scope: 'hosts',
    machineIds: [MACHINE_B.toUpperCase(), MACHINE_A],
    reasonEn: 'Scheduled S6 patch',
    reasonVi: 'Cập nhật S6 định kỳ',
    until: untilS6,
  }, headers), CTX);
  assert.equal(turnOffRes.status, 200);
  const turnOffBody = (await turnOffRes.json()) as { revision: number; audit: SeasonSwitchAuditEntry[] };
  assert.equal(turnOffBody.revision, 2);
  assert.equal(turnOffBody.audit.length, 1);
  assert.equal(turnOffBody.audit[0].deviceId, DEVICE_ID);
  assert.equal(turnOffBody.audit[0].season, 's6');
  assert.equal(turnOffBody.audit[0].action, 'turn-off');
  assert.equal(turnOffBody.audit[0].before, null);
  assert.deepEqual(turnOffBody.audit[0].after?.machineIds, [MACHINE_A, MACHINE_B]);

  // 2) Global emergency-stop for S9 with explicit confirmation
  const emergRes = await consoleFn(post(`/c/${slug}/api/seasons`, {
    season: 's9',
    action: 'emergency-stop',
    scope: 'global',
    reasonEn: 'Critical S9 rollback issue',
    reasonVi: 'Lỗi nghiêm trọng trên S9',
    until: null,
    confirmEmergencyStop: true,
  }, headers), CTX);
  assert.equal(emergRes.status, 200);
  const emergBody = (await emergRes.json()) as { revision: number; audit: SeasonSwitchAuditEntry[] };
  assert.equal(emergBody.revision, 3);
  assert.equal(emergBody.audit.length, 2);
  assert.equal(emergBody.audit[0].season, 's9');
  assert.equal(emergBody.audit[0].action, 'emergency-stop');
  assert.equal(emergBody.audit[0].after?.scope, 'global');
  assert.equal(emergBody.audit[0].after?.mode, 'emergency-stop');

  // Verify featurePolicy preserves globalDisable and seasonSwitches across feature-policy updates
  await saveFeaturePolicy(store, { globalDisable: ['directory', 'scale-bots'] });
  const cfgAfter = await readFeaturePolicy(store);
  assert.equal(cfgAfter.revision, 4);
  assert.ok(cfgAfter.seasonSwitches.s6 && cfgAfter.seasonSwitches.s9);

  // Verify per-host delivery & strict non-leakage
  const pems = await licenceKeys(store);
  const policyA = await buildSignedFeaturePolicy(store, MACHINE_A, []);
  const policyB = await buildSignedFeaturePolicy(store, MACHINE_B, []);
  const policyC = await buildSignedFeaturePolicy(store, MACHINE_C, []);
  const policyLegacy = await buildSignedFeaturePolicy(store, 'ff00ee11dd22cc33', [], new Date(), undefined, { restrict: LEGACY_A });
  assert.equal(verifySignedFeaturePolicy(policyA, pems), true);
  assert.equal(verifySignedFeaturePolicy(policyB, pems), true);
  assert.equal(verifySignedFeaturePolicy(policyC, pems), true);
  assert.equal(verifySignedFeaturePolicy(policyLegacy, pems), true);

  // A gets S6 (ONLY [A], never B!) + global S9; updatedBy never leaks DEVICE_ID
  assert.deepEqual(policyA.seasonSwitches?.map((s) => s.season), ['s6', 's9']);
  assert.equal(policyA.seasonSwitches![0].mode, 'turn-off');
  assert.equal(policyA.seasonSwitches![0].emergencyStop, false);
  assert.equal(policyA.seasonSwitches![0].scope, 'hosts');
  assert.deepEqual(policyA.seasonSwitches![0].machineIds, [MACHINE_A]);
  assert.equal(policyA.seasonSwitches![0].updatedBy, SIGNED_SEASON_ACTOR);
  assert.equal(JSON.stringify(policyA).includes(MACHINE_B), false, 'must never leak host B ID to host A');
  assert.equal(JSON.stringify(policyA).includes(DEVICE_ID), false, 'must never leak console device ID to hosts');
  assert.equal(policyA.seasonSwitches![1].mode, 'emergency-stop');
  assert.equal(policyA.seasonSwitches![1].emergencyStop, true);
  assert.equal(policyA.seasonSwitches![1].scope, 'global');
  assert.deepEqual(policyA.seasonSwitches![1].machineIds, []);
  assert.deepEqual(policyA.globalDisable, ['directory', 'scale-bots']);

  // B gets S6 (ONLY [B], never A!) + global S9
  assert.deepEqual(policyB.seasonSwitches?.map((s) => s.season), ['s6', 's9']);
  assert.deepEqual(policyB.seasonSwitches![0].machineIds, [MACHINE_B]);
  assert.equal(JSON.stringify(policyB).includes(MACHINE_A), false, 'must never leak host A ID to host B');

  // C is NOT on S6 list -> only global S9, zero leakage of A or B
  assert.deepEqual(policyC.seasonSwitches?.map((s) => s.season), ['s9']);
  assert.equal(JSON.stringify(policyC).includes(MACHINE_A), false);
  assert.equal(JSON.stringify(policyC).includes(MACHINE_B), false);

  // Legacy machine restrictive matching: target LEGACY_A -> matched host sees ONLY its own new machine ID
  await saveSeasonSwitchWithAudit(store, {
    season: 'arena',
    action: 'turn-off',
    scope: 'hosts',
    machineIds: [LEGACY_A],
    reasonEn: 'Arena test',
    reasonVi: 'Thử nghiệm Arena',
    until: null,
  }, DEVICE_ID);
  const policyMigrated = await buildSignedFeaturePolicy(store, MACHINE_C, [], new Date(), undefined, { restrict: LEGACY_A });
  assert.equal(verifySignedFeaturePolicy(policyMigrated, pems), true);
  const arenaSw = policyMigrated.seasonSwitches?.find((s) => s.season === 'arena');
  assert.ok(arenaSw);
  assert.deepEqual(arenaSw.machineIds, [MACHINE_C]);
  assert.equal(JSON.stringify(policyMigrated).includes(LEGACY_A), false, 'must never leak legacy ID in delivered claim');
  assert.equal(policyLegacy.seasonSwitches?.some((s) => s.season === 'arena'), false);

  // "until" auto-expiry: at and after untilS6, S6 automatically disappears from delivered claims & console marks expired
  const afterExpiry = new Date(Date.parse(untilS6));
  const afterPolicyA = await buildSignedFeaturePolicy(store, MACHINE_A, [], afterExpiry);
  assert.equal(verifySignedFeaturePolicy(afterPolicyA, pems, afterExpiry), true);
  assert.deepEqual(afterPolicyA.seasonSwitches?.map((s) => s.season), ['s9']);
  const consoleAtExpiry = buildConsoleSeasonView(await readFeaturePolicy(store), afterExpiry);
  const s6View = consoleAtExpiry.find((r) => r.season === 's6')!;
  assert.equal(s6View.active, false);
  assert.equal(s6View.expired, true);

  // Update S9 from emergency-stop -> turn-on (clears rule, audit records before & after)
  const turnOnRes = await consoleFn(post(`/c/${slug}/api/seasons`, {
    season: 's9',
    action: 'turn-on',
  }, headers), CTX);
  assert.equal(turnOnRes.status, 200);
  const auditAll = await listSeasonSwitchAuditSafe(store, 20);
  assert.equal(auditAll.length, 4);
  assert.equal(auditAll[0].season, 's9');
  assert.equal(auditAll[0].action, 'turn-on');
  assert.equal(auditAll[0].before?.mode, 'emergency-stop');
  assert.equal(auditAll[0].after, null);
  assert.equal(store.data.has(SEASON_SWITCH_AUDIT_KEY), true);

  // Turn back on delivers seasonSwitches: [] cleanly for unaffected hosts
  const clearedC = await buildSignedFeaturePolicy(store, MACHINE_C, [], afterExpiry);
  assert.equal(verifySignedFeaturePolicy(clearedC, pems, afterExpiry), true);
  assert.deepEqual(clearedC.seasonSwitches, []);

  // Re-check evaluateSeasonSwitches honors exact boundary
  const beforeExpiry = new Date(Date.parse(untilS6) - 1);
  assert.equal(evaluateSeasonSwitches(await readFeaturePolicy(store), MACHINE_A, beforeExpiry).some((s) => s.season === 's6'), true);
  assert.equal(evaluateSeasonSwitches(await readFeaturePolicy(store), MACHINE_A, afterExpiry).some((s) => s.season === 's6'), false);
});

test('signed policy verification rejects tampering/unsigned/wrong-key and accepts legacy pre-i335 policies', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  const pems = await licenceKeys(store);
  const wrongKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();

  await saveSeasonSwitchWithAudit(store, {
    season: 's6',
    action: 'emergency-stop',
    scope: 'hosts',
    machineIds: [MACHINE_A],
    reasonEn: 'Hotfix',
    reasonVi: 'Vá lỗi nóng',
    until: futureIso(12),
  }, DEVICE_ID);

  const valid = await buildSignedFeaturePolicy(store, MACHINE_A, []);
  assert.equal(verifySignedFeaturePolicy(valid, pems), true);
  assert.equal(verifySignedFeaturePolicy(valid, [wrongKey]), false);

  // Unsigned (missing payload/signature) rejected
  assert.equal(verifySignedFeaturePolicy({ ...valid, payload: undefined }, pems), false);
  assert.equal(verifySignedFeaturePolicy({ ...valid, signature: undefined }, pems), false);

  // Outer-envelope tampering rejected on every field
  const origSw = valid.seasonSwitches![0];
  for (const mutated of [
    { ...origSw, mode: 'turn-off' as const, emergencyStop: false },
    { ...origSw, emergencyStop: false },
    { ...origSw, scope: 'global' as const, machineIds: [] },
    { ...origSw, machineIds: [MACHINE_A, MACHINE_B] },
    { ...origSw, machineIds: [MACHINE_B] },
    { ...origSw, reasonEn: 'Tampered' },
    { ...origSw, reasonVi: 'Đã sửa' },
    { ...origSw, until: null },
    { ...origSw, updatedBy: 'attacker' },
  ]) {
    assert.equal(verifySignedFeaturePolicy({ ...valid, seasonSwitches: [mutated] }, pems), false);
  }
  assert.equal(verifySignedFeaturePolicy({ ...valid, seasonSwitches: [] }, pems), false);

  // Backwards compatibility: pre-i335 signed policy without seasonSwitches property still verifies
  const now = new Date();
  const legacyClaims = {
    version: 1 as const,
    machine: MACHINE_A,
    enforceFeatureGates: false,
    globalDisable: ['directory'],
    enabledFeatures: ['payments-vip'],
    disabledFeatures: ['directory'],
    revision: 7,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 14 * 86_400_000).toISOString(),
  };
  const payloadBytes = Buffer.from(JSON.stringify(legacyClaims), 'utf8');
  const signature = signPayload(FEATURE_POLICY_DOMAIN, payloadBytes, privatePem(makeKey));
  const legacyEnvelope: SignedFeaturePolicy = {
    ...legacyClaims,
    payload: payloadBytes.toString('base64'),
    signature,
  };
  assert.equal(verifySignedFeaturePolicy(legacyEnvelope, pems, now), true);
  // Mismatched presence (outer has seasonSwitches, signed claims do not) rejected
  assert.equal(verifySignedFeaturePolicy({ ...legacyEnvelope, seasonSwitches: [] }, pems, now), false);
});

test('seasonSwitches delivered end-to-end via /api/setup, /api/weekly, /api/update-check, and /api/licence', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  const pems = await licenceKeys(store);

  await saveSeasonSwitchWithAudit(store, {
    season: 'classic',
    action: 'turn-off',
    scope: 'hosts',
    machineIds: [MACHINE_A],
    reasonEn: 'Classic maintenance',
    reasonVi: 'Bảo trì Classic',
    until: futureIso(6),
  }, DEVICE_ID);

  // 1) /api/setup
  const setupA = await (await setupFn(post('/api/setup', {
    machine: MACHINE_A,
    system: { os: 'Windows', arch: 'x64', cpu: 'x', cores: 4, ramGb: 16, freeDiskGb: 50, dotnet: '8' },
    game: { name: 'Alpha', servers: [1], seasons: ['s6', 'classic'], publicAddress: 'a.example', language: 'en' },
    host: { name: 'A', contact: '' },
  }), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(setupA.featurePolicy, pems), true);
  assert.deepEqual(setupA.featurePolicy.seasonSwitches?.map((s) => s.season), ['classic']);

  const setupB = await (await setupFn(post('/api/setup', {
    machine: MACHINE_B,
    system: { os: 'Windows', arch: 'x64', cpu: 'x', cores: 4, ramGb: 16, freeDiskGb: 50, dotnet: '8' },
    game: { name: 'Beta', servers: [1], seasons: ['s6', 'classic'], publicAddress: 'b.example', language: 'en' },
    host: { name: 'B', contact: '' },
  }), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(setupB.featurePolicy, pems), true);
  assert.deepEqual(setupB.featurePolicy.seasonSwitches, []);
  assert.equal(JSON.stringify(setupB.featurePolicy).includes(MACHINE_A), false);

  // 2) /api/update-check
  const updA = await (await updateCheckFn(post('/api/update-check', { machineId: MACHINE_A, buildStamp: '1.0.8' }), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(updA.featurePolicy, pems), true);
  assert.deepEqual(updA.featurePolicy.seasonSwitches?.map((s) => s.season), ['classic']);

  // 3) /api/weekly
  const wkA = await (await weeklyFn(post('/api/weekly', {
    machine: MACHINE_A,
    version: '1.0.8',
    os: 'Windows',
    uptimeHours: 10,
    players: { peak: 5, limit: 10, accounts: 5, characters: 5, online: 2, graceStarted: null },
    health: { crashes: 0, errors: 0, integrity: 'ok' },
    features: { season9: false, arena: false, classic: true, expRate: 1, dropRate: 1, plugins: [] },
    game: { name: 'Alpha' },
    host: { name: 'A', contact: '' },
    bugs: [],
  }), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(wkA.featurePolicy, pems), true);
  assert.deepEqual(wkA.featurePolicy.seasonSwitches?.map((s) => s.season), ['classic']);

  // 4) /api/licence
  const token = 't'.repeat(32);
  await reportFn(post('/api/request', { machine: MACHINE_A, name: 'Alpha', players: 10, token }), CTX);
  const reqId = Array.from(store.data.keys()).find((k) => k.startsWith('requests/'))!.split('/')[1];
  const pollA = await (await reportFn(post('/api/licence', { machine: MACHINE_A, request: reqId, token }), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(pollA.featurePolicy, pems), true);
  assert.deepEqual(pollA.featurePolicy.seasonSwitches?.map((s) => s.season), ['classic']);
});

test('console Seasons UI renders EN/VI, searches host picker, confirms emergency stop via dialog, and renders XSS-safe audit', async () => {
  const html = consolePage('/c/test-console-slug-1234');
  assert.doesNotMatch(html, /github\.com|githubusercontent\.com|github\.io/i);
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim());
  assert.ok(scripts.length >= 1);
  for (const s of scripts) assert.doesNotThrow(() => new vm.Script(s));

  class FakeEl {
    tagName: string;
    attrs: Record<string, string> = {};
    children: Array<FakeEl | string> = [];
    listeners: Record<string, Array<(e: unknown) => unknown>> = {};
    value = '';
    textContent = '';
    hidden = false;
    checked = false;
    disabled = false;
    style = '';
    parentElement: FakeEl | null = null;
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    setAttribute(k: string, v: string) {
      this.attrs[k] = String(v);
      if (k === 'value') this.value = String(v);
    }
    getAttribute(k: string) { return this.attrs[k] ?? null; }
    addEventListener(ev: string, fn: (e: unknown) => unknown) { (this.listeners[ev] ??= []).push(fn); }
    append(...kids: Array<FakeEl | string>) {
      for (const kid of kids) {
        if (kid && typeof kid === 'object') kid.parentElement = this;
        this.children.push(kid);
      }
    }
    replaceChildren(...kids: Array<FakeEl | string>) { this.children = []; this.append(...kids); }
    focus() {}
    querySelectorAll() { return []; }
    textTree(): string {
      return [this.textContent, ...this.children.map((c) => (typeof c === 'string' ? c : c.textTree()))].filter(Boolean).join(' ');
    }
    findAll(pred: (el: FakeEl) => boolean): FakeEl[] {
      const out: FakeEl[] = [];
      if (pred(this)) out.push(this);
      for (const c of this.children) if (c instanceof FakeEl) out.push(...c.findAll(pred));
      return out;
    }
  }

  const byId = new Map<string, FakeEl>();
  for (const id of ['lang', 'logout', 'login', 'setup', 'setup-done', 'menu', 'tabs', 'view-title', 'view', 'queue-actions', 'reload', 'app', 'password', 'code', 'code-row', 'footer-keys-link', 'console-footer']) {
    byId.set(id, new FakeEl('div'));
  }

  const apiCalls: Array<{ action: string; body: unknown }> = [];
  const sampleRules = [
    { season: 's6', active: false, expired: false, rule: null },
    { season: 's9', active: false, expired: false, rule: null },
    { season: 'arena', active: false, expired: false, rule: null },
    { season: 'classic', active: false, expired: false, rule: null },
  ];
  const sampleAudit = [{
    timestamp: '2026-12-21T05:00:00.000Z',
    deviceId: 'dev-1',
    season: 's6',
    action: 'turn-off',
    revision: 1,
    before: null,
    after: {
      season: 's6', mode: 'turn-off', scope: 'global', machineIds: [],
      reasonEn: '<img src=x onerror=alert(1)>', reasonVi: 'Bảo trì',
      until: null, updatedAt: '2026-12-21T05:00:00.000Z', updatedBy: 'dev-1',
    },
  }];

  const ctx: Record<string, unknown> = {
    document: {
      documentElement: { lang: 'en' },
      visibilityState: 'hidden',
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: (id: string) => byId.get(id) ?? new FakeEl('div'),
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    window: { scrollY: 0, scrollTo: () => {}, addEventListener: () => {} },
    navigator: {},
    localStorage: { getItem: () => 'en', setItem: () => {} },
    location: { hash: '', origin: 'https://hnmo.au' },
    fetch: async (url: string, init?: { body?: string }) => {
      const action = String(url).split('/api/')[1];
      const body = init?.body ? JSON.parse(init.body) : undefined;
      apiCalls.push({ action, body });
      if (action === 'status') return { ok: true, status: 200, json: async () => ({ configured: true }) };
      if (action === 'seasons') {
        if (body?.action === 'turn-off' || body?.action === 'emergency-stop') {
          const rule = {
            season: body.season, mode: body.action, scope: body.scope, machineIds: body.machineIds,
            reasonEn: body.reasonEn, reasonVi: body.reasonVi, until: body.until,
            updatedAt: '2026-12-21T05:10:00.000Z', updatedBy: 'dev-1',
          };
          return {
            ok: true, status: 200, json: async () => ({
              ok: true, seasons: ['s6', 's9', 'arena', 'classic'], revision: 2, updatedAt: rule.updatedAt,
              rules: sampleRules.map((r) => (r.season === body.season ? { season: r.season, active: true, expired: false, rule } : r)),
              audit: sampleAudit,
            }),
          };
        }
        return {
          ok: true, status: 200, json: async () => ({
            seasons: ['s6', 's9', 'arena', 'classic'], revision: 1, updatedAt: '2026-12-21T05:00:00.000Z',
            rules: sampleRules, audit: sampleAudit,
          }),
        };
      }
      if (action === 'state') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            today: '2026-12-21',
            requests: [],
            licences: [],
            devices: [],
            pendingBugs: 0,
            featurePolicy: { revision: 1, updatedAt: '2026-12-21T05:00:00.000Z', seasonSwitches: {} },
            hosts: [
              { machine: MACHINE_A, lastSeen: '2026-12-21T00:00:00Z', test: false, latest: { version: '1.0.8', game: { name: 'MU Alpha' }, host: { name: 'Alice' }, features: { season9: true, arena: false, classic: false } } },
              { machine: MACHINE_B, lastSeen: '2026-12-21T00:00:00Z', test: false, latest: { version: '1.0.8', game: { name: 'MU Beta' }, host: { name: 'Bob' }, features: { season9: false, arena: true, classic: true } } },
            ],
            setups: [],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    Intl, URLSearchParams, confirm: () => false, setTimeout: () => 0, CSS: { escape: (x: string) => x }, Date, console,
  };
  vm.createContext(ctx);
  vm.runInContext(scripts[0], ctx);

  assert.equal(vm.runInContext("tabButtons.has('seasons')", ctx), true);
  vm.runInContext(`
    state = {
      today: '2026-12-21',
      requests: [], licences: [], devices: [], pendingBugs: 0,
      featurePolicy: { revision: 1, updatedAt: '2026-12-21T05:00:00.000Z', seasonSwitches: {} },
      hosts: [
        { machine: '${MACHINE_A}', lastSeen: '2026-12-21T00:00:00Z', test: false, latest: { version: '1.0.8', game: { name: 'MU Alpha' }, host: { name: 'Alice' }, features: { season9: true, arena: false, classic: false } } },
        { machine: '${MACHINE_B}', lastSeen: '2026-12-21T00:00:00Z', test: false, latest: { version: '1.0.8', game: { name: 'MU Beta' }, host: { name: 'Bob' }, features: { season9: false, arena: true, classic: true } } },
      ],
      setups: [],
    };
  `, ctx);

  const seasonsView = vm.runInContext('VIEWS.seasons()', ctx) as FakeEl;
  await new Promise((r) => setImmediate(r));
  const enText = seasonsView.textTree();
  assert.match(enText, /Season 6\.3 \(s6\)/);
  assert.match(enText, /Season 9 \(s9\)/);
  assert.match(enText, /Arena \(arena\)/);
  assert.match(enText, /Classic 0\.97d \(classic\)/);
  assert.match(enText, /<img src=x onerror=alert\(1\)>/);
  assert.equal(seasonsView.findAll((n) => n.tagName === 'IMG').length, 0);

  // Blank EN/VI client-side validation on S9 card does NOT call API
  const s9Card = seasonsView.findAll((n) => n.attrs['data-season'] === 's9')[0];
  const s9TurnOff = s9Card.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Turn off')[0];
  await (s9TurnOff.listeners.click ?? [])[0]?.({});
  assert.equal(apiCalls.filter((c) => c.action === 'seasons' && c.body).length, 0);
  assert.match(s9Card.textTree(), /Enter a non-empty English reason/);

  // Turn off submits directly without confirmation dialog
  const s9Inputs = s9Card.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  s9Inputs[0].value = 'S9 maintenance';
  s9Inputs[1].value = 'Bảo trì S9';
  await (s9TurnOff.listeners.click ?? [])[0]?.({});
  const turnOffPost = apiCalls.find((c) => c.action === 'seasons' && (c.body as { action?: string } | undefined)?.action === 'turn-off');
  assert.ok(turnOffPost);
  assert.deepEqual(turnOffPost.body, {
    season: 's9',
    action: 'turn-off',
    scope: 'global',
    machineIds: [],
    reasonEn: 'S9 maintenance',
    reasonVi: 'Bảo trì S9',
    until: null,
  });

  // Turn back on button appears on active S9 card and calls action: 'turn-on'
  const s9AfterTurnOff = seasonsView.findAll((n) => n.attrs['data-season'] === 's9')[0];
  const turnOnBtn = s9AfterTurnOff.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Turn back on')[0];
  assert.ok(turnOnBtn, 'Turn back on button must appear when rule exists');
  await (turnOnBtn.listeners.click ?? [])[0]?.({});
  const turnOnPost = apiCalls.find((c) => c.action === 'seasons' && (c.body as { action?: string } | undefined)?.action === 'turn-on');
  assert.ok(turnOnPost);
  assert.deepEqual(turnOnPost.body, { season: 's9', action: 'turn-on' });

  // Scope switch to selected hosts + search host picker
  const s6Card = seasonsView.findAll((n) => n.attrs['data-season'] === 's6')[0];
  const scopeSelect = s6Card.findAll((n) => n.tagName === 'SELECT')[0];
  scopeSelect.value = 'hosts';
  (scopeSelect.listeners.change ?? [])[0]?.({});
  const searchInput = s6Card.findAll((n) => n.tagName === 'INPUT' && n.attrs.type === 'search')[0];
  searchInput.value = 'beta';
  (searchInput.listeners.input ?? [])[0]?.({});
  const checkboxes = s6Card.findAll((n) => n.tagName === 'INPUT' && n.attrs.type === 'checkbox');
  assert.equal(checkboxes.length, 1);
  checkboxes[0].checked = true;
  (checkboxes[0].listeners.change ?? [])[0]?.({});

  // Fill EN + VI reasons and click Emergency stop -> dialog opens (API NOT called yet!)
  const textInputs = s6Card.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  textInputs[0].value = 'Emergency patch';
  textInputs[1].value = 'Vá khẩn cấp';
  const emergencyBtn = s6Card.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Emergency stop')[0];
  (emergencyBtn.listeners.click ?? [])[0]?.({});

  const dialog = seasonsView.findAll((n) => n.attrs.role === 'dialog')[0];
  assert.ok(dialog, 'Emergency stop must open explicit role="dialog" confirmation');
  assert.equal(dialog.attrs['aria-modal'], 'true');
  assert.match(dialog.textTree(), /graceful stop/);
  assert.equal(apiCalls.filter((c) => c.action === 'seasons' && (c.body as { action?: string } | undefined)?.action === 'emergency-stop').length, 0);

  // Cancel closes dialog without calling API
  const cancelBtn = dialog.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Cancel')[0];
  (cancelBtn.listeners.click ?? [])[0]?.({});
  assert.equal(seasonsView.findAll((n) => n.attrs.role === 'dialog').length, 0);
  assert.equal(apiCalls.filter((c) => c.action === 'seasons' && (c.body as { action?: string } | undefined)?.action === 'emergency-stop').length, 0);

  // Re-open Emergency stop dialog and Confirm -> calls API with confirmEmergencyStop: true
  (emergencyBtn.listeners.click ?? [])[0]?.({});
  const dialog2 = seasonsView.findAll((n) => n.attrs.role === 'dialog')[0];
  const confirmBtn = dialog2.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Confirm emergency stop')[0];
  await (confirmBtn.listeners.click ?? [])[0]?.({});
  const postCall = apiCalls.find((c) => c.action === 'seasons' && (c.body as { action?: string } | undefined)?.action === 'emergency-stop');
  assert.ok(postCall);
  assert.deepEqual(postCall.body, {
    season: 's6',
    action: 'emergency-stop',
    scope: 'hosts',
    machineIds: [MACHINE_B],
    reasonEn: 'Emergency patch',
    reasonVi: 'Vá khẩn cấp',
    until: null,
    confirmEmergencyStop: true,
  });

  // Vietnamese mode renders translated labels
  vm.runInContext("lang = 'vi';", ctx);
  const viView = vm.runInContext('VIEWS.seasons()', ctx) as FakeEl;
  await new Promise((r) => setImmediate(r));
  const viText = viView.textTree();
  assert.match(viText, /Công tắc bật\/tắt Season từ xa/);
  assert.match(viText, /Dừng khẩn cấp/);
  assert.match(viText, /Nhật ký thay đổi công tắc season/);
});
