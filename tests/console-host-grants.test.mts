import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { sign, SESSION_DAYS } from '../netlify/lib/auth.mts';
import { MASTER_6TAB_OWNER_SWITCH_REGISTRY } from '../netlify/lib/hub-brain-expansion-ui.mts';
import { EXCLUSIVE_4_TIER_PRIZE_LADDER } from '../netlify/lib/referral-timegate-ui.mts';
import { buildSignedFeaturePolicy } from '../netlify/lib/features.mts';
import { REFERRAL_TIMEGATE_CONFIG_KEY, REFERRAL_TIMEGATE_RECORDS_KEY } from '../netlify/lib/referral-timegate-entitlement.mts';
import { memoryStore } from './memory-store.mts';
import consoleFn from '../netlify/functions/console.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';

const SLUG = process.env.CONSOLE_SLUG;
const CTX = { ip: '203.0.113.9' };
const DAY = 86400_000;

test('HMB-AD-01: Tab 2 switches & Referral Prize Ladder surface autoplay_human_loop, smart_bots_v2, and mobile_afk_companion (DEFAULT OFF, EN/VI)', () => {
  const tab2 = MASTER_6TAB_OWNER_SWITCH_REGISTRY.find((t) => t.tabOrder === 2)!;
  for (const key of ['autoplay_human_loop', 'smart_bots_v2', 'mobile_afk_companion'] as const) {
    const sw = tab2.switches.find((s) => s.key === key);
    assert.ok(sw, `${key} missing from Tab 2`);
    assert.equal(sw.defaultOff, true);
    assert.ok(sw.labelEn.length > 0 && sw.labelVi.length > 0);
  }

  const ladderText = JSON.stringify(EXCLUSIVE_4_TIER_PRIZE_LADDER);
  assert.ok(ladderText.includes('mobile_afk_companion'));
  assert.ok(ladderText.includes('autoplay_human_loop'));
  assert.ok(ladderText.includes('smart_bots_v2'));
});

