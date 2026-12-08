import { chromium } from 'playwright-core';
import fs from 'node:fs'; import path from 'node:path';
const ORIGIN = 'http://127.0.0.1:18095/';
const OUT = process.argv[2] || '../../public/demo';
const PAGES = ['', 'server-control', 'logged-in', 'economy-dashboard', 'website-appearance', 'payments', 'server-plan',
  'accounts', 'news', 'character-tools', 'guilds', 'leaderboards', 'anti-cheat', 'cash-shop-catalog', 'market', 'vip',
  'timetable', 'castle-siege', 's9-events', 'gift-codes', 'servers', 'rate-tuning', 'gameplay-rules', 'resets-relife',
  'qol-settings', 'item-definitions', 'edit-item-drops', 'seasons', 'admin-guide'];
const assets = new Set();
const b = await chromium.launch({ channel: 'chrome' });
const c = await b.newContext({ locale: 'vi-VN', viewport: { width: 1440, height: 900 } });
const p = await c.newPage();
for (const route of PAGES) {
  await p.goto(ORIGIN + route, { waitUntil: 'networkidle' });
  await p.waitForTimeout(2500);
  for (const t of await p.$$('nav [aria-expanded="false"], .sidebar [aria-expanded="false"]')) { try { await t.click({ timeout: 1000 }); } catch {} }
  await p.waitForTimeout(800);
  const data = await p.evaluate(() => {
    document.querySelectorAll('script, template').forEach(s => s.remove());
    document.querySelectorAll('input').forEach(i => {
      if (i.type === 'checkbox' || i.type === 'radio') { if (i.checked) i.setAttribute('checked', ''); else i.removeAttribute('checked'); }
      else if (i.type !== 'password' && i.type !== 'file') i.setAttribute('value', i.value);
    });
    document.querySelectorAll('textarea').forEach(t => { t.textContent = t.value; });
    document.querySelectorAll('select').forEach(s => [...s.options].forEach(o => { if (o.selected) o.setAttribute('selected', ''); else o.removeAttribute('selected'); }));
    const urls = [];
    document.querySelectorAll('link[rel~="stylesheet"][href], link[rel~="icon"][href], img[src]').forEach(e => urls.push(e.getAttribute('href') || e.getAttribute('src')));
    document.querySelectorAll('[style*="url("]').forEach(e => { const m = e.getAttribute('style').match(/url\(['"]?([^'")]+)/); if (m) urls.push(m[1]); });
    return { html: '<!DOCTYPE html>\n' + document.documentElement.outerHTML, urls };
  });
  data.urls.filter(u => u && !/^(data:|https?:|\/\/)/.test(u)).forEach(u => assets.add(u.replace(/^\//, '')));
  let html = data.html
    .replace(/<base href="\/">/, '<base href="/demo/">')
    .replace(/<!--!?-->|<!--Blazor:[\s\S]*?-->/g, '')
    .replace(/HenryN Mu Online/g, 'HNMO Demo')
    // A local path (the Data folder found on the computer that made the snapshot) never goes public.
    .replace(/[A-Za-z]:\\[^<"]*?\\client\\src\\bin\\Data/g, 'HNMO\\client\\Data')
    .replace('</head>', '<link rel="stylesheet" href="demo-overlay.css"></head>')
    .replace('</body>', '<script src="demo-overlay.js"></script></body>');
  const file = path.join(OUT, route || '.', 'index.html');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  console.log('page', route || '/', html.length);
}
// assets + url() inside CSS
const queue = [...assets]; const done = new Set();
while (queue.length) {
  const rel = queue.shift().split(/[?#]/)[0]; if (done.has(rel)) continue; done.add(rel);
  const res = await fetch(ORIGIN + rel); if (!res.ok) { console.log('miss', rel, res.status); continue; }
  const buf = Buffer.from(await res.arrayBuffer());
  const file = path.join(OUT, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, buf);
  if (rel.endsWith('.css')) for (const m of buf.toString().matchAll(/(?:url\(|@import\s+)\s*['"]?([^'")\s;]+)/g)) {
    if (/^(data:|https?:|\/\/|#)/.test(m[1])) continue;
    queue.push(m[1].startsWith('/') ? m[1].slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
  }
}
console.log('assets', done.size);
await b.close();
