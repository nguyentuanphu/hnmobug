import { chromium } from 'playwright-core';
const maps = process.argv.slice(2);
const b = await chromium.launch({ channel: 'chrome', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 1600, height: 900 }, locale: 'vi-VN' });
await p.goto('http://127.0.0.1:18081/index.html?devlogin=1');
await p.waitForSelector('#username');
await p.evaluate(() => { for (const [k, v] of [['host', '127.0.0.1'], ['port', '47406']]) { const i = document.querySelector(`[name="${k}"]`); if (i) i.value = v; } });
await p.fill('#username', 'testgm'); await p.fill('#password', 'testgm');
await p.click('button.primary');
await p.waitForSelector('#servers .choice, #characters .choice', { timeout: 90000 });
if (await p.isVisible('#servers .choice >> nth=0')) await p.click('#servers .choice >> nth=0');
await p.waitForSelector('body.character-stage', { timeout: 180000 });
await p.waitForTimeout(3000);
await p.click('#btn_connect');
await p.waitForFunction(() => window.__viewerReady, null, { timeout: 240000 });
await p.waitForTimeout(5000);
for (const m of maps) {
  const before = await p.evaluate(() => window.__game.mapNumber);
  await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  await p.keyboard.type(`/move ${m}`); await p.keyboard.press('Enter');
  try { await p.waitForFunction((b) => window.__game.mapNumber !== b, before, { timeout: 60000 }); } catch { console.log('no move', m); continue; }
  await p.waitForTimeout(12000);
  const st = await p.addStyleTag({ content: 'body *{visibility:hidden!important} canvas{visibility:visible!important}' }); await p.waitForTimeout(400); await p.screenshot({ path: `game/clean-map-${m.replace(/\s/g, '')}.png` }); await st.evaluate(n => n.remove());
  console.log('ok', m, await p.evaluate(() => window.__game.mapNumber));
}
await b.close();
