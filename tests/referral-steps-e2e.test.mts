import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { buildSignedFeaturePolicy } from '../netlify/lib/features.mts';
import {
  REFERRAL_STEPS_STORE_KEY,
  addReferralStep,
  defaultReferralStepsConfig,
  earnedAccountStoreKey,
  hashGoogleAccountId,
  readCorruptEarnedAlerts,
  readEarnedAccountGifts,
  readReferralStepsFromStore,
  removeReferralStep,
} from '../netlify/lib/referral-steps.mts';
import {
  REFERRAL_TIMEGATE_CONFIG_KEY,
  defaultReferralTimeGateConfig,
  toggleReferralProgramSwitch,
} from '../netlify/lib/referral-timegate-entitlement.mts';

const REFERRAL_TIMEGATE_RECORDS_STORE_KEY = 'referral/timegate-records-v1';

function makeMemoryStore() {
  const map = new Map<string, { value: unknown; etag: string }>();
  let seq = 1;
  return {
    map,
    async get(key: string) {
      const entry = map.get(key);
      return entry ? structuredClone(entry.value) : null;
    },
    async getJSON<T>(key: string): Promise<T | null> {
      const entry = map.get(key);
      return entry ? (structuredClone(entry.value) as T) : null;
    },
    async getWithMetadata(key: string) {
      const entry = map.get(key);
      if (!entry) return null;
      return { data: structuredClone(entry.value), etag: entry.etag, metadata: {} };
    },
    async setJSON(key: string, value: unknown, opts?: { onlyIfNew?: boolean; onlyIfMatch?: string }) {
      const existing = map.get(key);
      if (opts?.onlyIfNew && existing) return { modified: false };
      if (opts?.onlyIfMatch && (!existing || existing.etag !== opts.onlyIfMatch)) return { modified: false };
      const etag = `etag_${seq++}`;
      map.set(key, { value: structuredClone(value), etag });
      return { modified: true, etag };
    },
    async set(key: string, value: unknown) {
      const etag = `etag_${seq++}`;
      map.set(key, { value: structuredClone(value), etag });
      return { modified: true, etag };
    },
  };
}

function makeQualifiedRecords(count: number, referrerMachineId: string, referrerAccountId: string, now: Date) {
  const referrerGoogleIdHash = hashGoogleAccountId(referrerAccountId);
  return Array.from({ length: count }, (_, idx) => {
    const i = idx + 1;
    return {
      attributionId: `ref_${referrerMachineId}_${i}`,
      referrerGoogleIdHash,
      referredGoogleIdHash: hashGoogleAccountId(`referred_acct_${i}`),
      referrerMachineId,
      referredMachineId: `${i}`.padStart(16, '0'),
      stage: 'Qualified',
      observedSydneyDays: ['2027-01-01', '2027-01-02', '2027-01-03'],
      activeUptimeHours: 24,
      realHumanLogins: 2,
      installedAtUtc: '2027-01-01T00:00:00Z',
      windowEndsAtUtc: '2027-01-31T00:00:00Z',
      qualifiedAtUtc: now.toISOString(),
      revocationReason: null,
    };
  });
}

