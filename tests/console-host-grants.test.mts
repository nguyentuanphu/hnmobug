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
  assert.ok(ladderText.includes('Advanced Auto Play'));
  assert.equal(ladderText.includes('mobile_afk_companion'), false);
  assert.equal(ladderText.includes('smart_bots_v2'), false);
  assert.equal(EXCLUSIVE_4_TIER_PRIZE_LADDER.length, 1);
  assert.equal(EXCLUSIVE_4_TIER_PRIZE_LADDER[0].requiredHosts, 5);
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
  assert.match(grantsSrc, /checked:\s*false/);
  assert.match(grantsSrc, /hpg-disambiguate-list/);
  assert.match(grantsSrc, /data-revoke-feature/);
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

  // 2. Per-host grants: second grant does NOT delete first; featureExpiries signed into payload; named revoke removes only that feature
  const grantPerm = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/host-features`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'grant', hostId: MACHINE_A, featureKeys: ['autoplay_human_loop'], ttl: 'permanent', permanent: true }),
    }),
    CTX,
  );
  assert.equal(grantPerm.status, 200);

  const grantRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/host-features`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'grant', hostId: MACHINE_A, featureKeys: ['smart_bots_v2'], ttl: '7d', permanent: false }),
    }),
    CTX,
  );
  assert.equal(grantRes.status, 200);

  const pBoth = await buildSignedFeaturePolicy(store, MACHINE_A, []);
  assert.equal(pBoth.enabledFeatures.includes('autoplay_human_loop'), true);
  assert.equal(pBoth.enabledFeatures.includes('smart_bots_v2'), true);
  assert.equal(typeof pBoth.featureExpiries?.smart_bots_v2, 'string');
  assert.equal(pBoth.featureExpiries?.autoplay_human_loop, undefined);
  assert.equal((await buildSignedFeaturePolicy(store, MACHINE_B, [])).enabledFeatures.includes('smart_bots_v2'), false);

  // Expired 7d grant is gone at the next policy while permanent grant stays active
  const after8Days = new Date(Date.now() + 8 * DAY);
  const pAfter8 = await buildSignedFeaturePolicy(store, MACHINE_A, [], after8Days);
  assert.equal(pAfter8.enabledFeatures.includes('smart_bots_v2'), false);
  assert.equal(pAfter8.enabledFeatures.includes('autoplay_human_loop'), true);

  // Named revoke removes ONLY smart_bots_v2, keeping autoplay_human_loop
  const revOne = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/host-features`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'revoke', hostId: MACHINE_A, featureKey: 'smart_bots_v2' }),
    }),
    CTX,
  );
  assert.equal(revOne.status, 200);
  const pAfterRevOne = await buildSignedFeaturePolicy(store, MACHINE_A, []);
  assert.equal(pAfterRevOne.enabledFeatures.includes('smart_bots_v2'), false);
  assert.equal(pAfterRevOne.enabledFeatures.includes('autoplay_human_loop'), true);

  // Revoke autoplay_human_loop by name -> both gone
  const revTwo = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/host-features`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'revoke', hostId: MACHINE_A, featureKey: 'autoplay_human_loop' }),
    }),
    CTX,
  );
  assert.equal(revTwo.status, 200);
  assert.equal((await buildSignedFeaturePolicy(store, MACHINE_A, [])).enabledFeatures.includes('autoplay_human_loop'), false);

  // 3. Referral Prize Ladder via console toggle (Tier 2 = 3 hosts -> Map Studio only, Tier 3 = 5 hosts -> autoplay_human_loop)
  const refToggle = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/referral-program`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'toggle', enabled: true }),
    }),
    CTX,
  );
  assert.equal(refToggle.status, 200);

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
  assert.equal(pTier2.enabledFeatures.includes('mobile_afk_companion'), false);
  assert.equal(pTier2.enabledFeatures.includes('autoplay_human_loop'), false);

  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_KEY, [mkRec(1), mkRec(2), mkRec(3), mkRec(4), mkRec(5)]);
  const pTier3 = await buildSignedFeaturePolicy(store, MACHINE_A, []);
  assert.equal(pTier3.enabledFeatures.includes('autoplay_human_loop'), true);
  assert.equal(pTier3.enabledFeatures.includes('smart_bots_v2'), false);

  // 4. Failed switch save returns 500 with EN + VI sentence errors instead of raw code only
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
  const failBody = await failRes.json() as { error: string; errorEn?: string; errorVi?: string };
  assert.ok(failBody.errorEn && failBody.errorEn.includes(' '), 'errorEn must be a sentence');
  assert.ok(failBody.errorVi && failBody.errorVi.includes(' '), 'errorVi must be a sentence');
  store.setJSON = origSetJson;
});

test('HMB-AD-01 referral end-to-end: account-portal referral-claim + heartbeat uptime unlock autoplay_human_loop at 5 hosts without manual records', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('devices/mine', { id: 'mine', name: 'owner-browser', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });

  const { default: accountPortalFn } = await import('../netlify/functions/account-portal.mts');
  const { recordReferralHeartbeatUptime } = await import('../netlify/lib/referral-timegate-entitlement.mts');
  const { ACCOUNT_COOKIE, HOST_ACCOUNT_AUDIENCE, signAccountValue } = await import('../netlify/lib/accounts.mts');

  const REFERRER = '1111111111111111';
  await store.setJSON('accounts/acc-referrer', {
    id: 'acc-referrer',
    email: 'referrer@example.com',
    googleSubHash: 'google-sub-referrer',
    verifiedMethods: ['google'],
    createdAt: '2026-12-28T00:00:00Z',
  });
  await store.setJSON(`host-links/${REFERRER}`, {
    machine: REFERRER,
    accountId: 'acc-referrer',
    active: true,
    rev: 1,
    linkedAt: '2026-12-28T00:00:00Z',
  });
  // Enable referral program via real console.mts
  const onRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/referral-program`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'toggle', enabled: true }),
    }),
    CTX,
  );
  assert.equal(onRes.status, 200);

  // 5 invited hosts sign in, link their servers, and claim referral via real account-portal.mts
  for (let i = 1; i <= 5; i++) {
    const invitedMachine = `300000000000000${i}`;
    const accId = `acc-invited-${i}`;
    await store.setJSON(`accounts/${accId}`, {
      id: accId,
      email: `host${i}@example.com`,
      googleSubHash: `google-sub-invited-${i}`,
      verifiedMethods: ['google'],
      verified: true,
      createdAt: '2026-12-28T00:00:00Z',
    });
    await store.setJSON(`host-links/${invitedMachine}`, {
      machine: invitedMachine,
      accountId: accId,
      active: true,
      rev: 1,
      linkedAt: '2026-12-28T00:00:00Z',
    });
    await store.setJSON(`account-sessions/sess-${i}`, {
      id: `sess-${i}`,
      accountId: accId,
      createdAt: '2026-12-28T00:00:00Z',
      expiresAt: new Date(Date.now() + 7 * DAY).toISOString(),
    });
    const accCookie = `${ACCOUNT_COOKIE}=${signAccountValue({
      aid: accId,
      sid: `sess-${i}`,
      exp: Date.now() + 7 * DAY,
      aud: HOST_ACCOUNT_AUDIENCE,
    })}`;
    const claimRes = await accountPortalFn(
      new Request('https://hub.example/api/account/referral-claim', {
        method: 'POST',
        headers: {
          Cookie: accCookie,
          Origin: 'https://hub.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ machine: invitedMachine, referrerMachineId: REFERRER }),
      }),
      CTX,
    );
    assert.equal(claimRes.status, 200);

    // 3 distinct Sydney days of heartbeat uptime
    for (const dayOffset of [0, 1, 2]) {
      const hbRes = await recordReferralHeartbeatUptime(store, {
        machineId: invitedMachine,
        uptimeHoursDelta: 2.5,
        realHumanLoginsDelta: 1,
        now: new Date(Date.UTC(2026, 11, 28 + dayOffset, 4, 0, 0)),
      });
      assert.equal(hbRes.ok, true);
    }
  }

  const policy = await buildSignedFeaturePolicy(store, REFERRER, [], new Date('2026-12-31T05:00:00Z'));
  assert.equal(policy.enabledFeatures.includes('autoplay_human_loop'), true);
});

