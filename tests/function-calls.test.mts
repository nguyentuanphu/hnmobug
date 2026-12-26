// Job 3 regression tests: verify Hub pages and Console avoid unnecessary Netlify function calls
// while never serving stale licence/commerce data from tabCache.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

Object.assign(process.env, {
  CONSOLE_SLUG: 'test-console-slug-1234',
  HUB_KEY: 'h'.repeat(32),
  SESSION_SECRET: 's'.repeat(40),
  ACCOUNT_SESSION_SECRET: 'a'.repeat(40),
  ACCOUNT_PII_SECRET: 'p'.repeat(40),
  ACCOUNT_HASH_SALT: 'h'.repeat(32),
  LICENCE_KEY_SECRET: 'l'.repeat(40),
});

const { consolePage } = await import('../netlify/lib/console-page.mts');
const { useStoreForTests } = await import('../netlify/lib/hub.mts');
const { ACCOUNT_COOKIE, ACCOUNT_SIGNED_IN_COOKIE, createSession, upsertVerifiedAccount } = await import('../netlify/lib/accounts.mts');
const { default: portalFn } = await import('../netlify/functions/account-portal.mts');
const { default: latestFn } = await import('../netlify/functions/latest.mts');
const { memoryStore } = await import('./memory-store.mts');

const ROOT = join(import.meta.dirname, '..');
const SHOWCASE_JS = readFileSync(join(ROOT, 'public', 'showcase.js'), 'utf8');

function runShowcaseOnHtml(html: string, opts: { pathname: string; cookie: string }) {
  const fetches: string[] = [];
  const anchors = [...html.matchAll(/<a\b([^>]*)>/gi)].map((m) => {
    const hrefMatch = /\bhref="([^"]*)"/i.exec(m[1]);
    const demoMatch = /\bdata-demo-page="([^"]*)"/i.exec(m[1]);
    const attrs: Record<string, string> = {};
    if (hrefMatch) attrs.href = hrefMatch[1];
    if (demoMatch) attrs['data-demo-page'] = demoMatch[1];
    return {
      dataset: { ...(demoMatch ? { demoPage: demoMatch[1] } : {}) },
      getAttribute(k: string) { return attrs[k] ?? null; },
      setAttribute(k: string, v: string) { attrs[k] = String(v); },
      removeAttribute(k: string) { delete attrs[k]; },
      addEventListener() {},
      classList: { add() {} },
    };
  });
  const banner = html.includes('data-account-download-banner')
    ? { querySelector: () => null }
    : null;
  const notices = [...html.matchAll(/data-download-notice="([^"]+)"/g)].map((m) => ({
    dataset: { downloadNotice: m[1] },
    hidden: true,
    textContent: '',
    getAttribute: (k: string) => (k === 'data-download-notice' ? m[1] : null),
  }));
  const latestEls = html.includes('data-latest-release') ? [{ hidden: true, textContent: '' }] : [];

  const ctx: Record<string, unknown> = {
    document: {
      cookie: opts.cookie,
      documentElement: { lang: 'en' },
      querySelector(sel: string) {
        if (sel === '[data-account-download-banner]') return banner;
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel === 'a[href^="/download"]') return anchors.filter((a) => (a.getAttribute('href') ?? '').startsWith('/download'));
        if (sel === '[data-download-notice]') return notices;
        if (sel === '[data-latest-release]') return latestEls;
        if (sel === 'a[data-demo-page]') return anchors.filter((a) => 'demoPage' in a.dataset);
        return [];
      },
      getElementById() { return null; },
      addEventListener() {},
    },
    location: { origin: 'https://hnmo.au', pathname: opts.pathname, search: '' },
    navigator: { language: 'en-US' },
    localStorage: { getItem: () => null, setItem() {} },
    URL,
    URLSearchParams,
    fetch: async (url: string) => {
      fetches.push(url);
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
  vm.runInNewContext(SHOWCASE_JS, ctx);
  return fetches;
}