test('E2E referral steps: set 3 -> qualify -> remove step & drop count to 0 -> gift stays -> 2nd computer (raw accountId in host-links) gets it -> other account does not', async () => {
  const store = makeMemoryStore();
  const now = new Date('2027-01-03T03:20:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  const MACHINE_A2 = 'cccccccccccccccc';
  const MACHINE_B = 'bbbbbbbbbbbbbbbb';
  const RAW_ACCOUNT_ALPHA = 'acct_alpha_raw_id';
  const HASH_ALPHA = hashGoogleAccountId(RAW_ACCOUNT_ALPHA);

  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true, now));
  const emptySteps = removeReferralStep(defaultReferralStepsConfig(now), 'step_default_5_autoplay', now, 'owner');
  assert.equal(emptySteps.ok, true);
  if (!emptySteps.ok) return;
  const custom3 = addReferralStep(emptySteps.config, { requiredHosts: 3, gift: 'autoplay_human_loop', durationDays: null }, now, 'owner');
  assert.equal(custom3.ok, true);
  if (!custom3.ok) return;
  await store.setJSON(REFERRAL_STEPS_STORE_KEY, custom3.config);

  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(3, MACHINE_A, RAW_ACCOUNT_ALPHA, now));

  const policyA = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policyA.enabledFeatures.includes('autoplay_human_loop'), true);

  const earnedAfter = await readEarnedAccountGifts(store as any, HASH_ALPHA);
  assert.equal(earnedAfter.ok, true);
  if (!earnedAfter.ok) return;
  assert.equal(earnedAfter.gifts[0]?.gift, 'autoplay_human_loop');
  assert.equal(earnedAfter.gifts[0]?.expiresAtUtc, null);

  // Remove step AND drop qualified host count to 0 — Account A STILL keeps the earned gift!
  const removed = removeReferralStep(custom3.config, custom3.step.id, now, 'owner');
  assert.equal(removed.ok, true);
  if (!removed.ok) return;
  await store.setJSON(REFERRAL_STEPS_STORE_KEY, removed.config);
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, []);

  // host-links stores RAW accountId (different from sha256(accountId).slice(0, 16) in referral records).
  await store.setJSON(`host-links/${MACHINE_A}`, { accountId: RAW_ACCOUNT_ALPHA, active: true });
  await store.setJSON(`host-links/${MACHINE_A2}`, { accountId: RAW_ACCOUNT_ALPHA, active: true });

  const policyALinked = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policyALinked.enabledFeatures.includes('autoplay_human_loop'), true);

  const policyA2 = await buildSignedFeaturePolicy(store as any, MACHINE_A2, [], now);
  assert.equal(policyA2.enabledFeatures.includes('autoplay_human_loop'), true);

  // Account B (different Google account, 0 referrals) does NOT receive the gift
  const policyB = await buildSignedFeaturePolicy(store as any, MACHINE_B, [], now);
  assert.equal(policyB.enabledFeatures.includes('autoplay_human_loop'), false);
});

test('step set to 10 with 5 qualified hosts gives NO gift (no fixed 5 fallback)', async () => {
  const store = makeMemoryStore();
  const now = new Date('2027-01-03T03:30:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';

  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true, now));
  const emptySteps = removeReferralStep(defaultReferralStepsConfig(now), 'step_default_5_autoplay', now, 'owner');
  assert.equal(emptySteps.ok, true);
  if (!emptySteps.ok) return;
  const step10 = addReferralStep(emptySteps.config, { requiredHosts: 10, gift: 'autoplay_human_loop', durationDays: null }, now, 'owner');
  assert.equal(step10.ok, true);
  if (!step10.ok) return;
  await store.setJSON(REFERRAL_STEPS_STORE_KEY, step10.config);
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(5, MACHINE_A, 'acct_10', now));

  const policy = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policy.enabledFeatures.includes('autoplay_human_loop'), false);
});

test('program OFF awards NO new gift, but keeps already-earned gifts', async () => {
  const store = makeMemoryStore();
  const now = new Date('2027-01-03T03:35:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  const MACHINE_B = 'bbbbbbbbbbbbbbbb';
  const RAW_EARNED = 'acct_earned_raw';
  const HASH_EARNED = hashGoogleAccountId(RAW_EARNED);

  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), false, now));
  await store.setJSON(REFERRAL_STEPS_STORE_KEY, defaultReferralStepsConfig(now));
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(5, MACHINE_A, 'acct_off', now));

  const policyOff = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policyOff.enabledFeatures.includes('autoplay_human_loop'), false);

  await store.setJSON(`host-links/${MACHINE_B}`, { accountId: RAW_EARNED, active: true });
  await store.setJSON(earnedAccountStoreKey(HASH_EARNED), {
    schemaVersion: 1,
    accountKey: HASH_EARNED,
    gifts: [{ googleAccountHash: HASH_EARNED, gift: 'autoplay_human_loop', earnedAtUtc: now.toISOString(), expiresAtUtc: null, stepId: 'step_default_5_autoplay' }],
  });
  const policyKept = await buildSignedFeaturePolicy(store as any, MACHINE_B, [], now);
  assert.equal(policyKept.enabledFeatures.includes('autoplay_human_loop'), true);
});

