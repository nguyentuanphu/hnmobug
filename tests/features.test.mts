import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { issueAccountClaimToken, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import {
  ALL_CATALOG_FEATURE_IDS,
  buildSignedFeaturePolicy,
  evaluateHostFeatures,
  readFeaturePolicy,
  saveFeaturePolicy,
  verifySignedFeaturePolicy,
  type SignedFeaturePolicy,
} from '../netlify/lib/features.mts';
import { licenceKeys, useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey } from '../netlify/lib/keys.mts';
import { checkLicence } from '../netlify/lib/license.mts';
import { DEFAULT_CATALOGUE, forSale, readCatalogue, saveCatalogue, type Package } from '../netlify/lib/shop.mts';
import consoleFn from '../netlify/functions/console.mts';
import directoryFn from '../netlify/functions/directory.mts';
import shopFn from '../netlify/functions/licence-packages.mts';
import webhookFn from '../netlify/functions/licence-stripe.mts';
import requestFn from '../netlify/functions/report.mts';
import setupFn from '../netlify/functions/setup.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.ACCOUNT_SESSION_SECRET ??= 'a'.repeat(40);
process.env.ACCOUNT_PII_SECRET ??= 'p'.repeat(40);
process.env.ACCOUNT_HASH_SALT ??= 'h'.repeat(32);

const CTX = { ip: '203.0.113.42' };
const MACHINE_A = 'aa11bb22cc33dd44';
const MACHINE_B = '55ee66ff77001122';
const FOLDER_A = '1234567890abcdef';
const STRIPE_KEY = 'sk_test_fixture';
const STRIPE_HOOK = 'whsec_fixture';

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://hnmo.au${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date());
const plus = (days: number) => new Date(Date.parse(today() + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

function stripeHook(event: object) {
  const body = JSON.stringify(event);
  const stamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', STRIPE_HOOK).update(`${stamp}.${body}`).digest('hex');
  return webhookFn(new Request('https://hnmo.au/api/licence-stripe', {
    method: 'POST',
    headers: { 'stripe-signature': `t=${stamp},v1=${signature}` },
    body,
  }));
}

function setupEnv(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  const saved = { ...process.env };
  Object.assign(process.env, { LICENCE_STRIPE_TEST_KEY: STRIPE_KEY, LICENCE_STRIPE_WEBHOOK_SECRET: STRIPE_HOOK });
  const purged: string[][] = [];
  usePurgerForTests(async (tags) => { purged.push(tags); });

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body instanceof URLSearchParams ? init.body.toString() : String(init?.body ?? '');
    if (url === 'https://api.stripe.com/v1/checkout/sessions') {
      const order = new URLSearchParams(body).get('metadata[hnmo_order]');
      return Response.json({
        id: 'cs_test_' + order!.replaceAll('-', ''),
        url: 'https://checkout.stripe.com/c/pay/cs_test_feature',
        livemode: false,
      });
    }
    return new Response('no network in tests', { status: 599 });
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = realFetch;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    usePurgerForTests(null);
    useStoreForTests(null);
  });

  const makeKey = makeLicenceKey();
  return { store, purged, makeKey };
}

async function createConsoleCookie(store: ReturnType<typeof memoryStore>): Promise<string> {
  await store.setJSON('devices/dev1', { id: 'dev1' });
  return 'hnmo_session=' + signSession({ d: 'dev1', exp: Date.now() + 3600_000 });
}

function catalogueWithFeaturePacks(): Package[] {
  const base = DEFAULT_CATALOGUE.map((p) => (p.kind === 'trial' ? p : { ...p, prices: { usd: 2500, aud: 3500 } }));
  return [
    ...base,
    {
      id: 'pack-payments-vip',
      kind: 'addon',
      addon: 'feature',
      features: ['payments-vip'],
      name: { en: 'Payments & VIP Pack', vi: 'Gói Thanh toán & VIP' },
      description: { en: 'Live VietQR/Stripe/PayOS + VIP tiers.', vi: 'Nạp tiền thật & VIP.' },
      seasons: [],
      billing: 'once',
      durationDays: null,
      prices: { usd: 4900, aud: 6900 },
      order: 60,
      active: true,
    },
    {
      id: 'pack-autoplay',
      kind: 'addon',
      addon: 'feature',
      features: ['ultimate-autoplay'],
      name: { en: 'Ultimate Autoplay Pro', vi: 'Tự đánh Pro' },
      description: { en: 'Advanced Alt+Z automation.', vi: 'Tự đánh nâng cao.' },
      seasons: [],
      billing: 'once',
      durationDays: null,
      prices: { usd: 2900 },
      order: 61,
      active: true,
    },
  ];
}

async function ask(machine: string, token = 'tok_' + machine.padEnd(30, 'x')): Promise<{ request: string; token: string }> {
  const res = await requestFn(post('/api/request', { machine, name: 'Host ' + machine.slice(0, 4), contact: '', players: 50, message: '', token }), CTX);
  assert.equal(res.status, 200);
  return { request: ((await res.json()) as { request: string }).request, token };
}

test('1. Default OFF (enforceFeatureGates=false): all catalog features default ON, feature add-ons hidden & checkout refused', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  await saveCatalogue(store, catalogueWithFeaturePacks());

  const policy = await readFeaturePolicy(store);
  assert.equal(policy.enforceFeatureGates, false);
  assert.deepEqual(policy.globalDisable, []);
  assert.deepEqual(policy.hostOverrides, {});

  // Public packages endpoint reports enforceFeatureGates=false and hides addon:'feature' packs
  const shopRes = await shopFn(new Request('https://hnmo.au/api/licence-packages'));
  assert.equal(shopRes.status, 200);
  const shopJson = (await shopRes.json()) as { packages: Package[]; enforceFeatureGates: boolean };
  assert.equal(shopJson.enforceFeatureGates, false);
  assert.equal(shopJson.packages.some((p) => p.addon === 'feature'), false);

  // NC-1: Cannot check out hidden feature add-on while gates switch is OFF
  const reqA = await ask(MACHINE_A);
  const buyHidden = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A,
    ...reqA,
    packageId: 'pack-payments-vip',
    currency: 'usd',
    provider: 'stripe',
  }), CTX);
  assert.equal(buyHidden.status, 404);

  // Setup, weekly, update-check, and /api/licence all carry signed featurePolicy with all catalog features ON
  const pems = await licenceKeys(store);
  const setupRes = await setupFn(post('/api/setup', {
    machine: MACHINE_A,
    system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, freeDiskGb: 40, dotnet: '9.0' },
    game: { name: 'AlphaMU', seasons: ['s6'], servers: ['GS1'], publicAddress: 'https://alpha.example', language: 'en' },
  }), CTX);
  assert.equal(setupRes.status, 200);
  const setupBody = (await setupRes.json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(setupBody.featurePolicy, pems), true);
  assert.equal(setupBody.featurePolicy.enforceFeatureGates, false);
  for (const fid of ALL_CATALOG_FEATURE_IDS) {
    assert.ok(setupBody.featurePolicy.enabledFeatures.includes(fid), `${fid} should default ON`);
  }

  const updateRes = await updateCheckFn(post('/api/update-check', { machineId: MACHINE_A, buildStamp: '2026.12.16' }), CTX);
  assert.equal(updateRes.status, 404); // no release published yet, still includes featurePolicy!
  const updateBody = (await updateRes.json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(updateBody.featurePolicy, pems), true);

  const weeklyRes = await weeklyFn(post('/api/weekly', {
    machine: MACHINE_A,
    folder: FOLDER_A,
    version: '1.0.8',
    os: 'Linux',
    uptimeHours: 10,
    game: { name: 'AlphaMU' },
    host: { name: 'Alpha' },
    players: { online: 3, peak: 5, limit: 10, accounts: 5, characters: 8 },
    health: { crashes: 0, errors: 0, integrity: 'ok' },
    features: { season9: true, arena: true, expRate: 10, dropRate: 30, plugins: [] },
  }), CTX);
  assert.equal(weeklyRes.status, 200);
  const weeklyBody = (await weeklyRes.json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(weeklyBody.featurePolicy, pems), true);

  const pollRes = await requestFn(post('/api/licence', { machine: MACHINE_A, ...reqA }), CTX);
  assert.equal(pollRes.status, 200);
  const pollBody = (await pollRes.json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(pollBody.featurePolicy, pems), true);
});

