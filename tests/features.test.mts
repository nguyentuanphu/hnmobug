import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { issueAccountClaimToken, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import {
  ALL_CATALOG_FEATURE_IDS,
  activeMachineLicenceFeatures,
  buildSignedFeaturePolicy,
  evaluateHostFeatures,
  readFeaturePolicy,
  saveFeaturePolicy,
  verifiedLegacyMachine,
  verifySignedFeaturePolicy,
  type SignedFeaturePolicy,
} from '../netlify/lib/features.mts';
import { licenceKeys, useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey } from '../netlify/lib/keys.mts';
import { TEST_BOTS_FEATURE_ID } from '../netlify/lib/host-rules.mts';
import { saveLimits } from '../netlify/lib/limits.mts';
import { checkLicence } from '../netlify/lib/license.mts';
import { DEFAULT_CATALOGUE, forSale, issueOrder, payosSignature, readCatalogue, readOrder, saveCatalogue, savePayos, type Package, type ShopOrder } from '../netlify/lib/shop.mts';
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
  store.data.set('config/payment-policy', JSON.stringify({
    schemaVersion: 1,
    scope: 'hub',
    stripeEnabled: true,
    enabled: true,
    mode: 'test',
    explicit: true,
    enforceFeatureGates: false,
    webhookReplayWindowSeconds: 300,
    revision: 1,
    updatedAt: '2026-12-29T00:00:00.000Z',
    updatedBy: 'test-setup',
    inFlightWebhookHandling: 'verify-and-record',
  }));
  useStoreForTests(store);
  const saved = { ...process.env };
  Object.assign(process.env, { HNMO_ALLOW_TEST_PAYMENTS: '1', LICENCE_STRIPE_TEST_KEY: STRIPE_KEY, LICENCE_STRIPE_WEBHOOK_SECRET: STRIPE_HOOK });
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
  return 'hnmo_session=' + signSession({ d: 'dev1', exp: Date.now() + 3600_000 }) + '; hnmo_device=' + signSession({ d: 'dev1', exp: Date.now() + 3600_000 });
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

async function ask(machine: string, token = 'tok_' + machine.padEnd(30, 'x'), ctx = CTX): Promise<{ request: string; token: string }> {
  const res = await requestFn(post('/api/request', { machine, name: 'Host ' + machine.slice(0, 4), contact: '', players: 50, message: '', token }), ctx);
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

test('5. Per-host disable (including legacyMachine & colon prefix cascade) filters GET /api/licence-packages?machine=... and blocks checkout 403', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  const LEGACY_B = '1122334455667788';
  const MACHINE_C = '9988776655443322';
  const packs: Package[] = [
    ...catalogueWithFeaturePacks(),
    {
      id: 'pack-autoplay-boss',
      kind: 'addon',
      addon: 'feature',
      features: ['ultimate-autoplay:boss-alerts'],
      name: { en: 'Boss Alerts', vi: 'Cảnh báo Boss' },
      description: { en: 'Sub-feature of ultimate-autoplay.', vi: 'Tính năng phụ tự đánh.' },
      seasons: [],
      billing: 'once',
      durationDays: null,
      prices: { usd: 900 },
      order: 62,
      active: true,
    },
    {
      id: 'pack-combo',
      kind: 'addon',
      addon: 'feature',
      features: ['payments-vip', 'scale-bots'],
      name: { en: 'VIP + Scale Combo', vi: 'Gói kết hợp VIP + Bot' },
      description: { en: 'Requires both payments-vip and scale-bots.', vi: 'Cần cả payments-vip và scale-bots.' },
      seasons: [],
      billing: 'once',
      durationDays: null,
      prices: { usd: 9900 },
      order: 63,
      active: true,
    },
  ];
  await saveCatalogue(store, packs);
  await saveFeaturePolicy(store, {
    enforceFeatureGates: true,
    hostOverride: { machine: MACHINE_A, disable: ['payments-vip'] },
  });
  await saveFeaturePolicy(store, {
    hostOverride: { machine: LEGACY_B, disable: ['ultimate-autoplay'] },
  });

  // Unfiltered GET /api/licence-packages stays CDN-cacheable and includes globally active feature packs
  const globalRes = await shopFn(new Request('https://hnmo.au/api/licence-packages'));
  assert.equal(globalRes.status, 200);
  assert.equal(globalRes.headers.get('netlify-cache-tag'), 'licence-packages');
  const globalJson = (await globalRes.json()) as { packages: Package[] };
  assert.equal(globalJson.packages.some((p) => p.id === 'pack-payments-vip'), true);
  assert.equal(globalJson.packages.some((p) => p.id === 'pack-combo'), true);
  assert.equal(globalJson.packages.some((p) => p.id === 'pack-autoplay-boss'), true);

  // Filtered GET /api/licence-packages?machine=... uses no-store and hides packs with ANY host-disabled feature
  const resA = await shopFn(new Request(`https://hnmo.au/api/licence-packages?machine=${MACHINE_A}`));
  assert.equal(resA.status, 200);
  assert.equal(resA.headers.get('cache-control'), 'no-store');
  assert.equal(resA.headers.get('netlify-cdn-cache-control'), null);
  const jsonA = (await resA.json()) as { packages: Package[] };
  assert.equal(jsonA.packages.some((p) => p.id === 'pack-payments-vip'), false);
  assert.equal(jsonA.packages.some((p) => p.id === 'pack-combo'), false);
  assert.equal(jsonA.packages.some((p) => p.id === 'pack-autoplay'), true);

  // legacyMachine cascade with parent prefix (`ultimate-autoplay` disables `ultimate-autoplay:boss-alerts`)
  const resB = await shopFn(new Request(`https://hnmo.au/api/licence-packages?machine=${MACHINE_B}&legacyMachine=${LEGACY_B}`));
  assert.equal(resB.status, 200);
  assert.equal(resB.headers.get('cache-control'), 'no-store');
  const jsonB = (await resB.json()) as { packages: Package[] };
  assert.equal(jsonB.packages.some((p) => p.id === 'pack-autoplay'), false);
  assert.equal(jsonB.packages.some((p) => p.id === 'pack-autoplay-boss'), false);
  assert.equal(jsonB.packages.some((p) => p.id === 'pack-payments-vip'), true);

  // startCheckout blocks host-disabled feature packs with 403 feature-disabled, allows unaffected packs/hosts
  const reqA = await ask(MACHINE_A);
  const blockedVip = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'pack-payments-vip', currency: 'usd', provider: 'stripe',
  }), CTX);
  assert.equal(blockedVip.status, 403);
  assert.equal(((await blockedVip.json()) as { error: string }).error, 'feature-disabled');

  const blockedCombo = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'pack-combo', currency: 'usd', provider: 'stripe',
  }), CTX);
  assert.equal(blockedCombo.status, 403);
  assert.equal(((await blockedCombo.json()) as { error: string }).error, 'feature-disabled');

  const allowedOther = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'pack-autoplay', currency: 'usd', provider: 'stripe',
  }), CTX);
  assert.equal(allowedOther.status, 200);

  // Request created on LEGACY_B, checked out from MACHINE_B with legacyMachine: LEGACY_B -> blocked 403 via parent prefix cascade
  const reqLegB = await ask(LEGACY_B);
  const blockedSub = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_B, legacyMachine: LEGACY_B, ...reqLegB, packageId: 'pack-autoplay-boss', currency: 'usd', provider: 'stripe',
  }), CTX);
  assert.equal(blockedSub.status, 403);
  assert.equal(((await blockedSub.json()) as { error: string }).error, 'feature-disabled');

  // Negative control: unaffected MACHINE_C can check out both
  const reqC = await ask(MACHINE_C);
  const okC = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_C, ...reqC, packageId: 'pack-autoplay-boss', currency: 'usd', provider: 'stripe',
  }), CTX);
  assert.equal(okC.status, 200);
});

