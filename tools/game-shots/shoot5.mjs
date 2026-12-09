// node shoot5.mjs <account> <slot:name,...> [distance] [lookHeight]
import { chromium } from 'playwright-core';
const [account, list, dist = '520', look = '105'] = process.argv.slice(2);
const b = await chromium.launch({ channel: 'chrome', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 900, height: 1200 }, deviceScaleFactor: 2 });
await p.goto('http://127.0.0.1:18081/index.html?devlogin=1');
await p.waitForSelector('#username');
await p.evaluate(() => { for (const [k, v] of [['host', '127.0.0.1'], ['port', '47406']]) { const i = document.querySelector(`[name="${k}"]`); if (i) i.value = v; } });
await p.fill('#username', account); await p.fill('#password', account);
await p.click('button.primary');
await p.waitForSelector('#servers .choice, #characters .choice', { timeout: 90000 });
if (await p.isVisible('#servers .choice >> nth=0')) await p.click('#servers .choice >> nth=0');
await p.waitForSelector('body.character-stage', { timeout: 180000 });
await p.waitForTimeout(4000);
await p.evaluate(() => window.__game.characterStage.select(null));
await p.addStyleTag({ content: 'body *{visibility:hidden!important} canvas{visibility:visible!important}' });
for (const item of list.split(',')) {
  const [slot, name] = item.split(':');
  await p.evaluate(([slot, dist, look]) => {
    const s = window.__game.characterStage; const cam = s.options.camera;
    const orig = s.__orig ??= s.placeCamera.bind(s);
    s.placeCamera = function () {
      orig();
      const e = s.entries.find((x) => x.slot === Number(slot));
      const t = cam.position.clone().set(0, 0, Number(look)); e.character.group.localToWorld(t);
      const dir = cam.position.clone().sub(t).normalize();
      cam.position.copy(t).addScaledVector(dir, Number(dist));
      cam.fov = 32; cam.updateProjectionMatrix(); cam.lookAt(t);
    };
  }, [slot, dist, look]);
  await p.waitForTimeout(2500);
  await p.screenshot({ path: `game/close-${name}.png` });
  console.log('ok', name);
}
await b.close();