test('2. Switch ON (enforceFeatureGates=true): feature packs gated, checkout unlocks signed features, preserves on move, rejects tampering', async (t) => {
  const { store, purged, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  await saveCatalogue(store, catalogueWithFeaturePacks());
  const cookie = await createConsoleCookie(store);
  const slug = process.env.CONSOLE_SLUG!;

  // Owner enables enforceFeatureGates -> purges licence-packages CDN tag
  const toggleRes = await consoleFn(post(`/c/${slug}/api/features-policy`, { enforceFeatureGates: true }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  assert.equal(toggleRes.status, 200);
  assert.ok(purged.flat().includes('licence-packages'));

  const shopJson = (await (await shopFn(new Request('https://hnmo.au/api/licence-packages'))).json()) as { packages: Package[]; enforceFeatureGates: boolean };
  assert.equal(shopJson.enforceFeatureGates, true);
  assert.equal(shopJson.packages.some((p) => p.id === 'pack-payments-vip'), true);
  assert.equal(shopJson.packages.some((p) => p.id === 'pack-autoplay'), true);

  // Before purchasing: free host gets enabledFeatures = []
  const reqFree = await ask(MACHINE_B);
  const freePoll = (await (await requestFn(post('/api/licence', { machine: MACHINE_B, ...reqFree }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(freePoll.featurePolicy.enforceFeatureGates, true);
  assert.deepEqual(freePoll.featurePolicy.enabledFeatures, []);

  // Host A buys standalone addon: 'feature' (even without prior plan!), Stripe webhook issues signed licence with features
  const reqA = await ask(MACHINE_A);
  const checkoutRes = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A,
    ...reqA,
    packageId: 'pack-payments-vip',
    currency: 'usd',
    provider: 'stripe',
  }), CTX);
  assert.equal(checkoutRes.status, 200);
  const { order } = (await checkoutRes.json()) as { order: string; url: string };

  const hookRes = await stripeHook({
    id: 'evt_feat1',
    type: 'checkout.session.completed',
    livemode: false,
    data: {
      object: {
        id: 'cs_test_' + order.replaceAll('-', ''),
        payment_status: 'paid',
        currency: 'usd',
        amount_total: 4900,
        metadata: { hnmo_order: order },
      },
    },
  });
  assert.equal(hookRes.status, 200);

  const pollPaid = (await (await requestFn(post('/api/licence', { machine: MACHINE_A, ...reqA }), CTX)).json()) as {
    status: string;
    licence: string;
    featurePolicy: SignedFeaturePolicy;
  };
  assert.equal(pollPaid.status, 'issued');
  assert.ok(pollPaid.licence);

  const pems = await licenceKeys(store);
  const parsed = checkLicence(pollPaid.licence, today(), pems);
  assert.equal(parsed.valid, true);
  if (parsed.valid) {
    assert.deepEqual(parsed.features, ['payments-vip']);
    assert.equal(parsed.maxPlayers, 10);
  }
  assert.equal(verifySignedFeaturePolicy(pollPaid.featurePolicy, pems), true);
  assert.deepEqual(pollPaid.featurePolicy.enabledFeatures, ['payments-vip']);

  // Signed feature entitlement reflected on /api/update-check too
  const upPaid = await updateCheckFn(post('/api/update-check', {
    machineId: MACHINE_A,
    licence: Buffer.from(pollPaid.licence, 'utf8').toString('base64'),
  }), CTX);
  const upBody = (await upPaid.json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(upBody.featurePolicy, pems), true);
  assert.deepEqual(upBody.featurePolicy.enabledFeatures, ['payments-vip']);

  // Move licence from MACHINE_A -> MACHINE_B preserves bonusFeatures!
  const moveRes = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A,
    ...reqA,
    packageId: 'move',
    toMachine: MACHINE_B,
    currency: 'usd',
    provider: 'stripe',
  }), CTX);
  assert.equal(moveRes.status, 200);
  const { order: moveOrder } = (await moveRes.json()) as { order: string };
  await stripeHook({
    id: 'evt_move1',
    type: 'checkout.session.completed',
    livemode: false,
    data: {
      object: {
        id: 'cs_test_' + moveOrder.replaceAll('-', ''),
        payment_status: 'paid',
        currency: 'usd',
        amount_total: 2500,
        metadata: { hnmo_order: moveOrder },
      },
    },
  });
  const pollMoved = (await (await requestFn(post('/api/licence', { machine: MACHINE_B, ...reqFree }), CTX)).json()) as {
    status: string;
    licence: string;
    featurePolicy: SignedFeaturePolicy;
  };
  assert.equal(pollMoved.status, 'issued');
  const parsedMoved = checkLicence(pollMoved.licence, today(), pems);
  assert.equal(parsedMoved.valid, true);
  if (parsedMoved.valid) assert.deepEqual(parsedMoved.features, ['payments-vip']);
  assert.deepEqual(pollMoved.featurePolicy.enabledFeatures, ['payments-vip']);

  // NC-2: Tampering claims or verifying against wrong public key MUST fail
  const tampered: SignedFeaturePolicy = { ...pollMoved.featurePolicy, enabledFeatures: ['payments-vip', 'scale-bots'] };
  assert.equal(verifySignedFeaturePolicy(tampered, pems), false);
  const wrongKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
  assert.equal(verifySignedFeaturePolicy(pollMoved.featurePolicy, [wrongKey]), false);
});

test('3. Emergency Kill-Switch (globalDisable) always active, overrides licences & hostOverrides, hides shop add-on, kills directory', async (t) => {
  const { store, purged, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  await saveCatalogue(store, catalogueWithFeaturePacks());
  const cookie = await createConsoleCookie(store);
  const slug = process.env.CONSOLE_SLUG!;

  // Register a public directory listing first
  const reqB = await ask(MACHINE_B);
  const dirReg = await directoryFn(post('/api/directory', {
    machine: MACHINE_B,
    ...reqB,
    name: 'KillTest Realm',
    connectUrl: 'https://play.killtest.example',
    seasons: ['s6'],
    listed: true,
    code: 'killt',
  }), CTX);
  assert.equal(dirReg.status, 200);
  assert.equal((await directoryFn(new Request('https://hnmo.au/j/killt'), CTX)).status, 302);

  // Even while enforceFeatureGates is FALSE, set globalDisable=['ultimate-autoplay', 'directory', 'scale-bots:boss-sim']
  // and give MACHINE_A a hostOverride enabling 'ultimate-autoplay'
  await consoleFn(post(`/c/${slug}/api/host-features`, {
    machine: MACHINE_A,
    enable: ['ultimate-autoplay', 'studio-content'],
    disable: ['payments-vip'],
    note: 'VIP incident test',
  }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  const killRes = await consoleFn(post(`/c/${slug}/api/features-policy`, {
    globalDisable: ['ultimate-autoplay', 'directory', 'scale-bots:boss-sim'],
  }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  assert.equal(killRes.status, 200);
  assert.ok(purged.flat().includes('directory'));

  const policy = await readFeaturePolicy(store);
  const evalA = evaluateHostFeatures(policy, MACHINE_A, ['payments-vip', 'ultimate-autoplay', 'studio-content']);
  assert.equal(evalA.enforceFeatureGates, false);
  // Precedence: globalDisable beats licence AND hostOverrides.enable!
  assert.equal(evalA.enabledFeatures.includes('ultimate-autoplay'), false);
  assert.equal(evalA.disabledFeatures.includes('ultimate-autoplay'), true);
  // hostOverrides.disable beats licence & free defaults!
  assert.equal(evalA.enabledFeatures.includes('payments-vip'), false);
  assert.equal(evalA.disabledFeatures.includes('payments-vip'), true);
  // Sub-feature kill keeps pack enabled while flagging sub-feature disabled
  assert.equal(evalA.enabledFeatures.includes('scale-bots'), true);
  assert.equal(evalA.disabledFeatures.includes('scale-bots:boss-sim'), true);

  // Turn commercial gates ON and verify shop auto-hides killed pack-autoplay while keeping pack-payments-vip!
  await saveFeaturePolicy(store, { enforceFeatureGates: true, globalDisable: ['ultimate-autoplay', 'directory'] });
  const visible = forSale(await readCatalogue(store), await readFeaturePolicy(store));
  assert.equal(visible.some((p) => p.id === 'pack-payments-vip'), true);
  assert.equal(visible.some((p) => p.id === 'pack-autoplay'), false);

  // Killed shop feature pack checkout rejected 404 even with gates ON
  const buyKilled = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_B,
    ...reqB,
    packageId: 'pack-autoplay',
    currency: 'usd',
    provider: 'stripe',
  }), CTX);
  assert.equal(buyKilled.status, 404);

  // Killed 'directory' blocks POST registration & /j/:code redirects cleanly
  assert.equal((await directoryFn(new Request('https://hnmo.au/j/killt'), CTX)).status, 404);
  const dirJson = (await (await directoryFn(new Request('https://hnmo.au/api/directory'), CTX)).json()) as { servers: unknown[]; disabled?: boolean };
  assert.equal(dirJson.servers.length, 0);
  assert.equal(dirJson.disabled, true);
  assert.equal((await directoryFn(post('/api/directory', { machine: MACHINE_B, ...reqB, name: 'Blocked', connectUrl: 'https://play2.killtest.example' }), CTX)).status, 403);

  // Console state & buildSignedFeaturePolicy reflect killed/override cleanly
  const signedA = await buildSignedFeaturePolicy(store, MACHINE_A, ['payments-vip', 'ultimate-autoplay', 'studio-content']);
  assert.equal(signedA.enabledFeatures.includes('ultimate-autoplay'), false);
  assert.equal(signedA.enabledFeatures.includes('payments-vip'), false);
  assert.equal(signedA.enabledFeatures.includes('studio-content'), true);
  assert.equal(verifySignedFeaturePolicy(signedA, await licenceKeys(store)), true);

  // Clear MACHINE_A host override -> removes entry completely
  const clearOv = await consoleFn(post(`/c/${slug}/api/host-features`, {
    machine: MACHINE_A,
    enable: [],
    disable: [],
    note: '',
  }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  assert.equal(clearOv.status, 200);
  assert.equal((await readFeaturePolicy(store)).hostOverrides[MACHINE_A], undefined);

  // Restore directory and test Console directory-manage block & remove
  await consoleFn(post(`/c/${slug}/api/features-policy`, { globalDisable: [] }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  assert.equal((await directoryFn(new Request('https://hnmo.au/j/killt'), CTX)).status, 302);
  const modBlock = await consoleFn(post(`/c/${slug}/api/directory-manage`, { code: 'killt', blocked: true }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  assert.equal(modBlock.status, 200);
  assert.equal((await directoryFn(new Request('https://hnmo.au/j/killt'), CTX)).status, 404);
  const modRemove = await consoleFn(post(`/c/${slug}/api/directory-manage`, { code: 'killt', remove: true }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  assert.equal(modRemove.status, 200);
  assert.equal(store.data.has('directory-codes/killt'), false);

  // Console UI wording alignment: Server plan page (/server-plan) instead of stale License page
  const html = consolePage(`/c/${slug}`);
  assert.match(html, /Server plan page \(\/server-plan\)/);
  assert.doesNotMatch(html, /The License page of every server|Trang License của mọi server/i);
});

test('4. Standalone feature add-on does not escalate timed plans to lifetime, preserves trial eligibility, and auto-initializes signing key', async (t) => {
  const { store } = setupEnv(t);
  await saveCatalogue(store, catalogueWithFeaturePacks());
  await saveFeaturePolicy(store, { enforceFeatureGates: true });
  process.env.REQUIRE_TRIAL_ACCOUNT = '1';

  // Even without pre-seeding keys/licence, /api/setup auto-initializes keys/licence and returns signed policy
  const initSetup = await setupFn(post('/api/setup', {
    machine: MACHINE_A,
    system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, freeDiskGb: 40, dotnet: '9.0' },
    game: { name: 'AutoKeyMU', seasons: ['s6'], servers: ['GS1'], publicAddress: 'https://autokey.example', language: 'en' },
  }), CTX);
  assert.equal(initSetup.status, 200);
  const initBody = (await initSetup.json()) as { featurePolicy: SignedFeaturePolicy };
  assert.ok(initBody.featurePolicy.payload && initBody.featurePolicy.signature);
  assert.equal(verifySignedFeaturePolicy(initBody.featurePolicy, await licenceKeys(store)), true);

  // Machine A buys standalone addon: 'feature' (10 players, expires: null), then buys timed starter-month (durationDays: 31)
  const reqA = await ask(MACHINE_A);
  const buyFeature = async (m: string, r: { request: string; token: string }) => {
    const ck = (await (await shopFn(post('/api/licence-checkout', {
      machine: m, ...r, packageId: 'pack-payments-vip', currency: 'usd', provider: 'stripe',
    }), CTX)).json()) as { order: string };
    await stripeHook({
      id: 'evt_ft' + ck.order.replaceAll('-', '').slice(0, 12),
      type: 'checkout.session.completed',
      livemode: false,
      data: { object: { id: 'cs_test_' + ck.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 4900, metadata: { hnmo_order: ck.order } } },
    });
  };
  await buyFeature(MACHINE_A, reqA);

  const monthOrder = (await (await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'starter-month', currency: 'usd', provider: 'stripe',
  }), CTX)).json()) as { order: string };
  await stripeHook({
    id: 'evt_mo' + monthOrder.order.replaceAll('-', '').slice(0, 12),
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + monthOrder.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 2500, metadata: { hnmo_order: monthOrder.order } } },
  });
  const upgradedPoll = (await (await requestFn(post('/api/licence', { machine: MACHINE_A, ...reqA }), CTX)).json()) as { licence: string };
  const upgradedParsed = checkLicence(upgradedPoll.licence, today(), await licenceKeys(store));
  assert.equal(upgradedParsed.valid, true);
  if (upgradedParsed.valid) {
    assert.equal(upgradedParsed.maxPlayers, 50);
    assert.equal(upgradedParsed.expires, plus(31), 'timed plan after standalone feature add-on MUST expire in 31 days (not escalate to lifetime!)');
    assert.deepEqual(upgradedParsed.features, ['payments-vip']);
  }

  // Machine B buys standalone addon: 'feature' first, and is STILL eligible for 14-day free trial (upgraded cleanly once!)
  const reqB = await ask(MACHINE_B);
  await buyFeature(MACHINE_B, reqB);
  const acctB = await upsertVerifiedAccount(store, { email: 'featurehost@example.org', method: 'email' });
  const claimB = await issueAccountClaimToken(store, acctB, MACHINE_B, FOLDER_A, reqB.request);
  const trialRes = await shopFn(post('/api/licence-trial', {
    machine: MACHINE_B,
    ...reqB,
    folder: FOLDER_A,
    accountClaim: claimB,
  }), CTX);
  assert.equal(trialRes.status, 200);
  const trialBody = (await trialRes.json()) as { status: string; licence: string };
  const trialParsed = checkLicence(trialBody.licence, today(), await licenceKeys(store));
  assert.equal(trialParsed.valid, true);
  if (trialParsed.valid) {
    assert.equal(trialParsed.maxPlayers, 100);
    assert.equal(trialParsed.expires, plus(14));
    assert.deepEqual(trialParsed.features, ['payments-vip']);
  }
  // Cannot claim a second trial afterward
  const claimB2 = await issueAccountClaimToken(store, acctB, MACHINE_B, FOLDER_A, reqB.request);
  assert.equal((await shopFn(post('/api/licence-trial', { machine: MACHINE_B, ...reqB, folder: FOLDER_A, accountClaim: claimB2 }), CTX)).status, 409);
});
