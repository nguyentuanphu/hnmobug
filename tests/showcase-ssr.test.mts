// Automated tests for public/showcase.js, public/directory.js, SSR pages, and EN/VI switching (B3/i122/A5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import {
  accountPortalPage,
  claimServerPage,
  clientAuthPage,
  mobileReturnPage,
} from '../netlify/lib/account-pages.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import authFn from '../netlify/functions/account-auth.mts';
import directoryFn from '../netlify/functions/directory.mts';
import requestFn from '../netlify/functions/report.mts';
import { memoryStore } from './memory-store.mts';

const PUBLIC_ROOT = join(import.meta.dirname, '..', 'public');
const SHOWCASE_JS = readFileSync(join(PUBLIC_ROOT, 'showcase.js'), 'utf8');
const DIRECTORY_JS = readFileSync(join(PUBLIC_ROOT, 'directory.js'), 'utf8');

interface FakeElement {
  tag: string;
  attrs: Record<string, string>;
  dataset: Record<string, string>;
  textContent: string;
  content: string;
  hidden: boolean;
  lang: string;
  alt: string;
  href: string;
  value: string;
  placeholder: string;
  className: string;
  style: Record<string, string>;
  children: FakeElement[];
  listeners: Record<string, Array<(event?: unknown) => unknown>>;
  classList?: { add: (...cls: string[]) => void; classes: Set<string> };
  getAttribute(name: string): string | null;
  setAttribute(name: string, val: string): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, fn: (event?: unknown) => unknown): void;
  click(): void;
  querySelector(selector: string): FakeElement | null;
  querySelectorAll(selector: string): FakeElement[];
  replaceChildren(...nodes: FakeElement[]): void;
  append(...nodes: FakeElement[]): void;
}

const decodeBasicEntities = (raw: string): string =>
  raw
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

const toDatasetKey = (attrName: string): string =>
  attrName.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

