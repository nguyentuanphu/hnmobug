// One site menu on every public page (owner, 10 Dec 2026): same links in the same order, the current page marked, no
// links to sections of the home page that moved to their own pages, and every internal link points at a page that exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', 'public');
const netlifyToml = readFileSync(join(import.meta.dirname, '..', 'netlify.toml'), 'utf8');
const pages: Record<string, string | null> = {
  'index.html': null,
  'game/index.html': '/game/',
  'panel/index.html': '/panel/',
  'downloads/index.html': '/downloads/',
  'setup.html': '/setup.html',
  'support/index.html': '/support/',
  'packages.html': null,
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

test('the menu never offers prices or licences (owner, 10 Dec 2026)', () => {
  for (const file of Object.keys(pages)) {
    const nav = mainNav(readFileSync(join(root, file), 'utf8'));
    assert.doesNotMatch(nav, /packages|pricing|licen/i, file);
  }
});

test('D1 & website hygiene: downloads use HNMO.exe, no stale notes/sizes, packages use Server plan, and netlify.toml sets security headers', () => {
  assert.equal(existsSync(join(root, 'notes', 'morning-walk.html')), false);
  assert.equal(existsSync(join(root, 'notes', 'pour-over.html')), false);
  assert.equal(existsSync(join(root, 'notes', 'rainy-days.html')), false);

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

  const packagesHtml = readFileSync(join(root, 'packages.html'), 'utf8');
  assert.match(packagesHtml, /Server plan/i);
  assert.doesNotMatch(packagesHtml, /License page|Gói giấy phép|trang License/i);
  assert.doesNotMatch(packagesHtml, /<p[^>]*data-vi="[^"]*">[^<]*<a href="\/terms\/"/);

  const packagesJs = readFileSync(join(root, 'licence-packages.js'), 'utf8');
  assert.doesNotMatch(packagesJs, /License page|Gói giấy phép|trang License/i);

  assert.match(netlifyToml, /X-Frame-Options\s*=\s*"DENY"/);
  assert.match(netlifyToml, /X-Content-Type-Options\s*=\s*"nosniff"/);
  assert.match(netlifyToml, /Referrer-Policy\s*=/);
  assert.match(netlifyToml, /Strict-Transport-Security\s*=/);
  assert.match(netlifyToml, /Content-Security-Policy\s*=/);

  for (const pathPattern of ['/downloads/*', '/game/*', '/panel/*', '/support/*', '/directory/*', '/privacy/*', '/terms/*', '/api/hub-link/*', '/c/*', '/login', '/admin']) {
    const escaped = pathPattern.replace(/[/*]/g, m => `\\${m}`);
    assert.match(
      netlifyToml,
      new RegExp(`for\\s*=\\s*"${escaped}"\\s*\\r?\\n\\s*\\[headers\\.values\\]\\s*\\r?\\n\\s*Cache-Control\\s*=\\s*"no-store"`),
      `netlify.toml must set Cache-Control = "no-store" for ${pathPattern}`,
    );
  }
});
