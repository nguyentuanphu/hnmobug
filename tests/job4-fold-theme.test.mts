import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { consolePage } from '../netlify/lib/console-page.mts';

test('console.css and showcase.css support dark and light color-scheme palettes', () => {
  const consoleCss = readFileSync(new URL('../public/console.css', import.meta.url), 'utf8');
  const showcaseCss = readFileSync(new URL('../public/showcase.css', import.meta.url), 'utf8');

  for (const [name, css] of [['console.css', consoleCss], ['showcase.css', showcaseCss]]) {
    assert.match(css, /color-scheme:\s*dark light/, `${name} should opt into dark light color-scheme`);
    assert.match(css, /@media\s*\(prefers-color-scheme:\s*light\)/, `${name} should define light theme overrides`);
    assert.match(css, /--(?:bg|background):\s*#/, `${name} should define background color variable`);
    assert.match(css, /--(?:ink|text):\s*#/, `${name} should define --ink or --text`);
  }
});

test('public server directory limits initial cards to 5 with Show more in EN and VI', () => {
  const js = readFileSync(new URL('../public/directory.js', import.meta.url), 'utf8');
  assert.match(js, /visibleLimit\s*=\s*5/);
  assert.match(js, /slice\(0,\s*visibleLimit\)/);
  assert.match(js, /Show more/);
  assert.match(js, /Xem thêm/);
});

test('static guide and support HTML pages start all <details> boxes closed', () => {
  for (const rel of ['../public/setup.html', '../public/support/index.html']) {
    const html = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(html, /<details[^>]*\bopen\b/i, `${rel} should start <details> closed`);
  }
});

test('console tabs start folded, cap list boxes at 4-5 entries, and never display bare machine IDs alone', async () => {
  const html = consolePage('/c/test-console-slug-1234');
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim());
  assert.ok(scripts.length >= 1);

  class FakeEl {
    tagName: string;
    attrs: Record<string, string> = {};
    children: Array<FakeEl | string> = [];
    listeners: Record<string, Array<(e: unknown) => unknown>> = {};
    value = '';
    textContent = '';
    hidden = false;
    checked = false;
    open = false;
    style = '';
    className = '';
    parentElement: FakeEl | null = null;
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    get childNodes() { return this.children; }
    classList = {
      add: (...cls: string[]) => { const set = new Set(this.className.split(/\s+/).filter(Boolean)); cls.forEach((c) => set.add(c)); this.className = [...set].join(' '); },
      remove: (...cls: string[]) => { const rm = new Set(cls); this.className = this.className.split(/\s+/).filter((c) => c && !rm.has(c)).join(' '); },
      toggle: (c: string, force?: boolean) => { const has = this.className.split(/\s+/).includes(c); const on = force ?? !has; if (on) this.classList.add(c); else this.classList.remove(c); return on; },
      contains: (c: string) => this.className.split(/\s+/).includes(c),
    };
    remove() {
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
    setAttribute(k: string, v: string) {
      this.attrs[k] = String(v);
      if (k === 'value') this.value = String(v);
      if (k === 'open') this.open = true;
      if (k === 'class') this.className = String(v);
      if (k === 'hidden') this.hidden = true;
    }
    getAttribute(k: string) { return this.attrs[k] ?? null; }
    addEventListener(ev: string, fn: (e: unknown) => unknown) { (this.listeners[ev] ??= []).push(fn); }
    append(...kids: Array<FakeEl | string>) {
      for (const kid of kids) {
        if (kid && typeof kid === 'object') kid.parentElement = this;
        this.children.push(kid);
      }
    }
    appendChild(kid: FakeEl | string) { this.append(kid); return kid; }
    replaceChildren(...kids: Array<FakeEl | string>) { this.children = []; this.append(...kids); }
    querySelector(sel: string) {
      const s = sel.trim();
      return this.findAll((n) => n !== this && (s.startsWith('.') ? n.classList.contains(s.slice(1)) : n.tagName === s.toUpperCase()))[0] ?? null;
    }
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

  const hosts = Array.from({ length: 8 }, (_, idx) => {
    const i = idx + 1;
    return {
      machine: `100000000000000${i}`,
      firstSeen: `2026-12-0${i}T01:00:00Z`,
      lastSeen: `2026-12-2${Math.min(i, 6)}T04:00:00Z`,
      licensee: i <= 3 ? `Studio ${i}` : null,
      licenceExpires: i <= 3 ? '2027-06-01' : null,
      licenceProblem: 'expired',
      bugsSent: i % 2,
      test: i === 8,
      latest: {
        version: '1.0.9',
        os: i % 2 ? 'Windows' : 'Linux',
        uptimeHours: 20 + i,
        players: { peak: 10 + i, limit: 100, accounts: 20, characters: 30 },
        health: { crashes: 1, errors: 0, integrity: 'ok' },
        features: { season9: true, classic: true, arena: true, expRate: 10, dropRate: 20, plugins: [] },
        game: { name: `Mock Realm ${i}`, seasons: ['s6', 's9'] },
        host: { name: `Operator ${i}`, contact: `host${i}@example.test` },
      },
    };
  });

  const requests = Array.from({ length: 7 }, (_, idx) => ({
    id: `req-${idx + 1}`,
    name: `Request Server ${idx + 1}`,
    machine: idx === 0 ? 'deadbeefcafe9876' : hosts[idx].machine,
    players: 60 + idx,
    version: '1.0.9',
    status: 'open',
    at: '2026-12-25T02:00:00Z',
    accountEmail: `host${idx + 1}@example.test`,
  }));

  const licences = Array.from({ length: 7 }, (_, idx) => ({
    id: `LIC-${idx + 1}`,
    licensee: `Studio ${idx + 1}`,
    maxPlayers: 80,
    expires: '2027-06-01',
    machine: idx === 0 ? 'deadbeefcafe9876' : hosts[idx].machine,
    computers: [],
    features: ['ultimate-autoplay'],
    file: '{}',
  }));

  const packages = Array.from({ length: 7 }, (_, idx) => ({
    id: `month-${idx + 1}`,
    kind: 'main',
    billing: 'month',
    name: { en: `Plan Tier ${idx + 1}`, vi: `Goi ${idx + 1}` },
    description: { en: 'Sample tier', vi: 'Goi mau' },
    seasons: ['s6', 's9'],
    durationDays: 31,
    maxPlayers: 50 + idx * 10,
    prices: { USD: 5 + idx },
    order: (idx + 1) * 10,
    active: true,
    features: [],
  }));

  const shopOrders = Array.from({ length: 7 }, (_, idx) => ({
    id: `ord-${idx + 1}`,
    name: { en: `Plan Tier ${idx + 1}`, vi: `Goi ${idx + 1}` },
    serverName: `Mock Realm ${idx + 1}`,
    at: '2026-12-26T00:00:00Z',
    createdAt: '2026-12-26T00:00:00Z',
    licensee: `Studio ${idx + 1}`,
    amount: 100000,
    currency: 'VND',
    provider: 'payos',
    status: 'paid',
  }));

  const byMachine = Object.fromEntries(hosts.map((h, idx) => [
    h.machine,
    {
      machine: h.machine,
      owner: {
        kind: idx % 2 === 0 ? 'google' : 'email',
        accountId: `acc-${idx + 1}`,
        email: `owner${idx + 1}@example.test`,
        displayName: `Owner ${idx + 1}`,
        authMethods: ['google'],
        createdAt: '2026-12-01T00:00:00Z',
        lastLoginAt: '2026-12-25T00:00:00Z',
        disabledAt: null,
        signInHistory: Array.from({ length: 7 }, (__, j) => ({ at: `2026-12-2${Math.min(j + 1, 6)}T00:00:00Z`, method: 'google', ip: '203.0.113.10' })),
        otherServers: [],
        linkActive: true,
        linkRev: 1,
        trialClaimed: false,
        trialClaimedAt: null,
      },
      plan: { kind: 'free-all-seasons' },
    },
  ]));

  const auditEntries = Array.from({ length: 7 }, (_, idx) => ({
    timestamp: `2026-12-2${Math.min(idx + 1, 6)}T01:00:00Z`,
    deviceId: `dev-${idx + 1}`,
    action: 'view',
    serversViewed: 8,
  }));

  const byId = new Map<string, FakeEl>();
  for (const id of ['lang', 'logout', 'login', 'setup', 'setup-done', 'menu', 'tabs', 'view-title', 'view', 'queue-actions', 'reload', 'app', 'password', 'code', 'code-row', 'footer-keys-link', 'console-footer']) {
    byId.set(id, new FakeEl('div'));
  }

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
    fetch: async (url: string) => {
      const action = String(url).split('/api/')[1]?.split('?')[0];
      if (action === 'status') return { ok: true, status: 200, json: async () => ({ configured: true }) };
      if (action === 'state') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            today: '2026-12-27',
            hosts,
            requests,
            licences,
            setups: [],
            devices: Array.from({ length: 7 }, (_, idx) => ({ id: `dev-${idx + 1}`, label: `Browser ${idx + 1}`, lastSeen: '2026-12-26T00:00:00Z', ip: '203.0.113.10', userAgent: 'Chrome' })),
            pendingBugs: 1,
            plans: packages.slice(0, 3),
            downloadPolicy: { client: true, server: true, windows: true, macos: true, linux: true, autoUpdates: true, audit: auditEntries },
            featurePolicy: { enforceFeatureGates: false, globalDisable: [], hostOverrides: {} },
            featureCatalog: [{ id: 'ultimate-autoplay', name: { en: 'Auto-play', vi: 'Tự đánh' } }],
            managedKeys: {},
            managedKeyAudit: auditEntries,
            computerConfirm: { open: [], ownerOnly: false, audit: auditEntries },
          }),
        };
      }
      if (action === 'hosts') return { ok: true, status: 200, json: async () => ({ summary: { total: 8, google: 4, email: 4, offline: 0, test: 1 }, byMachine, audit: auditEntries }) };
      if (action === 'licence-commerce') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            packages,
            orders: Array.from({ length: 7 }, (_, idx) => ({
              id: `pkg-ord-${idx + 1}`,
              at: '2026-12-26T00:00:00Z',
              paid: true,
              flagged: false,
              package: { currency: 'usd', unitAmount: 1000, name: `Plan Tier ${idx + 1}` },
            })),
            hasMore: true,
            shopOrders,
            bank: null,
            payStatus: {},
            donate: null,
            donations: [],
          }),
        };
      }
      if (action === 'limits') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            enforce: false,
            flags: Array.from({ length: 7 }, (_, idx) => ({ machine: idx < 6 ? hosts[idx].machine : 'deadbeefcafe9876', kind: 'players', at: '2026-12-26T00:00:00Z' })),
          }),
        };
      }
      if (action === 'stats') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            totalHosts: 8,
            activeHosts: 7,
            silentHosts: 1,
            abandonedHosts: 0,
            playersAtLastReport: 90,
            lastReportAt: '2026-12-26T04:00:00Z',
            highestPeak: 40,
            totalUptimeHours: 200,
            servers: hosts.map((h) => ({ machine: h.machine, gameName: h.latest.game.name, country: 'AU', city: 'Sydney', version: '1.0.9', os: h.latest.os, status: 'active', seasons: ['s6', 's9'], lastSeen: h.lastSeen, lastReportAt: h.lastSeen, lastPlayers: 10, peakPlayers: 20, uptimeHours: 20, uptimeDays14: ['ok'] })),
            series24h: [],
            series7d: [],
            series30d: [],
            heatmap7x24: [],
            bySeason: {},
            byCountry: {},
            byOs: {},
            byVersion: {},
            bySource: {},
            health: { totalCrashes: 0, totalErrors: 0, okServers: 8, totalServers: 8, warnings: [] },
            downloads: { total: {}, byDay: [] },
            gatedDownloads: { total: 0, byOs: {}, byDay: [] },
            testBots: [],
            growth: { newThisWeek: 1, newLastWeek: 1, totalDownloads: 10, activeRate: 80, weekly: [], funnel: { total: 8, active: 7, silent: 1, abandoned: 0 } },
          }),
        };
      }
      if (action === 'seasons') {
        return { ok: true, status: 200, json: async () => ({ rules: [{ season: 's6', active: false, expired: false, rule: null }], revision: 1, audit: auditEntries }) };
      }
      if (action === 'features') return { ok: true, status: 200, json: async () => ({ enforceFeatureGates: false, globalDisable: [], hostOverrides: {}, catalog: [] }) };
      if (action === 'directory') return { ok: true, status: 200, json: async () => ({ entries: Array.from({ length: 7 }, (_, idx) => ({ code: `srv${idx + 1}`, name: `Dir ${idx + 1}`, region: 'AU', players: 5, maxPlayers: 50, updatedAt: '2026-12-26T00:00:00Z' })) }) };
      if (action === 'push-status') return { ok: true, status: 200, json: async () => ({ configured: false, subscriptions: Array.from({ length: 7 }, (_, idx) => ({ id: `sub-${idx + 1}`, deviceId: `dev-${idx + 1}`, createdAt: '2026-12-26T00:00:00Z' })) }) };
      if (action === 'keys-secrets') return { ok: true, status: 200, json: async () => ({ generatedAt: '2026-12-26T00:00:00Z', inventory: [], audit: auditEntries }) };
      return { ok: true, status: 200, json: async () => ({}) };
    },
    confirm: () => true,
    alert: () => {},
    prompt: () => '',
    AbortController,
    URLSearchParams,
    Intl,
    Math,
    Date,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    JSON,
    Number,
    String,
    Boolean,
    Promise,
    Error,
    console,
    setTimeout,
    clearTimeout,
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const s of scripts) vm.runInContext(s, ctx);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  for (const tabName of ['home', 'hosts', 'owners', 'stats', 'seasons', 'licences', 'commerce', 'bugs', 'downloads', 'security']) {
    const rendered = vm.runInContext(`VIEWS[${JSON.stringify(tabName)}]()`, ctx) as FakeEl;
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const openDetails = rendered.findAll((n) => n.tagName === 'DETAILS' && (n.open || 'open' in n.attrs));
    assert.equal(openDetails.length, 0, `${tabName} tab should have 0 open <details> boxes by default`);

    const text = rendered.textTree();
    assert.doesNotMatch(text, /^deadbeefcafe9876$/, `${tabName} should not display bare unknown machine id alone`);
  }

  // Verify pagination ("Show more (N)") appears and list boxes cap initial items to <= 5
  const hostsView = vm.runInContext(`VIEWS.hosts()`, ctx) as FakeEl;
  await new Promise((r) => setImmediate(r));
  const hostMoreButtons = hostsView.findAll((n) => n.tagName === 'BUTTON' && n.className === 'more' && !n.hidden);
  assert.ok(hostMoreButtons.length >= 1, 'hosts tab should show Show more button when >5 servers exist');
  assert.match(hostMoreButtons[0].textContent, /Show more \(\d+\)/);

  const licencesView = vm.runInContext(`VIEWS.licences()`, ctx) as FakeEl;
  await new Promise((r) => setImmediate(r));
  const licMoreButtons = licencesView.findAll((n) => n.tagName === 'BUTTON' && n.className === 'more' && !n.hidden);
  assert.ok(licMoreButtons.length >= 2, 'licences tab should paginate requests/licences/flags when >5 entries');
  const licSummaries = licencesView.findAll((n) => n.tagName === 'SUMMARY').map((n) => n.textTree()).join('\n');
  assert.match(licSummaries, /…9876/, 'unknown historical machine summary should show formatted label + short suffix');
  assert.doesNotMatch(licSummaries, /deadbeefcafe9876/, 'unknown historical machine summary should never show full bare machine id');
  assert.match(String(vm.runInContext(`serverName('deadbeefcafe9876')`, ctx)), /\(unnamed server\) · …9876/);

  const ownersView = vm.runInContext(`VIEWS.owners()`, ctx) as FakeEl;
  await new Promise((r) => setImmediate(r));
  const ownerMoreButtons = ownersView.findAll((n) => n.tagName === 'BUTTON' && n.className === 'more' && !n.hidden);
  assert.ok(ownerMoreButtons.length >= 1, 'owners tab should show Show more button when >5 owners exist');

  const commerceView = vm.runInContext(`VIEWS.commerce()`, ctx) as FakeEl;
  await new Promise((r) => setImmediate(r));
  const commerceMoreButtons = commerceView.findAll((n) => n.tagName === 'BUTTON' && n.className === 'more' && !n.hidden);
  assert.ok(commerceMoreButtons.length >= 1, 'commerce tab should show Show more button when >5 packages/orders exist');
});
