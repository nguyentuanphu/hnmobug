import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MASTER_6TAB_OWNER_SWITCH_REGISTRY,
  renderCloudBrandStudioUi,
  renderMaster6TabOwnerSwitchRegistryUi,
  renderMobileHostRemoteDashboard,
  renderPublicServerDirectoryPage,
} from '../netlify/lib/hub-brain-expansion-ui.mts';

describe('HBX-AD-01..03: Brand Studio, Public Directory, Mobile Dashboard & Master 6-Tab Registry', () => {
  it('enforces DEFAULT OFF & Referral Tier 1 gate on Cloud Brand Studio UI', () => {
    assert.equal(renderCloudBrandStudioUi({ enabled: false, googleAuthenticated: true, referralTier: 1, qualifiedHostsCount: 1 }, 'en'), '');
    const tier0 = renderCloudBrandStudioUi({ enabled: true, googleAuthenticated: true, referralTier: 0, qualifiedHostsCount: 0 }, 'vi');
    assert.ok(tier0.includes('data-gate="tier_1_required"'));

    const okEn = renderCloudBrandStudioUi({ enabled: true, googleAuthenticated: true, referralTier: 1, qualifiedHostsCount: 1 }, 'en');
    assert.ok(okEn.includes('HNMO-BRAND-PACK-V1'));
    assert.ok(okEn.includes('min-height:44px'));
  });

  it('enforces double fail-closed OFF on Public Server Directory (hnmo.au/servers) and filters unsafe URLs', () => {
    const servers = [
      {
        slug: 'opt-out-host',
        serverName: 'Hidden Host',
        seasonCode: 'classic',
        difficultyTag: 'hard' as const,
        realPlayersOnline: 15,
        directoryOptIn: false,
        verifiedPartnerBadge: false,
        playOnWebUrl: 'https://play.example.com',
      },
      {
        slug: 'opt-in-host',
        serverName: 'Public Host',
        seasonCode: 's6.3',
        difficultyTag: 'medium' as const,
        realPlayersOnline: 32,
        directoryOptIn: true,
        verifiedPartnerBadge: true,
        playOnWebUrl: 'https://play.hnmo-host.au',
      },
    ];

    assert.equal(renderPublicServerDirectoryPage({ globalDirectoryEnabled: false, servers }, 'en'), '');
    const html = renderPublicServerDirectoryPage({ globalDirectoryEnabled: true, servers }, 'vi');
    assert.equal(html.includes('Hidden Host'), false);
    assert.ok(html.includes('Public Host'));
    assert.ok(html.includes('Đối tác Xác minh'));
    assert.ok(html.includes('Chơi trên Web'));
  });

  it('renders Mobile Host Remote Dashboard (390x844, >=44px tap targets) only when enabled + authenticated', () => {
    assert.equal(renderMobileHostRemoteDashboard({ enabled: false, googleAuthenticated: true, servers: [] }, 'en'), '');
    assert.equal(renderMobileHostRemoteDashboard({ enabled: true, googleAuthenticated: false, servers: [] }, 'en'), '');

    const html = renderMobileHostRemoteDashboard(
      {
        enabled: true,
        googleAuthenticated: true,
        servers: [{ hostId: 'h1', serverName: 'Saigon S6', realmKey: 's6-main', onlinePlayers: 20, status: 'online' }],
      },
      'vi',
    );
    assert.ok(html.includes('max-width:390px'));
    assert.ok(html.includes('min-height:44px;min-width:44px'));
    assert.ok(html.includes('Nạp lại Cấu hình'));
  });

  it('locks enforceFeatureGates=false, EMAIL_SIGN_IN=false, and zero HVR tab in Master 6-Tab Owner Switch Registry', () => {
    assert.equal(MASTER_6TAB_OWNER_SWITCH_REGISTRY.length, 6);
    const allSwitches = MASTER_6TAB_OWNER_SWITCH_REGISTRY.flatMap((t) => t.switches);
    const enforceGates = allSwitches.find((s) => s.key === 'enforceFeatureGates');
    const emailSignIn = allSwitches.find((s) => s.key === 'EMAIL_SIGN_IN');
    assert.equal(enforceGates?.lockedFalse, true);
    assert.equal(emailSignIn?.lockedFalse, true);
    assert.equal(MASTER_6TAB_OWNER_SWITCH_REGISTRY.some((t) => /hvr|dktx/i.test(t.titleEn)), false);

    const htmlEn = renderMaster6TabOwnerSwitchRegistryUi('en');
    const htmlVi = renderMaster6TabOwnerSwitchRegistryUi('vi');
    assert.ok(htmlEn.includes('data-switch-key="enforceFeatureGates" data-default-off="true" data-locked-false="true"'));
    assert.ok(htmlEn.includes('data-switch-key="EMAIL_SIGN_IN" data-default-off="true" data-locked-false="true"'));
    assert.ok(htmlVi.includes('6. Thanh toán &amp; Cổng Tạm khóa'));
    assert.equal(/(?:github\.com|github\.io|gitlab\.com|bitbucket\.org)/i.test(htmlEn + htmlVi), false);
  });
});