test('HMB-AD-01 UI interaction: grant two features separately, disambiguate duplicate names, revoke one and the other stays', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('devices/mine', { id: 'mine', name: 'owner-browser', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });

  const HOST_1 = '1111222233334444';
  const HOST_2 = '5555666677778888';

  function makeDom() {
    class FakeNode {
      tagName: string;
      attrs: Record<string, string> = {};
      children: FakeNode[] = [];
      listeners: Record<string, Array<(e: unknown) => void>> = {};
      textContent = '';
      value = '';
      checked = false;
      disabled = false;
      className = '';
      id = '';
      constructor(tag: string) { this.tagName = tag.toUpperCase(); }
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
        if (k === 'value') this.value = v;
      }
      getAttribute(k: string) { return this.attrs[k] ?? null; }
      appendChild(c: FakeNode | { textContent: string }) {
        if (c instanceof FakeNode) this.children.push(c);
        else { const n = new FakeNode('#text'); n.textContent = c.textContent; this.children.push(n); }
        return c;
      }
      addEventListener(ev: string, fn: (e: unknown) => void) {
        (this.listeners[ev] ??= []).push(fn);
      }
      dispatch(ev: string, payload: unknown = {}) {
        for (const fn of this.listeners[ev] ?? []) fn(payload);
      }
      set innerHTML(_v: string) { this.children = []; }
      findAll(pred: (n: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
        if (pred(this)) out.push(this);
        for (const c of this.children) c.findAll(pred, out);
        return out;
      }
      findOne(pred: (n: FakeNode) => boolean): FakeNode | null {
        return this.findAll(pred)[0] ?? null;
      }
    }
    const doc = {
      documentElement: { lang: 'en' },
      head: new FakeNode('head'),
      createElement: (tag: string) => new FakeNode(tag),
      createTextNode: (txt: string) => ({ textContent: txt }),
      getElementById: () => null,
    };
    const rootEl = new FakeNode('div');
    (rootEl as unknown as { ownerDocument: unknown }).ownerDocument = doc;
    return { FakeNode, rootEl };
  }

  const { rootEl } = makeDom();
  const grantsSrc = readFileSync(new URL('../public/console/host-picker-grants.js', import.meta.url), 'utf8');
  const sandbox: { HnmoHostPickerGrantsConsole?: { renderHostGrantsPanel: (el: unknown, opts: unknown) => void } } = {};
  runInNewContext(grantsSrc, sandbox);

  const api = async (action: string, body?: unknown) => {
    const res = await consoleFn(
      new Request(`https://hub.example/c/${SLUG}/api/${action}`, {
        method: body !== undefined ? 'POST' : 'GET',
        headers: { Cookie: cookie, 'X-Console': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      CTX,
    );
    return res.json();
  };

  sandbox.HnmoHostPickerGrantsConsole!.renderHostGrantsPanel(rootEl, {
    lang: 'en',
    initialHosts: [
      { hostId: HOST_1, machineId: HOST_1, serverName: 'My Server', ownerEmail: 'a@example.com', status: 'online' },
      { hostId: HOST_2, machineId: HOST_2, serverName: 'My Server', ownerEmail: 'b@example.com', status: 'online' },
    ],
    initialGrants: [],
    api,
  });

  // 1. No checkbox ticked in advance
  const initialBoxes = rootEl.findAll((n) => n.getAttribute('data-grant-feature') !== null);
  assert.equal(initialBoxes.length, 3);
  assert.equal(initialBoxes.every((b) => b.checked === false), true);

  // 2. Duplicate server name triggers disambiguation instead of picking first
  rootEl.findOne((n) => n.getAttribute('data-testid') === 'hpg-hostid')!.value = 'My Server';
  rootEl.findOne((n) => n.tagName === 'FORM')!.dispatch('submit', { preventDefault() {} });
  const disambig = rootEl.findOne((n) => n.getAttribute('data-testid') === 'hpg-disambiguate-list');
  assert.ok(disambig, 'disambiguation list must render for duplicate server names');

  // Click HOST_1 from disambiguation list
  rootEl.findOne((n) => n.getAttribute('data-pick-host') === HOST_1)!.dispatch('click');
  assert.equal(rootEl.findOne((n) => n.getAttribute('data-testid') === 'hpg-hostid')!.value, HOST_1);

  // 3. Grant autoplay_human_loop permanently
  rootEl.findOne((n) => n.getAttribute('data-grant-feature') === 'autoplay_human_loop')!.checked = true;
  rootEl.findOne((n) => n.getAttribute('data-testid') === 'hpg-ttl')!.value = 'permanent';
  rootEl.findOne((n) => n.tagName === 'FORM')!.dispatch('submit', { preventDefault() {} });
  await new Promise((r) => setTimeout(r, 20));

  // 4. Grant smart_bots_v2 for 7 days on the same host
  rootEl.findOne((n) => n.getAttribute('data-testid') === 'hpg-hostid')!.value = HOST_1;
  rootEl.findOne((n) => n.getAttribute('data-grant-feature') === 'smart_bots_v2')!.checked = true;
  rootEl.findOne((n) => n.getAttribute('data-testid') === 'hpg-ttl')!.value = '7d';
  rootEl.findOne((n) => n.tagName === 'FORM')!.dispatch('submit', { preventDefault() {} });
  await new Promise((r) => setTimeout(r, 20));

  // Both features appear with their own Revoke buttons
  const revAuto = rootEl.findOne((n) => n.getAttribute('data-revoke-feature') === 'autoplay_human_loop');
  const revBots = rootEl.findOne((n) => n.getAttribute('data-revoke-feature') === 'smart_bots_v2');
  assert.ok(revAuto && revBots, 'both grants must have separate named Revoke buttons');

  // 5. Revoke smart_bots_v2 -> autoplay_human_loop stays in UI and signed policy
  revBots!.dispatch('click');
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(rootEl.findOne((n) => n.getAttribute('data-revoke-feature') === 'autoplay_human_loop'), 'autoplay_human_loop must remain');
  assert.equal(rootEl.findOne((n) => n.getAttribute('data-revoke-feature') === 'smart_bots_v2'), null);

  const finalPolicy = await buildSignedFeaturePolicy(store, HOST_1, []);
  assert.equal(finalPolicy.enabledFeatures.includes('autoplay_human_loop'), true);
  assert.equal(finalPolicy.enabledFeatures.includes('smart_bots_v2'), false);
});
