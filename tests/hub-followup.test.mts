import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { consolePage } from '../netlify/lib/console-page.mts';

test('mobile CSS moves #logout out of topbar and into #tabs as .tabs-logout', () => {
  const css = readFileSync(new URL('../public/console.css', import.meta.url), 'utf8');
  assert.match(css, /\.tabs-logout\s*\{\s*display:\s*none;/);
  assert.match(css, /@media\s*\(max-width:\s*47rem\)\s*\{[^}]*\.topbar\s+#logout\s*\{\s*display:\s*none;\s*\}/s);
  assert.match(css, /@media\s*\(max-width:\s*47rem\)\s*\{[\s\S]*#tabs\s+\.tabs-logout\s*\{\s*display:\s*block;/);
});

test('Vietnamese console strings use server / Server thật / Cam kết của chủ server / season wording', () => {
  const html = consolePage('/c/test-console-slug-1234');
  assert.match(html, /hosts:'Server'/);
  assert.match(html, /real:'Server thật'/);
  assert.match(html, /homeServers:'Server thật'/);
  assert.match(html, /agreement:'Cam kết của chủ server'/);
  assert.doesNotMatch(html, /Cam kết của chủ máy chủ/);
  assert.doesNotMatch(html, /seasonsConfirmSeason:'Realm'/);
  assert.doesNotMatch(html, /seasonsAuditColSeason:'Realm'/);
});

test('mobile Sign out button sits at end of #tabs and Plans .savebar stays hidden until first edit', async () => {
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
    disabled = false;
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
    dispatchEvent(ev: { type: string }) {
      for (const fn of this.listeners[ev.type] ?? []) fn(ev);
    }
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

  const ctx: Record<string, unknown> = {
    document: {
      documentElement: { lang: 'vi' },
      visibilityState: 'hidden',
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: (id: string) => byId.get(id) ?? new FakeEl('div'),
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    window: { scrollY: 0, scrollTo: () => {}, addEventListener: () => {} },
    navigator: {},
    localStorage: { getItem: () => 'vi', setItem: () => {} },
    location: { hash: '', origin: 'https://hnmo.au' },
    fetch: async (url: string) => {
      const action = String(url).split('/api/')[1]?.split('?')[0];
      if (action === 'status') return { ok: true, status: 200, json: async () => ({ configured: true }) };
      if (action === 'state') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ today: '2026-12-27', hosts: [], requests: [], licences: [], setups: [], devices: [], pendingBugs: 0, plans: [] }),
        };
      }
      if (action === 'licence-commerce') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            packages: [{ id: 'm1', kind: 'main', billing: 'month', name: { en: 'P1', vi: 'G1' }, description: { en: 'D1', vi: 'M1' }, seasons: ['s6'], durationDays: 30, maxPlayers: 50, prices: { USD: 5 }, order: 10, active: true, features: [] }],
            orders: [],
            hasMore: false,
            shopOrders: [],
            bank: null,
            payStatus: {},
            donate: null,
            donations: [],
          }),
        };
      }
      if (action === 'limits') return { ok: true, status: 200, json: async () => ({ enforce: false, flags: [] }) };
      if (action === 'features') return { ok: true, status: 200, json: async () => ({ enforceFeatureGates: false, globalDisable: [], hostOverrides: {}, catalog: [] }) };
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

  const tabsEl = byId.get('tabs')!;
  const lastTabKid = tabsEl.children[tabsEl.children.length - 1] as FakeEl;
  assert.equal(lastTabKid.className, 'tabs-logout');
  assert.equal(lastTabKid.textContent, 'Đăng xuất');

  const commerceView = vm.runInContext(`VIEWS.commerce()`, ctx) as FakeEl;
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  const savebar = commerceView.querySelector('.savebar');
  assert.ok(savebar, 'commerce form should include .savebar');
  assert.equal(savebar.hidden, true, '.savebar must stay hidden before any package change');

  const pkgGroups = commerceView.querySelector('.pkg-groups');
  assert.ok(pkgGroups);
  pkgGroups.dispatchEvent({ type: 'input' });
  assert.equal(savebar.hidden, false, '.savebar must appear after first package edit');
});