function makeElement(tag: string, attrsRaw = '', textContent = ''): FakeElement {
  const attrs: Record<string, string> = {};
  const dataset: Record<string, string> = {};
  for (const m of attrsRaw.matchAll(/([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g)) {
    const key = m[1].toLowerCase();
    const val = decodeBasicEntities(m[2] ?? '');
    attrs[key] = val;
    if (key.startsWith('data-')) {
      dataset[toDatasetKey(key)] = val;
    }
  }
  const el: FakeElement = {
    tag: tag.toLowerCase(),
    attrs,
    dataset,
    textContent: decodeBasicEntities(textContent.replace(/<[^>]+>/g, '')),
    content: attrs.content ?? '',
    hidden: 'hidden' in attrs,
    lang: attrs.lang ?? '',
    alt: attrs.alt ?? '',
    href: attrs.href ?? '',
    value: attrs.value ?? '',
    placeholder: attrs.placeholder ?? '',
    className: attrs.class ?? '',
    classList: {
      classes: new Set((attrs.class ?? '').split(/\s+/).filter(Boolean)),
      add(...cls: string[]) {
        for (const c of cls) this.classes.add(c);
        el.className = [...this.classes].join(' ');
      },
    },
    style: {},
    children: [],
    listeners: {},
    getAttribute(name: string) {
      const k = name.toLowerCase();
      return k in this.attrs ? this.attrs[k] : null;
    },
    setAttribute(name: string, val: string) {
      const k = name.toLowerCase();
      this.attrs[k] = String(val);
      if (k === 'content') this.content = String(val);
      if (k === 'href') this.href = String(val);
      if (k === 'placeholder') this.placeholder = String(val);
    },
    removeAttribute(name: string) {
      const k = name.toLowerCase();
      delete this.attrs[k];
      if (k === 'href') this.href = '';
    },
    addEventListener(type: string, fn: (event?: unknown) => unknown) {
      (this.listeners[type] ??= []).push(fn);
    },
    click() {
      for (const fn of this.listeners.click ?? []) fn({ preventDefault() {} });
    },
    querySelector(selector: string) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector: string) {
      return selector
        .split(',')
        .map(s => s.trim())
        .flatMap(sel => {
          const all: FakeElement[] = [];
          const walk = (nodes: FakeElement[]) => {
            for (const n of nodes) {
              all.push(n);
              walk(n.children);
            }
          };
          walk(this.children);
          return all.filter(node => matchesSelector(node, sel));
        });
    },
    replaceChildren(...nodes: FakeElement[]) {
      this.children = [...nodes];
    },
    append(...nodes: FakeElement[]) {
      this.children.push(...nodes);
    },
  };
  return el;
}

function matchesSelector(el: FakeElement, selector: string): boolean {
  if (selector === '[data-language]') return 'language' in el.dataset || 'data-language' in el.attrs;
  if (selector === 'meta[name="description"]') return el.tag === 'meta' && el.attrs.name === 'description';
  if (selector === '[data-vi]') return 'data-vi' in el.attrs;
  if (selector === '[data-vi-label]') return 'data-vi-label' in el.attrs;
  if (selector === '[data-vi-alt]') return 'data-vi-alt' in el.attrs;
  if (selector === 'a[data-demo-page]') return el.tag === 'a' && 'data-demo-page' in el.attrs;
  if (selector === 'a[href^="/download"]') return el.tag === 'a' && (el.attrs.href ?? '').startsWith('/download');
  if (selector === '[data-tour]') return 'data-tour' in el.attrs;
  if (selector === '[data-latest-release]') return 'data-latest-release' in el.attrs;
  if (selector === '[data-download-notice]') return 'data-download-notice' in el.attrs;
  if (selector === 'a[aria-disabled="true"]') return el.tag === 'a' && el.attrs['aria-disabled'] === 'true';
  if (selector === 'option[value=""]') return el.tag === 'option' && (el.attrs.value ?? '') === '';
  if (selector === '.site-footer') return el.classList?.classes.has('site-footer') ?? false;
  if (selector === 'a[href="/login"]') return el.tag === 'a' && el.attrs.href === '/login';
  if (selector === 'a[href="/privacy/"]') return el.tag === 'a' && el.attrs.href === '/privacy/';
  if (['li', 'p', 'h2'].includes(selector)) return el.tag === selector;
  return false;
}

function parseElements(html: string): { lang: string; elements: FakeElement[] } {
  const withoutScripts = html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  const langMatch = withoutScripts.match(/<html[^>]*\blang="([^"]+)"/i);
  const voidTags = new Set(['meta', 'input', 'link', 'br', 'hr', 'img']);
  const elements: FakeElement[] = [];
  const stack: Array<{ el: FakeElement; contentStart: number }> = [];

  for (const m of withoutScripts.matchAll(/<(\/?)([a-zA-Z0-9]+)\b([^>]*)>/g)) {
    const isClose = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrsRaw = m[3] ?? '';
    const tokenEnd = (m.index ?? 0) + m[0].length;

    if (!isClose) {
      const el = makeElement(tag, attrsRaw, '');
      const parent = stack[stack.length - 1]?.el;
      if (parent) parent.children.push(el);
      elements.push(el);
      if (!voidTags.has(tag) && !attrsRaw.trimEnd().endsWith('/')) {
        stack.push({ el, contentStart: tokenEnd });
      }
      continue;
    }

    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].el.tag === tag) {
        const entry = stack.splice(i, 1)[0];
        const rawInner = withoutScripts.slice(entry.contentStart, m.index ?? entry.contentStart);
        entry.el.textContent = decodeBasicEntities(rawInner.replace(/<[^>]+>/g, ''));
        break;
      }
    }
  }
  return { lang: langMatch?.[1] ?? 'en', elements };
}