test('showcase.js makes zero API calls on static marketing/legal/guide pages and skips /api/account/me on /downloads/ when signed out', () => {
  for (const [rel, pathname] of [
    ['public/index.html', '/'],
    ['public/game/index.html', '/game/'],
    ['public/panel/index.html', '/panel/'],
    ['public/directory/index.html', '/directory/'],
    ['public/support/index.html', '/support/'],
    ['public/privacy/index.html', '/privacy/'],
    ['public/terms/index.html', '/terms/'],
  ]) {
    const html = readFileSync(join(ROOT, rel), 'utf8');
    const fetches = runShowcaseOnHtml(html, { pathname, cookie: '' });
    assert.deepEqual(fetches, [], `${rel} must not trigger showcase.js API calls`);
  }

  const dlHtml = readFileSync(join(ROOT, 'public/downloads/index.html'), 'utf8');
  assert.deepEqual(
    runShowcaseOnHtml(dlHtml, { pathname: '/downloads/', cookie: '' }).sort(),
    ['/api/download-status', '/api/latest'],
  );
  assert.deepEqual(
    runShowcaseOnHtml(dlHtml, { pathname: '/downloads/', cookie: 'hnmo_signed_in=1' }).sort(),
    ['/api/account/me', '/api/download-status', '/api/latest'],
  );
});

test('GET /account embeds initialAccount so portal load makes zero extra /api/account/me calls', async (t) => {
  const store = memoryStore();
  useStoreForTests(store as never);
  t.after(() => useStoreForTests(null));

  const anonRes = await portalFn(new Request('https://hnmo.au/account'));
  assert.equal(anonRes.status, 200);
  const anonHtml = await anonRes.text();
  assert.match(anonHtml, /const INITIAL_ACCOUNT = \{"signedIn":false,"account":null\};/);

  const account = await upsertVerifiedAccount(store as never, { email: 'host@example.com', method: 'google' });
  const { cookieValue } = await createSession(store as never, account.id, 'web', '203.0.113.5');
  const authRes = await portalFn(new Request('https://hnmo.au/account', {
    headers: { Cookie: `hnmo_account=${encodeURIComponent(cookieValue)}` },
  }));
  assert.equal(authRes.status, 200);
  const setCookie = authRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /hnmo_signed_in=1/);
  const authHtml = await authRes.text();
  assert.match(authHtml, /"signedIn":true/);

  const inlineScript = authHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? '';
  assert.ok(inlineScript);
  const fetches: string[] = [];
  const portalIn = { hidden: true };
  const portalOut = { hidden: false };
  const emailEl = { textContent: '' };
  const methodsEl = { textContent: '' };
  const byId: Record<string, unknown> = {
    'portal-signed-in': portalIn,
    'portal-signed-out': portalOut,
    'account-email': emailEl,
    'account-methods': methodsEl,
  };
  const noopEl = { addEventListener() {}, setAttribute() {}, hidden: false, style: {} };
  vm.runInNewContext(inlineScript, {
    document: {
      documentElement: { lang: 'en' },
      getElementById: (id: string) => byId[id] ?? noopEl,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    location: { href: 'https://hnmo.au/account', reload() {} },
    fetch: async (url: string) => {
      fetches.push(url);
      return { ok: false, status: 500, json: async () => ({}) };
    },
  });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(fetches, []);
  assert.equal(portalIn.hidden, false);
  assert.equal(emailEl.textContent, 'h***@example.com');
});

