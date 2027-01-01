import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('RHA-AD-01: public/panel/index.html mounts remote-admin.js and #remote-host-control with 0 GitHub links', () => {
  const panelHtml = readFileSync(new URL('../public/panel/index.html', import.meta.url), 'utf8');
  assert.match(panelHtml, /<script src="\/panel\/remote-admin\.js" defer><\/script>/);
  assert.match(panelHtml, /id="remote-host-control"/);
  assert.equal(/github\.com/i.test(panelHtml), false);
});

test('RHA-AD-01: remote-admin.js exposes all 4 events, EN/VI strings, 375px grid, role="alert", and 0 GitHub links', () => {
  const src = readFileSync(new URL('../public/panel/remote-admin.js', import.meta.url), 'utf8');
  assert.equal(/github\.com/i.test(src), false);
  assert.match(src, /minmax\(min\(210px,100%\),1fr\)/);
  assert.match(src, /role:\s*'alert'/);
  assert.match(src, /\/api\/remote-admin\/command/);
  assert.match(src, /\/api\/remote-admin\/audit/);

  const sandbox: { HnmoRemoteAdminUi?: {
    RHA_EVENTS: Array<{ id: string }>;
    RHA_STRINGS: { en: Record<string, string>; vi: Record<string, string> };
    formatUptime: (sec: number) => string;
  } } = {};
  runInNewContext(src, sandbox);
  const ui = sandbox.HnmoRemoteAdminUi!;
  assert.deepStrictEqual([...ui.RHA_EVENTS.map((e) => e.id)], ['BloodCastle', 'DevilSquare', 'ChaosCastle', 'WorldBoss']);
  assert.equal(ui.formatUptime(3660), '1h 1m');
  for (const key of ['noticeTitle', 'eventTitle', 'modTitle', 'restartTitle', 'auditTitle', 'comingSoon', 'timingNote', 'modUnbanComingSoon']) {
    assert.ok(ui.RHA_STRINGS.en[key], `en.${key} missing`);
    assert.ok(ui.RHA_STRINGS.vi[key], `vi.${key} missing`);
  }
  assert.match(ui.RHA_STRINGS.en.timingNote, /5 minutes/i);
  assert.match(ui.RHA_STRINGS.en.timingNote, /15 seconds/i);
  assert.match(src, /rha-event-coming-soon-/);
  assert.match(src, /value:\s*'unban',\s*disabled:\s*true/);
});

test('i514 Visual & 375px Mobile QA: download-grid baseline alignment and console 375px overflow guards', () => {
  const showcaseCss = readFileSync(new URL('../public/showcase.css', import.meta.url), 'utf8');
  assert.match(showcaseCss, /\.download-grid \.download-variants\s*\{\s*min-height:\s*3\.1em/);
  assert.match(showcaseCss, /\.button\s*\{[^}]*white-space:\s*normal/);

  for (const rel of ['../public/console/incidents.js', '../public/console/canary.js', '../public/console/dev-qa.js']) {
    const js = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(js, /min-width:0;max-width:100%/);
    assert.match(js, /text-overflow:ellipsis/);
  }
});