function runScriptsInHtml(
  html: string,
  scripts: string[],
  opts: {
    navigatorLang?: string;
    initialStorageLang?: string;
    search?: string;
    fetchMock?: (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
  } = {},
) {
  const { lang, elements } = parseElements(html);
  const storage = new Map<string, string>();
  if (opts.initialStorageLang) storage.set('hnmo-site-language', opts.initialStorageLang);

  const documentObj = {
    documentElement: { lang },
    querySelector(selector: string) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector: string) {
      const selectors = selector.split(',').map(s => s.trim());
      return elements.filter(el => selectors.some(sel => matchesSelector(el, sel)));
    },
    getElementById(id: string) {
      return elements.find(el => el.attrs.id === id) ?? null;
    },
    createElement(tag: string) {
      return makeElement(tag);
    },
  };

  const timers: Array<() => void> = [];
  const sandbox: Record<string, unknown> = {
    document: documentObj,
    navigator: {
      language: opts.navigatorLang ?? 'en-US',
      clipboard: { writeText: async () => {} },
    },
    location: { origin: 'https://hnmo.au', search: opts.search ?? '' },
    URL,
    URLSearchParams,
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); },
    },
    fetch: opts.fetchMock ?? (async () => ({ ok: false, status: 404, json: async () => ({ servers: [] }) })),
    setTimeout(fn: () => void) {
      timers.push(fn);
      return timers.length;
    },
  };

  const context = vm.createContext(sandbox);
  for (const script of scripts) {
    vm.runInContext(script, context);
  }

  return {
    document: documentObj,
    storage,
    flushTimers: () => {
      while (timers.length) timers.shift()?.();
    },
  };
}

test('showcase.js safely handles missing meta[name="description"] and missing [data-language] in EN and VI', () => {
  const noMetaHtml = '<!doctype html><html lang="en"><head><title data-vi="Tiêu đề">Title</title></head><body><h1 data-vi="Xin chào">Hello</h1></body></html>';
  for (const navLang of ['en-US', 'vi-VN']) {
    const { document } = runScriptsInHtml(noMetaHtml, [SHOWCASE_JS], { navigatorLang: navLang });
    assert.equal(document.documentElement.lang, navLang.startsWith('vi') ? 'vi' : 'en');
    const h1 = document.querySelectorAll('[data-vi]').find(e => e.tag === 'h1')!;
    assert.equal(h1.textContent, navLang.startsWith('vi') ? 'Xin chào' : 'Hello');
  }

  // Meta without data-vi-content never sets description.content to "undefined".
  const noViMetaHtml = `<!doctype html><html lang="en"><head>
    <meta name="description" content="Fallback EN description">
    </head><body><button data-language hidden>Tiếng Việt</button></body></html>`;
  const env = runScriptsInHtml(noViMetaHtml, [SHOWCASE_JS], { navigatorLang: 'vi-VN' });
  const desc = env.document.querySelector('meta[name="description"]')!;
  assert.equal(desc.content, 'Fallback EN description');
});

