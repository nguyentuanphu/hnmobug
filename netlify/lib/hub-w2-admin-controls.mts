// HUB-110-W2-ADMIN-CONTROLS: Hub Owner Admin UI viewmodel, HTML section renderer,
// and form handlers for Community Links (Discord/Zalo) and Cross-Host Giao Luu Arena
// (DEFAULT OFF, Dedicated Linux VPS Venue, equalized vs capped_open ruleset selector).
import {
  defaultCommunityLinksConfig,
  updateCommunityLinksConfig,
  type CommunityLinksConfig,
} from './community-links-guard.mts';
import {
  defaultCrossHostArenaPolicy,
  isCrossHostArenaActive,
  registerArenaVenue,
  setCrossHostArenaConfig,
  type ArenaBalanceMode,
  type CrossHostArenaPolicyState,
  type SignedArenaStatCaps,
} from './cross-host-arena-policy.mts';

export interface HubW2AdminViewModel {
  communityLinks: CommunityLinksConfig;
  arenaPolicy: CrossHostArenaPolicyState;
  arenaActive: boolean;
  primaryVpsVenue: {
    venueId: string;
    region: string;
    endpointHost: string;
    verified: boolean;
    ownerApproved: boolean;
  } | null;
  labelsEn: {
    communityTitle: string;
    arenaTitle: string;
    arenaDefaultOffNote: string;
  };
  labelsVi: {
    communityTitle: string;
    arenaTitle: string;
    arenaDefaultOffNote: string;
  };
}

export type AdminFormResult<T> =
  | { ok: true; viewModel: HubW2AdminViewModel; state: T }
  | { ok: false; status: 400 | 403; error: string };

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildHubW2AdminViewModel(params: {
  communityLinks?: CommunityLinksConfig;
  arenaPolicy?: CrossHostArenaPolicyState;
} = {}): HubW2AdminViewModel {
  const communityLinks = params.communityLinks ?? defaultCommunityLinksConfig();
  const arenaPolicy = params.arenaPolicy ?? defaultCrossHostArenaPolicy();
  const vpsVenue = arenaPolicy.venues.find((v) => v.kind === 'dedicated_hub_linux_vps') ?? null;

  return {
    communityLinks,
    arenaPolicy,
    arenaActive: isCrossHostArenaActive(arenaPolicy),
    primaryVpsVenue: vpsVenue
      ? {
          venueId: vpsVenue.venueId,
          region: vpsVenue.region,
          endpointHost: vpsVenue.endpointHost,
          verified: vpsVenue.verified,
          ownerApproved: vpsVenue.ownerApproved,
        }
      : null,
    labelsEn: {
      communityTitle: 'Community Links (Discord & Zalo)',
      arenaTitle: 'Cross-Host Giao Luu Arena',
      arenaDefaultOffNote: 'Default OFF across all layers until explicitly enabled by Owner.',
    },
    labelsVi: {
      communityTitle: 'Liên kết cộng đồng (Discord & Zalo)',
      arenaTitle: 'Đấu trường Giao Lưu Liên Máy Chủ',
      arenaDefaultOffNote: 'Mặc định TẮT trên mọi lớp cho đến khi Chủ sở hữu bật.',
    },
  };
}

export function handleCommunityLinksFormSubmit(params: {
  actorRole: 'owner_superadmin' | 'host' | 'public';
  isOwnerTrustedDevice: boolean;
  currentCommunityLinks: CommunityLinksConfig;
  currentArenaPolicy: CrossHostArenaPolicyState;
  form: {
    discordEnabled: boolean;
    discordUrl: string;
    zaloEnabled: boolean;
    zaloUrl: string;
  };
}): AdminFormResult<CommunityLinksConfig> {
  const res = updateCommunityLinksConfig({
    actorRole: params.actorRole,
    isOwnerTrustedDevice: params.isOwnerTrustedDevice,
    current: params.currentCommunityLinks,
    next: {
      discordEnabled: params.form.discordEnabled,
      discordUrl: params.form.discordUrl,
      zaloEnabled: params.form.zaloEnabled,
      zaloUrl: params.form.zaloUrl,
    },
  });
  if (!res.ok) {
    return { ok: false, status: res.status, error: res.error };
  }
  return {
    ok: true,
    state: res.config,
    viewModel: buildHubW2AdminViewModel({
      communityLinks: res.config,
      arenaPolicy: params.currentArenaPolicy,
    }),
  };
}