test('unreadable referral/steps.json awards NO gift', async () => {
  const base = makeMemoryStore();
  const now = new Date('2027-01-03T03:40:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  await base.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true, now));
  await base.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(5, MACHINE_A, 'acct_badsteps', now));

  const store = {
    ...base,
    async get(key: string) {
      if (key === REFERRAL_STEPS_STORE_KEY) throw new Error('steps read error');
      return base.get(key);
    },
  };
  const stepsRead = await readReferralStepsFromStore(store as any, now);
  assert.equal(stepsRead.ok, false);

  const policy = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policy.enabledFeatures.includes('autoplay_human_loop'), false);
});

test('corrupt earned store records owner alert & throws; transient read error throws without alert', async () => {
  const base = makeMemoryStore();
  const now = new Date('2027-01-03T03:45:00Z');
  const MACHINE_CORRUPT = 'aaaaaaaaaaaaaaaa';
  const MACHINE_TRANS = '9999999999999999';
  const RAW_CORRUPT = 'acct_corrupt';
  const HASH_CORRUPT = hashGoogleAccountId(RAW_CORRUPT);
  const RAW_TRANS = 'acct_trans';
  const HASH_TRANS = hashGoogleAccountId(RAW_TRANS);

  await base.setJSON(`host-links/${MACHINE_CORRUPT}`, { accountId: RAW_CORRUPT, active: true });
  await base.setJSON(earnedAccountStoreKey(HASH_CORRUPT), { broken: true });

  await assert.rejects(() => buildSignedFeaturePolicy(base as any, MACHINE_CORRUPT, [], now), /Unable to read earned referral gifts/);
  const alerts = await readCorruptEarnedAlerts(base as any);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].accountKey, HASH_CORRUPT);

  await base.setJSON(`host-links/${MACHINE_TRANS}`, { accountId: RAW_TRANS, active: true });
  const transStore = {
    ...base,
    async get(key: string) {
      if (key === earnedAccountStoreKey(HASH_TRANS)) throw new Error('transient timeout');
      return base.get(key);
    },
  };
  await assert.rejects(() => buildSignedFeaturePolicy(transStore as any, MACHINE_TRANS, [], now), /Unable to read earned referral gifts/);
  const alertsAfterTrans = await readCorruptEarnedAlerts(base as any);
  assert.equal(alertsAfterTrans.length, 1); // no alert for transient read error
});

test('write failure on earned store does not break policy build', async () => {
  const base = makeMemoryStore();
  const now = new Date('2027-01-03T03:50:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  const HASH_WF = hashGoogleAccountId('acct_writefail');
  const earnedKey = earnedAccountStoreKey(HASH_WF);
  await base.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true, now));
  await base.setJSON(REFERRAL_STEPS_STORE_KEY, defaultReferralStepsConfig(now));
  await base.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(5, MACHINE_A, 'acct_writefail', now));

  const store = {
    ...base,
    async setJSON(key: string, value: unknown, opts?: any) {
      if (key === earnedKey) throw new Error('disk full');
      return base.setJSON(key, value, opts);
    },
  };

  const policy = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policy.enabledFeatures.includes('autoplay_human_loop'), true);
});

