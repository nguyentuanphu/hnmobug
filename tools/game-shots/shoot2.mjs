// node shoot2.mjs <account> <slot> <outfile>
import { chromium } from 'playwright-core';
const [account, slot, outFile] = process.argv.slice(2);
const b = await chromium.launch({ channel: 'chrome', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 1600, height: 900 }, locale: 'vi-VN' });
try {
  await p.goto('http://127.0.0.1:18081/index.html?devlogin=1');
  await p.waitForSelector('#username');
  await p.evaluate(() => { for (const [k, v] of [['host', '127.0.0.1'], ['port', '47406']]) { const i = document.querySelector(`[name="${k}"]`); if (i) i.value = v; } });
  await p.fill('#username', account); await p.fill('#password', account);
  await p.click('button.primary');
  await p.waitForSelector('#servers .choice, #characters .choice', { timeout: 90000 });
  if (await p.isVisible('#servers .choice >> nth=0')) await p.click('#servers .choice >> nth=0');
  await p.waitForSelector('body.character-stage', { timeout: 180000 });
  await p.waitForTimeout(3000);
  await p.evaluate((s) => window.__game.characterStage.select(Number(s)), slot);
  await p.waitForTimeout(800);
  await p.click('#btn_connect');
  await p.waitForFunction(() => window.__viewerReady, null, { timeout: 240000 });
  await p.waitForTimeout(9000);
  await p.addStyleTag({ content: 'body *{visibility:hidden!important} canvas{visibility:visible!important}' }); await p.waitForTimeout(400); await p.screenshot({ path: outFile });
  console.log('ok', account, slot, await p.evaluate(() => window.__game.mapNumber));
} catch (e) { console.log('fail', account, slot, e.message.split('\n')[0]); await p.addStyleTag({ content: 'body *{visibility:hidden!important} canvas{visibility:visible!important}' }); await p.waitForTimeout(400); await p.screenshot({ path: outFile.replace('.png', '-fail.png') }); }
await b.close();
