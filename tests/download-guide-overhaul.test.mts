import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  renderMobileComingSoonCard,
  resolveAll7DownloadSwitches,
} from '../netlify/lib/download-card-ui.mts';

test('resolveAll7DownloadSwitches enforces defaults and respects /api/latest overrides', () => {
  const defaults = resolveAll7DownloadSwitches();
  assert.deepEqual(defaults, {
    windows_server_available: true,
    windows_client_available: true,
    linux_server_available: true,
    macos_server_available: true,
    macos_client_available: false,
    ios_available: false,
    android_available: false,
  });

  const custom = resolveAll7DownloadSwitches({
    windows_server_available: false,
    macos_client_available: true,
    ios_available: true,
    android_available: true,
  });
  assert.equal(custom.windows_server_available, false);
  assert.equal(custom.macos_client_available, true);
  assert.equal(custom.ios_available, true);
  assert.equal(custom.android_available, true);
});

test('renderMobileComingSoonCard renders Coming soon / Sap ra mat when OFF and Download link when ON', () => {
  const iosOffEn = renderMobileComingSoonCard('ios', false, 'en');
  assert.match(iosOffEn, /Coming soon/);
  assert.match(iosOffEn, /Safari \/ Chrome Web Game/);
  assert.equal(iosOffEn.includes('href='), false);

  const androidOffVi = renderMobileComingSoonCard('android', false, 'vi');
  assert.match(androidOffVi, /Sắp ra mắt/);
  assert.match(androidOffVi, /Safari \/ Chrome Web Game/);

  const iosOnEn = renderMobileComingSoonCard('ios', true, 'en', '/download?os=ios');
  assert.match(iosOnEn, /href="\/download\?os=ios"/);
  assert.match(iosOnEn, /Download iOS/);
});

test('public/downloads/index.html has 10-sec Host vs Player cards, all 7 switches, Top 5 Quick Fixes, Video Guides link, and 0 GitHub links', () => {
  const html = readFileSync(new URL('../public/downloads/index.html', import.meta.url), 'utf8');
  const showcase = readFileSync(new URL('../public/showcase.js', import.meta.url), 'utf8');

  assert.match(html, /data-role-card="host"/);
  assert.match(html, /data-role-card="player"/);
  assert.match(html, /C:\\HNMO-Server/);
  assert.match(html, /C:\\HNMO-Client/);
  assert.match(html, /\\\\Mac\\\.\.\./);

  for (const sw of [
    'windows_server_available',
    'macos_server_available',
    'linux_server_available',
    'windows_client_available',
    'macos_client_available',
    'ios_available',
    'android_available',
  ]) {
    assert.ok(html.includes(`data-download-switch="${sw}"`), `missing switch card ${sw}`);
    assert.ok(showcase.includes(sw), `showcase.js must handle ${sw}`);
  }

  assert.match(html, /id="quick-fixes"/);
  const detailsCount = (html.match(/<details\b/g) || []).length;
  assert.equal(detailsCount, 5);
  assert.match(html, /\/setup\.html#video-guides/);
  assert.equal(/github\.com/i.test(html), false);
  assert.equal(/github\.com/i.test(showcase), false);
});