test('Console skips /api/status when configured is embedded and caches tab fetches per load', async () => {
  const html = consolePage('/c/test-console-slug-1234', true);
  const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.trim())!;
  class FakeEl {
    tagName: string;
    attrs: Record<string, string> = {};
    children: Array<FakeEl | string> = [];
    listeners: Record<string, Array<(e: unknown) => unknown>> = {};
    value = '';
    textContent = '';
    hidden = false;
    checked = false;
    disabled = false;
    open = false;
    style = '';
    parentElement: FakeEl | null = null;
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    setAttribute(k: string, v: string) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
    getAttribute(k: string) { return this.attrs[k] ?? null; }
    addEventListener(ev: string, fn: (e: unknown) => unknown) { (this.listeners[ev] ??= []).push(fn); }
    append(...kids: Array<FakeEl | string>) { for (const k of kids) { if (k && typeof k === 'object') k.parentElement = this; this.children.push(k); } return kids[0]; }
    appendChild(k: FakeEl) { return this.append(k); }
    replaceChildren(...kids: Array<FakeEl | string>) { this.children = []; this.append(...kids); }
    get childNodes() { return this.children; }
    get firstElementChild(): FakeEl | null { return this.children.find((c): c is FakeEl => c instanceof FakeEl) ?? null; }
    get classList() {
      const getClasses = () => String(this.attrs.class || '').split(/\s+/).filter(Boolean);
      const setClasses = (arr: string[]) => { this.attrs.class = arr.join(' '); };
      return {
        contains: (c: string) => getClasses().includes(c),
        add: (...cs: string[]) => setClasses([...new Set([...getClasses(), ...cs])]),
        remove: (...cs: string[]) => setClasses(getClasses().filter((x) => !cs.includes(x))),
        toggle: (c: string, force?: boolean) => {
          const cur = getClasses();
          const has = cur.includes(c);
          const want = force === undefined ? !has : Boolean(force);
          if (want && !has) setClasses([...cur, c]);
          else if (!want && has) setClasses(cur.filter((x) => x !== c));
          return want;
        },
      };
    }
    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
    querySelectorAll(sel: string): FakeEl[] {
      const out: FakeEl[] = [];
      const match = (node: FakeEl) => sel.startsWith('.') ? node.classList.contains(sel.slice(1)) : node.tagName === sel.toUpperCase();
      for (const c of this.children) {
        if (c instanceof FakeEl) {
          if (match(c)) out.push(c);
          out.push(...c.querySelectorAll(sel));
        }
      }
      return out;
    }
    querySelector(sel: string): FakeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
    focus() {}
    scrollIntoView() {}
    click() {}
    get isConnected() { return true; }
  }
  const byId = new Map<string, FakeEl>();
  for (const id of ['lang', 'logout', 'login', 'setup', 'setup-done', 'menu', 'tabs', 'view-title', 'view', 'queue-actions', 'reload', 'app', 'password', 'code', 'code-row', 'footer-keys-link', 'console-footer']) {
    byId.set(id, new FakeEl('div'));
  }
  const calls: string[] = [];
  const ctx: Record<string, unknown> = {
    document: {
      documentElement: { lang: 'en' },
      visibilityState: 'hidden',
      activeElement: null,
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
      const action = String(url).split('/api/')[1];
      calls.push(action);
      if (action === 'state') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            today: '2026-12-27', hosts: [], requests: [], licences: [], setups: [], devices: [], pendingBugs: 0,
            downloadPolicy: { client: true, server: true, windows: true, macos: true, linux: true, autoUpdates: true, audit: [] },
            featurePolicy: { enforceFeatureGates: false, globalDisable: [], hostOverrides: {} },
            featureCatalog: [],
          }),
        };
      }
      if (action === 'licence-commerce?page=1') return { ok: true, status: 200, json: async () => ({ packages: [], orders: [], hasMore: false, shopOrders: [], bank: null, payStatus: {}, donate: null, donations: [] }) };
      if (action === 'limits') return { ok: true, status: 200, json: async () => ({ enforce: false, flags: [] }) };
      if (action === 'seasons') return { ok: true, status: 200, json: async () => ({ rules: [], revision: 0, audit: [] }) };
      if (action === 'hosts') return { ok: true, status: 200, json: async () => ({ summary: { total: 0, google: 0, email: 0, offline: 0, test: 0 }, byMachine: {}, audit: [] }) };
      if (action === 'stats') return { ok: true, status: 200, json: async () => ({ totalHosts: 0, activeHosts: 0, silentHosts: 0, abandonedHosts: 0, bySeason: {}, growth: { weekly: [], funnel: {} } }) };
      if (action === 'release-step') return { ok: true, status: 200, json: async () => ({ state: 'none' }) };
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
  vm.runInContext(script, ctx);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(calls.includes('status'), false, 'Console startup must not call /api/status when configured is embedded');
  assert.deepEqual(calls, ['state', 'seasons', 'hosts']);

  // Switching to downloads uses state.downloadPolicy (0 extra calls); stats/seasons/home reuse cached responses,
  // while commerce (licences & limits) ALWAYS fetches fresh (1 call per visit instead of duplicate limits inside withOwners).
  vm.runInContext(`goTo('downloads'); goTo('commerce'); goTo('stats'); goTo('seasons'); goTo('home');`, ctx);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  vm.runInContext(`goTo('downloads'); goTo('commerce'); goTo('stats'); goTo('seasons'); goTo('home');`, ctx);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.filter((c) => c === 'download-policy').length, 0);
  assert.equal(calls.filter((c) => c === 'features').length, 0);
  assert.equal(calls.filter((c) => c === 'limits').length, 2);
  assert.equal(calls.filter((c) => c === 'licence-commerce?page=1').length, 2);
  assert.equal(calls.filter((c) => c === 'stats').length, 1);
  assert.equal(calls.filter((c) => c === 'seasons').length, 1);
  assert.equal(calls.filter((c) => c === 'hosts').length, 1);
});

