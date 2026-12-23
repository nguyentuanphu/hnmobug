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
    assert.match(dlText, /Links copied before turning a switch OFF may still work until cached\/expired\./);
    assert.match(dlText, /Client download \(HNMO-client\.zip\)/);
    assert.match(dlText, /Auto-Updates/);
    const buttons = downloadsView.findAll((n) => n.tagName === 'BUTTON');
    assert.equal(buttons.length, 6);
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
    assert.match(pendingText, /macOS version coming soon/);
    assert.match(pendingText, /Recent switch changes/);
    assert.match(pendingText, /client: ON -> OFF/);
    assert.match(pendingText, /<img src=x onerror=alert\(1\)>/);
    assert.equal(macPendingView.findAll((n) => n.tagName === 'IMG').length, 0);
    assert.equal(macPendingView.findAll((n) => n.tagName === 'BUTTON').length, 6);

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
    assert.match(secText, /Hub Signing Keys/);
    assert.match(secText, /HVR signing key/);
    assert.match(secText, /Admin-auth assertion key/);
    assert.match(secText, /Hub-link receipt key/);
    assert.doesNotMatch(secText, /HVR_PUBLISH_KEY/);
    assert.doesNotMatch(secText, /\bCreate key\b/);
    assert.match(secText, /\bRotate key\b/);
    assert.match(secText, /Netlify env override is currently active/);
    assert.match(secText, /<script>alert\(1\)<\/script>/);
    assert.equal(secView.findAll((n) => n.tagName === 'SCRIPT').length, 0);

    // Also confirm Vietnamese dictionary translates Security & HVR without HVR_PUBLISH_KEY.
    vm.runInContext(`lang = 'vi';`, ctx);
    const viSecText = (vm.runInContext(`VIEWS.security()`, ctx) as FakeEl).textTree();
    assert.match(viSecText, /Khoá ký của Hub/);
    assert.doesNotMatch(viSecText, /HVR_PUBLISH_KEY/);

    // Exercise Keys & secrets view, Hosts header link + footer link navigation, X-Console: 1 on GETs, and EN/VI toggle.
    vm.runInContext(`lang = 'en';`, ctx);
    const keysView = vm.runInContext(`VIEWS.keys()`, ctx) as FakeEl;
    await new Promise((r) => setImmediate(r));
    const keysGetCall = apiCalls.find((c) => c.action === 'keys-secrets' && c.body === undefined);
    assert.ok(keysGetCall);
    assert.equal(keysGetCall.headers['X-Console'], '1');
    const keysText = keysView.textTree();
    assert.match(keysText, /Keys & secrets inventory/);
    assert.match(keysText, /HVR Ed25519 signing key/);
    assert.match(keysText, /RELEASE_PUBLISH_KEY/);
    assert.match(keysText, /Cloudflare R2 API tokens/);
    assert.match(keysText, /Derived \(HKDF-SHA256/);
    assert.match(keysText, /Retire old publish key/);
    assert.match(keysText, /If this leaks, do this:/);

    vm.runInContext(`lang = 'vi';`, ctx);
    const keysViView = vm.runInContext(`VIEWS.keys()`, ctx) as FakeEl;
    await new Promise((r) => setImmediate(r));
    assert.match(keysViView.textTree(), /Danh sách Khoá & bí mật/);
    assert.match(keysViView.textTree(), /Ngừng dùng khoá phát hành cũ/);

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
    assert.match(hostsViText, /3 máy chủ: 1 Google, 1 mã email, 1 offline/);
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