test('6. Mid-checkout kill-switch reconciles already-paid Stripe & PayOS webhooks cleanly while SignedFeaturePolicy keeps killed feature blocked', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  const payosKeys = { clientId: 'client-12345678', apiKey: 'apikey-12345678', checksumKey: 'checksum-1234567890abcdef' };
  await savePayos(store, payosKeys);
  await store.setJSON('config/payos-addons', { enabled: true });

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === 'https://api-merchant.payos.vn/v2/payment-requests') {
      const sent = JSON.parse(String(init?.body ?? '{}')) as { orderCode: number; amount: number };
      return Response.json({ code: '00', desc: 'success', data: { checkoutUrl: 'https://pay.payos.vn/web/fixture', orderCode: sent.orderCode, amount: sent.amount } });
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const packs = catalogueWithFeaturePacks().map((p) => (
    p.id === 'pack-autoplay' ? { ...p, prices: { ...p.prices, vnd: 500_000 } } : p
  ));
  await saveCatalogue(store, packs);
  await saveFeaturePolicy(store, { enforceFeatureGates: true });

  // Machine A already has a base plan and starts Stripe checkout for pack-payments-vip (existing-licence branch shop.mts:1100-1104)
  const reqA = await ask(MACHINE_A);
  const baseCk = (await (await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'starter-month', currency: 'usd', provider: 'stripe',
  }), CTX)).json()) as { order: string };
  assert.equal((await stripeHook({
    id: 'evt_basea1',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + baseCk.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 2500, metadata: { hnmo_order: baseCk.order } } },
  })).status, 200);
  assert.equal((await readOrder(store, baseCk.order))?.status, 'issued');

  const featCkA = (await (await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'pack-payments-vip', currency: 'usd', provider: 'stripe',
  }), CTX)).json()) as { order: string };

  // Machine B starts PayOS checkout for pack-autoplay (fresh feature-addon-only branch)
  const reqB = await ask(MACHINE_B);
  const featCkB = (await (await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_B, ...reqB, packageId: 'pack-autoplay', currency: 'vnd', provider: 'payos',
  }), CTX)).json()) as { order: string };
  const orderB = await readOrder(store, featCkB.order);
  assert.ok(orderB?.orderCode);

  // Kill payments-vip globally and ultimate-autoplay per-host MID-CHECKOUT!
  await saveFeaturePolicy(store, {
    enforceFeatureGates: true,
    globalDisable: ['payments-vip'],
    hostOverride: { machine: MACHINE_B, disable: ['ultimate-autoplay'] },
  });

  // Retrying checkout after mid-checkout disable MUST be refused (404 global / 403 host)
  assert.equal((await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'pack-payments-vip', currency: 'usd', provider: 'stripe',
  }), CTX)).status, 404);
  assert.equal((await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_B, ...reqB, packageId: 'pack-autoplay', currency: 'vnd', provider: 'payos',
  }), CTX)).status, 403);

  // Already-paid Stripe & PayOS webhooks still reconcile ledger cleanly without crashing
  const stripePaidRes = await stripeHook({
    id: 'evt_killedmid1',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + featCkA.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 4900, metadata: { hnmo_order: featCkA.order } } },
  });
  assert.equal(stripePaidRes.status, 200);
  const settledA = await readOrder(store, featCkA.order);
  assert.equal(settledA?.status, 'issued');
  assert.ok(settledA?.licenceId);
  assert.equal(settledA?.receipts?.length, 1);

  const payosData = { orderCode: orderB!.orderCode!, amount: 500_000, code: '00', currency: 'VND', reference: 'FT-KILLED' };
  const payosPaidRes = await webhookFn(post('/api/licence-payos', {
    code: '00',
    success: true,
    data: payosData,
    signature: payosSignature(payosData, payosKeys.checksumKey),
  }));
  assert.equal(payosPaidRes.status, 200);
  const settledB = await readOrder(store, featCkB.order);
  assert.equal(settledB?.status, 'issued');
  assert.ok(settledB?.licenceId);
  assert.equal(settledB?.receipts?.length, 1);

  // Runtime SignedFeaturePolicy keeps both killed features blocked!
  const pems = await licenceKeys(store);
  const pollA = (await (await requestFn(post('/api/licence', { machine: MACHINE_A, ...reqA }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(pollA.featurePolicy, pems), true);
  assert.equal(pollA.featurePolicy.enabledFeatures.includes('payments-vip'), false);
  assert.equal(pollA.featurePolicy.disabledFeatures.includes('payments-vip'), true);

  const pollB = (await (await requestFn(post('/api/licence', { machine: MACHINE_B, ...reqB }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(pollB.featurePolicy, pems), true);
  assert.equal(pollB.featurePolicy.enabledFeatures.includes('ultimate-autoplay'), false);
  assert.equal(pollB.featurePolicy.disabledFeatures.includes('ultimate-autoplay'), true);

  // Lifting the kill-switches restores the already-paid entitlements without losing purchase history
  await saveFeaturePolicy(store, { enforceFeatureGates: true, globalDisable: [], hostOverride: { machine: MACHINE_B, enable: [], disable: [] } });
  const restoredA = (await (await requestFn(post('/api/licence', { machine: MACHINE_A, ...reqA }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  const restoredB = (await (await requestFn(post('/api/licence', { machine: MACHINE_B, ...reqB }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.deepEqual(restoredA.featurePolicy.enabledFeatures, ['payments-vip']);
  assert.deepEqual(restoredB.featurePolicy.enabledFeatures, ['ultimate-autoplay']);
});

test('7. legacyMachine requires proof of ownership for grants while unverified claims only restrict (never steal)', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  await saveCatalogue(store, catalogueWithFeaturePacks());
  await saveFeaturePolicy(store, { enforceFeatureGates: true });

  const LEGACY_A = '0011223344556677';
  const reqLegacy = await ask(LEGACY_A);
  const ck = (await (await shopFn(post('/api/licence-checkout', {
    machine: LEGACY_A, ...reqLegacy, packageId: 'pack-payments-vip', currency: 'usd', provider: 'stripe',
  }), CTX)).json()) as { order: string };
  await stripeHook({
    id: 'evt_leg1',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + ck.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 4900, metadata: { hnmo_order: ck.order } } },
  });
  const oldPoll = (await (await requestFn(post('/api/licence', { machine: LEGACY_A, ...reqLegacy }), CTX)).json()) as { licence: string };
  assert.ok(oldPoll.licence);
  const oldB64 = Buffer.from(oldPoll.licence, 'utf8').toString('base64');

  // Host override placed on LEGACY_A (force enable studio-content, force disable scale-bots)
  await saveFeaturePolicy(store, {
    enforceFeatureGates: true,
    hostOverride: { machine: LEGACY_A, enable: ['studio-content'], disable: ['scale-bots'] },
  });

  // Latent bug guard: invalid/empty machine never passes machine-binding checks in activeMachineLicenceFeatures
  assert.deepEqual(await activeMachineLicenceFeatures(store, '', today(), null, { features: ['payments-vip'] }), []);

  // NEGATIVE SECURITY CONTROLS: Attacker (MACHINE_B) claiming legacyMachine: LEGACY_A without cryptographic proof
  // gets ZERO paid features and ZERO hostOverrides.enable from LEGACY_A!
  const reqAttacker = await ask(MACHINE_B, 'tok_att_'.padEnd(32, 'a'));
  const pems = await licenceKeys(store);

  const attPoll = (await (await requestFn(post('/api/licence', { machine: MACHINE_B, legacyMachine: LEGACY_A, ...reqAttacker }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(attPoll.featurePolicy, pems), true);
  assert.deepEqual(attPoll.featurePolicy.enabledFeatures, []);
  assert.equal(attPoll.featurePolicy.disabledFeatures.includes('scale-bots'), true);

  // Even creating an unauthenticated 'open' request with machine: LEGACY_A + attacker token and polling with
  // { machine: MACHINE_B, legacyMachine: LEGACY_A } MUST NOT grant LEGACY_A features or enable overrides!
  const spoofOpenReq = await ask(LEGACY_A, 'tok_spoof_'.padEnd(32, 's'), { ip: '203.0.113.44' });
  const attSpoofPoll = (await (await requestFn(post('/api/licence', { machine: MACHINE_B, legacyMachine: LEGACY_A, ...spoofOpenReq }), CTX)).json()) as {
    status: string;
    featurePolicy: SignedFeaturePolicy;
  };
  assert.equal(attSpoofPoll.status, 'open');
  assert.equal(verifySignedFeaturePolicy(attSpoofPoll.featurePolicy, pems), true);
  assert.deepEqual(attSpoofPoll.featurePolicy.enabledFeatures, []);
  assert.equal(attSpoofPoll.featurePolicy.disabledFeatures.includes('scale-bots'), true);

  const attSetup = (await (await setupFn(post('/api/setup', {
    machine: MACHINE_B,
    legacyMachine: LEGACY_A,
    system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, freeDiskGb: 40, dotnet: '9.0' },
    game: { name: 'SpoofMU', seasons: ['s6'], servers: ['GS1'], publicAddress: 'https://spoof.example', language: 'en' },
  }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.deepEqual(attSetup.featurePolicy.enabledFeatures, []);
  assert.equal(JSON.parse(store.data.get(`setups/${MACHINE_B}`)!).legacyMachineVerified, false);

  const attWeekly = (await (await weeklyFn(post('/api/weekly', {
    machine: MACHINE_B,
    legacyMachine: LEGACY_A,
    folder: FOLDER_A,
    version: '1.0.8',
    os: 'Linux',
    uptimeHours: 1,
    game: { name: 'SpoofMU' },
    host: { name: 'Spoof' },
    players: { online: 1, peak: 1, limit: 10, accounts: 1, characters: 1 },
    health: { crashes: 0, errors: 0, integrity: 'ok' },
    features: { season9: false, arena: false, expRate: 10, dropRate: 30, plugins: [] },
  }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.deepEqual(attWeekly.featurePolicy.enabledFeatures, []);

  const attUpdateNoLic = (await (await updateCheckFn(post('/api/update-check', {
    machineId: MACHINE_B,
    legacyMachineId: LEGACY_A,
    buildStamp: '2026.12.16',
  }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.deepEqual(attUpdateNoLic.featurePolicy.enabledFeatures, []);

  // Even presenting Attacker's OWN valid .lic for MACHINE_B with legacyMachine: LEGACY_A MUST NOT steal LEGACY_A's enable!
  const attCk = (await (await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_B, ...reqAttacker, packageId: 'pack-autoplay', currency: 'usd', provider: 'stripe',
  }), CTX)).json()) as { order: string };
  await stripeHook({
    id: 'evt_att1',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + attCk.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 2900, metadata: { hnmo_order: attCk.order } } },
  });
  const attOwnLic = ((await (await requestFn(post('/api/licence', { machine: MACHINE_B, ...reqAttacker }), CTX)).json()) as { licence: string }).licence;
  const attOwnB64 = Buffer.from(attOwnLic, 'utf8').toString('base64');
  const attUpdateOwnLic = (await (await updateCheckFn(post('/api/update-check', {
    machineId: MACHINE_B,
    legacyMachineId: LEGACY_A,
    licence: attOwnB64,
    buildStamp: '2026.12.16',
  }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.deepEqual(attUpdateOwnLic.featurePolicy.enabledFeatures, ['ultimate-autoplay']);

  // Direct unit tests for verifiedLegacyMachine + activeMachineLicenceFeatures + evaluateHostFeatures + buildSignedFeaturePolicy
  const activeViaLegacy = await activeMachineLicenceFeatures(store, MACHINE_A, today(), null, null, LEGACY_A.toUpperCase());
  assert.deepEqual(activeViaLegacy, ['payments-vip']);
  const parsedOld = checkLicence(oldPoll.licence, today(), pems);
  assert.equal(verifiedLegacyMachine(MACHINE_A, LEGACY_A, parsedOld, null, today()), LEGACY_A);
  assert.equal(verifiedLegacyMachine(MACHINE_B, LEGACY_A, checkLicence(attOwnLic, today(), pems), null, today()), null);

  await saveFeaturePolicy(store, {
    enforceFeatureGates: true,
    hostOverride: { machine: MACHINE_A, enable: ['scale-bots'], disable: [] },
  });
  const cfg = await readFeaturePolicy(store);
  const evalRestrictOnly = evaluateHostFeatures(cfg, MACHINE_A, [], { restrict: LEGACY_A });
  assert.equal(evalRestrictOnly.enabledFeatures.includes('studio-content'), false);
  assert.equal(evalRestrictOnly.disabledFeatures.includes('scale-bots'), true);

  const evalMerged = evaluateHostFeatures(cfg, MACHINE_A, activeViaLegacy, { grant: LEGACY_A.toUpperCase(), restrict: LEGACY_A });
  // Disable from legacyMachine MUST still override enable on new machine!
  assert.equal(evalMerged.enabledFeatures.includes('scale-bots'), false);
  assert.equal(evalMerged.disabledFeatures.includes('scale-bots'), true);
  assert.equal(evalMerged.enabledFeatures.includes('payments-vip'), true);
  assert.equal(evalMerged.enabledFeatures.includes('studio-content'), true);

  const signedPolicy = await buildSignedFeaturePolicy(store, MACHINE_A, activeViaLegacy, new Date(), cfg, { grant: LEGACY_A.toUpperCase(), restrict: LEGACY_A });
  assert.equal(signedPolicy.machine, MACHINE_A);
  assert.equal(verifySignedFeaturePolicy(signedPolicy, pems), true);
  assert.deepEqual(signedPolicy.enabledFeatures, ['payments-vip', 'studio-content']);

  // POSITIVE CONTROLS: Authenticated legacy request (/api/licence) and signed legacy .lic (/api/setup, /api/weekly, /api/update-check) inherit cleanly!
  const pollLegacyAuth = (await (await requestFn(post('/api/licence', { machine: MACHINE_A, legacyMachine: LEGACY_A, ...reqLegacy }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(pollLegacyAuth.featurePolicy.machine, MACHINE_A);
  assert.equal(verifySignedFeaturePolicy(pollLegacyAuth.featurePolicy, pems), true);
  assert.deepEqual(pollLegacyAuth.featurePolicy.enabledFeatures, ['payments-vip', 'studio-content']);

  const setupNew = (await (await setupFn(post('/api/setup', {
    machine: MACHINE_A,
    legacyMachine: LEGACY_A,
    licence: oldPoll.licence,
    system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, freeDiskGb: 40, dotnet: '9.0' },
    game: { name: 'LegacyMoveMU', seasons: ['s6'], servers: ['GS1'], publicAddress: 'https://leg.example', language: 'en' },
  }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(setupNew.featurePolicy, pems), true);
  assert.deepEqual(setupNew.featurePolicy.enabledFeatures, ['payments-vip', 'studio-content']);
  assert.equal(JSON.parse(store.data.get(`setups/${MACHINE_A}`)!).legacyMachineVerified, true);

  const weeklyNew = (await (await weeklyFn(post('/api/weekly', {
    machine: MACHINE_A,
    legacyMachine: LEGACY_A,
    licence: oldPoll.licence,
    folder: FOLDER_A,
    version: '1.0.8',
    os: 'Linux',
    uptimeHours: 5,
    game: { name: 'LegacyMoveMU' },
    host: { name: 'Leg' },
    players: { online: 1, peak: 2, limit: 10, accounts: 2, characters: 3 },
    health: { crashes: 0, errors: 0, integrity: 'ok' },
    features: { season9: false, arena: false, expRate: 10, dropRate: 30, plugins: [] },
  }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(weeklyNew.featurePolicy, pems), true);
  assert.deepEqual(weeklyNew.featurePolicy.enabledFeatures, ['payments-vip', 'studio-content']);

  const updateNew = (await (await updateCheckFn(post('/api/update-check', {
    machineId: MACHINE_A,
    legacyMachineId: LEGACY_A,
    licence: oldB64,
    buildStamp: '2026.12.16',
  }), CTX)).json()) as { featurePolicy: SignedFeaturePolicy };
  assert.equal(verifySignedFeaturePolicy(updateNew.featurePolicy, pems), true);
  assert.deepEqual(updateNew.featurePolicy.enabledFeatures, ['payments-vip', 'studio-content']);
});

test('8. Directory POST/GET enforces per-host hostOverrides (machine & legacyMachine) while keeping free <=10 default ON', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  const LEGACY_B = '7766554433221100';
  const MACHINE_C = 'aabbccddeeff0011';

  // Even when commercial feature gates are ON, free <=10 hosts have directory ON by default
  await saveFeaturePolicy(store, { enforceFeatureGates: true });
  const reqA = await ask(MACHINE_A);
  const reqC = await ask(MACHINE_C);

  const regA = await directoryFn(post('/api/directory', {
    machine: MACHINE_A,
    ...reqA,
    code: 'host-a',
    name: 'Host A Realm',
    connectUrl: 'https://hosta.example',
    listed: true,
  }), CTX);
  assert.equal(regA.status, 200);
  assert.equal((await directoryFn(new Request('https://hnmo.au/j/host-a'), CTX)).status, 302);
  // Without legacyMachine supplied, DirectoryEntry omits legacyMachine
  assert.equal(JSON.parse(store.data.get('directory-codes/host-a')!).legacyMachine, undefined);

  // Per-host disable on MACHINE_A blocks POST /api/directory (403 feature-disabled) and hides/blocks GET routes
  await saveFeaturePolicy(store, {
    enforceFeatureGates: true,
    hostOverride: { machine: MACHINE_A, disable: ['directory'] },
  });
  const blockedPostA = await directoryFn(post('/api/directory', {
    machine: MACHINE_A,
    ...reqA,
    code: 'host-a',
    name: 'Host A Realm',
    connectUrl: 'https://hosta.example',
    listed: true,
  }), CTX);
  assert.equal(blockedPostA.status, 403);
  assert.deepEqual(await blockedPostA.json(), { error: 'feature-disabled', feature: 'directory' });

  assert.equal((await directoryFn(new Request('https://hnmo.au/j/host-a'), CTX)).status, 404);
  assert.equal((await directoryFn(new Request('https://hnmo.au/api/directory/host-a'), CTX)).status, 403);

  // Free host C (no override) still succeeds even with enforceFeatureGates=true
  const regC = await directoryFn(post('/api/directory', {
    machine: MACHINE_C,
    ...reqC,
    code: 'host-c',
    name: 'Host C Realm',
    connectUrl: 'https://hostc.example',
    listed: true,
  }), CTX);
  assert.equal(regC.status, 200);
  const publicList = (await (await directoryFn(new Request('https://hnmo.au/api/directory'), CTX)).json()) as { servers: Array<{ code: string }> };
  assert.deepEqual(publicList.servers.map((s) => s.code), ['host-c']);

  // Register MACHINE_B with legacyMachine: LEGACY_B -> persisted on DirectoryEntry (not exposed publicly), then disable LEGACY_B
  const reqBNew = await ask(MACHINE_B, 'tok_bnew_'.padEnd(32, 'b'));
  const regB = await directoryFn(post('/api/directory', {
    machine: MACHINE_B,
    legacyMachine: LEGACY_B,
    ...reqBNew,
    code: 'host-b',
    name: 'Host B Realm',
    connectUrl: 'https://hostb.example',
    listed: true,
  }), CTX);
  assert.equal(regB.status, 200);
  assert.equal(JSON.parse(store.data.get('directory-codes/host-b')!).legacyMachine, LEGACY_B);
  const metaB = await (await directoryFn(new Request('https://hnmo.au/api/directory/host-b'), CTX)).json();
  assert.doesNotMatch(JSON.stringify(metaB), new RegExp(LEGACY_B));
  assert.equal((await directoryFn(new Request('https://hnmo.au/j/host-b'), CTX)).status, 302);

  // Disabling directory on LEGACY_B immediately blocks/hides existing host-b on GET /j/:code, GET /api/directory/:code, GET /api/directory,
  // AND blocks subsequent POST heartbeats even if legacyMachine is omitted!
  await saveFeaturePolicy(store, {
    enforceFeatureGates: true,
    hostOverride: { machine: LEGACY_B, disable: ['directory'] },
  });
  assert.equal((await directoryFn(new Request('https://hnmo.au/j/host-b'), CTX)).status, 404);
  assert.equal((await directoryFn(new Request('https://hnmo.au/api/directory/host-b'), CTX)).status, 403);
  const afterKillB = (await (await directoryFn(new Request('https://hnmo.au/api/directory'), CTX)).json()) as { servers: Array<{ code: string }> };
  assert.deepEqual(afterKillB.servers.map((s) => s.code), ['host-c']);

  const blockedHeartbeatB = await directoryFn(post('/api/directory', {
    machine: MACHINE_B,
    ...reqBNew,
    code: 'host-b',
    name: 'Host B Realm',
    connectUrl: 'https://hostb.example',
    listed: true,
  }), CTX);
  assert.equal(blockedHeartbeatB.status, 403);

  const reqB = await ask(LEGACY_B, 'tok_bleg_'.padEnd(32, 'l'), { ip: '203.0.113.43' });
  const blockedLegacyB = await directoryFn(post('/api/directory', {
    machine: MACHINE_B,
    legacyMachine: LEGACY_B,
    ...reqB,
    code: 'host-b2',
    name: 'Host B2 Realm',
    connectUrl: 'https://hostb2.example',
    listed: true,
  }), CTX);
  assert.equal(blockedLegacyB.status, 403);
  assert.deepEqual(await blockedLegacyB.json(), { error: 'feature-disabled', feature: 'directory' });

  // Delisting via DELETE still succeeds for host-disabled machine
  const delistA = await directoryFn(new Request('https://hnmo.au/api/directory', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE_A, ...reqA }),
  }), CTX);
  assert.equal(delistA.status, 200);
});

test('9. Console state exposes per-host licensed/effective features (gated by verified legacyMachine), manual issue accepts features, and consolePage renders controls', async (t) => {
  const { store, purged, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  const cookie = await createConsoleCookie(store);
  const slug = process.env.CONSOLE_SLUG!;
  const LEGACY_A = '0011223344556677';

  // Manual issue from console accepts features and binds to LEGACY_A
  const issueLegacyRes = await consoleFn(post(`/c/${slug}/api/issue`, {
    licensee: 'Legacy VIP Host',
    maxPlayers: 100,
    expires: null,
    machine: LEGACY_A,
    features: ['payments-vip', 'studio-content'],
  }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  assert.equal(issueLegacyRes.status, 200);
  const issuedBody = (await issueLegacyRes.json()) as { ok: boolean; licence: { features?: string[]; file: string } };
  assert.deepEqual(issuedBody.licence.features, ['payments-vip', 'studio-content']);
  const parsedManual = checkLicence(issuedBody.licence.file, today(), await licenceKeys(store));
  assert.equal(parsedManual.valid, true);
  if (parsedManual.valid) assert.deepEqual(parsedManual.features, ['payments-vip', 'studio-content']);

  // Setup #1: MACHINE_A verifies ownership of LEGACY_A by presenting LEGACY_A's signed .lic
  await setupFn(post('/api/setup', {
    machine: MACHINE_A,
    legacyMachine: LEGACY_A,
    licence: issuedBody.licence.file,
    system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, freeDiskGb: 40, dotnet: '9.0' },
    game: { name: 'ConsoleHostMU', seasons: ['s6'], servers: ['GS1'], publicAddress: 'https://ch.example', language: 'en' },
  }), CTX);

  // Setup #2: MACHINE_B claims legacyMachine: LEGACY_A WITHOUT a .lic -> unverified, MUST NOT inherit grants!
  await setupFn(post('/api/setup', {
    machine: MACHINE_B,
    legacyMachine: LEGACY_A,
    system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, freeDiskGb: 40, dotnet: '9.0' },
    game: { name: 'SpoofHostMU', seasons: ['s6'], servers: ['GS1'], publicAddress: 'https://spoofch.example', language: 'en' },
  }), CTX);

  // Enable gates + set host override on LEGACY_A disabling studio-content, enabling scale-bots
  await consoleFn(post(`/c/${slug}/api/features-policy`, { enforceFeatureGates: true }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  purged.length = 0;
  await consoleFn(post(`/c/${slug}/api/host-features`, {
    machine: LEGACY_A,
    enable: ['scale-bots'],
    disable: ['studio-content'],
  }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  assert.ok(purged.flat().includes('directory'));
  assert.ok(purged.flat().includes('licence-packages'));

  const stateRes = await consoleFn(new Request(`https://hnmo.au/c/${slug}/api/state`, { headers: { Cookie: cookie, 'X-Console': '1' } }), CTX);
  assert.equal(stateRes.status, 200);
  const stateJson = (await stateRes.json()) as {
    hostFeatures: Record<string, { licensedFeatures: string[]; enabledFeatures: string[]; disabledFeatures: string[] }>;
  };
  assert.deepEqual(stateJson.hostFeatures[MACHINE_A], {
    licensedFeatures: ['payments-vip', 'studio-content'],
    enabledFeatures: ['payments-vip', 'scale-bots'],
    disabledFeatures: ['studio-content'],
  });
  assert.deepEqual(stateJson.hostFeatures[MACHINE_B], {
    licensedFeatures: [],
    enabledFeatures: [],
    disabledFeatures: ['studio-content'],
  });

  const html = consolePage(`/c/${slug}`);
  assert.match(html, /issueFeatures/);
  assert.match(html, /hostLicensedFeatures/);
  assert.match(html, /hostEffectiveFeatures/);
  assert.doesNotMatch(html, /split\(\/\[s,\]\+\/\)/);
});

test('10. Standalone featureAddonOnly licence blocks non-feature/non-move addons without a player plan (409 + review) while keeping feature accumulation and move', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  const catalogue = catalogueWithFeaturePacks();
  await saveCatalogue(store, catalogue);
  await saveFeaturePolicy(store, { enforceFeatureGates: true });

  // Host A buys standalone addon: 'feature' (10-player cap, expires: null, featureAddonOnly: true)
  const reqA = await ask(MACHINE_A);
  const featRes = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'pack-payments-vip', currency: 'usd', provider: 'stripe',
  }), CTX);
  assert.equal(featRes.status, 200);
  const featCk = (await featRes.json()) as { order: string };
  assert.equal((await stripeHook({
    id: 'evt_onlyfeat1',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + featCk.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 4900, metadata: { hnmo_order: featCk.order } } },
  })).status, 200);
  const featOrder = await readOrder(store, featCk.order);
  assert.equal(featOrder?.status, 'issued');
  const licId = featOrder!.licenceId!;
  const recAfterFeat = await store.get(`licences/${licId}`, { type: 'json' }) as { featureAddonOnly?: boolean; lifetimePlan?: boolean; maxPlayers: number; expires: string | null };
  assert.equal(recAfterFeat.featureAddonOnly, true);
  assert.equal(recAfterFeat.lifetimePlan, false);
  assert.equal(recAfterFeat.maxPlayers, 10);
  assert.equal(recAfterFeat.expires, null);

  // Buying players, folders, upgrade, or second-machine on a featureAddonOnly base MUST fail 409 (no player plan)
  for (const payload of [
    { packageId: 'players-100' },
    { packageId: 'folders-1' },
    { packageId: 'upgrade-to-pro' },
    { packageId: 'second-machine', toMachine: MACHINE_B },
  ]) {
    const blocked = await shopFn(post('/api/licence-checkout', {
      machine: MACHINE_A, ...reqA, currency: 'usd', provider: 'stripe', ...payload,
    }), CTX);
    assert.equal(blocked.status, 409, `${payload.packageId} must be rejected without a player plan`);
    assert.deepEqual(await blocked.json(), { error: 'no licence' });
  }

  // Buying a second feature pack still works cleanly on featureAddonOnly
  const featCk2 = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'pack-autoplay', currency: 'usd', provider: 'stripe',
  }), CTX);
  assert.equal(featCk2.status, 200);
  const featOrder2Id = ((await featCk2.json()) as { order: string }).order;
  assert.equal((await stripeHook({
    id: 'evt_onlyfeat2',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + featOrder2Id.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 2900, metadata: { hnmo_order: featOrder2Id } } },
  })).status, 200);
  const poll2 = (await (await requestFn(post('/api/licence', { machine: MACHINE_A, ...reqA }), CTX)).json()) as { licence: string };
  const parsed2 = checkLicence(poll2.licence, today(), await licenceKeys(store));
  assert.equal(parsed2.valid, true);
  if (parsed2.valid) {
    assert.equal(parsed2.maxPlayers, 10);
    assert.equal(parsed2.expires, null);
    assert.deepEqual(parsed2.features, ['payments-vip', 'ultimate-autoplay']);
  }

  // Even if a pre-existing/concurrent order reaches settlement against a featureAddonOnly base, issueOrder sends it to review instead of escalating to lifetime
  for (const pkgId of ['players-100', 'folders-1', 'upgrade-to-pro', 'second-machine'] as const) {
    const pkg = catalogue.find(p => p.id === pkgId)!;
    const order: ShopOrder = {
      id: `ord-guard-${pkgId}`,
      at: new Date().toISOString(),
      package: pkg,
      machine: MACHINE_A,
      legacyMachine: null,
      request: reqA.request,
      toMachine: pkgId === 'second-machine' ? MACHINE_B : null,
      currency: 'usd',
      amount: 2500,
      provider: 'stripe',
      status: 'paid',
      targetLicence: licId,
      ...(pkgId === 'second-machine' ? { newLicence: `L-sec-${pkgId}` } : {}),
    };
    const issued = await issueOrder(store, order, new Date());
    assert.equal(issued, null, `${pkgId} settlement must go to review on featureAddonOnly`);
    assert.equal(order.status, 'paid-needs-review');
    assert.equal(order.reviews?.[0]?.reason, 'licence-changed');
  }
  const recStillSafe = await store.get(`licences/${licId}`, { type: 'json' }) as { featureAddonOnly?: boolean; maxPlayers: number; folders?: number; expires: string | null };
  assert.equal(recStillSafe.featureAddonOnly, true);
  assert.equal(recStillSafe.maxPlayers, 10);
  assert.equal(recStillSafe.folders ?? 1, 1);
  assert.equal(recStillSafe.expires, null);

  // Move still works and preserves featureAddonOnly: true on destination machine
  const moveCk = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'move', toMachine: MACHINE_B, currency: 'usd', provider: 'stripe',
  }), CTX);
  assert.equal(moveCk.status, 200);
  const moveId = ((await moveCk.json()) as { order: string }).order;
  assert.equal((await stripeHook({
    id: 'evt_onlymove',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + moveId.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 2500, metadata: { hnmo_order: moveId } } },
  })).status, 200);
  const movedOrder = await readOrder(store, moveId);
  assert.equal(movedOrder?.status, 'issued');
  const movedRec = await store.get(`licences/${movedOrder!.licenceId}`, { type: 'json' }) as { featureAddonOnly?: boolean; lifetimePlan?: boolean; maxPlayers: number; expires: string | null };
  assert.equal(movedRec.featureAddonOnly, true);
  assert.equal(movedRec.lifetimePlan, false);
  assert.equal(movedRec.maxPlayers, 10);
  assert.equal(movedRec.expires, null);
  const reqB = await ask(MACHINE_B);
  const blockedMoved = await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_B, ...reqB, packageId: 'upgrade-to-pro', currency: 'usd', provider: 'stripe',
  }), CTX);
  assert.equal(blockedMoved.status, 409);
});

test('11. Classic 0.97d (classic) season parity across catalogue, trial-14, pro-*, upgrade, renewal, standalone feature add-on, setup, console & revision increments', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  await saveCatalogue(store, catalogueWithFeaturePacks());

  // Main Item #5 double-check: saveFeaturePolicy increments revision +1 on globalDisable toggles even when enforceFeatureGates is false
  const p0 = await readFeaturePolicy(store);
  assert.equal(p0.enforceFeatureGates, false);
  assert.equal(p0.revision, 0);
  const p1 = await saveFeaturePolicy(store, { globalDisable: ['directory'] });
  assert.equal(p1.enforceFeatureGates, false);
  assert.equal(p1.revision, 1);
  const p2 = await saveFeaturePolicy(store, { globalDisable: [] });
  assert.equal(p2.enforceFeatureGates, false);
  assert.equal(p2.revision, 2);

  // Verify signed policy carries revision = 2 while enforceFeatureGates stays false
  const slug = process.env.CONSOLE_SLUG!;
  const cookie = await createConsoleCookie(store);
  const toggleKillRes = await consoleFn(post(`/c/${slug}/api/features-policy`, { globalDisable: ['whitelabel-classic'] }, { Cookie: cookie, 'X-Console': '1' }), CTX);
  assert.equal(toggleKillRes.status, 200);
  const toggleKillBody = (await toggleKillRes.json()) as { revision: number; enforceFeatureGates: boolean };
  assert.equal(toggleKillBody.enforceFeatureGates, false);
  assert.equal(toggleKillBody.revision, 3);
  // Restore globalDisable: [] before checkout tests
  await saveFeaturePolicy(store, { enforceFeatureGates: true, globalDisable: [] });

  // Catalogue season defaults: every sample plan covers all 4 seasons (differing only in player number & Hub conveniences)
  const cat = await readCatalogue(store);
  const starter = cat.find(p => p.id === 'starter-month')!;
  const standard = cat.find(p => p.id === 'standard-month')!;
  const pro = cat.find(p => p.id === 'pro-month')!;
  const trial = cat.find(p => p.id === 'trial-14')!;
  for (const plan of cat.filter(p => p.kind === 'plan')) {
    assert.deepEqual(plan.seasons, ['s6', 's9', 'arena', 'classic'], `${plan.id} must cover all 4 seasons`);
  }
  assert.equal(starter.maxPlayers, 50);
  assert.equal(standard.maxPlayers, 200);
  assert.equal(pro.maxPlayers, 1000);
  assert.equal(trial.seasons.includes('classic'), true);
  assert.equal(trial.seasons.length, 4);
  assert.match(pro.description.en, /Classic 0\.97d/);
  assert.match(pro.description.vi, /Classic 0\.97d/);
  assert.match(trial.description.en, /Classic 0\.97d/);
  assert.match(trial.description.vi, /Classic 0\.97d/);

  // Helper to decode signed licence JSON payload directly and verify checkLicence
  const decodeSignedSeasons = async (licFile: string): Promise<string[] | undefined> => {
    const parsed = checkLicence(licFile, today(), await licenceKeys(store));
    assert.equal(parsed.valid, true);
    const envelope = JSON.parse(licFile) as { payload: string };
    const body = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8')) as { seasons?: string[] };
    if (parsed.valid) assert.deepEqual(parsed.seasons, body.seasons);
    return body.seasons;
  };

  // 1) Standalone addon: 'feature' issues & signs 'classic' in seasons[]
  const reqA = await ask(MACHINE_A);
  const featCk = (await (await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'pack-payments-vip', currency: 'usd', provider: 'stripe',
  }), CTX)).json()) as { order: string };
  assert.equal((await stripeHook({
    id: 'evt_classicfeat',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + featCk.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 4900, metadata: { hnmo_order: featCk.order } } },
  })).status, 200);
  const featPoll = (await (await requestFn(post('/api/licence', { machine: MACHINE_A, ...reqA }), CTX)).json()) as { status: string; licence: string };
  assert.equal(featPoll.status, 'issued');
  const featSeasons = await decodeSignedSeasons(featPoll.licence);
  assert.ok(featSeasons?.includes('classic'), 'standalone feature add-on must include classic season');
  assert.ok(featSeasons?.includes('s6') && featSeasons?.includes('s9') && featSeasons?.includes('arena'));

  // Test 10 guard still blocks escalation on featureAddonOnly even with classic present
  assert.equal((await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_A, ...reqA, packageId: 'players-100', currency: 'usd', provider: 'stripe',
  }), CTX)).status, 409);

  // 2) trial-14 after standalone feature add-on (and on fresh host) signs 'classic'
  const acctA = await upsertVerifiedAccount(store, { email: 'classictrial@example.org', method: 'email' });
  const claimA = await issueAccountClaimToken(store, acctA, MACHINE_A, FOLDER_A, reqA.request);
  const trialRes = await shopFn(post('/api/licence-trial', { machine: MACHINE_A, ...reqA, folder: FOLDER_A, accountClaim: claimA }), CTX);
  assert.equal(trialRes.status, 200);
  const trialLic = ((await trialRes.json()) as { licence: string }).licence;
  const trialSeasons = await decodeSignedSeasons(trialLic);
  assert.ok(trialSeasons?.includes('classic'), 'trial-14 licence must include classic season');

  // 3) Starter (['s6']) -> upgrade-to-pro gains 'classic' + move preserves 'classic'
  const MACHINE_C = '1122aabb3344ccdd';
  const reqC = await ask(MACHINE_C);
  const startCk = (await (await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_C, ...reqC, packageId: 'starter-month', currency: 'usd', provider: 'stripe',
  }), CTX)).json()) as { order: string };
  await stripeHook({
    id: 'evt_classicstart',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + startCk.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 2500, subscription: 'sub_classic', metadata: { hnmo_order: startCk.order } } },
  });
  const startPoll = (await (await requestFn(post('/api/licence', { machine: MACHINE_C, ...reqC }), CTX)).json()) as { status: string; licence: string };
  assert.equal(startPoll.status, 'issued');
  assert.deepEqual(await decodeSignedSeasons(startPoll.licence), ['s6', 's9', 'arena', 'classic']);

  const upgCk = (await (await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_C, ...reqC, packageId: 'upgrade-to-pro', currency: 'usd', provider: 'stripe',
  }), CTX)).json()) as { order: string };
  await stripeHook({
    id: 'evt_classicupg',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + upgCk.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 2500, metadata: { hnmo_order: upgCk.order } } },
  });
  const upgPoll = (await (await requestFn(post('/api/licence', { machine: MACHINE_C, ...reqC }), CTX)).json()) as { status: string; licence: string };
  assert.equal(upgPoll.status, 'issued');
  const upgSeasons = await decodeSignedSeasons(upgPoll.licence);
  assert.ok(upgSeasons?.includes('classic'), 'upgrade-to-pro must sign classic season');

  // 4) pro-month subscription + renewal invoice + move preserves 'classic'
  const MACHINE_D = '9900aabb8877ccdd';
  const reqD = await ask(MACHINE_D);
  const proCk = (await (await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_D, ...reqD, packageId: 'pro-month', currency: 'usd', provider: 'stripe',
  }), CTX)).json()) as { order: string };
  await stripeHook({
    id: 'evt_classicpro',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + proCk.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 2500, subscription: 'sub_pro_classic', metadata: { hnmo_order: proCk.order } } },
  });
  await stripeHook({
    id: 'evt_classicproren',
    type: 'invoice.paid',
    livemode: false,
    data: { object: { id: 'in_classic_pro_1', object: 'invoice', subscription: 'sub_pro_classic', billing_reason: 'subscription_cycle', payment_intent: 'pi_classic_pro_1', currency: 'usd', amount_paid: 2500 } },
  });
  const proPoll = (await (await requestFn(post('/api/licence', { machine: MACHINE_D, ...reqD }), CTX)).json()) as { status: string; licence: string };
  assert.equal(proPoll.status, 'issued');
  const proSeasons = await decodeSignedSeasons(proPoll.licence);
  assert.ok(proSeasons?.includes('classic'), 'pro-month renewal must preserve classic season');

  const MACHINE_E = 'fedcba9876543210';
  const reqE = await ask(MACHINE_E, 'tok_' + MACHINE_E.padEnd(30, 'x'), { ip: '203.0.113.45' });
  const moveCk = (await (await shopFn(post('/api/licence-checkout', {
    machine: MACHINE_D, ...reqD, packageId: 'move', toMachine: MACHINE_E, currency: 'usd', provider: 'stripe',
  }), CTX)).json()) as { order: string };
  await stripeHook({
    id: 'evt_classicmove',
    type: 'checkout.session.completed',
    livemode: false,
    data: { object: { id: 'cs_test_' + moveCk.order.replaceAll('-', ''), payment_status: 'paid', currency: 'usd', amount_total: 2500, metadata: { hnmo_order: moveCk.order } } },
  });
  const movedPoll = (await (await requestFn(post('/api/licence', { machine: MACHINE_E, ...reqE }), CTX)).json()) as { status: string; licence: string };
  assert.equal(movedPoll.status, 'issued');
  const movedSeasons = await decodeSignedSeasons(movedPoll.licence);
  assert.ok(movedSeasons?.includes('classic'), 'move must preserve classic season');

  // 5) Console page includes season-classic labels in EN & VI and 'classic' in SEASONS
  const html = consolePage(`/c/${slug}`);
  assert.match(html, /'season-classic':'Classic 0\.97d'/);
  assert.match(html, /const SEASONS = \['s6', 's9', 'arena', 'classic'\]|const SEASONS = \['s6', 's9', 'classic', 'arena'\]/);
});

