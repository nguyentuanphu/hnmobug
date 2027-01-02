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

function makeQualifiedRecords(count: number, referrerMachineId: string, referrerGoogleIdHash: string, now: Date) {
  return Array.from({ length: count }, (_, idx) => {
    const i = idx + 1;
    return {
      attributionId: `ref_${referrerMachineId}_${i}`,
      referrerGoogleIdHash,
      referredGoogleIdHash: `ghash_ref_${i}`,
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

test('E2E referral steps: set 3 -> qualify -> remove step & drop count to 0 -> gift stays -> 2nd computer gets it -> other account does not', async () => {
  const store = makeMemoryStore();
  const now = new Date('2027-01-03T03:20:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  const MACHINE_A2 = 'cccccccccccccccc';
  const MACHINE_B = 'bbbbbbbbbbbbbbbb';

  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true, now));
  const emptySteps = removeReferralStep(defaultReferralStepsConfig(now), 'step_default_5_autoplay', now, 'owner');
  assert.equal(emptySteps.ok, true);
  if (!emptySteps.ok) return;
  const custom3 = addReferralStep(emptySteps.config, { requiredHosts: 3, gift: 'autoplay_human_loop', durationDays: null }, now, 'owner');
  assert.equal(custom3.ok, true);
  if (!custom3.ok) return;
  await store.setJSON(REFERRAL_STEPS_STORE_KEY, custom3.config);

  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(3, MACHINE_A, 'ghash_alpha', now));

  const policyA = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policyA.enabledFeatures.includes('autoplay_human_loop'), true);

  const earnedAfter = await readEarnedAccountGifts(store as any, 'ghash_alpha');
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

  const policyAAfterRemove = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  // Note: records are empty now, so MACHINE_A needs host-links to know it is ghash_alpha.
  // Verify with host-link on BOTH MACHINE_A and second computer MACHINE_A2:
  await store.setJSON(`host-links/${MACHINE_A}`, { accountId: 'ghash_alpha', active: true });
  await store.setJSON(`host-links/${MACHINE_A2}`, { accountId: 'ghash_alpha', active: true });
  assert.equal(policyAAfterRemove.enabledFeatures.includes('autoplay_human_loop'), false);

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
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(5, MACHINE_A, 'ghash_10', now));

  const policy = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policy.enabledFeatures.includes('autoplay_human_loop'), false);
});

test('program OFF awards NO new gift, but keeps already-earned gifts', async () => {
  const store = makeMemoryStore();
  const now = new Date('2027-01-03T03:35:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  const MACHINE_B = 'bbbbbbbbbbbbbbbb';

  // Program OFF with 5 hosts -> NO new gift
  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), false, now));
  await store.setJSON(REFERRAL_STEPS_STORE_KEY, defaultReferralStepsConfig(now));
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(5, MACHINE_A, 'ghash_off', now));

  const policyOff = await buildSignedFeaturePolicy(store as any, MACHINE_A, [], now);
  assert.equal(policyOff.enabledFeatures.includes('autoplay_human_loop'), false);

  // Machine B already earned earlier -> keeps gift even while program is OFF
  await store.setJSON(`host-links/${MACHINE_B}`, { accountId: 'ghash_earned', active: true });
  await store.setJSON(earnedAccountStoreKey('ghash_earned'), {
    schemaVersion: 1,
    accountKey: 'ghash_earned',
    gifts: [{ googleAccountHash: 'ghash_earned', gift: 'autoplay_human_loop', earnedAtUtc: now.toISOString(), expiresAtUtc: null, stepId: 'step_default_5_autoplay' }],
  });
  const policyKept = await buildSignedFeaturePolicy(store as any, MACHINE_B, [], now);
  assert.equal(policyKept.enabledFeatures.includes('autoplay_human_loop'), true);
});

