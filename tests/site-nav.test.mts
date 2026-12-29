// One site menu on every public page (owner, 10 Dec 2026): same links in the same order, the current page marked, no
// links to sections of the home page that moved to their own pages, and every internal link points at a page that exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { accountPortalPage, claimServerPage, clientAuthPage } from '../netlify/lib/account-pages.mts';
import { consolePage, notFoundPage } from '../netlify/lib/console-page.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import directoryFn from '../netlify/functions/directory.mts';
import { memoryStore } from './memory-store.mts';

const root = join(import.meta.dirname, '..', 'public');
const netlifyToml = readFileSync(join(import.meta.dirname, '..', 'netlify.toml'), 'utf8');
const pages: Record<string, string | null> = {
  'index.html': null,
  'game/index.html': '/game/',
  'panel/index.html': '/panel/',
  'downloads/index.html': '/downloads/',
  'setup.html': '/setup.html',
  'support/index.html': '/support/',
  'directory/index.html': null,
  'privacy/index.html': null,
  'terms/index.html': null,
};
const menu = ['/game/', '/panel/', '/downloads/', '/setup.html', '/support/'];

function mainNav(html: string): string {
  const match = html.match(/<nav class="main-nav"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(match, 'page has the main menu');
  return match[1];
}

for (const [file, current] of Object.entries(pages)) {
  test(`${file}: shared menu, current page marked`, () => {
    const html = readFileSync(join(root, file), 'utf8');
    const nav = mainNav(html);
    const hrefs = [...nav.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(hrefs, menu);
    const marked = [...nav.matchAll(/<a href="([^"]+)" aria-current="page"/g)].map(m => m[1]);
    assert.deepEqual(marked, current ? [current] : []);
    assert.match(html, /<footer class="site-footer">/);
    assert.doesNotMatch(html, /SITE-(HEADER|FOOTER)/);
    assert.doesNotMatch(html, /href="\/#(game|panel|setup|hosting|support)"/);
    // Public headers link to host account (/account), never directly to owner console (/login).
    assert.doesNotMatch(html, /<header class="site-header">[\s\S]*?href="\/login"[\s\S]*?<\/header>/);
    assert.match(html, /<header class="site-header">[\s\S]*?href="\/account"[\s\S]*?<\/header>/);
    // Footer has a subtle plain relative /login link for the Hub owner (no button styling, EN + VI).
    const footerMatch = html.match(/<footer class="site-footer">[\s\S]*?<\/footer>/);
    assert.ok(footerMatch, 'page has site-footer');
    const loginLink = footerMatch[0].match(/<a\b[^>]*href="\/login"[^>]*>Console<\/a>/);
    assert.ok(loginLink, `${file}: footer must have relative /login Console link`);
    assert.match(loginLink[0], /data-vi="Bảng điều khiển"/);
    assert.doesNotMatch(loginLink[0], /\bclass="[^"]*\bbutton\b/);
    assert.match(html, /href="\/privacy\/"/);
    assert.match(html, /href="\/terms\/"/);
    assert.match(html, /<nav class="footer-nav"[\s\S]*?href="\/directory\/"[\s\S]*?<\/nav>/);
  });

  test(`${file}: internal page links exist`, () => {
    const html = readFileSync(join(root, file), 'utf8');
    for (const [, href] of html.matchAll(/href="(\/[^"#?]*)/g)) {
      if (href === '/' || href.startsWith('/demo/') || ['/download', '/account', '/login'].includes(href)) continue;
      const path = href.endsWith('/') ? join(root, href, 'index.html') : join(root, href);
      assert.ok(existsSync(path), `${file} links to ${href}, which does not exist`);
    }
  });
}

test('home, game and admin panel pages name all four realms in English and Vietnamese (1.0.8, i310)', () => {
  for (const file of ['index.html', 'game/index.html', 'panel/index.html']) {
    const html = readFileSync(join(root, file), 'utf8');
    assert.match(html, /Season 6\.3, Season 9, Arena and Classic 0\.97d/, `${file} (EN)`);
    assert.match(html, /Season 6\.3, Season 9, Arena và Classic 0\.97d/, `${file} (VI)`);
  }
});

test('no public page sends people to the old /control page (1.0.8, i310)', () => {
  const htmlFiles = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return path === 'demo' ? [] : htmlFiles(path);
    return entry.name.endsWith('.html') ? [path] : [];
  });
  const files = htmlFiles('');
  for (const file of Object.keys(pages)) assert.ok(files.includes(file), `${file} is checked`);
  for (const file of files) {
    const html = readFileSync(join(root, file), 'utf8');
    // The admin panel's own "/server-control" page is fine; the bridge route "/control" is not.
    assert.doesNotMatch(html, /(?:localhost|127\.0\.0\.1):8080\/control/i, file);
    assert.doesNotMatch(html, /\/control(?![\w-])/i, file);
  }
  const portal = accountPortalPage({ turnstileSiteKey: '', googleEnabled: true });
  assert.doesNotMatch(portal, /\/control(?![\w-])/i, '/account');
});