test('all SSR pages include meta[name="description"] and toggle EN/VI cleanly without showcase.js crashes', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  usePurgerForTests(async () => {});
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
  });

  process.env.ACCOUNT_HASH_SALT ??= 'h'.repeat(32);
  process.env.ACCOUNT_PII_SECRET ??= 'p'.repeat(40);
  process.env.ACCOUNT_SESSION_SECRET ??= 'a'.repeat(40);

  const reqRes = await requestFn(new Request('https://hnmo.au/api/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: '1234567890abcdef', name: 'Host', players: 40, token: 't'.repeat(32) }),
  }), { ip: '203.0.113.88' });
  const { request } = (await reqRes.json()) as { request: string };

  const regRes = await directoryFn(new Request('https://hnmo.au/api/directory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      machine: '1234567890abcdef',
      request,
      token: 't'.repeat(32),
      code: 'preview-mu',
      name: 'Preview "Realm" <MU>',
      description: 'Desc & <script>alert(1)</script>',
      connectUrl: 'https://preview.example.com',
      region: 'VN',
      seasons: ['s6'],
      onlinePlayers: 12,
      maxPlayers: 100,
      listed: true,
    }),
  }), { ip: '203.0.113.88' });
  assert.equal(regRes.status, 200);

  const previewRes = await directoryFn(new Request('https://hnmo.au/j/preview-mu?preview=1'), { ip: '203.0.113.88' });
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(previewRes.headers.get('x-robots-tag'), 'noindex');
  assert.equal(previewRes.headers.get('cache-control'), 'no-store');
  const previewHtml = await previewRes.text();
  assert.doesNotMatch(previewHtml, /<script>alert\(1\)<\/script>/);
  assert.match(previewHtml, /Preview &quot;Realm&quot; &lt;MU&gt;/);

  const mobileRes = await authFn(new Request('https://hnmo.au/auth/mobile-return?authCode=abc&state=xyz123'), { ip: '203.0.113.88' });
  assert.equal(mobileRes.status, 200);
  assert.equal(mobileRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(mobileRes.headers.get('x-robots-tag'), 'noindex');
  assert.equal(mobileRes.headers.get('cache-control'), 'no-store');
  const mobileHtml = await mobileRes.text();

  const pages: Array<[string, string, string]> = [
    ['accountPortalPage', accountPortalPage({ turnstileSiteKey: '', googleEnabled: true }), 'Tài khoản chủ server HNMO.'],
    ['clientAuthPage', clientAuthPage({ turnstileSiteKey: '', googleEnabled: true, pollId: 'p1', clientState: 's1', challenge: 'c1' }), 'Tiếp tục với tài khoản HNMO.'],
    ['claimServerPage', claimServerPage({ machine: '1234', folder: 'abcd', requestId: 'r1', signedIn: false }), 'Liên kết máy chủ với tài khoản.'],
    ['mobileReturnPage', mobileHtml, 'Hoàn tất đăng nhập'],
    ['joinPreviewPage', previewHtml, 'Chơi trên trình duyệt'],
  ];

  for (const [name, html, expectedVi] of pages) {
    const env = runScriptsInHtml(html, [SHOWCASE_JS], { navigatorLang: 'en-US' });
    const desc = env.document.querySelector('meta[name="description"]');
    assert.ok(desc, `${name} must render meta[name="description"]`);
    assert.ok(desc.dataset.viContent, `${name} must render data-vi-content on description`);
    const langBtn = env.document.querySelector('[data-language]');
    assert.ok(langBtn, `${name} must render [data-language] button`);
    assert.equal(langBtn.hidden, false, `${name} must reveal [data-language] button`);

    langBtn.click();
    assert.equal(env.document.documentElement.lang, 'vi', `${name} switches to vi`);
    assert.equal(desc.content, desc.dataset.viContent, `${name} translates meta description`);
    assert.ok(env.document.querySelectorAll('[data-vi]').some(el => el.textContent === expectedVi), `${name} translates content to VI`);

    langBtn.click();
    assert.equal(env.document.documentElement.lang, 'en', `${name} switches back to en`);
  }
  void mobileReturnPage;
});

test('/directory/ translates "All seasons" option and directory UI cleanly between EN and VI', () => {
  const dirHtml = readFileSync(join(PUBLIC_ROOT, 'directory', 'index.html'), 'utf8');
  const env = runScriptsInHtml(dirHtml, [SHOWCASE_JS, DIRECTORY_JS], { navigatorLang: 'en-US' });
  const langBtn = env.document.querySelector('[data-language]')!;
  const allOpt = env.document.querySelector('option[value=""]')!;
  const searchEl = env.document.getElementById('dir-search')!;
  const seasonEl = env.document.getElementById('dir-season')!;

  assert.equal(allOpt.textContent, 'All seasons');
  assert.equal(searchEl.placeholder, 'Search server name or region…');

  langBtn.click();
  env.flushTimers();
  assert.equal(env.document.documentElement.lang, 'vi');
  assert.equal(allOpt.textContent, 'Tất cả Season');
  assert.equal(searchEl.placeholder, 'Tìm tên server hoặc khu vực…');
  assert.equal(searchEl.getAttribute('aria-label'), 'Tìm kiếm server');
  assert.equal(seasonEl.getAttribute('aria-label'), 'Lọc theo Season');

  langBtn.click();
  env.flushTimers();
  assert.equal(env.document.documentElement.lang, 'en');
  assert.equal(allOpt.textContent, 'All seasons');
  assert.equal(searchEl.placeholder, 'Search server name or region…');

  const classicOpt = env.document.querySelectorAll('option').find(o => o.attrs.value === 'classic')
    ?? parseElements(dirHtml).elements.find(el => el.tag === 'option' && el.attrs.value === 'classic');
  assert.ok(classicOpt, '/directory/ must expose a classic season filter option');
  assert.equal(classicOpt.textContent, 'Classic 0.97d');
  assert.equal(classicOpt.attrs['data-vi'], 'Classic 0.97d');
});

