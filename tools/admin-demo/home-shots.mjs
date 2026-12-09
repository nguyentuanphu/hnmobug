// Retakes the admin pictures of the home page (public/images/hnmo-admin.webp, admin-*.webp) from the live demo;
// the PNGs it writes are then resized to those files (see the sizes below).
import { chromium } from 'playwright-core';

const b = await chromium.launch({ channel: 'chrome' });

for (const [page, file, w, h] of [['', 'hnmo-admin', 1200, 660], ['servers/', 'admin-servers', 1150, 680], ['accounts/', 'admin-players', 1150, 680], ['edit-item-drops/', 'admin-drops', 1150, 680], ['timetable/', 'admin-events', 1150, 680]]) {
  const p = await b.newPage({ viewport: { width: Math.round(w * 1.25), height: Math.round(h * 1.25) }, deviceScaleFactor: 1 });
  await p.goto('https://hnmo.au/demo/en/' + page, { waitUntil: 'networkidle' });
  await p.addStyleTag({ content: '.hnmo-demo-banner{display:none!important} body{padding-bottom:0!important}' });
  await p.waitForTimeout(600);
  await p.screenshot({ path: `game/shot-${file}.png` });
  console.log('ok', file);
}
await b.close();