test('the guides lead with the 1.0.8 host window and need no API key for player registration (i310)', () => {
  const setup = readFileSync(join(root, 'setup.html'), 'utf8');
  assert.match(setup, /select Sign up in the host window/);
  assert.match(setup, /bấm Đăng ký trong cửa sổ chủ máy/);
  assert.match(setup, /select Back up now|Back up now to save a copy/);
  assert.doesNotMatch(setup, /create an Administrator API key|vai trò Administrator/);
  assert.doesNotMatch(setup, /Start HNMO \(window\)\.bat|postgresql-16|Save and start HNMO/);
  assert.doesNotMatch(setup, /curl[^<]*hnmo\.au\/download/);
  for (const ports of ['44406, 45901-45906, 45980', '44506, 46001-46006, 46080', '44606, 46101-46106, 46180', '44706, 46201-46206, 46280']) {
    assert.ok(setup.includes(ports), `desktop game ports ${ports}`);
  }
});

test('the menu never offers prices or licences (owner, 10 Dec 2026)', () => {
  for (const file of Object.keys(pages)) {
    const nav = mainNav(readFileSync(join(root, file), 'utf8'));
    assert.doesNotMatch(nav, /packages|pricing|licen/i, file);
  }
});

test('D1 & website hygiene: downloads use HNMO.exe, packages/plan/trial routes hidden, and netlify.toml sets security headers', () => {
  assert.equal(existsSync(join(root, 'notes', 'morning-walk.html')), false);
  assert.equal(existsSync(join(root, 'notes', 'pour-over.html')), false);
  assert.equal(existsSync(join(root, 'notes', 'rainy-days.html')), false);
  assert.equal(existsSync(join(root, 'packages.html')), false);
  assert.equal(existsSync(join(root, 'licence-packages.js')), false);
  assert.equal(existsSync(join(root, 'demo', 'server-plan', 'index.html')), false);
  assert.equal(existsSync(join(root, 'demo', 'en', 'server-plan', 'index.html')), false);

  const homeHtml = readFileSync(join(root, 'index.html'), 'utf8');
  assert.match(homeHtml, /href="\/downloads\/#players"[^>]*data-vi="[^"]+"/);
  assert.doesNotMatch(homeHtml, /github\.com/i);

  const downloadsHtml = readFileSync(join(root, 'downloads', 'index.html'), 'utf8');
  assert.match(downloadsHtml, /HNMO\.exe/);
  assert.doesNotMatch(downloadsHtml, /HNMO Launcher\.exe/);
  assert.doesNotMatch(downloadsHtml, /1,016 MB|989 MB|983 MB|912 MB/);
  assert.match(downloadsHtml, /os=linux-tar/);
  assert.match(downloadsHtml, /os=linux-arm64/);
  assert.match(downloadsHtml, /data-latest-release/);
  assert.doesNotMatch(downloadsHtml, /github\.com/i);

  const setupHtml = readFileSync(join(root, 'setup.html'), 'utf8');
  assert.match(setupHtml, /HNMO\.exe/);
  assert.doesNotMatch(setupHtml, /HNMO Launcher\.exe/);
  assert.doesNotMatch(setupHtml, /1\.1 GB/);

  assert.match(netlifyToml, /from\s*=\s*"\/packages"\s*\r?\n\s*to\s*=\s*"\/downloads\/"\s*\r?\n\s*status\s*=\s*302\s*\r?\n\s*force\s*=\s*true/);
  assert.match(netlifyToml, /from\s*=\s*"\/packages\.html"\s*\r?\n\s*to\s*=\s*"\/downloads\/"\s*\r?\n\s*status\s*=\s*302\s*\r?\n\s*force\s*=\s*true/);
  assert.match(netlifyToml, /from\s*=\s*"\/licence-packages\.js"\s*\r?\n\s*to\s*=\s*"\/404\.html"\s*\r?\n\s*status\s*=\s*404\s*\r?\n\s*force\s*=\s*true/);
  assert.match(netlifyToml, /from\s*=\s*"\/demo\/server-plan"\s*\r?\n\s*to\s*=\s*"\/404\.html"\s*\r?\n\s*status\s*=\s*404\s*\r?\n\s*force\s*=\s*true/);
  assert.match(netlifyToml, /from\s*=\s*"\/demo\/en\/server-plan"\s*\r?\n\s*to\s*=\s*"\/404\.html"\s*\r?\n\s*status\s*=\s*404\s*\r?\n\s*force\s*=\s*true/);

  assert.match(netlifyToml, /X-Frame-Options\s*=\s*"DENY"/);
  assert.match(netlifyToml, /X-Content-Type-Options\s*=\s*"nosniff"/);
  assert.match(netlifyToml, /Referrer-Policy\s*=/);
  assert.match(netlifyToml, /Strict-Transport-Security\s*=/);
  assert.match(netlifyToml, /Content-Security-Policy\s*=/);

  assert.match(netlifyToml, /for\s*=\s*"\/showcase\.css"\s*\r?\n\s*\[headers\.values\]\s*\r?\n\s*Cache-Control\s*=\s*"public,\s*max-age=300/);

  for (const pathPattern of ['/downloads/*', '/game/*', '/panel/*', '/support/*', '/directory/*', '/privacy/*', '/terms/*', '/api/hub-link/*', '/c/*', '/login', '/admin']) {
    const escaped = pathPattern.replace(/[/*]/g, m => `\\${m}`);
    assert.match(
      netlifyToml,
      new RegExp(`for\\s*=\\s*"${escaped}"\\s*\\r?\\n\\s*\\[headers\\.values\\]\\s*\\r?\\n\\s*Cache-Control\\s*=\\s*"no-store"`),
      `netlify.toml must set Cache-Control = "no-store" for ${pathPattern}`,
    );
  }
});

test('every stylesheet and script referenced by every public static and SSR HTML page resolves to a real file in public/', async (t) => {
  const htmlFiles: Array<{ routePath: string; html: string }> = [];
  const walk = (dir: string, relBase: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.name.endsWith('.html')) {
        const routePath = rel === 'index.html'
          ? '/'
          : rel.endsWith('/index.html')
            ? `/${rel.slice(0, -'index.html'.length)}`
            : `/${rel}`;
        htmlFiles.push({ routePath, html: readFileSync(full, 'utf8') });
      }
    }
  };
  walk(root, '');

  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));
  await store.setJSON('directory-codes/galaxy1', {
    code: 'galaxy1',
    machine: '8e5abdd396d53501',
    name: 'MU Galaxy',
    region: 'SG',
    connectUrl: 'https://play.example.test',
    seasons: ['s6'],
    onlinePlayers: 10,
    maxPlayers: 50,
    blocked: false,
    updatedAt: '2026-12-18T00:00:00Z',
  });
  const prevAccountSalt = process.env.ACCOUNT_HASH_SALT;
  process.env.ACCOUNT_HASH_SALT = 'a'.repeat(24);
  t.after(() => {
    if (prevAccountSalt === undefined) delete process.env.ACCOUNT_HASH_SALT;
    else process.env.ACCOUNT_HASH_SALT = prevAccountSalt;
  });

  const joinRes = await directoryFn(new Request('https://hnmo.au/j/galaxy1?preview=1'), { ip: '203.0.113.10' });
  assert.equal(joinRes.status, 200);
  const missRes = await directoryFn(new Request('https://hnmo.au/j/missing999'), { ip: '203.0.113.10' });
  assert.equal(missRes.status, 404);

  htmlFiles.push(
    { routePath: '/account', html: accountPortalPage({ turnstileSiteKey: '', googleEnabled: true }) },
    { routePath: '/account/claim', html: claimServerPage({ machine: 'abc', folder: 'def', requestId: 'r1', signedIn: false }) },
    { routePath: '/auth/client', html: clientAuthPage({ turnstileSiteKey: '', googleEnabled: true, pollId: 'p1', clientState: 's1', challenge: 'c1' }) },
    { routePath: '/c/missing', html: notFoundPage() },
    { routePath: '/c/console-slug-1234/', html: consolePage('/c/console-slug-1234') },
    { routePath: '/j/galaxy1', html: await joinRes.text() },
    { routePath: '/j/missing999', html: await missRes.text() },
  );

  let checkedAssets = 0;
  for (const { routePath, html } of htmlFiles) {
    const baseMatch = html.match(/<base\s+href="([^"]+)"/i);
    const effectiveBase = baseMatch
      ? baseMatch[1]
      : (routePath.endsWith('/') ? routePath : posix.dirname(routePath) === '/' ? '/' : `${posix.dirname(routePath)}/`);

    const refs: string[] = [];
    for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
      const tag = m[0];
      if (!/\brel=["'][^"']*\bstylesheet\b/i.test(tag)) continue;
      const href = tag.match(/\bhref=["']([^"']+)["']/i)?.[1];
      if (href) refs.push(href);
    }
    for (const m of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
      refs.push(m[1]);
    }

    for (const ref of refs) {
      if (/^https?:\/\//i.test(ref)) continue;
      const cleanRef = ref.split(/[?#]/)[0];
      const resolvedUrl = cleanRef.startsWith('/')
        ? posix.normalize(cleanRef)
        : posix.normalize(posix.join(effectiveBase, cleanRef));
      assert.ok(resolvedUrl.startsWith('/'), `${routePath} asset ${ref} escaped root (${resolvedUrl})`);
      const diskPath = join(root, resolvedUrl.slice(1));
      assert.ok(existsSync(diskPath), `${routePath} references missing public asset ${ref} -> ${resolvedUrl}`);
      checkedAssets++;
    }
  }
  assert.ok(checkedAssets > 20, `expected at least 20 resolved assets, saw ${checkedAssets}`);
});