export function handleArenaPolicyFormSubmit(params: {
  actorRole: 'owner_superadmin' | 'host' | 'public';
  isOwnerTrustedDevice: boolean;
  currentCommunityLinks: CommunityLinksConfig;
  currentArenaPolicy: CrossHostArenaPolicyState;
  form: {
    enabled: boolean;
    balanceMode: ArenaBalanceMode;
    signedCaps?: SignedArenaStatCaps | null;
    vpsVenue?: {
      venueId: string;
      region: string;
      endpointHost: string;
      verified: boolean;
      ownerApproved: boolean;
    };
  };
}): AdminFormResult<CrossHostArenaPolicyState> {
  let nextPolicy = params.currentArenaPolicy;

  if (params.form.vpsVenue) {
    const venueRes = registerArenaVenue({
      state: nextPolicy,
      actorRole: params.actorRole,
      isOwnerTrustedDevice: params.isOwnerTrustedDevice,
      venue: {
        venueId: params.form.vpsVenue.venueId,
        kind: 'dedicated_hub_linux_vps',
        hostId: null,
        region: params.form.vpsVenue.region,
        endpointHost: params.form.vpsVenue.endpointHost,
        verified: params.form.vpsVenue.verified,
        ownerApproved: params.form.vpsVenue.ownerApproved,
      },
    });
    if (!venueRes.ok) {
      return { ok: false, status: venueRes.status, error: venueRes.error };
    }
    nextPolicy = venueRes.state;
  }

  const cfgRes = setCrossHostArenaConfig({
    state: nextPolicy,
    actorRole: params.actorRole,
    isOwnerTrustedDevice: params.isOwnerTrustedDevice,
    enabled: params.form.enabled,
    balanceMode: params.form.balanceMode,
    signedCaps: params.form.signedCaps,
  });
  if (!cfgRes.ok) {
    return { ok: false, status: cfgRes.status, error: cfgRes.error };
  }

  return {
    ok: true,
    state: cfgRes.state,
    viewModel: buildHubW2AdminViewModel({
      communityLinks: params.currentCommunityLinks,
      arenaPolicy: cfgRes.state,
    }),
  };
}

export function renderHubW2AdminControlsHtml(vm: HubW2AdminViewModel): string {
  const discordChecked = vm.communityLinks.discordEnabled ? ' checked' : '';
  const zaloChecked = vm.communityLinks.zaloEnabled ? ' checked' : '';
  const arenaChecked = vm.arenaPolicy.enabled ? ' checked' : '';
  const eqSelected = vm.arenaPolicy.balanceMode === 'equalized' ? ' selected' : '';
  const capSelected = vm.arenaPolicy.balanceMode === 'capped_open' ? ' selected' : '';

  return [
    '<section data-hub-w2-admin="true">',
    `  <h3>${escapeHtml(vm.labelsEn.communityTitle)}</h3>`,
    `  <input type="checkbox" name="discordEnabled"${discordChecked} />`,
    `  <input type="url" name="discordUrl" value="${escapeHtml(vm.communityLinks.discordUrl)}" placeholder="https://discord.gg/..." />`,
    `  <input type="checkbox" name="zaloEnabled"${zaloChecked} />`,
    `  <input type="url" name="zaloUrl" value="${escapeHtml(vm.communityLinks.zaloUrl)}" placeholder="https://zalo.me/..." />`,
    `  <h3>${escapeHtml(vm.labelsEn.arenaTitle)}</h3>`,
    `  <p>${escapeHtml(vm.labelsEn.arenaDefaultOffNote)}</p>`,
    `  <input type="checkbox" name="arenaEnabled"${arenaChecked} />`,
    '  <select name="arenaBalanceMode">',
    `    <option value="equalized"${eqSelected}>equalized</option>`,
    `    <option value="capped_open"${capSelected}>capped_open</option>`,
    '  </select>',
    `  <input type="text" name="vpsEndpointHost" value="${escapeHtml(vm.primaryVpsVenue?.endpointHost ?? '')}" />`,
    '</section>',
  ].join('\n');
}
