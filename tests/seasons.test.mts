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
  GENERIC_RESTRICTED_REASON_EN,
  GENERIC_RESTRICTED_REASON_VI,
  listSeasonSwitchAuditSafe,
  MAX_PENDING_SEASON_AUDIT,
  MAX_PENDING_SEASON_AUDIT_BYTES,
  MAX_SEASON_MACHINE_IDS,
  MAX_SEASON_SWITCH_AUDIT,
  normalizeSeasonSwitches,
  parseIsoUtcTimestamp,
  readFeaturePolicy,
  readSeasonSwitchAuditWithStatus,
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

  // GET /api/features enforces X-Console + trusted device matching session.d and NEVER leaks seasonSwitches/updatedBy
  await saveSeasonSwitchWithAudit(store, {
    season: 's6', action: 'turn-off', scope: 'hosts', machineIds: [MACHINE_A],
    reasonEn: 'Private reason', reasonVi: 'Lý do riêng', until: null,
  }, DEVICE_ID);
  assert.equal((await consoleFn(get(`/c/${slug}/api/features`, { Cookie: trustedBoth }), CTX)).status, 403);
  assert.equal((await consoleFn(get(`/c/${slug}/api/features`, { Cookie: sessionOnly, 'X-Console': '1' }), CTX)).status, 403);
  assert.equal((await consoleFn(get(`/c/${slug}/api/features`, { Cookie: mismatched, 'X-Console': '1' }), CTX)).status, 403);
  const featGet = await consoleFn(get(`/c/${slug}/api/features`, { Cookie: trustedBoth, 'X-Console': '1' }), CTX);
  assert.equal(featGet.status, 200);
  const featText = await featGet.text();
  assert.equal(featText.includes('seasonSwitches'), false);
  assert.equal(featText.includes(DEVICE_ID), false);
  assert.equal(featText.includes('Private reason'), false);

  // POST /api/features-policy and /api/host-features require trusted device matching session.d and strip seasonSwitches/updatedBy
  assert.equal((await consoleFn(post(`/c/${slug}/api/features-policy`, { globalDisable: [] }, { Cookie: sessionOnly, 'X-Console': '1' }), CTX)).status, 403);
  assert.equal((await consoleFn(post(`/c/${slug}/api/features-policy`, { globalDisable: [] }, { Cookie: mismatched, 'X-Console': '1' }), CTX)).status, 403);
  assert.equal((await consoleFn(post(`/c/${slug}/api/host-features`, { machine: MACHINE_A, enable: ['payments-vip'], disable: [] }, { Cookie: sessionOnly, 'X-Console': '1' }), CTX)).status, 403);
  assert.equal((await consoleFn(post(`/c/${slug}/api/host-features`, { machine: MACHINE_A, enable: ['payments-vip'], disable: [] }, { Cookie: mismatched, 'X-Console': '1' }), CTX)).status, 403);
  const fpPost = await consoleFn(post(`/c/${slug}/api/features-policy`, { globalDisable: [] }, { Cookie: trustedBoth, 'X-Console': '1' }), CTX);
  assert.equal(fpPost.status, 200);
  assert.equal((await fpPost.text()).includes('seasonSwitches'), false);
  const hfPost = await consoleFn(post(`/c/${slug}/api/host-features`, { machine: MACHINE_A, enable: ['payments-vip'], disable: [] }, { Cookie: trustedBoth, 'X-Console': '1' }), CTX);
  assert.equal(hfPost.status, 200);
  assert.equal((await hfPost.text()).includes('seasonSwitches'), false);

  // GET /api/state rejects mismatched trusted device cookie AND strips seasonSwitches/updatedBy even for trusted device
  assert.equal((await consoleFn(get(`/c/${slug}/api/state`, { Cookie: mismatched, 'X-Console': '1' }), CTX)).status, 403);
  const stateOk = await consoleFn(get(`/c/${slug}/api/state`, { Cookie: trustedBoth, 'X-Console': '1' }), CTX);
  assert.equal(stateOk.status, 200);
  const stateText = await stateOk.text();
  assert.equal(stateText.includes('seasonSwitches'), false);
  assert.equal(stateText.includes('Private reason'), false);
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

  // Per-host scope requires valid non-empty machineIds and rejects >500 (including duplicates)
  const over500Dup = Array.from({ length: 501 }, () => MACHINE_A);
  for (const badIds of [undefined, [], ['not-a-hex-id'], [MACHINE_A, 'bad'], over500Dup]) {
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

  // Control, C1, and Unicode BiDi chars cleaned while preserving Vietnamese diacritics
  const now = new Date('2026-12-21T05:00:00.000Z');
  const parsed = validateSeasonSwitchInput({
    season: 'classic',
    action: 'turn-off',
    scope: 'global',
    machineIds: [MACHINE_A], // forced to [] when global
    reasonEn: '  Planned\u0007\u0085\u202e\nupgrade  ',
    reasonVi: '  Nâng cấp\u2066\tđịnh kỳ\u200f  ',
    until: '2026-12-22T17:00:00+11:00',
  }, now);
  assert.equal(parsed.ok, true);
  if (parsed.ok && parsed.input.action !== 'turn-on') {
    assert.deepEqual(parsed.input.machineIds, []);
    assert.equal(parsed.input.reasonEn, 'Planned upgrade');
    assert.equal(parsed.input.reasonVi, 'Nâng cấp định kỳ');
    assert.equal(parsed.input.until, '2026-12-22T06:00:00.000Z');
  }

  // Prototype pollution keys ignored safely by normalizeSeasonSwitches
  const polluted = JSON.parse('{"__proto__":{"season":"s6","mode":"turn-off","scope":"global","machineIds":[],"reasonEn":"x","reasonVi":"y","until":null,"updatedAt":"2026-12-21T05:00:00.000Z","updatedBy":"bad"},"constructor":{"polluted":true}}');
  assert.deepEqual(Object.keys(normalizeSeasonSwitches(polluted)), []);

  // Malformed raw machineIds (NUL, whitespace, >32 hex prefix, non-strings) strictly rejected
  const hex32 = 'abcdef0123456789abcdef0123456789';
  for (const badRawId of [
    `${MACHINE_A}\u0000`,
    `${MACHINE_A.slice(0, 8)}\u0000${MACHINE_A.slice(8)}`,
    ` ${MACHINE_A} `,
    `${hex32}z`,
    `${hex32}0`,
    12345,
  ]) {
    const res = await consoleFn(post(`/c/${slug}/api/seasons`, {
      season: 's6', action: 'turn-off', scope: 'hosts', machineIds: [badRawId], reasonEn: 'Maint', reasonVi: 'Bảo trì',
    }, headers), CTX);
    assert.equal(res.status, 400);
  }

  // Zero-width and invisible-only reasons rejected in EN & VI; embedded zero-width chars cleaned
  for (const invisible of ['\u200b', '\u200c\u200d\u2060', '\u200b\u200e\u202e\u2066\u2060', '\u0085\u0007']) {
    const resEn = await consoleFn(post(`/c/${slug}/api/seasons`, {
      season: 's6', action: 'turn-off', scope: 'global', reasonEn: invisible, reasonVi: 'Bảo trì',
    }, headers), CTX);
    assert.equal(resEn.status, 400);
    const resVi = await consoleFn(post(`/c/${slug}/api/seasons`, {
      season: 's6', action: 'turn-off', scope: 'global', reasonEn: 'Maint', reasonVi: invisible,
    }, headers), CTX);
    assert.equal(resVi.status, 400);
  }
  const zwClean = validateSeasonSwitchInput({
    season: 's6', action: 'turn-off', scope: 'global', machineIds: [],
    reasonEn: 'Hello\u200b\u200c\u200d\u2060World', reasonVi: 'Bảo\u200btrì\u2060S6', until: null,
  }, now);
  assert.equal(zwClean.ok, true);
  if (zwClean.ok && zwClean.input.action !== 'turn-on') {
    assert.equal(zwClean.input.reasonEn, 'Hello World');
    assert.equal(zwClean.input.reasonVi, 'Bảo trì S6');
  }

  // Stored normalizeSeasonSwitches drops malformed machineIds, caps >500 stored machineIds, and sanitizes updatedBy
  const over500Stored = Array.from({ length: MAX_SEASON_MACHINE_IDS + 10 }, (_, idx) => idx.toString(16).padStart(16, '0'));
  const normalizedCap = normalizeSeasonSwitches({
    s6: {
      season: 's6', mode: 'turn-off', scope: 'hosts',
      machineIds: over500Stored,
      reasonEn: 'Cap test', reasonVi: 'Kiểm tra giới hạn', until: null,
      updatedAt: '2026-12-21T05:00:00.000Z', updatedBy: 'dev\u0085\u202e\u200b-actor',
    },
    arena: {
      season: 'arena', mode: 'turn-off', scope: 'hosts',
      machineIds: [`${MACHINE_A}\u0000`, ` ${MACHINE_B} `, `${hex32}z`, MACHINE_C],
      reasonEn: 'Malformed drop', reasonVi: 'Loại ID sai', until: null,
      updatedAt: '2026-12-21T05:00:00.000Z', updatedBy: 'dev-ok',
    },
    s9: {
      season: 's9', mode: 'turn-off', scope: 'global', machineIds: [],
      reasonEn: 'Actor test', reasonVi: 'Kiểm tra tác nhân', until: null,
      updatedAt: '2026-12-21T05:00:00.000Z', updatedBy: '\u0085\u202e\u200b\u2060',
    },
  });
  assert.equal(normalizedCap.s6?.machineIds.length, MAX_SEASON_MACHINE_IDS);
  assert.equal(normalizedCap.s6?.updatedBy, 'dev-actor');
  assert.deepEqual(normalizedCap.arena?.machineIds, [MACHINE_C]);
  assert.equal(normalizedCap.s9?.updatedBy, 'unknown');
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

  // Legacy machine matching: unauthenticated restrict substitutes generic reasons; verified grant returns real reasons
  await saveSeasonSwitchWithAudit(store, {
    season: 'arena',
    action: 'turn-off',
    scope: 'hosts',
    machineIds: [LEGACY_A],
    reasonEn: 'Secret Arena reason',
    reasonVi: 'Lý do Arena riêng',
    until: null,
  }, DEVICE_ID);
  const policyMigrated = await buildSignedFeaturePolicy(store, MACHINE_C, [], new Date(), undefined, { restrict: LEGACY_A });
  assert.equal(verifySignedFeaturePolicy(policyMigrated, pems), true);
  const arenaSw = policyMigrated.seasonSwitches?.find((s) => s.season === 'arena');
  assert.ok(arenaSw);
  assert.deepEqual(arenaSw.machineIds, [MACHINE_C]);
  assert.equal(arenaSw.reasonEn, GENERIC_RESTRICTED_REASON_EN);
  assert.equal(arenaSw.reasonVi, GENERIC_RESTRICTED_REASON_VI);
  assert.equal(JSON.stringify(policyMigrated).includes('Secret Arena reason'), false, 'must not leak reasonEn on unauthenticated legacy.restrict');
  assert.equal(JSON.stringify(policyMigrated).includes('Lý do Arena riêng'), false, 'must not leak reasonVi on unauthenticated legacy.restrict');
  assert.equal(JSON.stringify(policyMigrated).includes(LEGACY_A), false, 'must never leak legacy ID in delivered claim');
  const policyGranted = await buildSignedFeaturePolicy(store, MACHINE_C, [], new Date(), undefined, { grant: LEGACY_A });
  assert.equal(verifySignedFeaturePolicy(policyGranted, pems), true);
  const arenaGranted = policyGranted.seasonSwitches?.find((s) => s.season === 'arena');
  assert.equal(arenaGranted?.reasonEn, 'Secret Arena reason');
  assert.equal(arenaGranted?.reasonVi, 'Lý do Arena riêng');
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
  assert.deepEqual(await listSeasonSwitchAuditSafe(store, 0), []);
  assert.deepEqual(await listSeasonSwitchAuditSafe(store, -5), []);
  const auditAll = await listSeasonSwitchAuditSafe(store, 20);
  assert.equal(auditAll.length, 4);
  assert.equal(auditAll[0].season, 's9');
  assert.equal(auditAll[0].action, 'turn-on');
  assert.equal(auditAll[0].before?.mode, 'emergency-stop');
  assert.equal(auditAll[0].after, null);
  assert.equal(store.data.has(SEASON_SWITCH_AUDIT_KEY), true);

  // Pending audit recovery: simulate crash after config/features committed before audit/season-switches write
  const cfgRaw = (await store.get('config/features', { type: 'json' })) as Record<string, unknown>;
  const recoveredEntry: SeasonSwitchAuditEntry = {
    timestamp: '2026-12-21T06:00:00.000Z',
    deviceId: 'dev-recovery',
    season: 'classic',
    action: 'turn-off',
    revision: 99,
    before: null,
    after: {
      season: 'classic', mode: 'turn-off', scope: 'global', machineIds: [],
      reasonEn: 'Recovered audit', reasonVi: 'Khôi phục nhật ký', until: null,
      updatedAt: '2026-12-21T06:00:00.000Z', updatedBy: 'dev-recovery',
    },
  };
  await store.setJSON('config/features', { ...cfgRaw, pendingSeasonAudit: [recoveredEntry, recoveredEntry] });
  const recoveredList = await listSeasonSwitchAuditSafe(store, 20);
  assert.equal(recoveredList[0].revision, 99);
  assert.equal(recoveredList.filter((e) => e.revision === 99).length, 1, 'pending audit flush must deduplicate');
  const clearedRaw = (await store.get('config/features', { type: 'json' })) as Record<string, unknown>;
  assert.equal(clearedRaw.pendingSeasonAudit, undefined, 'pendingSeasonAudit must be cleared after flush');

  // Audit log caps cleanly at MAX_SEASON_SWITCH_AUDIT (100)
  const manyEntries = Array.from({ length: MAX_SEASON_SWITCH_AUDIT + 5 }, (_, idx) => ({
    ...recoveredEntry,
    revision: 200 + idx,
    timestamp: new Date(Date.parse('2026-12-21T06:00:00.000Z') + idx * 1000).toISOString(),
  }));
  await store.setJSON('config/features', { ...clearedRaw, pendingSeasonAudit: manyEntries.slice(0, 10) });
  await store.setJSON(SEASON_SWITCH_AUDIT_KEY, manyEntries.slice(10));
  const capped = await listSeasonSwitchAuditSafe(store, 200);
  assert.equal(capped.length, MAX_SEASON_SWITCH_AUDIT);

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
    { ...origSw, season: 's9' as const },
    { ...origSw, mode: 'turn-off' as const, emergencyStop: false },
    { ...origSw, emergencyStop: false },
    { ...origSw, scope: 'global' as const, machineIds: [] },
    { ...origSw, machineIds: [MACHINE_A, MACHINE_B] },
    { ...origSw, machineIds: [MACHINE_B] },
    { ...origSw, reasonEn: 'Tampered' },
    { ...origSw, reasonVi: 'Đã sửa' },
    { ...origSw, until: null },
    { ...origSw, updatedAt: '2026-12-21T00:00:00.000Z' },
    { ...origSw, updatedBy: 'attacker' },
  ]) {
    assert.equal(verifySignedFeaturePolicy({ ...valid, seasonSwitches: [mutated] }, pems), false);
  }
  assert.equal(verifySignedFeaturePolicy({ ...valid, seasonSwitches: [] }, pems), false);
  assert.equal(verifySignedFeaturePolicy({ ...valid, seasonSwitches: null as unknown as [] }, pems), false);
  assert.equal(verifySignedFeaturePolicy({ ...valid, machine: MACHINE_B }, pems), false);

  // Directly signed malformed claims (duplicate season, non-canonical until, BiDi/control chars, updatedBy !== 'owner') rejected
  const now = new Date();
  const baseClaims = {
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
  const signEnvelope = (claims: Record<string, unknown>): SignedFeaturePolicy => {
    const pb = Buffer.from(JSON.stringify(claims), 'utf8');
    return {
      ...(claims as unknown as SignedFeaturePolicy),
      payload: pb.toString('base64'),
      signature: signPayload(FEATURE_POLICY_DOMAIN, pb, privatePem(makeKey)),
    };
  };
  assert.equal(verifySignedFeaturePolicy(signEnvelope({ ...baseClaims, seasonSwitches: [origSw, origSw] }), pems, now), false);
  assert.equal(verifySignedFeaturePolicy(signEnvelope({ ...baseClaims, seasonSwitches: [{ ...origSw, until: '2026-12-22T17:00:00+11:00' }] }), pems, now), false);
  assert.equal(verifySignedFeaturePolicy(signEnvelope({ ...baseClaims, seasonSwitches: [{ ...origSw, updatedAt: '2026-12-21T05:00:00Z' }] }), pems, now), false);
  assert.equal(verifySignedFeaturePolicy(signEnvelope({ ...baseClaims, seasonSwitches: [{ ...origSw, reasonEn: 'Bad\u202eText' }] }), pems, now), false);
  assert.equal(verifySignedFeaturePolicy(signEnvelope({ ...baseClaims, seasonSwitches: [{ ...origSw, reasonVi: 'Xấu\u0085chữ' }] }), pems, now), false);
  assert.equal(verifySignedFeaturePolicy(signEnvelope({ ...baseClaims, seasonSwitches: [{ ...origSw, reasonEn: 'Zero\u200bWidth' }] }), pems, now), false);
  assert.equal(verifySignedFeaturePolicy(signEnvelope({ ...baseClaims, seasonSwitches: [{ ...origSw, reasonVi: 'Ẩn\u2060ký tự' }] }), pems, now), false);
  assert.equal(verifySignedFeaturePolicy(signEnvelope({ ...baseClaims, seasonSwitches: [{ ...origSw, updatedBy: 'dev-1' }] }), pems, now), false);

  // Backwards compatibility: pre-i335 signed policy without seasonSwitches property still verifies
  const legacyEnvelope = signEnvelope(baseClaims);
  assert.equal(verifySignedFeaturePolicy(legacyEnvelope, pems, now), true);
  // Mismatched presence (outer has seasonSwitches, signed claims do not; and claims has [] vs outer undefined) rejected
  assert.equal(verifySignedFeaturePolicy({ ...legacyEnvelope, seasonSwitches: [] }, pems, now), false);
  const claimsWithEmpty = signEnvelope({ ...baseClaims, seasonSwitches: [] });
  assert.equal(verifySignedFeaturePolicy({ ...claimsWithEmpty, seasonSwitches: undefined }, pems, now), false);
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

  // 2) /api/update-check (preserved base fields + non-leakage on off-list host)
  await saveFeaturePolicy(store, { enforceFeatureGates: false, globalDisable: ['directory'] });
  const updA = await (await updateCheckFn(post('/api/update-check', { machineId: MACHINE_A, buildStamp: '1.0.8' }), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(updA.featurePolicy, pems), true);
  assert.equal(updA.featurePolicy.enforceFeatureGates, false);
  assert.deepEqual(updA.featurePolicy.globalDisable, ['directory']);
  assert.equal(updA.featurePolicy.disabledFeatures.includes('directory'), true);
  assert.deepEqual(updA.featurePolicy.seasonSwitches?.map((s) => s.season), ['classic']);
  const updB = await (await updateCheckFn(post('/api/update-check', { machineId: MACHINE_B, buildStamp: '1.0.8' }), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(updB.featurePolicy, pems), true);
  assert.deepEqual(updB.featurePolicy.seasonSwitches, []);
  assert.equal(JSON.stringify(updB.featurePolicy).includes(MACHINE_A), false);

  // 3) /api/weekly (on-list + off-list non-leakage)
  const wkPayload = (machine: string, name: string) => ({
    machine,
    version: '1.0.8',
    os: 'Windows',
    uptimeHours: 10,
    players: { peak: 5, limit: 10, accounts: 5, characters: 5, online: 2, graceStarted: null },
    health: { crashes: 0, errors: 0, integrity: 'ok' },
    features: { season9: false, arena: false, classic: true, expRate: 1, dropRate: 1, plugins: [] },
    game: { name },
    host: { name, contact: '' },
    bugs: [],
  });
  const wkA = await (await weeklyFn(post('/api/weekly', wkPayload(MACHINE_A, 'Alpha')), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(wkA.featurePolicy, pems), true);
  assert.deepEqual(wkA.featurePolicy.globalDisable, ['directory']);
  assert.deepEqual(wkA.featurePolicy.seasonSwitches?.map((s) => s.season), ['classic']);
  const wkB = await (await weeklyFn(post('/api/weekly', wkPayload(MACHINE_B, 'Beta')), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(wkB.featurePolicy, pems), true);
  assert.deepEqual(wkB.featurePolicy.seasonSwitches, []);
  assert.equal(JSON.stringify(wkB.featurePolicy).includes(MACHINE_A), false);

  // 4) /api/licence (on-list + off-list non-leakage)
  const token = 't'.repeat(32);
  await reportFn(post('/api/request', { machine: MACHINE_A, name: 'Alpha', players: 10, token }), CTX);
  const reqIdA = Array.from(store.data.keys()).find((k) => k.startsWith('requests/'))!.split('/')[1];
  const pollA = await (await reportFn(post('/api/licence', { machine: MACHINE_A, request: reqIdA, token }), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(pollA.featurePolicy, pems), true);
  assert.deepEqual(pollA.featurePolicy.globalDisable, ['directory']);
  assert.deepEqual(pollA.featurePolicy.seasonSwitches?.map((s) => s.season), ['classic']);

  const tokenB = 'u'.repeat(32);
  await reportFn(post('/api/request', { machine: MACHINE_B, name: 'Beta', players: 10, token: tokenB }), CTX);
  const reqIdB = Array.from(store.data.keys()).find((k) => k.startsWith('requests/') && !k.endsWith(reqIdA))!.split('/')[1];
  const pollB = await (await reportFn(post('/api/licence', { machine: MACHINE_B, request: reqIdB, token: tokenB }), CTX)).json() as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(pollB.featurePolicy, pems), true);
  assert.deepEqual(pollB.featurePolicy.seasonSwitches, []);
  assert.equal(JSON.stringify(pollB.featurePolicy).includes(MACHINE_A), false);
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

  const asked: string[] = [];
  let answer = false;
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
    Intl, URLSearchParams, confirm: (text: string) => { asked.push(text); return answer; }, setTimeout: () => 0, CSS: { escape: (x: string) => x }, Date, console,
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
  assert.match(enText, /Season 6\.3/);
  assert.match(enText, /Season 9/);
  assert.match(enText, /Arena/);
  assert.match(enText, /Classic/);
  assert.doesNotMatch(enText, /\((s6|s9|arena|classic)\)/, 'seasons are named, never shown as codes');
  assert.match(enText, /<img src=x onerror=alert\(1\)>/);
  assert.equal(seasonsView.findAll((n) => n.tagName === 'IMG').length, 0);

  // Blank EN/VI client-side validation on S9 card does NOT call API
  const s9Card = seasonsView.findAll((n) => n.attrs['data-season'] === 's9')[0];
  const s9TurnOff = s9Card.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Turn off')[0];
  await (s9TurnOff.listeners.click ?? [])[0]?.({});
  assert.equal(apiCalls.filter((c) => c.action === 'seasons' && c.body).length, 0);
  assert.match(s9Card.textTree(), /Enter a non-empty English reason/);

  // Turn off asks first and names the season and the servers; a no sends nothing
  const s9Inputs = s9Card.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  s9Inputs[0].value = 'S9 maintenance';
  s9Inputs[1].value = 'Bảo trì S9';
  assert.equal(asked.length, 0, 'nothing to ask while the form is not complete');
  await (s9TurnOff.listeners.click ?? [])[0]?.({});
  assert.equal(asked.length, 1);
  assert.match(asked[0], /Season 9.*All servers/);
  assert.equal(apiCalls.filter((c) => c.action === 'seasons' && c.body).length, 0);
  answer = true;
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
  assert.equal(asked.length, 2, 'turning on does not ask');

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
  assert.match(dialog.textTree(), new RegExp('MU Beta · …' + MACHINE_B.slice(-4)), 'the dialog names the chosen server and shows the end of its id');
  assert.doesNotMatch(dialog.textTree(), new RegExp(MACHINE_B));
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
  assert.match(viText, /Bật và tắt season/);
  assert.match(viText, /Dừng khẩn cấp/);
  assert.match(viText, /Những gì đã thay đổi/);
});

test('console Seasons UI handles rollover until, Escape/Tab dialog trap, background refresh pause, dirty drafts, offline/expired tags, empty hosts, XSS, and dynamic audit refresh', async () => {
  const html = consolePage('/c/test-console-slug-1234');
  const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim())[0];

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
    setAttribute(k: string, v: string) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k: string) { return this.attrs[k] ?? null; }
    addEventListener(ev: string, fn: (e: unknown) => unknown) { (this.listeners[ev] ??= []).push(fn); }
    append(...kids: Array<FakeEl | string>) {
      for (const kid of kids) {
        if (kid && typeof kid === 'object') kid.parentElement = this;
        this.children.push(kid);
      }
    }
    replaceChildren(...kids: Array<FakeEl | string>) { this.children = []; this.append(...kids); }
    focus() { doc.activeElement = this; }
    scrollIntoView() {}
    querySelector(sel: string): FakeEl | null {
      if (sel === '[role="dialog"]') return this.findAll((n) => n.attrs.role === 'dialog')[0] ?? null;
      return null;
    }
    querySelectorAll() { return []; }
    contains(target: FakeEl | null): boolean {
      if (!target) return false;
      if (this === target) return true;
      return this.children.some((c) => c instanceof FakeEl && c.contains(target));
    }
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

  const docListeners: Record<string, Array<(e: unknown) => unknown>> = {};
  const byId = new Map<string, FakeEl>();
  for (const id of ['lang', 'logout', 'login', 'setup', 'setup-done', 'menu', 'tabs', 'view-title', 'view', 'queue-actions', 'reload', 'app', 'password', 'code', 'code-row', 'footer-keys-link', 'console-footer']) {
    byId.set(id, new FakeEl('div'));
  }
  const doc = {
    documentElement: { lang: 'en' },
    visibilityState: 'hidden',
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: (id: string) => byId.get(id) ?? new FakeEl('div'),
    querySelectorAll: () => [],
    addEventListener: (ev: string, fn: (e: unknown) => unknown) => { (docListeners[ev] ??= []).push(fn); },
    removeEventListener: (ev: string, fn: (e: unknown) => unknown) => {
      docListeners[ev] = (docListeners[ev] ?? []).filter((x) => x !== fn);
    },
  };

  let resolveInitialSeasons: ((v: unknown) => void) | null = null;
  const offlineId = '9988776655443322';
  const expiredAt = '2025-01-01T00:00:00.000Z';
  const serverRules = [
    {
      season: 's6',
      active: true,
      expired: false,
      rule: {
        season: 's6', mode: 'turn-off', scope: 'hosts', machineIds: [offlineId],
        reasonEn: 'Offline test', reasonVi: '<svg onload=alert(1)>',
        until: null, updatedAt: '2026-12-21T05:00:00.000Z', updatedBy: 'dev-1',
      },
    },
    {
      season: 's9',
      active: false,
      expired: true,
      rule: {
        season: 's9', mode: 'turn-off', scope: 'global', machineIds: [],
        reasonEn: 'Old rule', reasonVi: 'Quy tắc cũ',
        until: expiredAt, updatedAt: '2025-01-01T00:00:00.000Z', updatedBy: 'dev-1',
      },
    },
    { season: 'arena', active: false, expired: false, rule: null },
    { season: 'classic', active: false, expired: false, rule: null },
  ];
  let getSeasonsCount = 0;
  let stateVersion = 1;
  const ctx: Record<string, unknown> = {
    document: doc,
    window: { scrollY: 0, scrollTo: () => {}, addEventListener: () => {} },
    navigator: {},
    localStorage: { getItem: () => 'en', setItem: () => {} },
    location: { hash: '', origin: 'https://hnmo.au' },
    fetch: async (url: string, init?: { body?: string }) => {
      const action = String(url).split('/api/')[1];
      const body = init?.body ? JSON.parse(init.body) : undefined;
      if (action === 'status') return { ok: true, status: 200, json: async () => ({ configured: true }) };
      if (action === 'state') {
        stateVersion++;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            today: '2026-12-21', requests: [], licences: [], devices: [], pendingBugs: 0,
            featurePolicy: { revision: stateVersion, updatedAt: '2026-12-21T05:00:00.000Z' },
            hosts: [{
              machine: 'aa11bb22cc33dd44<b>x</b>',
              lastSeen: '2026-12-21T00:00:00Z',
              test: false,
              latest: {
                version: '1.0.8',
                game: { name: '<script>evil()</script>' },
                host: { name: '<img src=x onerror=alert(2)>' },
                features: { season9: false, arena: false, classic: false },
              },
            }],
            setups: [],
          }),
        };
      }
      if (action === 'seasons') {
        if (!body) {
          getSeasonsCount++;
          if (getSeasonsCount === 1) {
            return new Promise((resolve) => {
              resolveInitialSeasons = () => resolve({
                ok: true,
                status: 200,
                json: async () => ({ seasons: ['s6', 's9', 'arena', 'classic'], revision: 3, updatedAt: '2026-12-21T05:00:00.000Z', rules: serverRules, audit: [] }),
              });
            });
          }
          return {
            ok: true, status: 200,
            json: async () => ({ seasons: ['s6', 's9', 'arena', 'classic'], revision: 3, updatedAt: '2026-12-21T05:00:00.000Z', rules: serverRules, audit: [] }),
          };
        }
        return {
          ok: true, status: 200,
          json: async () => ({
            ok: true, seasons: ['s6', 's9', 'arena', 'classic'], revision: 4, updatedAt: '2026-12-21T05:10:00.000Z',
            rules: serverRules,
            audit: [{
              timestamp: '2026-12-21T05:10:00.000Z', deviceId: 'dev-dyn', season: body.season,
              action: body.action, revision: 4, before: null,
              after: {
                season: body.season, mode: body.action, scope: body.scope, machineIds: body.machineIds,
                reasonEn: body.reasonEn, reasonVi: body.reasonVi, until: body.until,
                updatedAt: '2026-12-21T05:10:00.000Z', updatedBy: 'dev-dyn',
              },
            }],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    Intl, URLSearchParams, confirm: () => true, setTimeout: () => 0, CSS: { escape: (x: string) => x }, Date, console,
  };
  vm.createContext(ctx);
  vm.runInContext(script, ctx);
  await new Promise((r) => setImmediate(r));

  // Mount Seasons view while initial GET /api/seasons is still pending
  const seasonsView = vm.runInContext('VIEWS.seasons()', ctx) as FakeEl;
  byId.get('view')!.replaceChildren(seasonsView);

  // Type an unsaved draft on Arena card BEFORE initial GET /api/seasons resolves
  const arenaDraftCard = seasonsView.findAll((n) => n.attrs['data-season'] === 'arena')[0];
  const arenaInputs = arenaDraftCard.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  arenaInputs[0].value = 'My unsaved arena draft';
  (arenaInputs[0].listeners.input ?? [])[0]?.({});

  // Resolve initial GET /api/seasons -> Arena draft survives, S6 offline tag & S9 expired badge render, XSS safe
  resolveInitialSeasons!(undefined);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  const arenaAfterFetch = seasonsView.findAll((n) => n.attrs['data-season'] === 'arena')[0];
  assert.equal(arenaAfterFetch.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type)[0].value, 'My unsaved arena draft');

  const s6Card = seasonsView.findAll((n) => n.attrs['data-season'] === 's6')[0];
  assert.match(s6Card.textTree(), /not in current host list/);
  assert.match(s6Card.textTree(), /<script>evil\(\)<\/script>/);
  assert.match(s6Card.textTree(), /<img src=x onerror=alert\(2\)>/);
  assert.equal(seasonsView.findAll((n) => ['SCRIPT', 'IMG', 'B', 'SVG'].includes(n.tagName)).length, 0);

  const s9Card = seasonsView.findAll((n) => n.attrs['data-season'] === 's9')[0];
  assert.match(s9Card.textTree(), /was on again/);
  assert.doesNotMatch(s9Card.textTree(), /2025-01-01T00:00/);

  // Empty hosts scope client error on Classic card
  const classicCard = seasonsView.findAll((n) => n.attrs['data-season'] === 'classic')[0];
  const classicSelect = classicCard.findAll((n) => n.tagName === 'SELECT')[0];
  classicSelect.value = 'hosts';
  (classicSelect.listeners.change ?? [])[0]?.({});
  const classicInputs = classicCard.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  classicInputs[0].value = 'Test EN';
  classicInputs[1].value = 'Test VI';
  await (classicCard.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Turn off')[0].listeners.click ?? [])[0]?.({});
  assert.match(classicCard.textTree(), /Choose at least one server/);

  // Invalid calendar rollover until (2026-02-31T00:00:00Z) rejected client-side & preview stays empty
  classicSelect.value = 'global';
  (classicSelect.listeners.change ?? [])[0]?.({});
  const classicUntil = classicCard.findAll((n) => n.attrs.type === 'datetime-local')[0];
  classicUntil.value = '2026-02-31T00:00:00Z';
  (classicUntil.listeners.input ?? [])[0]?.({});
  assert.doesNotMatch(classicCard.textTree(), /2026-03-03/);
  await (classicCard.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Turn off')[0].listeners.click ?? [])[0]?.({});
  assert.match(classicCard.textTree(), /Choose a time in the future/);

  // A half-filled date reads as empty in a browser: an error, not a switch without an end
  classicUntil.value = '';
  (classicUntil as unknown as { validity: unknown }).validity = { badInput: true };
  await (classicCard.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Turn off')[0].listeners.click ?? [])[0]?.({});
  assert.match(classicCard.textTree(), /Choose a time in the future/);
  assert.doesNotMatch(seasonsView.textTree(), /dev-dyn/, 'nothing was sent');
  (classicUntil as unknown as { validity: unknown }).validity = { badInput: false };

  // Dynamic POST /api/seasons updates audit log AND preserves dirty Arena draft
  classicUntil.value = '';
  await (classicCard.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Turn off')[0].listeners.click ?? [])[0]?.({});
  assert.match(seasonsView.textTree(), /dev-dyn/);
  assert.equal(seasonsView.findAll((n) => n.attrs['data-season'] === 'arena')[0].findAll((n) => n.tagName === 'INPUT' && !n.attrs.type)[0].value, 'My unsaved arena draft');

  // Open Emergency stop dialog -> Tab focus trap cycles, load(true) paused while open, Escape closes and cleans listener
  const classicAfterPost = seasonsView.findAll((n) => n.attrs['data-season'] === 'classic')[0];
  const classicAfterInputs = classicAfterPost.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  classicAfterInputs[0].value = 'Emergency classic';
  classicAfterInputs[1].value = 'Khẩn cấp classic';
  const classicEmerg = classicAfterPost.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Emergency stop')[0];
  classicEmerg.focus();
  (classicEmerg.listeners.click ?? [])[0]?.({});
  const dlg = seasonsView.findAll((n) => n.attrs.role === 'dialog')[0];
  assert.ok(dlg);
  const confirmBtn = dlg.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Confirm emergency stop')[0];
  const cancelBtn = dlg.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Cancel')[0];
  assert.equal(doc.activeElement, cancelBtn);
  (docListeners.keydown ?? []).slice().forEach((fn) => fn({ key: 'Tab', shiftKey: false, preventDefault: () => {} }));
  assert.equal(doc.activeElement, confirmBtn);
  await vm.runInContext('load(true)', ctx);
  assert.ok(byId.get('view')!.findAll((n) => n.attrs.role === 'dialog')[0], 'background load(true) must pause while dialog is open');
  (docListeners.keydown ?? []).slice().forEach((fn) => fn({ key: 'Escape', preventDefault: () => {} }));
  assert.equal(seasonsView.findAll((n) => n.attrs.role === 'dialog').length, 0);
  assert.equal((docListeners.keydown ?? []).length, 0);
  assert.equal(doc.activeElement, classicEmerg);

  // Switching tab / render() while dialog is open invokes cleanup and removes document keydown listener
  classicEmerg.focus();
  (classicEmerg.listeners.click ?? [])[0]?.({});
  assert.equal((docListeners.keydown ?? []).length, 1);
  assert.equal(vm.runInContext("Boolean(state.featurePolicy && 'seasonSwitches' in state.featurePolicy)", ctx), false);
  vm.runInContext("goTo('stats')", ctx);
  assert.equal((docListeners.keydown ?? []).length, 0, 'render() must remove document keydown listener on unmount');
  assert.equal(doc.activeElement, byId.get('view-title'), 'goTo() moves focus to view-title after cleanup');

  // Detached backdrop safety guard: handleKey self-cleans if backdrop.isConnected === false and has no duplicate backdrop listener
  vm.runInContext("tab = 'seasons'; render();", ctx);
  await new Promise((r) => setImmediate(r));
  const remounted = byId.get('view')!.findAll((n) => n.attrs['data-season'] === 'classic')[0];
  const rmInputs = remounted.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  rmInputs[0].value = 'Test EN 2';
  rmInputs[1].value = 'Test VI 2';
  (remounted.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Emergency stop')[0].listeners.click ?? [])[0]?.({});
  const detachedBackdrop = byId.get('view')!.findAll((n) => n.attrs.class === 'season-dialog-backdrop')[0] as FakeEl & { isConnected?: boolean };
  assert.equal((detachedBackdrop.listeners.keydown ?? []).length, 0, 'no duplicate keydown listener on backdrop');
  assert.equal((docListeners.keydown ?? []).length, 1);
  detachedBackdrop.isConnected = false;
  (docListeners.keydown ?? []).slice().forEach((fn) => fn({ key: 'Tab', shiftKey: false, preventDefault: () => {} }));
  assert.equal((docListeners.keydown ?? []).length, 0, 'handleKey must self-clean when backdrop is detached');
});

test('audit flush failure returns HTTP 200 with pending warning, preserves audit on GET, compacts pendingSeasonAudit, and recovers cleanly', async (t) => {
  const { store, makeKey, slug } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  const { trustedBoth } = await createCookies(store);
  const headers = { Cookie: trustedBoth, 'X-Console': '1' };

  // Seed one committed audit entry first
  const firstRes = await consoleFn(post(`/c/${slug}/api/seasons`, {
    season: 's6', action: 'turn-off', scope: 'global',
    reasonEn: 'First switch', reasonVi: 'Lần đầu', until: null,
  }, headers), CTX);
  assert.equal(firstRes.status, 200);

  // Inject failure on audit/season-switches writes (and later reads too)
  let failAuditWrite = true;
  let failAuditRead = false;
  const origSetJSON = store.setJSON.bind(store) as (...args: unknown[]) => Promise<unknown>;
  const origGet = store.get.bind(store) as (...args: unknown[]) => Promise<unknown>;
  store.setJSON = (async (key: string, value: unknown, options?: unknown) => {
    if (failAuditWrite && key === SEASON_SWITCH_AUDIT_KEY) throw new Error('audit write unavailable');
    return origSetJSON(key, value, options);
  }) as typeof store.setJSON;
  store.get = (async (key: string, options?: unknown) => {
    if (failAuditRead && key === SEASON_SWITCH_AUDIT_KEY) throw new Error('audit read unavailable');
    return origGet(key, options);
  }) as typeof store.get;

  // POST /api/seasons commits switch & returns HTTP 200 with auditPending warning + existing and new entries
  const secondRes = await consoleFn(post(`/c/${slug}/api/seasons`, {
    season: 's9', action: 'turn-off', scope: 'global',
    reasonEn: 'Second switch', reasonVi: 'Lần hai', until: null,
  }, headers), CTX);
  assert.equal(secondRes.status, 200);
  const secondBody = (await secondRes.json()) as {
    ok: boolean; revision: number; auditPending: boolean; warnings?: string[];
    entry: SeasonSwitchAuditEntry; audit: SeasonSwitchAuditEntry[];
  };
  assert.equal(secondBody.ok, true);
  assert.equal(secondBody.auditPending, true);
  assert.deepEqual(secondBody.warnings, ['audit-pending']);
  assert.equal(secondBody.audit.some((e) => e.revision === secondBody.entry.revision && e.season === 's9'), true);
  assert.equal(secondBody.audit.some((e) => e.season === 's6'), true, 'existing audit entry must be preserved');

  // Switch is already live in signed featurePolicy for hosts
  const livePolicy = await buildSignedFeaturePolicy(store, MACHINE_A, []);
  assert.equal(livePolicy.seasonSwitches?.some((s) => s.season === 's9'), true);

  // pendingSeasonAudit stays staged in config/features
  const stagedDoc = (await origGet('config/features', { type: 'json' })) as { pendingSeasonAudit?: SeasonSwitchAuditEntry[] };
  assert.ok(Array.isArray(stagedDoc.pendingSeasonAudit) && stagedDoc.pendingSeasonAudit.length === 1);

  // GET /api/seasons while flush still fails preserves existing + pending entries (never [])
  const getWhileFailing = await consoleFn(get(`/c/${slug}/api/seasons`, headers), CTX);
  assert.equal(getWhileFailing.status, 200);
  const getFailBody = (await getWhileFailing.json()) as {
    auditPending: boolean; auditError: boolean; warnings?: string[]; audit: SeasonSwitchAuditEntry[];
  };
  assert.equal(getFailBody.auditPending, true);
  assert.equal(getFailBody.auditError, true);
  assert.deepEqual(getFailBody.warnings, ['audit-pending']);
  assert.equal(getFailBody.audit.some((e) => e.season === 's9'), true);
  assert.equal(getFailBody.audit.some((e) => e.season === 's6'), true);
  assert.equal((await listSeasonSwitchAuditSafe(store, 20)).length, 2);

  // Even when BOTH read and write on audit/season-switches fail, pending entry is still returned
  failAuditRead = true;
  const bothFail = await consoleFn(post(`/c/${slug}/api/seasons`, {
    season: 'arena', action: 'turn-off', scope: 'global',
    reasonEn: 'Third switch', reasonVi: 'Lần ba', until: null,
  }, headers), CTX);
  assert.equal(bothFail.status, 200);
  const bothFailBody = (await bothFail.json()) as { auditPending: boolean; warnings?: string[]; entry: SeasonSwitchAuditEntry; audit: SeasonSwitchAuditEntry[] };
  assert.equal(bothFailBody.auditPending, true);
  assert.deepEqual(bothFailBody.warnings, ['audit-pending']);
  assert.equal(bothFailBody.audit.some((e) => e.revision === bothFailBody.entry.revision), true);

  // Step-2 failure: audit/season-switches write succeeds, clearing pendingSeasonAudit in config/features fails
  failAuditWrite = false;
  failAuditRead = false;
  let failPolicyClear = true;
  let policyWrites = 0;
  const step2BaseSetJSON = store.setJSON.bind(store) as (...args: unknown[]) => Promise<unknown>;
  store.setJSON = (async (key: string, value: unknown, options?: unknown) => {
    if (failPolicyClear && key === 'config/features') {
      policyWrites++;
      if (policyWrites === 2) throw new Error('policy clear unavailable');
    }
    return step2BaseSetJSON(key, value, options);
  }) as typeof store.setJSON;
  try {
    const step2 = await saveSeasonSwitchWithAudit(store, { season: 'arena', action: 'turn-on' }, 'dev-step2');
    assert.equal(step2.auditPending, true);
    assert.equal(step2.audit.some((e) => e.revision === step2.entry.revision), true);
  } finally {
    failPolicyClear = false;
    store.setJSON = step2BaseSetJSON as typeof store.setJSON;
  }

  // Compaction: repeated max-scope saves while flush fails keep pendingSeasonAudit within byte & count caps
  failAuditWrite = true;
  failAuditRead = true;
  const maxIds = Array.from({ length: MAX_SEASON_MACHINE_IDS }, (_, idx) => idx.toString(16).padStart(32, '0'));
  for (let i = 0; i < 4; i++) {
    const r = await saveSeasonSwitchWithAudit(store, {
      season: 'classic', action: 'turn-off', scope: 'hosts', machineIds: maxIds,
      reasonEn: `Batch ${i}`, reasonVi: `Đợt ${i}`, until: null,
    }, `dev-${i}`);
    assert.equal(r.auditPending, true);
  }
  const compactedDoc = (await origGet('config/features', { type: 'json' })) as { pendingSeasonAudit?: SeasonSwitchAuditEntry[] };
  const compacted = compactedDoc.pendingSeasonAudit ?? [];
  assert.ok(compacted.length >= 1 && compacted.length <= MAX_PENDING_SEASON_AUDIT);
  assert.equal(compacted[0].deviceId, 'dev-3', 'newest entry must always survive compaction');
  if (compacted.length > 1) {
    assert.ok(Buffer.byteLength(JSON.stringify(compacted), 'utf8') <= MAX_PENDING_SEASON_AUDIT_BYTES);
  }

  // Also test count cap with many small entries (> MAX_PENDING_SEASON_AUDIT)
  const smallEntries = Array.from({ length: MAX_PENDING_SEASON_AUDIT + 8 }, (_, idx) => ({
    timestamp: new Date(Date.parse('2026-12-21T07:00:00.000Z') + idx * 1000).toISOString(),
    deviceId: 'dev-cap', season: 's6' as const, action: 'turn-off' as const,
    revision: 500 + idx, before: null, after: null,
  }));
  await origSetJSON('config/features', { ...compactedDoc, pendingSeasonAudit: smallEntries });
  const cappedRead = await readSeasonSwitchAuditWithStatus(store, 50);
  assert.equal(cappedRead.auditPending, true);
  assert.equal(cappedRead.audit.length, MAX_PENDING_SEASON_AUDIT);
  assert.equal(cappedRead.audit[0].revision, 500 + MAX_PENDING_SEASON_AUDIT + 7);

  // Restore store health -> next GET /api/seasons flushes and clears pendingSeasonAudit
  failAuditWrite = false;
  failAuditRead = false;
  const recovered = await consoleFn(get(`/c/${slug}/api/seasons`, headers), CTX);
  assert.equal(recovered.status, 200);
  const recoveredBody = (await recovered.json()) as { auditPending: boolean; auditError: boolean; audit: SeasonSwitchAuditEntry[] };
  assert.equal(recoveredBody.auditPending, false);
  assert.equal(recoveredBody.auditError, false);
  const afterClear = (await origGet('config/features', { type: 'json' })) as { pendingSeasonAudit?: unknown };
  assert.equal(afterClear.pendingSeasonAudit, undefined);
});

test('console Seasons UI handles pending-audit warning, stale initial GET race, dialog cleanup on 401/setup, auditOpen, host features precedence, save locking, and invisible reasons', async () => {
  const html = consolePage('/c/test-console-slug-1234');
  const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim())[0];

  class FakeEl {
    tagName: string;
    attrs: Record<string, string> = {};
    children: Array<FakeEl | string> = [];
    listeners: Record<string, Array<(e: unknown) => unknown>> = {};
    value = '';
    textContent = '';
    hidden = false;
    open = false;
    checked = false;
    disabled = false;
    style = '';
    parentElement: FakeEl | null = null;
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    setAttribute(k: string, v: string) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k: string) { return this.attrs[k] ?? null; }
    addEventListener(ev: string, fn: (e: unknown) => unknown) { (this.listeners[ev] ??= []).push(fn); }
    append(...kids: Array<FakeEl | string>) {
      for (const kid of kids) {
        if (kid && typeof kid === 'object') kid.parentElement = this;
        this.children.push(kid);
      }
    }
    replaceChildren(...kids: Array<FakeEl | string>) { this.children = []; this.append(...kids); }
    focus() { doc.activeElement = this; }
    scrollIntoView() {}
    querySelector(sel: string): FakeEl | null {
      if (sel === '[role="dialog"]') return this.findAll((n) => n.attrs.role === 'dialog')[0] ?? null;
      return null;
    }
    querySelectorAll() { return []; }
    contains(target: FakeEl | null): boolean {
      if (!target) return false;
      if (this === target) return true;
      return this.children.some((c) => c instanceof FakeEl && c.contains(target));
    }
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

  const docListeners: Record<string, Array<(e: unknown) => unknown>> = {};
  const byId = new Map<string, FakeEl>();
  for (const id of ['lang', 'logout', 'login', 'setup', 'setup-done', 'menu', 'tabs', 'view-title', 'view', 'queue-actions', 'reload', 'app', 'password', 'code', 'code-row', 'footer-keys-link', 'console-footer']) {
    byId.set(id, new FakeEl('div'));
  }
  const doc = {
    documentElement: { lang: 'en' },
    visibilityState: 'hidden',
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: (id: string) => byId.get(id) ?? new FakeEl('div'),
    querySelectorAll: () => [],
    addEventListener: (ev: string, fn: (e: unknown) => unknown) => { (docListeners[ev] ??= []).push(fn); },
    removeEventListener: (ev: string, fn: (e: unknown) => unknown) => {
      docListeners[ev] = (docListeners[ev] ?? []).filter((x) => x !== fn);
    },
  };

  let resolveInitialGet: (() => void) | null = null;
  let resolveSlowPost: (() => void) | null = null;
  let getRevision = 1;
  let nextPostPendingAudit = true;
  let holdNextPost = false;
  let force401 = false;
  const audit15 = Array.from({ length: 15 }, (_, idx) => ({
    timestamp: new Date(Date.parse('2026-12-21T05:00:00.000Z') - idx * 60_000).toISOString(),
    deviceId: `dev-audit-${idx + 1}`,
    season: 's6',
    action: 'turn-off',
    revision: 15 - idx,
    before: null,
    after: {
      season: 's6', mode: 'turn-off', scope: 'global', machineIds: [],
      reasonEn: `Reason ${idx + 1}`, reasonVi: `Lý do ${idx + 1}`,
      until: null, updatedAt: '2026-12-21T05:00:00.000Z', updatedBy: `dev-audit-${idx + 1}`,
    },
  }));

  const baseRules = [
    { season: 's6', active: false, expired: false, rule: null },
    { season: 's9', active: false, expired: false, rule: null },
    { season: 'arena', active: false, expired: false, rule: null },
    { season: 'classic', active: false, expired: false, rule: null },
  ];

  const ctx: Record<string, unknown> = {
    document: doc,
    window: { scrollY: 0, scrollTo: () => {}, addEventListener: () => {} },
    navigator: {},
    localStorage: { getItem: () => 'en', setItem: () => {} },
    location: { hash: '', origin: 'https://hnmo.au' },
    fetch: async (url: string, init?: { body?: string }) => {
      const action = String(url).split('/api/')[1];
      const body = init?.body ? JSON.parse(init.body) : undefined;
      if (action === 'status') return { ok: true, status: 200, json: async () => ({ configured: true }) };
      if (force401 && action === 'state') return { ok: false, status: 401, json: async () => ({ error: 'sign in' }) };
      if (action === 'seasons') {
        if (!body) {
          return new Promise((resolve) => {
            resolveInitialGet = () => resolve({
              ok: true, status: 200,
              json: async () => ({
                seasons: ['s6', 's9', 'arena', 'classic'], revision: getRevision, updatedAt: '2026-12-21T05:00:00.000Z',
                rules: baseRules, audit: audit15, auditPending: false, auditError: false,
              }),
            });
          });
        }
        const buildResp = () => ({
          ok: true, status: 200,
          json: async () => ({
            ok: true, seasons: ['s6', 's9', 'arena', 'classic'], revision: 2, updatedAt: '2026-12-21T05:10:00.000Z',
            rules: baseRules.map((r) => (r.season === body.season ? {
              season: r.season, active: true, expired: false,
              rule: {
                season: body.season, mode: body.action, scope: body.scope, machineIds: body.machineIds,
                reasonEn: body.reasonEn, reasonVi: body.reasonVi, until: body.until,
                updatedAt: '2026-12-21T05:10:00.000Z', updatedBy: 'dev-1',
              },
            } : r)),
            audit: audit15,
            auditPending: nextPostPendingAudit,
            ...(nextPostPendingAudit ? { warnings: ['audit-pending'] } : {}),
          }),
        });
        if (holdNextPost) {
          holdNextPost = false;
          return new Promise((resolve) => { resolveSlowPost = () => resolve(buildResp()); });
        }
        return buildResp();
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    Intl, URLSearchParams, confirm: () => true, setTimeout: () => 0, CSS: { escape: (x: string) => x }, Date, console,
  };
  vm.createContext(ctx);
  vm.runInContext(script, ctx);
  await new Promise((r) => setImmediate(r));

  // Host has initial setup ['s6','classic'] but newer host.latest.features enables season9=true, arena=true, classic=false
  vm.runInContext(`
    state = {
      today: '2026-12-21', requests: [], licences: [], devices: [], pendingBugs: 0,
      featurePolicy: { revision: 1, updatedAt: '2026-12-21T05:00:00.000Z' },
      hosts: [{
        machine: '${MACHINE_A}', lastSeen: '2026-12-21T00:00:00Z', test: false,
        latest: { version: '1.0.8', game: { name: 'MU Live' }, host: { name: 'HostA' }, features: { season9: true, arena: true, classic: false } },
      }],
      setups: [{
        machine: '${MACHINE_A}', at: '2026-12-01T00:00:00Z', test: false,
        game: { name: 'MU Old', seasons: ['s6', 'classic'] },
        host: { name: 'HostA' },
      }],
    };
  `, ctx);

  const seasonsView = vm.runInContext('VIEWS.seasons()', ctx) as FakeEl;
  byId.get('app')!.replaceChildren(byId.get('view')!);
  byId.get('view')!.replaceChildren(seasonsView);

  // Host picker prefers newer host.latest.features (has s9/arena, NOT classic)
  const s6Picker = seasonsView.findAll((n) => n.attrs['data-season'] === 's6')[0];
  const s6Scope = s6Picker.findAll((n) => n.tagName === 'SELECT')[0];
  s6Scope.value = 'hosts';
  (s6Scope.listeners.change ?? [])[0]?.({});
  const s6Search = s6Picker.findAll((n) => n.tagName === 'INPUT' && n.attrs.type === 'search')[0];
  s6Search.value = 'arena';
  (s6Search.listeners.input ?? [])[0]?.({});
  assert.equal(s6Picker.findAll((n) => n.tagName === 'INPUT' && n.attrs.type === 'checkbox').length, 1);
  s6Search.value = 'classic';
  (s6Search.listeners.input ?? [])[0]?.({});
  assert.equal(s6Picker.findAll((n) => n.tagName === 'INPUT' && n.attrs.type === 'checkbox').length, 0);

  // Client-side invisible-only reason rejected
  const s9Card = seasonsView.findAll((n) => n.attrs['data-season'] === 's9')[0];
  const s9Inputs = s9Card.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  s9Inputs[0].value = '\u200b\u200c\u2060';
  s9Inputs[1].value = 'Bảo trì';
  await (s9Card.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Turn off')[0].listeners.click ?? [])[0]?.({});
  assert.match(s9Card.textTree(), /Enter a non-empty English reason/);

  // Simulate save completing BEFORE slow initial GET /api/seasons resolves (MED #2 + sibling disable + editing reset + MED #1 warning)
  vm.runInContext('editing = true;', ctx);
  s9Inputs[0].value = 'S9 live switch';
  s9Inputs[1].value = 'Tắt S9 ngay';
  holdNextPost = true;
  const s9TurnOff = s9Card.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Turn off')[0];
  const s9Emerg = s9Card.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Emergency stop')[0];
  const postPromise = (s9TurnOff.listeners.click ?? [])[0]?.({});
  assert.equal(s9TurnOff.disabled, true);
  assert.equal(s9Emerg.disabled, true, 'sibling button must be disabled while save is in flight');
  resolveSlowPost!();
  await postPromise;
  await new Promise((r) => setImmediate(r));
  // Resetting editing respects remaining dirty cards (clear dirtySeasons['s6'] check in separate case below)
  assert.match(seasonsView.textTree(), /audit log flush is pending/);
  assert.match(seasonsView.findAll((n) => n.attrs['data-season'] === 's9')[0].textTree(), /Turned off/);

  // Now resolve stale initial GET /api/seasons (revision 1) -> MUST NOT roll back revision 2 UI state!
  resolveInitialGet!();
  await new Promise((r) => setImmediate(r));
  assert.match(seasonsView.textTree(), /Policy revision: 2/);
  assert.match(seasonsView.findAll((n) => n.attrs['data-season'] === 's9')[0].textTree(), /Turned off/);

  // Vietnamese warning label verified
  vm.runInContext("lang = 'vi';", ctx);
  nextPostPendingAudit = true;
  const viView = vm.runInContext('VIEWS.seasons()', ctx) as FakeEl;
  const viS9 = viView.findAll((n) => n.attrs['data-season'] === 's9')[0];
  const viInputs = viS9.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  viInputs[0].value = 'Pending VI check';
  viInputs[1].value = 'Kiểm tra chờ ghi';
  vm.runInContext('editing = true;', ctx);
  await (viS9.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Tắt')[0].listeners.click ?? [])[0]?.({});
  assert.match(viView.textTree(), /nhật ký đang chờ ghi đồng bộ/);
  // No other card was dirty in viView -> editing must be reset to false after save!
  assert.equal(vm.runInContext('editing', ctx), false);

  // Switch back to EN; open audit <details>, click Show 5 more -> stays open (LOW #4)
  vm.runInContext("lang = 'en';", ctx);
  resolveInitialGet!();
  await new Promise((r) => setImmediate(r));
  getRevision = 2;
  const enView = vm.runInContext('VIEWS.seasons()', ctx) as FakeEl;
  byId.get('view')!.replaceChildren(enView);
  resolveInitialGet!();
  await new Promise((r) => setImmediate(r));
  const detailsBefore = enView.findAll((n) => n.tagName === 'DETAILS' && /^\s*What was changed/.test(n.textTree()))[0];
  detailsBefore.open = true;
  (detailsBefore.listeners.toggle ?? [])[0]?.({});
  const moreBtn = detailsBefore.findAll((n) => n.tagName === 'BUTTON' && /Show 5 more/.test(n.textContent))[0];
  assert.ok(moreBtn);
  (moreBtn.listeners.click ?? [])[0]?.({});
  const detailsAfter = enView.findAll((n) => n.tagName === 'DETAILS' && /^\s*What was changed/.test(n.textTree()))[0];
  assert.equal(detailsAfter.open, true, 'audit <details> must remain open after Show more');
  assert.equal(detailsAfter.findAll((n) => n.tagName === 'TR').length, 16, 'header + 15 audit rows');

  // Escape is blocked & focus stays trapped inside dialog while emergency-stop save is in flight
  const cCard = enView.findAll((n) => n.attrs['data-season'] === 'classic')[0];
  const cInputs = cCard.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  cInputs[0].value = 'Emerg lock';
  cInputs[1].value = 'Khóa khẩn';
  const cEmerg = cCard.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Emergency stop')[0];
  cEmerg.focus();
  (cEmerg.listeners.click ?? [])[0]?.({});
  const dlg = enView.findAll((n) => n.attrs.role === 'dialog')[0];
  const confirmBtn = dlg.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Confirm emergency stop')[0];
  holdNextPost = true;
  nextPostPendingAudit = false;
  const confirmPromise = (confirmBtn.listeners.click ?? [])[0]?.({});
  (docListeners.keydown ?? []).slice().forEach((fn) => fn({ key: 'Escape', preventDefault: () => {} }));
  assert.equal(enView.findAll((n) => n.attrs.role === 'dialog').length, 1, 'Escape must not close dialog while save is in flight');
  (docListeners.keydown ?? []).slice().forEach((fn) => fn({ key: 'Tab', shiftKey: false, preventDefault: () => {} }));
  assert.equal(doc.activeElement, dlg, 'Tab must keep focus trapped on dialog while both buttons are disabled');
  resolveSlowPost!();
  await confirmPromise;
  assert.equal(enView.findAll((n) => n.attrs.role === 'dialog').length, 0);

  // MED #3: 401 -> showLogin() cleans dialog keydown listener and does NOT restore focus to hidden button
  const cCard2 = enView.findAll((n) => n.attrs['data-season'] === 'classic')[0];
  const cInputs2 = cCard2.findAll((n) => n.tagName === 'INPUT' && !n.attrs.type);
  cInputs2[0].value = 'Expiry test';
  cInputs2[1].value = 'Hết hạn';
  const cEmerg2 = cCard2.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Emergency stop')[0];
  cEmerg2.focus();
  (cEmerg2.listeners.click ?? [])[0]?.({});
  assert.equal((docListeners.keydown ?? []).length, 1);
  force401 = true;
  await vm.runInContext("api('state').catch(() => {})", ctx);
  assert.equal((docListeners.keydown ?? []).length, 0, '401/showLogin must remove dialog keydown listener');
  assert.equal(enView.findAll((n) => n.attrs.role === 'dialog').length, 0, 'dialog DOM must be cleared on showLogin');
  assert.equal(byId.get('app')!.hidden, true);
  assert.equal(byId.get('login')!.hidden, false);
  assert.notEqual(doc.activeElement, cEmerg2, 'must not restore focus to hidden button');

  // MED #3: showSetup() also cleans dialog keydown listener and skips focus restore
  byId.get('app')!.hidden = false;
  cEmerg2.focus();
  (cEmerg2.listeners.click ?? [])[0]?.({});
  assert.equal((docListeners.keydown ?? []).length, 1);
  vm.runInContext('showSetup()', ctx);
  assert.equal((docListeners.keydown ?? []).length, 0, 'showSetup must remove dialog keydown listener');
  assert.equal(enView.findAll((n) => n.attrs.role === 'dialog').length, 0);
  assert.equal(byId.get('setup')!.hidden, false);
  assert.notEqual(doc.activeElement, cEmerg2, 'must not restore focus to hidden button');
});