test('/directory/ filters Classic 0.97d servers via #dir-season = classic', async () => {
  const dirHtml = readFileSync(join(PUBLIC_ROOT, 'directory', 'index.html'), 'utf8');
  const { elements } = parseElements(dirHtml);
  const storage = new Map<string, string>();
  const sampleServers = [
    { code: 's6-only', name: 'S6 Realm', description: 'Classic-free', region: 'VN', seasons: ['s6'], onlinePlayers: 5, maxPlayers: 50 },
    { code: 'classic-97d', name: 'Classic 97d Realm', description: '0.97d nostalgia', region: 'SEA', seasons: ['classic'], onlinePlayers: 18, maxPlayers: 100 },
  ];
  const documentObj = {
    documentElement: { lang: 'en' },
    querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; },
    querySelectorAll(selector: string) {
      const selectors = selector.split(',').map(s => s.trim());
      return elements.filter(el => selectors.some(sel => matchesSelector(el, sel)));
    },
    getElementById(id: string) { return elements.find(el => el.attrs.id === id) ?? null; },
    createElement(tag: string) { return makeElement(tag); },
  };
  const sandbox: Record<string, unknown> = {
    document: documentObj,
    navigator: { language: 'en-US', clipboard: { writeText: async () => {} } },
    location: { origin: 'https://hnmo.au', search: '' },
    URL,
    URLSearchParams,
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); } },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ servers: sampleServers }) }),
    setTimeout: (fn: () => void) => { fn(); return 1; },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(SHOWCASE_JS, context);
  vm.runInContext(DIRECTORY_JS, context);
  await new Promise(resolve => setImmediate(resolve));

  const listEl = documentObj.getElementById('dir-list')!;
  const seasonEl = documentObj.getElementById('dir-season')!;
  assert.equal(listEl.children.length, 2);
  seasonEl.value = 'classic';
  for (const fn of seasonEl.listeners.change ?? []) fn();
  assert.equal(listEl.children.length, 1);
  assert.equal(listEl.children[0].children[0].textContent, 'Classic 97d Realm');
});

