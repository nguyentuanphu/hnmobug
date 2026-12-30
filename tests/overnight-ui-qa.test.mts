import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  renderCloudBrandStudioUi,
  renderMaster6TabOwnerSwitchRegistryUi,
  renderMobileHostRemoteDashboard,
  renderPublicServerDirectoryPage,
} from '../netlify/lib/hub-brain-expansion-ui.mts';
import { renderHubMapStudioAndCustomModulesUi } from '../netlify/lib/hub-map-studio-ui.mts';
import { renderPublicVideoGuidesSection } from '../netlify/lib/video-guides-public-ui.mts';
import { renderHubConsole6TabLayout } from '../netlify/lib/hub-console-6tab-layout.mts';
import { renderMacOsDownloadCard, renderMobileComingSoonCard, resolveAll7DownloadSwitches } from '../netlify/lib/download-card-ui.mts';

test('Overnight 1.1.0 UI/Mobile/i18n/A11y QA across Downloads, Console, Map Studio, and 30 Video Guides', () => {
  const dlHtml = readFileSync(new URL('../public/downloads/index.html', import.meta.url), 'utf8');
  const canaryJs = readFileSync(new URL('../public/console/canary.js', import.meta.url), 'utf8');
  const devQaJs = readFileSync(new URL('../public/console/dev-qa.js', import.meta.url), 'utf8');
  const showcaseJs = readFileSync(new URL('../public/showcase.js', import.meta.url), 'utf8');

  // 1. Mobile 375px safe grid + error alert state
  assert.match(canaryJs, /minmax\(min\(210px,100%\),1fr\)/);
  assert.match(devQaJs, /minmax\(min\(210px,100%\),1fr\)/);
  assert.match(canaryJs, /role:\s*'alert'/);
  assert.match(devQaJs, /role:\s*'alert'/);

  // 2. Default OFF mobile/macOS client switches
  const sw = resolveAll7DownloadSwitches();
  assert.equal(sw.macos_client_available, false);
  assert.equal(sw.ios_available, false);
  assert.equal(sw.android_available, false);

  // 3. Zero GitHub links across all static & SSR 1.1.0 surfaces in EN & VI
  for (const [name, content] of [
    ['downloads', dlHtml],
    ['canaryJs', canaryJs],
    ['devQaJs', devQaJs],
    ['showcaseJs', showcaseJs],
  ]) {
    assert.equal(/github\.com/i.test(content), false, `${name} must have 0 GitHub links`);
  }

  for (const lang of ['en', 'vi'] as const) {
    const pages = [
      renderCloudBrandStudioUi({ enabled: true, googleAuthenticated: true, referralTier: 1, qualifiedHostsCount: 1 }, lang),
      renderPublicServerDirectoryPage({
        globalDirectoryEnabled: true,
        servers: [{
          slug: 't1',
          serverName: 'Test',
          seasonCode: 'classic',
          difficultyTag: 'medium',
          realPlayersOnline: 5,
          verifiedPartnerBadge: true,
          directoryOptIn: true,
        }],
      }, lang),
      renderMobileHostRemoteDashboard({ enabled: true, googleAuthenticated: true, servers: [] }, lang),
      renderMaster6TabOwnerSwitchRegistryUi(lang),
      renderHubMapStudioAndCustomModulesUi({ googleAuthenticated: true, mapStudioEnabled: true, referralTier: 2, qualifiedHostsCount: 5 }, lang),
      renderPublicVideoGuidesSection(undefined, lang),
      renderHubConsole6TabLayout({ locale: lang, activeTab: 'overview_hosts' }),
      renderMacOsDownloadCard({ macos_available: false, macosComingSoon: true }, lang),
      renderMobileComingSoonCard('ios', false, lang),
      renderMobileComingSoonCard('android', false, lang),
      renderMobileComingSoonCard('macos-client', false, lang),
    ];
    for (const html of pages) {
      assert.equal(/github\.com/i.test(html), false, `SSR ${lang} page must have 0 GitHub links`);
    }
  }
});
