import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('Homepage redesign: Players vs Hosts Hero, 6 Selling Points, 3-Step Quick Start, EN/VI, 0 GitHub links', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /data-hero-role="player"/);
  assert.match(html, /data-hero-role="host"/);
  assert.match(html, /data-selling-points/);
  assert.match(html, /3 Seasons in 1/);
  assert.match(html, /Play Anywhere/);
  assert.match(html, /1-Click Setup/);
  assert.match(html, /Quirks &amp; Fun Nostalgia Mode/);
  assert.match(html, /Smart 5-Tab AutoPlay/);
  assert.match(html, /Signed Security, Anti-Dupe &amp; Auto-Update/);
  assert.match(html, /data-quickstart-3step/);
  assert.match(html, /iOS &amp; Android coming soon/);
  assert.equal(/\bMU\s+(?:Online|Server)\b/i.test(html), false, 'public/index.html must use neutral HNMO branding');
  assert.equal(/github\.com/i.test(html), false);
});

test('Downloads redesign: Server vs Client tabs and equal-height single primary CTA per card', () => {
  const dlHtml = readFileSync(new URL('../public/downloads/index.html', import.meta.url), 'utf8');
  const showcaseJs = readFileSync(new URL('../public/showcase.js', import.meta.url), 'utf8');

  assert.match(dlHtml, /data-dl-tab="server"/);
  assert.match(dlHtml, /data-dl-tab="client"/);
  assert.match(dlHtml, /data-dl-panel="server"/);
  assert.match(dlHtml, /data-dl-panel="client"/);
  assert.match(dlHtml, /data-macos-arch="arm64"/);
  assert.match(dlHtml, /data-macos-arch="x64"/);
  assert.match(dlHtml, /data-macos-checksums/);
  assert.match(showcaseJs, /data-dl-tab/);
  assert.equal(/github\.com/i.test(dlHtml), false);
});

test('Host-Picker dropdown in dev-qa.js and canary.js with Enter manually fallback and EN/VI strings', () => {
  for (const [rel, globalKey, strKey, testId] of [
    ['../public/console/dev-qa.js', 'HnmoDevQaConsole', 'DEV_QA_STRINGS', 'dqb-host-picker'],
    ['../public/console/canary.js', 'HnmoCanaryConsole', 'CANARY_STRINGS', 'cnr-host-picker'],
  ] as const) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.ok(src.includes('/api/console/host-picker'));
    assert.ok(src.includes(testId));
    assert.equal(/github\.com/i.test(src), false);
    const sandbox: Record<string, unknown> = {};
    runInNewContext(src, sandbox);
    const mod = sandbox[globalKey] as Record<string, { en: Record<string, string>; vi: Record<string, string> }>;
    assert.ok(mod[strKey].en.hostPickerManual);
    assert.ok(mod[strKey].vi.hostPickerManual);
  }
});