test('HMB-AD-01: Console HTML injects switches.js & host-picker-grants.js and both modules pass 375px/EN-VI/0-GitHub checks', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('devices/mine', { id: 'mine', name: 'owner-browser', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });

  const pageRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/`, { method: 'GET', headers: { Cookie: cookie, 'X-Console': '1' } }),
    CTX,
  );
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();
  assert.match(html, /<script src="\/console\/switches\.js" defer><\/script>/);
  assert.match(html, /<script src="\/console\/host-picker-grants\.js" defer><\/script>/);

  const swSrc = readFileSync(new URL('../public/console/switches.js', import.meta.url), 'utf8');
  assert.equal(/github\.com/i.test(swSrc), false);
  assert.match(swSrc, /minmax\(min\(220px,100%\),1fr\)/);
  assert.match(swSrc, /role:\s*'alert'/);
  const swSandbox: { HnmoHmbSwitchesConsole?: {
    HMB_SWITCH_CATALOG: Array<{ key: string; defaultOff: boolean }>;
    SWITCHES_STRINGS: { en: Record<string, string>; vi: Record<string, string> };
  } } = {};
  runInNewContext(swSrc, swSandbox);
  assert.deepStrictEqual(
    [...swSandbox.HnmoHmbSwitchesConsole!.HMB_SWITCH_CATALOG.map((s) => s.key)],
    ['autoplay_human_loop', 'smart_bots_v2', 'mobile_afk_companion'],
  );

  const grantsSrc = readFileSync(new URL('../public/console/host-picker-grants.js', import.meta.url), 'utf8');
  assert.equal(/github\.com/i.test(grantsSrc), false);
  assert.match(grantsSrc, /\/api\/console\/host-picker/);
  assert.match(grantsSrc, /hpg-host-picker/);
  assert.match(grantsSrc, /minmax\(min\(210px,100%\),1fr\)/);
  assert.match(grantsSrc, /role:\s*'alert'/);
  const grSandbox: { HnmoHostPickerGrantsConsole?: {
    GRANTABLE_FEATURES: Array<{ key: string }>;
    GRANTS_STRINGS: { en: Record<string, string>; vi: Record<string, string> };
  } } = {};
  runInNewContext(grantsSrc, grSandbox);
  assert.ok(grSandbox.HnmoHostPickerGrantsConsole!.GRANTS_STRINGS.en.revokeBtn);
  assert.ok(grSandbox.HnmoHostPickerGrantsConsole!.GRANTS_STRINGS.vi.revokeBtn);
  assert.match(grantsSrc, /hpg-host-search/);
  assert.match(grantsSrc, /ownerEmail/);
});

test('HMB-AD-01 integration: real console.mts switches, timed/permanent grants, and referral prize ladder all end in signed enabledFeatures', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('devices/mine', { id: 'mine', name: 'owner-browser', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  const MACHINE_B = 'bbbbbbbbbbbbbbbb';

  // 0. Default OFF in signed feature policy
  const p0 = await buildSignedFeaturePolicy(store, MACHINE_A, []);
  for (const k of ['autoplay_human_loop', 'smart_bots_v2', 'mobile_afk_companion']) {
    assert.equal(p0.enabledFeatures.includes(k), false, `${k} must default OFF`);
  }

  // 1. Global switch via real console.mts -> persisted & reflected in signed policy
  const swOn = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/features-policy`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ switchKey: 'autoplay_human_loop', enabled: true }),
    }),
    CTX,
  );
  assert.equal(swOn.status, 200);
  const featGet = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/features`, { method: 'GET', headers: { Cookie: cookie, 'X-Console': '1' } }),
    CTX,
  );
  const featJson = await featGet.json() as { switches: Record<string, boolean> };
  assert.equal(featJson.switches.autoplay_human_loop, true);
  assert.equal((await buildSignedFeaturePolicy(store, MACHINE_A, [])).enabledFeatures.includes('autoplay_human_loop'), true);

  // Turn global switch back OFF -> gone from signed policy
  await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/features-policy`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ switchKey: 'autoplay_human_loop', enabled: false }),
    }),
    CTX,
  );
  assert.equal((await buildSignedFeaturePolicy(store, MACHINE_A, [])).enabledFeatures.includes('autoplay_human_loop'), false);

  // 2. Per-host 7d grant via real console.mts -> in enabledFeatures for MACHINE_A only, gone after expiry, gone on revoke
  const grantRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/host-features`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'grant', hostId: MACHINE_A, featureKeys: ['smart_bots_v2'], ttl: '7d', permanent: false }),
    }),
    CTX,
  );
  assert.equal(grantRes.status, 200);
  assert.equal((await buildSignedFeaturePolicy(store, MACHINE_A, [])).enabledFeatures.includes('smart_bots_v2'), true);
  assert.equal((await buildSignedFeaturePolicy(store, MACHINE_B, [])).enabledFeatures.includes('smart_bots_v2'), false);

  // Expired 7d grant is gone at the next policy
  const after8Days = new Date(Date.now() + 8 * DAY);
  assert.equal((await buildSignedFeaturePolicy(store, MACHINE_A, [], after8Days)).enabledFeatures.includes('smart_bots_v2'), false);

  // Revoke removes grant immediately
  const revRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/host-features`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'revoke', hostId: MACHINE_A }),
    }),
    CTX,
  );
  assert.equal(revRes.status, 200);
  assert.equal((await buildSignedFeaturePolicy(store, MACHINE_A, [])).enabledFeatures.includes('smart_bots_v2'), false);

  // 3. Referral Prize Ladder (Tier 2 = 3 hosts -> mobile_afk_companion; Tier 3 = 5 hosts -> autoplay_human_loop + smart_bots_v2)
  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, {
    featureId: 'referral:host-program',
    enabled: true,
    minDistinctDays: 3,
    minActiveUptimeHours: 6,
    minRealHumanLogins: 1,
    qualificationWindowDays: 14,
    monthlyCap: 10,
    revokedReferrerHashes: [],
    revokedMachineIds: [],
    revision: 1,
    updatedAtUtc: new Date().toISOString(),
  });
  const mkRec = (i: number) => ({
    attributionId: `a_${i}`,
    referrerGoogleIdHash: 'ref_a',
    referredGoogleIdHash: `refd_${i}`,
    referrerMachineId: MACHINE_A,
    referredMachineId: `200000000000000${i}`,
    stage: 'Qualified',
    observedSydneyDays: ['2026-12-28', '2026-12-29', '2026-12-30'],
    activeUptimeHours: 8,
    realHumanLogins: 2,
    installedAtUtc: '2026-12-28T00:00:00Z',
    windowEndsAtUtc: '2027-01-11T00:00:00Z',
    qualifiedAtUtc: new Date().toISOString(),
    revocationReason: null,
  });
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_KEY, [mkRec(1), mkRec(2), mkRec(3)]);
  const pTier2 = await buildSignedFeaturePolicy(store, MACHINE_A, []);
  assert.equal(pTier2.enabledFeatures.includes('mobile_afk_companion'), true);
  assert.equal(pTier2.enabledFeatures.includes('autoplay_human_loop'), false);

  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_KEY, [mkRec(1), mkRec(2), mkRec(3), mkRec(4), mkRec(5)]);
  const pTier3 = await buildSignedFeaturePolicy(store, MACHINE_A, []);
  assert.equal(pTier3.enabledFeatures.includes('mobile_afk_companion'), true);
  assert.equal(pTier3.enabledFeatures.includes('autoplay_human_loop'), true);
  assert.equal(pTier3.enabledFeatures.includes('smart_bots_v2'), true);

  // 4. Failed switch save returns 500 instead of silent 200
  const origSetJson = store.setJSON.bind(store);
  store.setJSON = async () => { throw new Error('disk_full'); };
  const failRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/features-policy`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ switchKey: 'mobile_afk_companion', enabled: true }),
    }),
    CTX,
  );
  assert.equal(failRes.status, 500);
  store.setJSON = origSetJson;
});