test('expired earned gift is not granted and legacy machine:<id> gift is MOVED (not copied) so a later account does not get it', async () => {
  const store = makeMemoryStore();
  const now = new Date('2027-01-03T04:00:00Z');
  const past = new Date('2027-01-02T04:00:00Z').toISOString();
  const MACHINE_EXP = 'dddddddddddddddd';
  const MACHINE_MIG = 'eeeeeeeeeeeeeeee';
  const RAW_EXP = 'acct_exp';
  const HASH_EXP = hashGoogleAccountId(RAW_EXP);
  const RAW_FIRST = 'acct_first';
  const HASH_FIRST = hashGoogleAccountId(RAW_FIRST);
  const RAW_SECOND = 'acct_second';

  await store.setJSON(`host-links/${MACHINE_EXP}`, { accountId: RAW_EXP, active: true });
  await store.setJSON(earnedAccountStoreKey(HASH_EXP), {
    schemaVersion: 1,
    accountKey: HASH_EXP,
    gifts: [{ googleAccountHash: HASH_EXP, gift: 'autoplay_human_loop', earnedAtUtc: past, expiresAtUtc: past, stepId: 'step_tmp' }],
  });
  const policyExp = await buildSignedFeaturePolicy(store as any, MACHINE_EXP, [], now);
  assert.equal(policyExp.enabledFeatures.includes('autoplay_human_loop'), false);

  // Legacy machine:<id> moves to HASH_FIRST once host-link is present
  await store.setJSON(earnedAccountStoreKey(`machine:${MACHINE_MIG}`), {
    schemaVersion: 1,
    accountKey: `machine:${MACHINE_MIG}`,
    gifts: [{ googleAccountHash: `machine:${MACHINE_MIG}`, gift: 'autoplay_human_loop', earnedAtUtc: now.toISOString(), expiresAtUtc: null, stepId: 'step_legacy' }],
  });
  await store.setJSON(`host-links/${MACHINE_MIG}`, { accountId: RAW_FIRST, active: true });
  const policyMig = await buildSignedFeaturePolicy(store as any, MACHINE_MIG, [], now);
  assert.equal(policyMig.enabledFeatures.includes('autoplay_human_loop'), true);

  const migrated = await readEarnedAccountGifts(store as any, HASH_FIRST);
  assert.equal(migrated.ok, true);
  if (!migrated.ok) return;
  assert.equal(migrated.gifts[0]?.gift, 'autoplay_human_loop');
  assert.equal(migrated.gifts[0]?.googleAccountHash, HASH_FIRST);

  // Source machine:<id> file is now empty and marked migratedTo: HASH_FIRST
  const sourceAfter = await readEarnedAccountGifts(store as any, `machine:${MACHINE_MIG}`);
  assert.equal(sourceAfter.ok, true);
  if (!sourceAfter.ok) return;
  assert.equal(sourceAfter.gifts.length, 0);
  assert.equal(sourceAfter.migratedTo, HASH_FIRST);

  // Unlink, run policy again with 5 hosts while unlinked (must keep migratedTo and award nothing into machine:<id>),
  // then link to Account B — B must still get NOTHING!
  store.map.delete(`host-links/${MACHINE_MIG}`);
  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true, now));
  await store.setJSON(REFERRAL_STEPS_STORE_KEY, defaultReferralStepsConfig(now));
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(5, MACHINE_MIG, 'unlinked_tmp', now));
  const afterUnlink = await readEarnedAccountGifts(store as any, `machine:${MACHINE_MIG}`);
  assert.equal(afterUnlink.ok, true);
  if (afterUnlink.ok) assert.equal(afterUnlink.migratedTo, HASH_FIRST);

  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, []);
  await store.setJSON(`host-links/${MACHINE_MIG}`, { accountId: RAW_SECOND, active: true });
  const policySecond = await buildSignedFeaturePolicy(store as any, MACHINE_MIG, [], now);
  assert.equal(policySecond.enabledFeatures.includes('autoplay_human_loop'), false);

  // Also test persistEarnedAccountGifts directly against the moved machine:<id> file
  const { persistEarnedAccountGifts } = await import('../netlify/lib/referral-steps.mts');
  await persistEarnedAccountGifts(store as any, `machine:${MACHINE_MIG}`, defaultReferralStepsConfig(now), 5, now);
  const stillMoved = await readEarnedAccountGifts(store as any, `machine:${MACHINE_MIG}`);
  assert.equal(stillMoved.ok, true);
  if (stillMoved.ok) {
    assert.equal(stillMoved.gifts.length, 0);
    assert.equal(stillMoved.migratedTo, HASH_FIRST);
  }
});

