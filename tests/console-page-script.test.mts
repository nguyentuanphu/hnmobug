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
  for (const id of ['lang', 'logout', 'login', 'setup', 'setup-done', 'menu', 'tabs', 'view-title', 'view', 'queue-actions', 'reload', 'app', 'password', 'code', 'code-row']) {
    byId.set(id, new FakeEl('div'));
  }
  const apiCalls: Array<{ action: string; body: unknown }> = [];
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
      if (action === 'state') return { ok: true, status: 200, json: async () => ({ today: '2026-12-16', hosts: [], requests: [], licences: [], setups: [], devices: [], pendingBugs: 0 }) };
      if (action === 'download-policy') return { ok: true, status: 200, json: async () => ({ ok: true, client: true, server: true, windows: true, macos: true, linux: true, autoUpdates: true, updatedAt: null, ...(body ?? {}) }) };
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
      featureCatalog: [{ id: 'payments-vip' }, { id: 'scale-bots' }],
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

  const card = vm.runInContext(`machineCard({ machine: 'aa11bb22cc33dd44', host: null, setup: null, test: false })`, ctx) as FakeEl;
  const cardText = card.textTree();
  assert.match(cardText, /Licensed features: payments-vip, studio-content/);
  assert.match(cardText, /Effective enabled: payments-vip, scale-bots/);
  assert.match(cardText, /Blocked features: studio-content/);
  assert.match(cardText, /Save overrides/);
  assert.match(cardText, /Clear overrides/);

  const form = vm.runInContext(`issueForm({ request: 'req-1', licensee: 'Alpha', maxPlayers: 50, machine: 'aa11bb22cc33dd44' })`, ctx) as FakeEl;
  const inputs = form.findAll((n) => n.tagName === 'INPUT');
  assert.equal(inputs.length, 5); // licensee, maxPlayers, expires, machine, features
  inputs[4].value = 'payments-vip, scale-bots';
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
  });
});