test('/downloads/ and /setup.html disable turned-off OS downloads and show "macOS version coming soon" via /api/download-status', async () => {
  const fetchMock = async (url: string) => {
    if (url === '/api/download-status') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          client: true,
          server: true,
          windows: true,
          macos: false,
          macosComingSoon: true,
          macosMessage: 'macOS version coming soon',
          macosTag: '1.0.7',
          linux: false,
          clientMacos: false,
          clientMacosComingSoon: true,
          autoUpdates: true,
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const dlHtml = readFileSync(join(PUBLIC_ROOT, 'downloads', 'index.html'), 'utf8');
  const dlEnv = runScriptsInHtml(dlHtml, [SHOWCASE_JS], { navigatorLang: 'en-US', fetchMock });
  await new Promise(resolve => setImmediate(resolve));

  const disabledLinks = dlEnv.document.querySelectorAll('a[aria-disabled="true"]');
  const macLink = disabledLinks.find(a => a.dataset.originalHref === '/download?os=macos')!;
  const linuxLink = disabledLinks.find(a => a.dataset.originalHref === '/download?os=linux')!;
  const winLink = dlEnv.document.querySelectorAll('a[href^="/download"]').find(a => a.getAttribute('href') === '/download?os=windows')!;
  const clientLink = dlEnv.document.querySelectorAll('a[href^="/download"]').find(a => a.getAttribute('href') === '/download?os=client')!;

  assert.equal(macLink.getAttribute('aria-disabled'), 'true');
  assert.equal(macLink.getAttribute('href'), null);
  assert.equal(linuxLink.getAttribute('aria-disabled'), 'true');
  assert.equal(linuxLink.getAttribute('href'), null);
  assert.ok(disabledLinks.some(a => a.dataset.originalHref === '/download?os=linux-arm64-tar'));
  assert.equal(winLink.getAttribute('aria-disabled'), null);
  assert.equal(clientLink.getAttribute('aria-disabled'), null);

  let prevented = false;
  for (const fn of macLink.listeners.click ?? []) fn({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);

  const notices = dlEnv.document.querySelectorAll('[data-download-notice]');
  const noticeFor = (k: string) => notices.find(n => n.dataset.downloadNotice === k)!;
  assert.equal(noticeFor('macos').hidden, false);
  assert.match(noticeFor('macos').textContent, /macOS version coming soon/);
  assert.equal(noticeFor('linux').hidden, false);
  assert.match(noticeFor('linux').textContent, /temporarily unavailable/);
  assert.equal(noticeFor('windows').hidden, true);
  assert.equal(noticeFor('client').hidden, true);
  // The Mac game client: its own notice and link, while the Windows one stays open.
  assert.ok(disabledLinks.some(a => a.dataset.originalHref === '/download?os=client-macos'));
  assert.match(noticeFor('clientMacos').textContent, /desktop game for Mac is coming soon/);
  assert.match(dlHtml, /click Open Anyway next to HNMO/);
  assert.match(dlHtml, /bấm Vẫn mở bên cạnh HNMO/);

  // Toggling EN -> VI updates notices while preserving "macOS version coming soon".
  dlEnv.document.querySelector('[data-language]')!.click();
  assert.match(noticeFor('macos').textContent, /Phiên bản macOS sẽ sớm ra mắt/);
  assert.match(noticeFor('macos').textContent, /macOS version coming soon/);
  assert.match(noticeFor('linux').textContent, /tạm thời đang tạm dừng/);
  assert.match(noticeFor('clientMacos').textContent, /Bản game cho máy Mac sẽ sớm ra mắt/);

  // /setup.html also disables turned-off OS links and shows macOS + Linux notices.
  const setupHtml = readFileSync(join(PUBLIC_ROOT, 'setup.html'), 'utf8');
  const setupEnv = runScriptsInHtml(setupHtml, [SHOWCASE_JS], { navigatorLang: 'en-US', fetchMock });
  await new Promise(resolve => setImmediate(resolve));

  const setupMac = setupEnv.document.querySelectorAll('a[aria-disabled="true"]').find(a => a.dataset.originalHref === '/download?os=macos')!;
  assert.equal(setupMac.getAttribute('aria-disabled'), 'true');
  const setupNotices = setupEnv.document.querySelectorAll('[data-download-notice]');
  const setupMacNotice = setupNotices.find(n => n.dataset.downloadNotice === 'macos')!;
  assert.equal(setupMacNotice.hidden, false);
  assert.match(setupMacNotice.textContent, /macOS version coming soon/);
  assert.match(setupNotices.find(n => n.dataset.downloadNotice === 'clientMacos')!.textContent, /Mac is coming soon/);
});

test('every public page footer (static + SSR) includes unobtrusive /login link in EN and VI and keeps header My account link', () => {
  const staticPages = [
    'index.html',
    'game/index.html',
    'panel/index.html',
    'downloads/index.html',
    'setup.html',
    'support/index.html',
    'directory/index.html',
    'privacy/index.html',
    'terms/index.html',
  ];
  const ssrPages = [
    { name: 'accountPortalPage', html: accountPortalPage({ turnstileSiteKey: '', googleEnabled: true }) },
    { name: 'claimServerPage', html: claimServerPage({ machine: 'abc', folder: 'def', requestId: 'r1', signedIn: false }) },
    { name: 'clientAuthPage', html: clientAuthPage({ turnstileSiteKey: '', googleEnabled: true, pollId: 'p1', clientState: 's1', challenge: 'c1' }) },
  ];

  const allPages = [
    ...staticPages.map(file => ({ name: file, html: readFileSync(join(PUBLIC_ROOT, file), 'utf8') })),
    ...ssrPages,
  ];

  for (const page of allPages) {
    assert.doesNotMatch(page.html, /<header class="site-header">[\s\S]*?href="\/login"[\s\S]*?<\/header>/, `${page.name} header must not contain /login`);
    assert.match(page.html, /<header class="site-header">[\s\S]*?href="\/account"[\s\S]*?<\/header>/, `${page.name} header keeps My account (/account)`);
    const env = runScriptsInHtml(page.html, [SHOWCASE_JS], { navigatorLang: 'en-US' });
    const footer = env.document.querySelector('.site-footer');
    assert.ok(footer, `${page.name} has .site-footer`);
    const footerLogin = footer.querySelectorAll('a[href="/login"]')[0];
    assert.ok(footerLogin, `${page.name} footer has relative href="/login"`);
    assert.equal(footerLogin.textContent, 'Console');
    assert.equal(footerLogin.classList?.classes.has('button') ?? false, false);
    const footerPrivacy = footer.querySelectorAll('a[href="/privacy/"]')[0];
    assert.ok(footerPrivacy, `${page.name} footer links to /privacy/`);

    // Language switch toggles footer link to Vietnamese and back cleanly.
    const langBtn = env.document.querySelector('[data-language]');
    assert.ok(langBtn, `${page.name} has language toggle`);
    langBtn.click();
    assert.equal(footerLogin.textContent, 'Bảng điều khiển');
    langBtn.click();
    assert.equal(footerLogin.textContent, 'Console');
  }

  // Verify /privacy page explains every stored field, why it is kept, Server reports/directory, and how to delete account in EN & VI.
  const privacyHtml = readFileSync(join(PUBLIC_ROOT, 'privacy', 'index.html'), 'utf8');
  const privacyEnv = runScriptsInHtml(privacyHtml, [SHOWCASE_JS], { navigatorLang: 'en-US' });
  const privacyTextEn = privacyEnv.document.querySelectorAll('li, p, h2').map(n => n.textContent).join(' ');
  assert.match(privacyTextEn, /Your email address \(encrypted at rest\)/);
  assert.match(privacyTextEn, /non-reversible Google account identifier/);
  assert.match(privacyTextEn, /Host server download records linked to your account/);
  assert.match(privacyTextEn, /real IP address of your Hub account sign-ins/);
  assert.match(privacyTextEn, /sign-in history \(times and method\)/);
  assert.match(privacyTextEn, /Server reports, updates, and optional public directory/);
  assert.match(privacyTextEn, /Full IP addresses are visible only in the owner-only Console \(with audit logging\)/);
  assert.match(privacyTextEn, /Stored host IP addresses are kept until that machine is erased in the console/);
  assert.match(privacyTextEn, /Accounting order references for orders that already exist/);
  assert.match(privacyTextEn, /To delete your Hub account .* contact us via Support/i);
  assert.doesNotMatch(privacyTextEn, /hashed IP|salted IP/i);
  privacyEnv.document.querySelector('[data-language]')!.click();
  const privacyTextVi = privacyEnv.document.querySelectorAll('li, p, h2').map(n => n.textContent).join(' ');
  assert.match(privacyTextVi, /Địa chỉ email của bạn \(được mã hóa khi lưu trữ\)/);
  assert.match(privacyTextVi, /địa chỉ IP thật của các lần đăng nhập tài khoản Hub/);
  assert.match(privacyTextVi, /Báo cáo máy chủ, cập nhật và thư mục công khai/);
  assert.match(privacyTextVi, /Chỉ bảng điều khiển riêng của chủ sở hữu/);
  assert.match(privacyTextVi, /Địa chỉ IP đã lưu của máy chủ được giữ cho đến khi máy đó bị xóa khỏi bảng điều khiển/);
  assert.match(privacyTextVi, /Các mã đơn hàng kế toán đối với các đơn hàng đã tồn tại/);
  assert.match(privacyTextVi, /xóa tài khoản Hub/);
  assert.doesNotMatch(privacyTextVi, /mã băm IP|băm IP/i);
});

test('AL-18: signed-in /account renders only Account (Sign out) + concise privacy notice in EN & VI with zero 10-player / 14-day / Server plan text', async () => {
  const portalHtml = accountPortalPage({ turnstileSiteKey: '1x', googleEnabled: true });
  const inlineMatch = portalHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inlineMatch, 'accountPortalPage must include inline portal script');

  const env = runScriptsInHtml(portalHtml, [SHOWCASE_JS, inlineMatch[1]], {
    navigatorLang: 'en-US',
    fetchMock: async (url: string) => {
      if (url === '/api/account/me') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            signedIn: true,
            account: { id: 'acc-1', maskedEmail: 'h***@gmail.com', authMethods: ['google'] },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  await new Promise(resolve => setImmediate(resolve));

  const signedOutEl = env.document.getElementById('portal-signed-out')!;
  const signedInEl = env.document.getElementById('portal-signed-in')!;
  assert.equal(signedOutEl.hidden, true);
  assert.equal(signedInEl.hidden, false);
  assert.equal(env.document.getElementById('account-email')!.textContent, 'h***@gmail.com');
  assert.equal(env.document.getElementById('account-methods')!.textContent, 'google');
  assert.equal(env.document.getElementById('account-trial'), null);
  assert.equal(env.document.getElementById('account-plans'), null);

  const logoutBtn = env.document.getElementById('logout-btn')!;
  assert.equal(env.document.getElementById('delete-account-btn'), null);
  assert.equal(logoutBtn.textContent, 'Sign out');

  const collectText = (node: FakeElement): string => [node.textContent, ...node.children.map(collectText)].join(' ');
  const forbidden = /10 players|10 người chơi|14-day|14 days|14 ngày|Eligible for|Đủ điều kiện|already claimed|Đã sử dụng|Server plan|Gói máy chủ|See Server plans|View Server plans|Linked Server plans|Gói máy chủ đã liên kết|anti-abuse|chống nhận trùng|payment reference|mã đối soát/i;

  for (const langCase of ['en', 'vi'] as const) {
    if (langCase === 'vi') env.document.querySelector('[data-language]')!.click();
    const signedInText = collectText(signedInEl);
    assert.doesNotMatch(signedInText, forbidden, `signed-in /account (${langCase}) must omit forbidden wording`);
    assert.doesNotMatch(portalHtml, forbidden, `raw /account HTML must omit forbidden wording`);
    if (langCase === 'en') {
      assert.match(signedInText, /encrypted email/i);
      assert.doesNotMatch(signedInText, /session cookie|real IP address of your sign-ins/i);
      assert.doesNotMatch(signedInText, /Delete account|You can delete your account/);
    } else {
      assert.equal(logoutBtn.textContent, 'Đăng xuất');
      assert.match(signedInText, /email của bạn ở dạng mã hóa/i);
      assert.doesNotMatch(signedInText, /cookie phiên|địa chỉ IP thật/i);
    }
  }
});

test('AL-18b: every HTML file under public/ (including public/demo/**) and claimServerPage omit Server plan / trial / 10-player / packages links and demo hides server-plan', () => {
  const htmlFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.html')) htmlFiles.push(full);
    }
  };
  walk(PUBLIC_ROOT);
  assert.ok(htmlFiles.length >= 60, `expected all public and demo HTML files, saw ${htmlFiles.length}`);

  const forbiddenPublic = /packages\.html|href="\/packages|licence-packages\.js|server-plan|Server plan|Gói máy chủ|14-day|14 days|14 ngày|10 players|10 người chơi|10 concurrent|host-licence|free trial|trải nghiệm miễn phí|paid plan|gói trả phí|Free host tier|See plans|Xem các gói/i;
  for (const file of htmlFiles) {
    const html = readFileSync(file, 'utf8');
    assert.doesNotMatch(html, forbiddenPublic, `${file} must not expose plan, trial, 10-player, or hidden packages/server-plan links`);
  }

  const demoOverlayJs = readFileSync(join(PUBLIC_ROOT, 'demo', 'demo-overlay.js'), 'utf8');
  assert.doesNotMatch(demoOverlayJs, /server-plan/i, 'demo-overlay.js must omit server-plan');

  const claimHtml = claimServerPage({ machine: 'abc', folder: 'def', requestId: 'r1', signedIn: false });
  assert.doesNotMatch(claimHtml, forbiddenPublic, 'claimServerPage must omit plan/trial wording');
});