test('non-JSON text file is detected as corrupt (alert recorded) and cleared once readable again', async () => {
  const store = makeMemoryStore();
  const now = new Date('2027-01-03T04:10:00Z');
  const MACHINE = 'f1f1f1f1f1f1f1f1';
  const RAW = 'acct_malformed';
  const HASH = hashGoogleAccountId(RAW);
  await store.setJSON(`host-links/${MACHINE}`, { accountId: RAW, active: true });
  await store.set(earnedAccountStoreKey(HASH), '{not valid json');

  await assert.rejects(() => buildSignedFeaturePolicy(store as any, MACHINE, [], now), /Unable to read earned referral gifts/);
  const alerts1 = await readCorruptEarnedAlerts(store as any);
  assert.equal(alerts1.length, 1);
  assert.equal(alerts1[0].accountKey, HASH);

  // Repair the file -> alert is cleared when the console tab loads (not on every host policy read)
  const { clearCorruptEarnedAlert } = await import('../netlify/lib/referral-steps.mts');
  await store.setJSON(earnedAccountStoreKey(HASH), { schemaVersion: 1, accountKey: HASH, gifts: [] });
  await buildSignedFeaturePolicy(store as any, MACHINE, [], now);
  assert.equal((await readCorruptEarnedAlerts(store as any)).length, 1);
  await clearCorruptEarnedAlert(store as any, HASH);
  const alerts2 = await readCorruptEarnedAlerts(store as any);
  assert.equal(alerts2.length, 0);
});

test('console referral-steps.js reads top-level const BASE via vm.runInContext, handles 401 showLogin, preserves errorEn/errorVi, and uses hnmo-console-lang', async () => {
  const calls: Array<{ url: string; init: any }> = [];
  let nextStatus = 500;
  let showLoginCalls = 0;
  const lsMap = new Map<string, string>([['hnmo-console-lang', 'vi']]);
  const fetchFn = async (url: string, init: any) => {
    calls.push({ url, init });
    return {
      ok: false,
      status: nextStatus,
      async json() {
        return { error: 'save_failed', ok: false, errorEn: 'Backend offline', errorVi: 'Máy chủ tạm tắt' };
      },
    };
  };

  function makeFakeEl(tag: string) {
    const children: any[] = [];
    const listeners: Record<string, Function[]> = {};
    const attrs: Record<string, string> = {};
    return {
      tagName: tag.toUpperCase(),
      style: { cssText: '', margin: '', marginLeft: '' },
      children,
      textContent: '',
      value: '',
      innerHTML: '',
      type: '',
      min: '',
      max: '',
      placeholder: '',
      selected: false,
      setAttribute(k: string, v: string) { attrs[k] = v; },
      getAttribute(k: string) { return attrs[k]; },
      appendChild(c: any) { children.push(c); return c; },
      addEventListener(ev: string, fn: Function) { (listeners[ev] ||= []).push(fn); },
    };
  }

  const fakeDoc = {
    documentElement: { lang: 'en' },
    createElement: makeFakeEl,
  };
  const container: any = makeFakeEl('div');
  container.ownerDocument = fakeDoc;

  const code = readFileSync(new URL('../public/console/referral-steps.js', import.meta.url), 'utf8');
  const ctx = vm.createContext({
    // Do NOT put BASE on global object as a property — declare `const BASE` in its own classic script just like console-page.mts!
    showLogin: () => { showLoginCalls++; },
    api: async () => { throw new Error('save_failed'); },
    localStorage: {
      getItem: (k: string) => lsMap.get(k) ?? null,
      setItem: (k: string, v: string) => { lsMap.set(k, v); },
    },
    fetch: fetchFn,
    Intl,
    Date,
    JSON,
    Object,
    Array,
    Number,
    String,
    Error,
    console,
  });
  vm.runInContext('this.globalThis = this;', ctx);
  vm.runInContext("const BASE = '/c/x';", ctx, { filename: 'console-page.inline.js' });
  vm.runInContext(code, ctx, { filename: 'public/console/referral-steps.js' });
  const mod = vm.runInContext('HnmoReferralStepsConsole', ctx);
  const panel = mod.renderReferralStepsPanel(container, {});
  await panel.reload();
  assert.ok(calls.length >= 1);
  assert.equal(calls[0].url, '/c/x/api/referral-program');
  assert.equal(calls[0].init.headers['X-Console'], '1');
  assert.equal(calls[0].init.credentials, 'same-origin');

  const findAlert = (node: any): string | null => {
    if (node.getAttribute?.('role') === 'alert') return node.textContent;
    for (const ch of node.children ?? []) {
      const hit = findAlert(ch);
      if (hit) return hit;
    }
    return null;
  };
  assert.equal(findAlert(container), 'Máy chủ tạm tắt');

  // Verify 401 calls showLogin()
  nextStatus = 401;
  await panel.reload();
  assert.equal(showLoginCalls, 1);
});