test('12. Main 7808174456 parity: high revision (> 2099) preserved and monotonically incremented with GlobalDisable + DisabledFeatures', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);

  // Simulate pre-existing stored config at revision 2099 (stale high-water recovery parity)
  await store.setJSON('config/features', {
    enforceFeatureGates: false,
    globalDisable: [],
    hostOverrides: {},
    revision: 2099,
    updatedAt: '2026-12-17T00:00:00.000Z',
  });

  const savedKill = await saveFeaturePolicy(store, {
    globalDisable: ['payments-vip'],
    hostOverride: { machine: MACHINE_A, disable: ['whitelabel-classic'], enable: ['payments-vip'], note: 'audit kill' },
  });
  assert.equal(savedKill.enforceFeatureGates, false);
  assert.equal(savedKill.revision, 2100);
  assert.deepEqual(savedKill.globalDisable, ['payments-vip']);

  const signed = await buildSignedFeaturePolicy(store, MACHINE_A, ['payments-vip', 'whitelabel-classic']);
  assert.equal(signed.enforceFeatureGates, false);
  assert.equal(signed.revision, 2100);
  assert.ok(signed.revision > 2099);
  assert.deepEqual(signed.globalDisable, ['payments-vip']);
  assert.ok(signed.disabledFeatures.includes('payments-vip'));
  assert.ok(signed.disabledFeatures.includes('whitelabel-classic'));
  assert.equal(signed.enabledFeatures.includes('payments-vip'), false);
  assert.equal(signed.enabledFeatures.includes('whitelabel-classic'), false);
  assert.equal(verifySignedFeaturePolicy(signed, makeKey.publicPem), true);
});

