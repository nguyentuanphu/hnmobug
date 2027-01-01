import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { consolePage } from '../netlify/lib/console-page.mts';

// The console page script lives in a template string, so escapes can silently break it. Parse it here.
test('the console page script parses and keeps valid regex escapes and feature UI helpers', () => {
  const html = consolePage('/c/test-console-slug-1234');
  assert.doesNotMatch(html, /split\(\/\[s,\]\+\/\)/);
  assert.match(html, /split\(\/\[\\s,\]\+\/\)/);
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim());
  assert.ok(scripts.length >= 1);
  for (const s of scripts) assert.doesNotThrow(() => new vm.Script(s));
  assert.ok(html.includes("'hvr'") && html.includes('HNMO VPS Remote (HVR)'));
  assert.ok(html.includes("'downloads'") && html.includes('Links copied before turning a switch OFF may still work until cached/expired.'));

  // Exercise parseCsv, hostFeatureInfo, machineCard, and issueForm in a minimal DOM sandbox
  class FakeEl {
    tagName: string;
    attrs: Record<string, string> = {};
    children: Array<FakeEl | string> = [];
    listeners: Record<string, Array<(e: unknown) => unknown>> = {};
    value = '';
    textContent = '';
    hidden = false;
    checked = false;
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
  const apiCalls: Array<{ action: string; body: unknown; headers: Record<string, string> }> = [];
  const sampleInventory = {
    generatedAt: '2026-12-18T00:00:00Z',
    inventory: [
      {
        id: 'key-hvr',
        name: 'HVR Ed25519 signing key (keys/hvr)',
        where: 'hub-store',
        purpose: { en: 'Signs HVR manifests.', vi: 'Ký manifest HVR.' },
        dateKind: 'rotated',
        timestamp: '2026-12-18T00:00:00Z',
        status: 'ok',
        keyId: '1111222233334444',
        rotatePurpose: 'hvr',
        leakSteps: { en: 'Click Rotate here.', vi: 'Bấm Đổi khoá tại đây.' },
      },
      {
        id: 'hmac-release-publish',
        name: 'RELEASE_PUBLISH_KEY (legacy HNMO HMAC)',
        where: 'github-hnmo',
        purpose: { en: 'Legacy HMAC secret.', vi: 'Khoá HMAC cũ.' },
        dateKind: 'last-used',
        timestamp: '2026-12-18T00:00:00Z',
        status: 'to-retire',
        canRetire: true,
        leakSteps: { en: 'Click Retire old publish key.', vi: 'Bấm Ngừng dùng khoá phát hành cũ.' },
      },
      {
        id: 'cf-r2-and-edge',
        name: 'Cloudflare R2 API tokens & Edge/DNS credentials',
        where: 'cloudflare',
        purpose: { en: 'Uploads release bundles to R2.', vi: 'Tải gói lên R2.' },
        dateKind: 'external',
        timestamp: null,
        status: 'external',
        leakSteps: { en: 'Revoke R2 API token in Cloudflare.', vi: 'Thu hồi R2 token trong Cloudflare.' },
      },
      {
        id: 'env-hub-salt',
        name: 'HUB_SALT',
        where: 'netlify',
        purpose: { en: 'Optional legacy salt override.', vi: 'Muối băm tuỳ chọn.' },
        dateKind: 'presence-only',
        timestamp: null,
        status: 'ok',
        statusDetail: { en: 'Built-in legacy default', vi: 'Mặc định có sẵn (Built-in legacy default)' },
        leakSteps: { en: 'Set HUB_SALT override in Netlify.', vi: 'Đặt HUB_SALT ghi đè trên Netlify.' },
      },
      {
        id: 'env-account-secrets',
        name: 'ACCOUNT_SESSION_SECRET / ACCOUNT_PII_SECRET / ACCOUNT_HASH_SALT',
        where: 'netlify',
        purpose: { en: 'Host portal secrets.', vi: 'Khoá cổng chủ server.' },
        dateKind: 'derived',
        timestamp: null,
        status: 'ok',
        statusDetail: { en: 'Derived (HKDF-SHA256 from LICENCE_KEY_SECRET)', vi: 'Tự suy xuất (Derived, HKDF-SHA256 từ LICENCE_KEY_SECRET)' },
        leakSteps: { en: 'Set ACCOUNT_* overrides in Netlify.', vi: 'Đặt biến ACCOUNT_* trên Netlify.' },
      },
    ],
    migration: { hnmoOidcSeenAt: '2026-12-18T00:00:00Z', hmacRetired: false },
    audit: [{ timestamp: '2026-12-18T00:05:00Z', deviceId: 'dev-1', purpose: 'keys-secrets', action: 'view-secrets' }],
  };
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
    fetch: async (url: string, init?: { body?: string; headers?: Record<string, string> }) => {
      const action = String(url).split('/api/')[1];
      const body = init?.body ? JSON.parse(init.body) : undefined;
      apiCalls.push({ action, body, headers: (init?.headers ?? {}) as Record<string, string> });
      if (action === 'status') return { ok: true, status: 200, json: async () => ({ configured: true }) };
      if (action === 'state') return { ok: true, status: 200, json: async () => ({ today: '2026-12-16', hosts: [], requests: [], licences: [], setups: [], devices: [], pendingBugs: 0 }) };
      if (action === 'download-policy') return { ok: true, status: 200, json: async () => ({ ok: true, client: true, server: true, windows: true, macos: true, linux: true, autoUpdates: true, updatedAt: null, ...(body ?? {}) }) };
      if (action === 'keys-secrets' || action === 'retire-release-publish-key') {
        return { ok: true, status: 200, json: async () => sampleInventory };
      }
      if (action === 'hosts') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            summary: { total: 3, google: 1, email: 1, offline: 1, test: 1 },
            byMachine: {
              'aa11bb22cc33dd44': {
                machine: 'aa11bb22cc33dd44',
                owner: {
                  kind: 'google',
                  accountId: 'acc-g1',
                  email: 'google.host@example.com',
                  displayName: 'Google Host <script>x</script>',
                  authMethods: ['google'],
                  createdAt: '2026-12-01T00:00:00Z',
                  lastLoginAt: '2026-12-18T00:00:00Z',
                  disabledAt: null,
                  signInHistory: [{ at: '2026-12-18T00:00:00Z', method: 'google', ip: '198.51.100.10' }],
                  otherServers: [{ machine: '9988776655443322', serverName: 'MU Beta', version: '1.0.8', test: false }],
                  linkActive: true,
                  linkRev: 1,
                  trialClaimed: false,
                  trialClaimedAt: null,
                },
                plan: { kind: 'free-all-seasons' },
              },
              'bb22cc33dd44ee55': {
                machine: 'bb22cc33dd44ee55',
                owner: {
                  kind: 'email',
                  accountId: 'acc-e1',
                  email: 'code.host@example.com',
                  displayName: null,
                  authMethods: ['email'],
                  createdAt: '2026-12-02T00:00:00Z',
                  lastLoginAt: '2026-12-17T00:00:00Z',
                  disabledAt: null,
                  signInHistory: [{ at: '2026-12-17T00:00:00Z', method: 'email', ip: '198.51.100.20' }],
                  otherServers: [],
                  linkActive: true,
                  linkRev: 1,
                  trialClaimed: true,
                  trialClaimedAt: '2026-12-03T00:00:00Z',
                },
                plan: { kind: 'trial', trialDaysLeft: 10 },
              },
              'cc33dd44ee55ff66': {
                machine: 'cc33dd44ee55ff66',
                owner: { kind: 'offline', accountId: null, email: null, displayName: null, authMethods: [], createdAt: null, lastLoginAt: null, disabledAt: null, signInHistory: [], otherServers: [], linkActive: false, linkRev: 0, trialClaimed: false, trialClaimedAt: null },
                plan: { kind: 'free-1-season' },
              },
            },
            audit: [{ timestamp: '2026-12-18T00:01:00Z', deviceId: 'dev-1', action: 'view', serversViewed: 3 }],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    Intl,
    URLSearchParams,
    confirm: () => true,
    setTimeout: () => 0,
    CSS: { escape: (x: string) => x },
    Date,
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(scripts[0], ctx);

  assert.deepEqual(
    Array.from(vm.runInContext("parseCsv('payments-vip, scale-bots  ultimate-autoplay:boss-alerts')", ctx) as Iterable<string>),
    ['payments-vip', 'scale-bots', 'ultimate-autoplay:boss-alerts'],
  );

  vm.runInContext(`
    state = {
      today: '2026-12-16',
      hosts: [],
      requests: [],
      setups: [],
      devices: [],
      pendingBugs: 0,
      featureCatalog: [{ id: 'payments-vip', name: { en: 'Payment pack', vi: 'Thanh toán' }, summary: { en: 'Top-ups', vi: 'Nạp tiền' } }, { id: 'scale-bots', name: { en: 'Many bots', vi: 'Nhiều bot' } }, { id: 'studio-content', name: { en: 'Studio', vi: 'Studio' } }],
      featurePolicy: {
        enforceFeatureGates: true,
        globalDisable: [],
        hostOverrides: { aa11bb22cc33dd44: { enable: ['scale-bots'], disable: ['studio-content'] } },
      },
      licences: [
        { id: 'L-1', machine: 'aa11bb22cc33dd44', revoked: null, expires: null, features: ['payments-vip', 'studio-content'] },
      ],
      hostFeatures: {
        aa11bb22cc33dd44: {
          licensedFeatures: ['payments-vip', 'studio-content'],
          enabledFeatures: ['payments-vip', 'scale-bots'],
          disabledFeatures: ['studio-content'],
        },
      },
    };
  `, ctx);

  const card = vm.runInContext(`machineCard({ machine: 'aa11bb22cc33dd44', host: null, setup: { ip: '198.51.100.99', country: 'AU', system: { os:'Windows', arch:'x64', cpu:'x', cores:4, ramGb:16, freeDiskGb:50, dotnet:'8' }, game: { seasons:['s6'], servers:['main'], name:'G', address:'g.example', language:'en' }, host: { name:'Alice', contact:'' }, firstAt:'2026-12-16T00:00:00Z', times:1, version:'1.0.8' }, test: false })`, ctx) as FakeEl;
  // Servers which still have the name every new server starts with are told apart (owner, 25 Dec 2026).
  const names = vm.runInContext(`(() => {
    const before = state;
    const one = (machine, name, host, extra) => ({ machine, at: '2026-12-25T00:00:00Z', ip: '198.51.100.7', country: 'AU · Australia', city: 'Parramatta, New South Wales', game: { name }, host, ...extra });
    state = { ...before, hosts: [{ machine: 'eeeeeeeeeeee0005', lastSeen: '2026-12-25T00:00:00Z', latest: { game: { name: 'HenryN Mu Online' }, host: {} }, lastIp: '198.51.100.8', lastCountry: 'VN · Vietnam', lastCity: 'Da Nang' }],
      setups: [one('aaaaaaaaaaaa0001', 'HenryN Mu Online', { name: 'Minh' }), one('bbbbbbbbbbbb0002', 'henryn mu online', {}), one('cccccccccccc0003', 'My World', {}), one('dddddddddddd0004', 'Twin', {}), one('ffffffffffff0006', 'Twin', { name: 'Lan' }), one('eeeeeeeeeeee0005', 'HenryN Mu Online', {})],
      hostsEnrichment: { byMachine: { bbbbbbbbbbbb0002: { owner: { email: 'host@example.com' } } } } };
    const out = ['aaaaaaaaaaaa0001', 'bbbbbbbbbbbb0002', 'cccccccccccc0003', 'dddddddddddd0004', 'eeeeeeeeeeee0005', 'ffffffffffff0006'].map(serverName);
    out.push(placeOf(machineOf('eeeeeeeeeeee0005')).place, placeOf(machineOf('aaaaaaaaaaaa0001')).place);
    state = before;
    return JSON.stringify(out);
  })()`, ctx) as string;
  assert.deepEqual(JSON.parse(names), [
    'HenryN Mu Online (Minh, Parramatta, New South Wales) · …0001',
    'henryn mu online (host@example.com, Parramatta, New South Wales) · …0002',
    'My World',
    'Twin (Parramatta, New South Wales) · …0004',
    'HenryN Mu Online (Da Nang) · …0005',
    'Twin (Lan, Parramatta, New South Wales) · …0006',
    'Da Nang, Vietnam',
    'Parramatta, New South Wales, Australia',
  ]);

  const cardText = card.textTree();
  assert.match(cardText, /198\.51\.100\.99/, 'Hosts card exposes normalized real IP to authenticated owner');
  assert.match(cardText, /Australia/, 'a country by its name');
  // Names and what each one does, never the codes (owner, 24 Dec 2026).
  assert.match(cardText, /Features: 2 of 3 on/);
  assert.match(cardText, /Payment pack on in the licence Top-ups/);
  assert.match(cardText, /Many bots on/);
  assert.match(cardText, /Studio blocked by you in the licence/);
  assert.doesNotMatch(cardText, /payments-vip|scale-bots|studio-content|\bs6\b/);
  assert.match(cardText, /Season 6\.3/);
  // One line per server until it is opened: the rest is in the closed box.
  assert.equal(card.tagName, 'DETAILS');
  const line = (card.children[0] as FakeEl).textTree();
  assert.match(line, /G Free, 1 season 👤 Alice/);
  assert.doesNotMatch(line, /198\.51\.100\.99|Save overrides|aa11bb22cc33dd44/);
  assert.match(cardText, /Save overrides/);
  assert.match(cardText, /Clear overrides/);

  const form = vm.runInContext(`issueForm({ request: 'req-1', licensee: 'Alpha', maxPlayers: 50, machine: 'aa11bb22cc33dd44' })`, ctx) as FakeEl;
  const inputs = form.findAll((n) => n.tagName === 'INPUT');
  assert.equal(inputs.length, 7); // licensee, maxPlayers, expires, machine and one box per feature
  assert.match(form.textTree(), /No features chosen/);
  inputs[4].checked = true;
  inputs[5].checked = true;
  const submitHandler = form.listeners.submit[0];
  return Promise.resolve(submitHandler({ preventDefault: () => {} })).then(async () => {
    const issueCall = apiCalls.find((c) => c.action === 'issue');
    assert.ok(issueCall);
    assert.deepEqual(issueCall.body, {
      request: 'req-1',
      licensee: 'Alpha',
      maxPlayers: 50,
      expires: null,
      machine: 'aa11bb22cc33dd44',
      features: ['payments-vip', 'scale-bots'],
    });

    // Exercise the Downloads tab rendering & toggle click handler.
    const downloadsView = vm.runInContext(`VIEWS.downloads()`, ctx) as FakeEl;
    const dlText = downloadsView.textTree();
    assert.match(dlText, /Links copied before turning a switch OFF may still work for a short time\./);
    assert.match(dlText, /Game for players/);
    assert.match(dlText, /Updates of servers in use/);
    assert.match(dlText, /Download analytics/);
    const buttons = downloadsView.findAll((n) => n.tagName === 'BUTTON');
    assert.equal(buttons.length, 10);
    await Promise.resolve((buttons[0].listeners.click ?? [])[0]?.({ preventDefault: () => {} }));
    const toggleCall = apiCalls.find((c) => c.action === 'download-policy' && c.body !== undefined);
    assert.ok(toggleCall);
    assert.deepEqual(toggleCall.body, { client: false });

    // Exercise macOS-coming-soon + audit log rendering (XSS-safe textContent) in Downloads view.
    vm.runInContext(
      `state.downloadPolicy = {
        client: false, server: true, windows: true, macos: true, linux: true, autoUpdates: true,
        macosComingSoon: true, macosMessage: 'macOS version coming soon', latestTag: '1.0.8', macosTag: '1.0.7', updatedAt: '2026-12-17T00:00:00Z',
        audit: [{ timestamp: '2026-12-17T00:00:00Z', deviceId: '<img src=x onerror=alert(1)>', before: { client: true, server: true, windows: true, macos: true, linux: true, autoUpdates: true }, after: { client: false, server: true, windows: true, macos: true, linux: true, autoUpdates: true }, changed: ['client'] }]
      };`,
      ctx,
    );
    const macPendingView = vm.runInContext(`VIEWS.downloads()`, ctx) as FakeEl;
    const pendingText = macPendingView.textTree();
    assert.match(pendingText, /isn’t open yet/);
    assert.match(pendingText, /Recent switch changes/);
    assert.match(pendingText, /Game for players: ON → OFF/);
    assert.match(pendingText, /<img src=x onerror=alert\(1\)>/);
    assert.equal(macPendingView.findAll((n) => n.tagName === 'IMG').length, 0);
    assert.equal(macPendingView.findAll((n) => n.tagName === 'BUTTON' && n.attrs.class !== 'more').length, 10);

    // Exercise Security view auto-created managed keys (Rotate-only, zero Create or HVR_PUBLISH_KEY) and XSS-safe audit.
    vm.runInContext(
      `state.managedKeys = {
        hvr: { purpose:'hvr', configured:false, source:null, keyId:null, publicPem:null, made:null, envVar:'HUB_HVR_SIGNING_PRIVATE_KEY_PEM', envOverridden:false, blobConfigured:false, blobKeyId:null, blobMade:null, retiredCount:0 },
        'admin-auth': { purpose:'admin-auth', configured:true, source:'blob', keyId:'1111222233334444', publicPem:'-----BEGIN PUBLIC KEY-----\\nAAA\\n-----END PUBLIC KEY-----', made:'2026-12-18T00:00:00Z', envVar:'HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM', envOverridden:false, blobConfigured:true, blobKeyId:'1111222233334444', blobMade:'2026-12-18T00:00:00Z' },
        'hub-link': { purpose:'hub-link', configured:true, source:'env', keyId:'5555666677778888', publicPem:'-----BEGIN PUBLIC KEY-----\\nBBB\\n-----END PUBLIC KEY-----', made:null, envVar:'HUB_LINK_SIGNING_PRIVATE_KEY_PEM', envOverridden:true, blobConfigured:false, blobKeyId:null, blobMade:null }
      };
      state.managedKeyAudit = [{ timestamp:'2026-12-18T00:00:00Z', deviceId:'<script>alert(1)</script>', purpose:'admin-auth', action:'auto-create', keyId:'1111222233334444' }];`,
      ctx,
    );
    const secView = vm.runInContext(`VIEWS.security()`, ctx) as FakeEl;
    const secText = secView.textTree();
    assert.match(secText, /Keys the Hub makes by itself/);
    assert.match(secText, /Releases of HVR/);
    assert.match(secText, /Google sign-in in the admin panel/);
    assert.match(secText, /Link between a server and its account/);
    assert.doesNotMatch(secText, /HVR_PUBLISH_KEY/);
    assert.doesNotMatch(secText, /\bCreate key\b/);
    assert.match(secText, /\bChange this key\b/);
    assert.match(secText, /Netlify env override is currently active/);
    assert.match(secText, /<script>alert\(1\)<\/script>/);
    assert.equal(secView.findAll((n) => n.tagName === 'SCRIPT').length, 0);

    // Also confirm Vietnamese dictionary translates Security & HVR without HVR_PUBLISH_KEY.
    vm.runInContext(`lang = 'vi';`, ctx);
    const viSecText = (vm.runInContext(`VIEWS.security()`, ctx) as FakeEl).textTree();
    assert.match(viSecText, /Khoá Hub tự tạo/);
    assert.doesNotMatch(viSecText, /HVR_PUBLISH_KEY/);

    // Exercise Keys & secrets view, Hosts header link + footer link navigation, X-Console: 1 on GETs, and EN/VI toggle.
    vm.runInContext(`lang = 'en';`, ctx);
    const keysView = vm.runInContext(`VIEWS.keys()`, ctx) as FakeEl;
    await new Promise((r) => setImmediate(r));
    const keysGetCall = apiCalls.find((c) => c.action === 'keys-secrets' && c.body === undefined);
    assert.ok(keysGetCall);
    assert.equal(keysGetCall.headers['X-Console'], '1');
    const keysText = keysView.textTree();
    assert.match(keysText, /All keys in one list/);
    assert.match(keysText, /HVR Ed25519 signing key/);
    assert.match(keysText, /RELEASE_PUBLISH_KEY/);
    assert.match(keysText, /Cloudflare R2 API tokens/);
    assert.match(keysText, /Derived \(HKDF-SHA256/);
    assert.match(keysText, /Retire old publish key/);
    assert.match(keysText, /If this leaks, do this:/);

    vm.runInContext(`lang = 'vi';`, ctx);
    const keysViView = vm.runInContext(`VIEWS.keys()`, ctx) as FakeEl;
    await new Promise((r) => setImmediate(r));
    assert.match(keysViView.textTree(), /Mọi khoá trong một danh sách/);
    assert.match(keysViView.textTree(), /Ngừng dùng khoá phát hành cũ/);

    // A Sydney wall-clock time becomes the right instant in summer, in winter, and around both clock changes.
    for (const [local, iso] of [['2026-12-24T10:00', '2026-12-23T23:00:00.000Z'], ['2026-07-01T10:00', '2026-07-01T00:00:00.000Z'],
      ['2027-04-04T01:30', '2027-04-03T14:30:00.000Z'], ['2027-04-04T04:00', '2027-04-03T18:00:00.000Z'],
      ['2026-10-04T01:30', '2026-10-03T15:30:00.000Z'], ['2026-10-04T04:00', '2026-10-03T17:00:00.000Z']]) {
      assert.equal(vm.runInContext(`sydneyToIso('${local}')`, ctx), iso);
      assert.equal(vm.runInContext(`sydneyLocal('${iso}')`, ctx), local);
    }

    assert.equal(vm.runInContext(`sydneyToIso('2027-10-03T02:30')`, ctx), '2027-10-02T16:30:00.000Z', 'a skipped time moves forward, not back');
    assert.equal(vm.runInContext(`sydneyToIso('2027-04-04T02:30')`, ctx), '2027-04-03T15:30:00.000Z', 'a repeated time is the first one');

    // Overview: what needs the owner, with a way to it. Owners: one line per account with its servers by name.
    vm.runInContext(`
      lang = 'en';
      state.today = '2026-12-24'; state.pendingBugs = 2; state.requests = [{ id:'r1', status:'open', machine:'ee11' }];
      state.setups = [];
      state.licences = [{ id:'l1', licensee:'Owner One', maxPlayers:50, expires:'2026-12-30', machine:'dd44', computers:[], features:[] }];
      const mk = (machine, name, licenceProblem) => ({ machine, firstSeen:'2026-12-01T00:00:00Z', lastSeen:new Date().toISOString(), licenceProblem, test:false, latest:{ version:'1.0.8', game:{ name, seasons:['s6'] }, host:{ name:'H' }, players:{ peak:3, limit:50 }, health:{} } });
      state.hosts = [mk('dd44', 'MU One', null), mk('ee11', 'MU Two', 'expired')];
      const own = { kind:'google', accountId:'acc-1', email:'one@example.com', displayName:'One', lastLoginAt:'2026-12-20T00:00:00Z', signInHistory:[] };
      state.hostsEnrichment = { summary:{ total:2 }, byMachine:{ dd44:{ owner:own }, ee11:{ owner:{ kind:'offline', accountId:null } } } };
    `, ctx);
    const homeText = (vm.runInContext(`VIEWS.home()`, ctx) as FakeEl).textTree();
    assert.match(homeText, /Licence requests to answer: 1/);
    assert.match(homeText, /Bug reports to look at: 2/);
    assert.match(homeText, /Servers with a problem: 1/);
    assert.match(homeText, /Licences which end within 14 days: 1/);
    assert.match(homeText, /MU Two/);
    const ownersView = vm.runInContext(`VIEWS.owners()`, ctx) as FakeEl;
    const lines = ownersView.findAll((n) => n.tagName === 'SUMMARY').map((n) => n.textTree());
    assert.equal(lines.length, 2);
    assert.match(lines[0], /One.*one@example\.com · 1 server · 1 licence/s);
    assert.match(lines[1], /Servers without an account/);
    assert.match(ownersView.textTree(), /MU One/);

    // A server that only claims an old id gets neither the name nor the licence of it; with proof it does.
    const claim = (proof: boolean) => {
      vm.runInContext(`state.setups = [{ machine:'ff99', legacyMachine:'dd44', legacyMachineVerified:${proof}, at:'2099-01-01T00:00:00Z', firstAt:'2099-01-01T00:00:00Z', test:false, game:{ name:'Claimer', seasons:['s6'] }, host:{ name:'X' } }]; state.hosts = [mk('ee11', 'MU Two', null)];`, ctx);
      return vm.runInContext(`serverName('dd44')`, ctx);
    };
    assert.equal(claim(false), '(unnamed server) · …dd44');
    assert.doesNotMatch((vm.runInContext(`VIEWS.owners()`, ctx) as FakeEl).textTree(), /1 licence/);
    assert.equal(claim(true), 'Claimer');
    assert.match((vm.runInContext(`VIEWS.owners()`, ctx) as FakeEl).textTree(), /1 licence/);
    vm.runInContext(`state.hosts.push(mk('dd44', 'MU One', null));`, ctx);
    assert.equal(vm.runInContext(`serverName('dd44')`, ctx), 'MU One', 'its own id counts first');
    assert.equal(vm.runInContext(`serverNameId('a1b2c3d4dd44')`, ctx), '(unnamed server) · …dd44');
    vm.runInContext(`state.licences[0].expires = '2026-12-01';`, ctx);
    assert.doesNotMatch((vm.runInContext(`VIEWS.owners()`, ctx) as FakeEl).textTree(), /1 licence/, 'an expired licence does not count');
    vm.runInContext(`state.setups = [];`, ctx);

    // Exercise unified Hosts tab (no separate Host accounts tab) with filter chips, summary, columns, drawer, and VI toggle.
    vm.runInContext(`
      lang = 'en';
      hostFilter = 'all';
      state.hosts = [
        { machine: 'aa11bb22cc33dd44', firstSeen: '2026-12-01T00:00:00Z', lastSeen: '2026-12-18T00:00:00Z', licensee: null, licenceExpires: null, licenceProblem: null, bugsSent: 0, test: false, latest: { version: '1.0.8', os: 'Windows', uptimeHours: 12, players: { peak: 5, limit: 10, accounts: 10, characters: 12 }, health: { crashes: 0, errors: 0, integrity: 'ok' }, features: { season9: true, classic: false, arena: false, expRate: 10, dropRate: 20, plugins: [] }, game: { name: 'MU Alpha', seasons: ['s6', 's9'] }, host: { name: 'Alice', contact: '' } } },
        { machine: 'bb22cc33dd44ee55', firstSeen: '2026-12-02T00:00:00Z', lastSeen: '2026-12-17T00:00:00Z', licensee: null, licenceExpires: null, licenceProblem: null, bugsSent: 0, test: false, latest: { version: '1.0.8', os: 'Linux', uptimeHours: 5, players: { peak: 8, limit: 100, accounts: 15, characters: 18 }, health: { crashes: 0, errors: 0, integrity: 'ok' }, features: { season9: false, classic: false, arena: false, expRate: 5, dropRate: 10, plugins: [] }, game: { name: 'MU EmailServer', seasons: ['s6'] }, host: { name: 'Bob', contact: '' } } },
        { machine: 'cc33dd44ee55ff66', firstSeen: '2026-12-03T00:00:00Z', lastSeen: '2026-12-16T00:00:00Z', licensee: null, licenceExpires: null, licenceProblem: null, bugsSent: 0, test: true, latest: { version: '1.0.8', os: 'Windows', uptimeHours: 1, players: { peak: 1, limit: 10, accounts: 2, characters: 2 }, health: { crashes: 0, errors: 0, integrity: 'ok' }, features: { season9: false, classic: false, arena: false, expRate: 1, dropRate: 1, plugins: [] }, game: { name: 'MU OfflineTest', seasons: ['s6'] }, host: { name: '', contact: '' } } }
      ];
    `, ctx);
    assert.equal(vm.runInContext(`tabButtons.has('hostAccounts')`, ctx), false, 'must NOT have separate hostAccounts tab');
    assert.equal(vm.runInContext(`tabButtons.has('hosts')`, ctx), true, 'must have single Hosts tab');

    const hostsView = vm.runInContext(`VIEWS.hosts()`, ctx) as FakeEl;
    await new Promise((r) => setImmediate(r));
    const hostsGetCall = apiCalls.find((c) => c.action === 'hosts' && c.body === undefined);
    assert.ok(hostsGetCall);
    assert.equal(hostsGetCall.headers['X-Console'], '1');
    const hostsKeysBtn = hostsView.findAll((n) => n.attrs.id === 'hosts-keys-link')[0];
    assert.ok(hostsKeysBtn, 'Hosts tab header has link to Keys & secrets');
    const footerKeysBtn = byId.get('footer-keys-link');
    assert.ok(footerKeysBtn && (footerKeysBtn.listeners.click ?? []).length > 0, 'Console footer has Keys & secrets click handler');
    const hostsText = hostsView.textTree();
    assert.match(hostsText, /3 servers: 1 Google, 1 email code, 1 offline/);
    assert.match(hostsText, /servers that turned Hub reporting off do not appear here/);
    assert.match(hostsText, /google\.host@example\.com/);
    assert.match(hostsText, /code\.host@example\.com/);
    assert.match(hostsText, /Offline \(no Hub account\)/);
    assert.match(hostsText, /Free, all seasons \(linked\)/);
    assert.match(hostsText, /Trial \(10 days left\)/);
    assert.match(hostsText, /Free, 1 season/);
    assert.match(hostsText, /MU Beta/);
    assert.match(hostsText, /IP: 198\.51\.100\.10/);
    assert.match(hostsText, /Disable account/);
    assert.match(hostsText, /Delete account/);
    assert.equal(hostsView.findAll((n) => n.tagName === 'SCRIPT').length, 0);

    // Filter chips work: Google chip hides Email/Offline, Test machines chip shows only cc33dd44ee55ff66.
    const googleChip = hostsView.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Google')[0];
    assert.ok(googleChip);
    (googleChip.listeners.click ?? [])[0]?.({ preventDefault: () => {} });
    const googleOnlyText = hostsView.textTree();
    assert.match(googleOnlyText, /google\.host@example\.com/);
    assert.doesNotMatch(googleOnlyText, /code\.host@example\.com/);

    const testChip = hostsView.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Test machines')[0];
    assert.ok(testChip);
    (testChip.listeners.click ?? [])[0]?.({ preventDefault: () => {} });
    const testOnlyText = hostsView.textTree();
    assert.match(testOnlyText, /MU OfflineTest/);
    assert.doesNotMatch(testOnlyText, /MU Alpha/);

    vm.runInContext(`lang = 'vi'; hostFilter = 'all';`, ctx);
    const hostsViView = vm.runInContext(`VIEWS.hosts()`, ctx) as FakeEl;
    await new Promise((r) => setImmediate(r));
    const hostsViText = hostsViView.textTree();
    assert.match(hostsViText, /3 server: 1 Google, 1 mã email, 1 offline/);
    assert.match(hostsViText, /Miễn phí, tất cả season \(đã liên kết\)/);
    assert.match(hostsViText, /Vô hiệu hóa tài khoản/);
    assert.match(hostsViText, /Xóa tài khoản/);

    // "Give this server a plan": the server is the first of the list, ticked and named, although an old search and others are in the way.
    vm.runInContext(`lang = 'en'; globalThis.oldAll = allMachines; allMachines = () => Array.from({ length: 14 }, (_, i) => ({ machine: 'ff00ff00ff00ff' + String(i).padStart(2, '0'), host: null, setup: { game: { name: 'Realm ' + i } }, test: false })); growMem['grant-hosts'] = { q: 'Realm 1', n: 10 };`, ctx);
    const giveCard = vm.runInContext(`globalThis.oldGoTo = goTo; goTo = () => {}; machineCard({ machine: 'ff00ff00ff00ff13', host: null, setup: null, test: false }, {})`, ctx) as FakeEl;
    const giveBtn = giveCard.findAll((n) => n.tagName === 'BUTTON' && n.textContent === (vm.runInContext(`t('giveHere')`, ctx) as string))[0];
    assert.ok(giveBtn);
    try { (giveBtn.listeners.click ?? [])[0]?.({ preventDefault: () => {} }); } catch { /* the fake page can't look up the form to scroll to it */ }
    const giveForm = vm.runInContext(`grantForm()`, ctx) as FakeEl;
    const giveRows = giveForm.findAll((n) => n.tagName === 'LABEL' && /Realm \d/.test(n.textTree()));
    assert.match(giveRows[0].textTree(), /Realm 13/);
    assert.equal((giveRows[0].findAll((n) => n.tagName === 'INPUT')[0] as unknown as { checked: boolean }).checked, true);
    assert.match(giveForm.textTree(), /chosen: Realm 13/);
    vm.runInContext(`allMachines = oldAll; goTo = oldGoTo; grantMem.picked.clear();`, ctx);

    // Verify Re-enable account button renders when disabledAt is set and calls action: 'enable'.
    vm.runInContext(`lang = 'en';`, ctx);
    const disabledCard = vm.runInContext(
      `machineCard({ machine: 'aa11bb22cc33dd44', host: null, setup: null, test: false }, { owner: { kind: 'google', accountId: 'acc-g1', email: 'g@example.com', disabledAt: '2026-12-18T00:00:00Z', authMethods: ['google'], signInHistory: [], otherServers: [] }, plan: { kind: 'free-1-season' } })`,
      ctx,
    ) as FakeEl;
    assert.match(disabledCard.textTree(), /Re-enable account/);
    const enableBtn = disabledCard.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Re-enable account')[0];
    assert.ok(enableBtn);
    await Promise.resolve((enableBtn.listeners.click ?? [])[0]?.({ preventDefault: () => {} }));
    assert.ok(apiCalls.some((c) => c.action === 'host-account-action' && (c.body as { action?: string })?.action === 'enable'));
  });
});

test('the hosts audit log is a collapsed <details> with a compact table and a show-more button, EN and VI', () => {
  const html = consolePage('/c/test-console-slug-1234');
  assert.match(html, /el\('details', \{\}, head\)/);
  assert.match(html, /hostsAuditCount:'\{n\} entries · latest \{t\}'/);
  assert.match(html, /hostsAuditCount:'\{n\} mục · mới nhất \{t\}'/);
  assert.match(html, /rows\.slice\(0, auditShown\)/);
  assert.match(html, /hostsAuditMore:'Xem thêm \{n\} mục'/);
});

test('every key of the inventory has a plain name on the console', () => {
  const inventory = readFileSync(new URL('../netlify/lib/keys-secrets.mts', import.meta.url), 'utf8');
  const page = consolePage('/c/test-console-slug-1234');
  const ids = [...inventory.matchAll(/^\s+id: '([a-z0-9-]+)',/gm)].map((m) => m[1]);
  assert.ok(ids.length > 15);
  for (const id of ids) assert.ok(page.includes(`'${id}':['`), `no plain name for ${id}`);
});

test('machineCard and machineFlags use the current player limit, not the stale report limit (i531)', () => {
  const html = consolePage('/c/test-console-slug-1234');
  const scriptMatch = html.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(scriptMatch);

  class FakeEl {
    tagName: string;
    children: FakeEl[] = [];
    attributes: Record<string, string> = {};
    className = '';
    textContent = '';
    open = false;
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    append(...nodes: unknown[]) {
      for (const n of nodes) {
        if (n instanceof FakeEl) this.children.push(n);
        else if (n !== null && n !== undefined && n !== false) {
          const t = new FakeEl('#text'); t.textContent = String(n); this.children.push(t);
        }
      }
    }
    appendChild(n: FakeEl) { this.children.push(n); return n; }
    setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
    addEventListener() {}
    removeEventListener() {}
    querySelector() { return null; }
    querySelectorAll() { return []; }
    replaceChildren(...nodes: unknown[]) { this.children = []; this.append(...nodes); }
    textTree(): string { return [this.textContent, ...this.children.map((c) => c.textTree())].filter(Boolean).join(' '); }
  }

  const ctx = vm.createContext({
    document: {
      createElement: (tag: string) => new FakeEl(tag),
      createTextNode: (t: string) => { const e = new FakeEl('#text'); e.textContent = String(t); return e; },
      querySelector: () => new FakeEl('div'),
      querySelectorAll: () => [],
      getElementById: () => new FakeEl('div'),
      documentElement: { lang: 'en', setAttribute() {}, dataset: {} },
      body: new FakeEl('body'),
      addEventListener() {},
    },
    window: { addEventListener() {}, location: { pathname: '/c/test', search: '', hash: '', origin: 'https://hub.example' }, navigator: { language: 'en' }, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    navigator: { language: 'en' },
    location: { pathname: '/c/test', search: '', hash: '', origin: 'https://hub.example' },
    history: { replaceState() {}, pushState() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    confirm: () => false,
    setTimeout, clearTimeout, Date, Math, JSON, Object, Array, Map, Set, Number, String, Boolean, RegExp, Error, Promise, URLSearchParams, encodeURIComponent, decodeURIComponent,
  });
  vm.runInContext(scriptMatch[1], ctx);

  vm.runInContext(`
    lang = 'en';
    state = {
      today: '2026-12-28',
      requests: [],
      licences: [],
      hostLimits: { offline: { players: 3, bots: 10 }, linked: { players: null, bots: null } },
      featurePolicy: { hostRules: { offline: { features:{}, players:null, bots:null }, linked: { features:{}, players:null, bots:null }, hosts:{} } },
    };
  `, ctx);

  const mkHost = (machine: string, peak: number, reportLimit: number) => ({
    machine,
    test: false,
    setup: null,
    host: {
      lastSeen: '2026-12-28T09:00:00Z',
      bugsSent: 0,
      latest: {
        version: '1.0.9',
        os: 'Windows',
        uptimeHours: 10,
        players: { peak, limit: reportLimit, accounts: 5, characters: 8, online: peak },
        health: { crashes: 0, errors: 0, integrity: 'ok' },
        features: { plugins: [], expRate: 1 },
      },
    },
  });

  // 1. Linked after the report: stale report says 3, current limit is 10, peak 5 is NOT over.
  const linkedCard = vm.runInContext(
    `machineCard(${JSON.stringify(mkHost('aa00000000000001', 5, 3))}, { owner: { kind: 'google', accountId: 'acc1', email: 'a@example.com' }, plan: { kind: 'free-all-seasons' } })`,
    ctx,
  ) as FakeEl;
  assert.match(linkedCard.textTree(), /5\/10 players/);
  assert.match(linkedCard.textTree(), /5 \/ 10/);
  assert.match(linkedCard.textTree(), /at the last report: 3/);
  assert.doesNotMatch(linkedCard.textTree(), /too many players/);

  // 2. Paid after the report: stale report says 3, paid plan has maxPlayers 50.
  const paidCard = vm.runInContext(
    `machineCard(${JSON.stringify(mkHost('aa00000000000002', 0, 3))}, { owner: { kind: 'google', accountId: 'acc2', email: 'b@example.com' }, plan: { kind: 'paid', licensee: 'B', expires: '2027-01-28', maxPlayers: 50 } })`,
    ctx,
  ) as FakeEl;
  assert.match(paidCard.textTree(), /0\/50 players/);
  assert.match(paidCard.textTree(), /at the last report: 3/);

  // 3. Offline: stale report says 3, current limit is 3, peak 4 IS over, no redundant report-limit line.
  const offlineCard = vm.runInContext(
    `machineCard(${JSON.stringify(mkHost('aa00000000000003', 4, 3))}, { owner: { kind: 'offline' }, plan: { kind: 'free-1-season' } })`,
    ctx,
  ) as FakeEl;
  assert.match(offlineCard.textTree(), /4\/3 players/);
  assert.match(offlineCard.textTree(), /too many players/);
  assert.doesNotMatch(offlineCard.textTree(), /at the last report:/);

  // 4. Trial: uses trial licence maxPlayers (20).
  const trialCard = vm.runInContext(
    `machineCard(${JSON.stringify(mkHost('aa00000000000004', 0, 3))}, { owner: { kind: 'google', accountId: 'acc4', email: 't@example.com' }, plan: { kind: 'trial', trialDaysLeft: 7, maxPlayers: 20 } })`,
    ctx,
  ) as FakeEl;
  assert.match(trialCard.textTree(), /0\/20 players/);
  assert.match(trialCard.textTree(), /at the last report: 3/);

  // 5. Single host switch overrides paid/linked/offline.
  vm.runInContext(`state.featurePolicy.hostRules.hosts['aa00000000000002'] = { features:{}, players: 25, bots: null };`, ctx);
  const switchCard = vm.runInContext(
    `machineCard(${JSON.stringify(mkHost('aa00000000000002', 0, 3))}, { owner: { kind: 'google', accountId: 'acc2', email: 'b@example.com' }, plan: { kind: 'paid', licensee: 'B', expires: '2027-01-28', maxPlayers: 50 } })`,
    ctx,
  ) as FakeEl;
  assert.match(switchCard.textTree(), /0\/25 players/);
  assert.match(switchCard.textTree(), /at the last report: 3/);

  // 6. Vietnamese copy renders cleanly.
  vm.runInContext(`lang = 'vi';`, ctx);
  const viCard = vm.runInContext(
    `machineCard(${JSON.stringify(mkHost('aa00000000000001', 0, 3))}, { owner: { kind: 'google', accountId: 'acc1', email: 'a@example.com' }, plan: { kind: 'free-all-seasons' } })`,
    ctx,
  ) as FakeEl;
  assert.match(viCard.textTree(), /0\/10 người chơi/);
  assert.match(viCard.textTree(), /ở lần báo cáo trước: 3/);
});
