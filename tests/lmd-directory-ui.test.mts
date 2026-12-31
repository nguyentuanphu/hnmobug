import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildSafeClientJoinUri,
  renderMobileHostRemoteDashboard,
  renderPublicServerDirectoryPage,
} from '../netlify/lib/hub-brain-expansion-ui.mts';

test('LMD-AD-01: buildSafeClientJoinUri validates host/port and rejects SSRF/bad hosts', () => {
  assert.equal(buildSafeClientJoinUri('play.example.com', 44406, 'realm1'), 'hnmo://join?host=play.example.com&port=44406&code=realm1');
  assert.equal(buildSafeClientJoinUri('-bad.example.com', 44406), null);
  assert.equal(buildSafeClientJoinUri('bad host!', 44406), null);
  assert.equal(buildSafeClientJoinUri('play.example.com', 70000), 'hnmo://join?host=play.example.com&port=44406');
});

test('LMD-AD-01: Host Server Settings includes Public Server Directory opt-in toggle (DEFAULT OFF) in EN & VI', () => {
  const offEn = renderMobileHostRemoteDashboard({
    enabled: true,
    googleAuthenticated: true,
    servers: [{ hostId: '0123456789abcdef', serverName: 'TestRealm', realmKey: 's6', onlinePlayers: 3, status: 'online' }],
  }, 'en');
  assert.match(offEn, /data-remote-toggle="public-directory"/);
  assert.equal(offEn.includes('checked'), false, 'must default OFF');

  const onVi = renderMobileHostRemoteDashboard({
    enabled: true,
    googleAuthenticated: true,
    servers: [{ hostId: '0123456789abcdef', serverName: 'TestRealm', realmKey: 's6', onlinePlayers: 3, status: 'online', directoryOptIn: true }],
  }, 'vi');
  assert.match(onVi, /checked/);
  assert.match(onVi, /Danh bạ Server Công khai/);
});

test('LMD-AD-01: Hub Public Server Directory renders Play Web + Open in Client (hnmo://join) in EN/VI, 375px-safe, 0 GitHub links', () => {
  for (const lang of ['en', 'vi'] as const) {
    const html = renderPublicServerDirectoryPage({
      globalDirectoryEnabled: true,
      servers: [{
        slug: 'valiant',
        serverName: 'Valiant Realm',
        seasonCode: 's6',
        difficultyTag: 'medium',
        realPlayersOnline: 12,
        directoryOptIn: true,
        verifiedPartnerBadge: true,
        playOnWebUrl: 'https://play.example.com',
        host: 'play.example.com',
        port: 44406,
      }],
    }, lang);
    assert.match(html, /href="https:\/\/play\.example\.com"/);
    assert.match(html, /href="hnmo:\/\/join\?host=play\.example\.com&amp;port=44406&amp;code=valiant"/);
    assert.match(html, /minmax\(min\(240px,100%\),1fr\)/);
    assert.equal(/github\.com/i.test(html), false);
  }

  const dirHtml = readFileSync(new URL('../public/directory/index.html', import.meta.url), 'utf8');
  const dirJs = readFileSync(new URL('../public/directory.js', import.meta.url), 'utf8');
  assert.match(dirHtml, /min-width:min\(16rem,100%\)/);
  assert.match(dirJs, /hnmo:\/\/join\?/);
  // The directory's answer has no host or port of the game; the launcher refuses a link without a host.
  assert.match(dirJs, /host: website\.hostname/);
  assert.equal(/github\.com/i.test(dirHtml), false);
  assert.equal(/github\.com/i.test(dirJs), false);
});