test('the "One folder per computer" switch is signed into the policy, off and on (HNMO 1.0.8 ignores the unsigned one)', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  const claimsOf = async () => {
    const policy = await buildSignedFeaturePolicy(store, MACHINE_A);
    assert.ok(verifySignedFeaturePolicy(policy, (await licenceKeys(store))));
    assert.equal(verifySignedFeaturePolicy({ ...policy, folderLimitEnforced: !policy.folderLimitEnforced }, (await licenceKeys(store))), false);
    return JSON.parse(Buffer.from(policy.payload!, 'base64').toString('utf8')) as { folderLimitEnforced?: unknown };
  };
  assert.equal((await claimsOf()).folderLimitEnforced, false, 'off by default');
  await saveLimits(store, true);
  assert.equal((await claimsOf()).folderLimitEnforced, true);
  await saveLimits(store, false);
  assert.equal((await claimsOf()).folderLimitEnforced, false);
});

test('the developer\'s own computer has no folder limit, signed and only for that computer', async (t) => {
  const { store, makeKey } = setupEnv(t);
  await store.setJSON('keys/licence', makeKey);
  await saveLimits(store, true);
  const policyOf = async (machine: string) => {
    const policy = await buildSignedFeaturePolicy(store, machine);
    assert.ok(verifySignedFeaturePolicy(policy, (await licenceKeys(store))));
    const claims = JSON.parse(Buffer.from(policy.payload!, 'base64').toString('utf8')) as Record<string, unknown>;
    return { policy, seat: [claims.machine, claims.folderLimitEnforced, claims.developerMachine] };
  };
  const other = 'b'.repeat(16);
  await store.setJSON(`marks/${MACHINE_A}`, { machine: MACHINE_A, test: true, at: '2026-12-26T00:00:00.000Z' });
  assert.deepEqual((await policyOf(MACHINE_A)).seat, [MACHINE_A, true, undefined], 'a test machine alone keeps the limit');

  await store.setJSON(`marks/${MACHINE_A}`, { machine: MACHINE_A, test: true, at: '2026-12-26T00:00:00.000Z', developer: true });
  const { policy, seat } = await policyOf(MACHINE_A);
  assert.deepEqual(seat, [MACHINE_A, false, true]);
  assert.deepEqual(Object.entries(policy.hostRules!.host!.features).filter(([, on]) => !on), [], 'every function is open');
  assert.ok(policy.hostRules!.host!.features['cash-shop'] && policy.hostRules!.host!.features['live-view']);
  assert.ok(policy.enabledFeatures.includes(TEST_BOTS_FEATURE_ID));
  assert.ok(policy.hostRules!.host!.players! > 1000 && policy.hostRules!.host!.bots! > 1000, 'only the licence limits players');
  assert.equal(verifySignedFeaturePolicy({ ...policy, developerMachine: undefined }, (await licenceKeys(store))), false);
  assert.deepEqual((await policyOf(other)).seat, [other, true, undefined]);
  assert.equal((await policyOf(other)).policy.hostRules, undefined);
});
