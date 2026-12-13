// One site menu on every public page (owner, 10 Dec 2026): same links in the same order, the current page marked, no
// links to sections of the home page that moved to their own pages, and every internal link points at a page that exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', 'public');
const pages: Record<string, string | null> = {
  'index.html': null,
  'game/index.html': '/game/',
  'panel/index.html': '/panel/',
  'downloads/index.html': '/downloads/',
  'setup.html': '/setup.html',
  'support/index.html': '/support/',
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
    // The home page's old sections now live on their own pages.
    assert.doesNotMatch(html, /href="\/#(game|panel|setup|hosting|support)"/);
  });

  test(`${file}: internal page links exist`, () => {
    const html = readFileSync(join(root, file), 'utf8');
    for (const [, href] of html.matchAll(/href="(\/[^"#?]*)/g)) {
      if (href === '/' || href.startsWith('/demo/') || ['/download', '/login'].includes(href)) continue;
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

test('D1: downloads page splits host/player sections with desktop client CTA and home page links to /downloads/#players without GitHub links', () => {
  const homeHtml = readFileSync(join(root, 'index.html'), 'utf8');
  assert.match(homeHtml, /href="\/downloads\/#players"[^>]*data-vi="[^"]+"/);
  assert.doesNotMatch(homeHtml, /github\.com/i);

  const downloadsHtml = readFileSync(join(root, 'downloads', 'index.html'), 'utf8');
  assert.match(downloadsHtml, /id="get-title"[^>]*data-vi="[^"]+"/);
  assert.match(downloadsHtml, /id="players"/);
  assert.match(downloadsHtml, /id="players-title"[^>]*data-vi="[^"]+"/);
  assert.match(downloadsHtml, /href="\/download\?os=client"[^>]*data-vi="[^"]+"/);
  assert.match(downloadsHtml, /href="\/setup\.html#desktop-client"[^>]*data-vi="[^"]+"/);
  assert.doesNotMatch(downloadsHtml, /github\.com/i);
});