test('unreadable referral/steps.json awards NO gift', async () => {
  const base = makeMemoryStore();
  const now = new Date('2027-01-03T03:40:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  await base.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true, now));
  await base.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(5, MACHINE_A, 'ghash_badsteps', now));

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

test('unreadable earned store throws so Hub never signs a policy missing earned gifts', async () => {
  const base = makeMemoryStore();
  const now = new Date('2027-01-03T03:45:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  const earnedKey = earnedAccountStoreKey('ghash_err');
  await base.setJSON(`host-links/${MACHINE_A}`, { accountId: 'ghash_err', active: true });

  const store = {
    ...base,
    async get(key: string) {
      if (key === earnedKey) throw new Error('earned read error');
      return base.get(key);
    },
  };

  await assert.rejects(() => buildSignedFeaturePolicy(store as any, MACHINE_A, [], now), /Unable to read earned referral gifts/);
});

test('write failure on earned store does not break policy build', async () => {
  const base = makeMemoryStore();
  const now = new Date('2027-01-03T03:50:00Z');
  const MACHINE_A = 'aaaaaaaaaaaaaaaa';
  const earnedKey = earnedAccountStoreKey('ghash_writefail');
  await base.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true, now));
  await base.setJSON(REFERRAL_STEPS_STORE_KEY, defaultReferralStepsConfig(now));
  await base.setJSON(REFERRAL_TIMEGATE_RECORDS_STORE_KEY, makeQualifiedRecords(5, MACHINE_A, 'ghash_writefail', now));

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

test('expired earned gift is not granted and legacy machine:<id> gift migrates to Google account', async () => {
  const store = makeMemoryStore();
  const now = new Date('2027-01-03T04:00:00Z');
  const past = new Date('2027-01-02T04:00:00Z').toISOString();
  const MACHINE_EXP = 'dddddddddddddddd';
  const MACHINE_MIG = 'eeeeeeeeeeeeeeee';

  await store.setJSON(`host-links/${MACHINE_EXP}`, { accountId: 'ghash_exp', active: true });
  await store.setJSON(earnedAccountStoreKey('ghash_exp'), {
    schemaVersion: 1,
    accountKey: 'ghash_exp',
    gifts: [{ googleAccountHash: 'ghash_exp', gift: 'autoplay_human_loop', earnedAtUtc: past, expiresAtUtc: past, stepId: 'step_tmp' }],
  });
  const policyExp = await buildSignedFeaturePolicy(store as any, MACHINE_EXP, [], now);
  assert.equal(policyExp.enabledFeatures.includes('autoplay_human_loop'), false);

  // Legacy machine:<id> migrates to ghash_mig once host-link is present
  await store.setJSON(earnedAccountStoreKey(`machine:${MACHINE_MIG}`), {
    schemaVersion: 1,
    accountKey: `machine:${MACHINE_MIG}`,
    gifts: [{ googleAccountHash: `machine:${MACHINE_MIG}`, gift: 'autoplay_human_loop', earnedAtUtc: now.toISOString(), expiresAtUtc: null, stepId: 'step_legacy' }],
  });
  await store.setJSON(`host-links/${MACHINE_MIG}`, { accountId: 'ghash_mig', active: true });
  const policyMig = await buildSignedFeaturePolicy(store as any, MACHINE_MIG, [], now);
  assert.equal(policyMig.enabledFeatures.includes('autoplay_human_loop'), true);

  const migrated = await readEarnedAccountGifts(store as any, 'ghash_mig');
  assert.equal(migrated.ok, true);
  if (!migrated.ok) return;
  assert.equal(migrated.gifts[0]?.gift, 'autoplay_human_loop');
  assert.equal(migrated.gifts[0]?.googleAccountHash, 'ghash_mig');
});

test('console referral-steps.js calls BASE + /api/referral-program with X-Console: 1 and displays load error', async () => {
  const calls: Array<{ url: string; init: any }> = [];
  const prevFetch = (globalThis as any).fetch;
  const prevBase = (globalThis as any).BASE;
  (globalThis as any).BASE = '/c/test-slug';
  (globalThis as any).fetch = async (url: string, init: any) => {
    calls.push({ url, init });
    return {
      ok: false,
      status: 500,
      async json() {
        return { ok: false, errorEn: 'Backend offline', errorVi: 'Máy chủ tạm tắt' };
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

  try {
    const code = readFileSync(new URL('../public/console/referral-steps.js', import.meta.url), 'utf8');
    const sandbox: any = {
      BASE: '/c/test-slug',
      fetch: (globalThis as any).fetch,
      Intl,
      Date,
      JSON,
      Object,
      Array,
      Number,
      String,
      Error,
      console,
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(code, sandbox, { filename: 'public/console/referral-steps.js' });
    const mod = sandbox.HnmoReferralStepsConsole;
    const panel = mod.renderReferralStepsPanel(container, {});
    await panel.reload();
    assert.ok(calls.length >= 1);
    assert.equal(calls[0].url, '/c/test-slug/api/referral-program');
    assert.equal(calls[0].init.headers['X-Console'], '1');
    assert.equal(calls[0].init.credentials, 'same-origin');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.op, 'steps-list');

    // Verify error alert was rendered visibly instead of being swallowed
    const findAlert = (node: any): string | null => {
      if (node.getAttribute?.('role') === 'alert') return node.textContent;
      for (const ch of node.children ?? []) {
        const hit = findAlert(ch);
        if (hit) return hit;
      }
      return null;
    };
    assert.equal(findAlert(container), 'Backend offline');
  } finally {
    (globalThis as any).fetch = prevFetch;
    if (prevBase === undefined) delete (globalThis as any).BASE;
    else (globalThis as any).BASE = prevBase;
  }
});