test('pre-deploy signed-in user without hnmo_signed_in downloads directly without second sign-in and /account?next= restores hint', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevUpdates = process.env.UPDATES_URL;
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 200, headers: { 'content-length': '4096' } })) as typeof fetch;
  t.after(() => {
    useStoreForTests(null);
    globalThis.fetch = prevFetch;
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
  });

  await store.setJSON('config/latest', { tag: 'v1.0.8', published: '2026-12-20T00:00:00Z', url: 'https://cdn.example/hnmo/releases/v1.0.8/HNMO-windows-x64.zip' });
  const acct = await upsertVerifiedAccount(store, { email: 'predeploy@example.com', method: 'google', ip: '203.0.113.5' });
  const { cookieValue } = await createSession(store, acct.id, 'web', '203.0.113.5');
  const sessionOnlyCookie = `${ACCOUNT_COOKIE}=${cookieValue}`;

  // Clicking Download for Windows with only hnmo_account goes straight to the archive (302 to CDN) and sets hnmo_signed_in=1.
  const dlRes = await latestFn(new Request('https://hnmo.au/download?os=windows', {
    method: 'GET',
    headers: { Cookie: sessionOnlyCookie },
  }));
  assert.equal(dlRes.status, 302);
  assert.equal(dlRes.headers.get('location'), 'https://cdn.example/hnmo/releases/v1.0.8/HNMO-windows-x64.zip');
  const dlCookies = dlRes.headers.getSetCookie().join('; ');
  assert.match(dlCookies, new RegExp(`${ACCOUNT_SIGNED_IN_COOKIE}=1`));

  // Clicking Sign in to download -> /account?next=/downloads/ sees valid session, sets hnmo_signed_in=1, and embeds signedIn+NEXT_PATH.
  const portalRes = await portalFn(new Request('https://hnmo.au/account?next=%2Fdownloads%2F', {
    method: 'GET',
    headers: { Cookie: sessionOnlyCookie },
  }));
  assert.equal(portalRes.status, 200);
  assert.match(portalRes.headers.getSetCookie().join('; '), new RegExp(`${ACCOUNT_SIGNED_IN_COOKIE}=1`));
  const portalHtml = await portalRes.text();
  assert.match(portalHtml, /"signedIn":true/);
  assert.match(portalHtml, /NEXT_PATH = "\/downloads\/"/);
});

test('ended or deleted server sessions clear both hnmo_account and hnmo_signed_in cookies on GET /account, /api/account/me, and /download', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevUpdates = process.env.UPDATES_URL;
  process.env.UPDATES_URL = 'https://cdn.example/hnmo';
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 200, headers: { 'content-length': '4096' } })) as typeof fetch;
  t.after(() => {
    useStoreForTests(null);
    globalThis.fetch = prevFetch;
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
  });

  await store.setJSON('config/latest', { tag: 'v1.0.8', published: '2026-12-20T00:00:00Z', url: 'https://cdn.example/hnmo/releases/v1.0.8/HNMO-windows-x64.zip' });
  const staleCookies = `${ACCOUNT_COOKIE}=stale.token.sig; ${ACCOUNT_SIGNED_IN_COOKIE}=1`;

  for (const [label, fn, url] of [
    ['GET /account', portalFn, 'https://hnmo.au/account'],
    ['GET /api/account/me', portalFn, 'https://hnmo.au/api/account/me'],
    ['GET /download?os=windows', latestFn, 'https://hnmo.au/download?os=windows'],
  ] as const) {
    const res = await fn(new Request(url, { method: 'GET', headers: { Cookie: staleCookies } }));
    const cleared = res.headers.getSetCookie().join('\n');
    assert.match(cleared, new RegExp(`${ACCOUNT_COOKIE}=;.*Max-Age=0`), `${label} must clear ${ACCOUNT_COOKIE}`);
    assert.match(cleared, new RegExp(`${ACCOUNT_SIGNED_IN_COOKIE}=;.*Max-Age=0`), `${label} must clear ${ACCOUNT_SIGNED_IN_COOKIE}`);
  }
});
