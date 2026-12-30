// HUB-110-CROSS-HOST-ARENA-POLICY: Hub-side Cross-Host Giao Luu Arena control plane.
// Default-OFF (enabled: false) until Hub owner enables; venue registration (owner Linux VPS
// or owner-approved verified host), balance modes (equalized default vs capped_open with signed caps),
// and 5-10 min TTL strictly one-way Character Passport (zero write-back to origin host DB).
import { randomUUID } from 'node:crypto';

export const MIN_PASSPORT_TTL_MS = 5 * 60 * 1000;
export const MAX_PASSPORT_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_SERVERS_PER_GOOGLE_ACCOUNT = 3;
export const DEFAULT_MAX_PASSPORTS_PER_ACCOUNT_PER_MINUTE = 10;
export const DEFAULT_MAX_CONCURRENT_VENUE_PLAYERS = 800;

export const CROSS_HOST_ARENA_EVENTS = [
  'duel_1v1',
  'free_pk',
  'chaos_castle',
  'blood_castle',
  'devil_square',
  'world_boss',
  'team_pvp',
] as const;

export type CrossHostArenaEventId = (typeof CROSS_HOST_ARENA_EVENTS)[number];
export type CrossHostEventToggles = Record<CrossHostArenaEventId, boolean>;
const HOST_ID_RE = /^[0-9a-f]{16}$/;
const KEY_ID_RE = /^[0-9a-f]{16}$/;

export type ArenaVenueKind = 'dedicated_hub_linux_vps' | 'verified_host_venue';
export type ArenaBalanceMode = 'equalized' | 'capped_open';
export type HubMasterGateState = 'off' | 'pilot' | 'on';
export type VenueVerificationTier = 'hub-managed' | 'owner-verified';

export interface ArenaVenueRecord {
  venueId: string;
  kind: ArenaVenueKind;
  requiredVerificationTier?: VenueVerificationTier;
  hostId: string | null;
  region: string;
  endpointHost: string;
  verified: boolean;
  ownerApproved: boolean;
  maxConcurrentVenuePlayers?: number;
}

export interface CrossHostAntiSpamPolicy {
  requireVerifiedGoogleLogin: true;
  maxServersPerGoogleAccount: number;
  maxPassportsPerGoogleAccountPerMinute: number;
}

export interface SignedArenaStatCaps {
  maxTotalStatPoints: number;
  maxItemLevel: number;
  maxExcellentOptions: number;
  signatureVerified: boolean;
  signatureKeyId: string | null;
}

export interface CrossHostArenaPolicyState {
  schemaVersion: 1;
  enabled: boolean;
  hubMasterGateState: HubMasterGateState;
  hostOptInEnabled: boolean;
  adminPanelEnabled: boolean;
  clientMenuVisible: boolean;
  balanceMode: ArenaBalanceMode;
  signedCaps: SignedArenaStatCaps | null;
  antiSpam?: CrossHostAntiSpamPolicy;
  eventToggles: CrossHostEventToggles;
  venues: ArenaVenueRecord[];
}

export interface CharacterSnapshotInput {
  originHostId: string;
  characterName: string;
  characterClass: string;
  totalStatPoints: number;
  maxItemLevel: number;
  maxExcellentOptions: number;
}

export interface CharacterPassport {
  passportId: string;
  venueId: string;
  originHostId: string;
  characterName: string;
  characterClass: string;
  balanceMode: ArenaBalanceMode;
  effectiveTotalStatPoints: number;
  effectiveMaxItemLevel: number;
  effectiveMaxExcellentOptions: number;
  oneWaySnapshot: true;
  allowOriginDbWriteBack: false;
  issuedAtMs: number;
  expiresAtMs: number;
}

export type ArenaPolicyMutationResult =
  | { ok: true; state: CrossHostArenaPolicyState }
  | {
      ok: false;
      status: 400 | 403;
      error:
        | 'owner_superadmin_required'
        | 'unverified_venue_rejected'
        | 'invalid_host_id'
        | 'invalid_endpoint'
        | 'unsigned_caps_rejected';
    };

export type PassportIssueResult =
  | { ok: true; passport: CharacterPassport }
  | {
      ok: false;
      status: 400 | 403 | 429;
      error:
        | 'arena_disabled'
        | 'event_disabled'
        | 'verified_google_login_required'
        | 'max_servers_per_google_account_exceeded'
        | 'passport_rate_limit_exceeded'
        | 'venue_player_cap_reached'
        | 'venue_not_found_or_unapproved'
        | 'invalid_host_id'
        | 'missing_signed_caps'
        | 'exceeds_signed_caps';
    };

export type PassportVerifyResult =
  | { ok: true; passport: CharacterPassport }
  | {
      ok: false;
      status: 401 | 403;
      error: 'arena_disabled' | 'passport_expired' | 'writeback_forbidden';
    };

export function defaultCrossHostEventToggles(): CrossHostEventToggles {
  return {
    duel_1v1: false,
    free_pk: false,
    chaos_castle: false,
    blood_castle: false,
    devil_square: false,
    world_boss: false,
    team_pvp: false,
  };
}

export function defaultCrossHostArenaPolicy(): CrossHostArenaPolicyState {
  return {
    schemaVersion: 1,
    enabled: false,
    hubMasterGateState: 'off',
    hostOptInEnabled: false,
    adminPanelEnabled: false,
    clientMenuVisible: false,
    balanceMode: 'equalized',
    signedCaps: null,
    antiSpam: {
      requireVerifiedGoogleLogin: true,
      maxServersPerGoogleAccount: DEFAULT_MAX_SERVERS_PER_GOOGLE_ACCOUNT,
      maxPassportsPerGoogleAccountPerMinute: DEFAULT_MAX_PASSPORTS_PER_ACCOUNT_PER_MINUTE,
    },
    eventToggles: defaultCrossHostEventToggles(),
    venues: [],
  };
}

export function isCrossHostEventAllowed(
  state: CrossHostArenaPolicyState,
  eventId: CrossHostArenaEventId,
): boolean {
  return isCrossHostArenaActive(state) && state.eventToggles?.[eventId] === true;
}

export function setCrossHostEventToggle(params: {
  state: CrossHostArenaPolicyState;
  actorRole: 'owner_superadmin' | 'host' | 'public';
  isOwnerTrustedDevice: boolean;
  eventId: CrossHostArenaEventId;
  enabled: boolean;
}): ArenaPolicyMutationResult {
  if (params.actorRole !== 'owner_superadmin' || !params.isOwnerTrustedDevice) {
    return { ok: false, status: 403, error: 'owner_superadmin_required' };
  }
  return {
    ok: true,
    state: {
      ...params.state,
      eventToggles: {
        ...params.state.eventToggles,
        [params.eventId]: params.enabled,
      },
    },
  };
}

export function isCrossHostArenaActive(state: CrossHostArenaPolicyState): boolean {
  return (
    state.schemaVersion === 1 &&
    state.enabled === true &&
    state.hubMasterGateState !== 'off' &&
    state.hostOptInEnabled === true &&
    state.adminPanelEnabled === true &&
    state.clientMenuVisible === true
  );
}

export function setCrossHostArenaConfig(params: {
  state: CrossHostArenaPolicyState;
  actorRole: 'owner_superadmin' | 'host' | 'public';
  isOwnerTrustedDevice: boolean;
  enabled: boolean;
  hubMasterGateState?: HubMasterGateState;
  hostOptInEnabled?: boolean;
  adminPanelEnabled?: boolean;
  clientMenuVisible?: boolean;
  balanceMode?: ArenaBalanceMode;
  signedCaps?: SignedArenaStatCaps | null;
}): ArenaPolicyMutationResult {
  if (params.actorRole !== 'owner_superadmin' || !params.isOwnerTrustedDevice) {
    return { ok: false, status: 403, error: 'owner_superadmin_required' };
  }
  const balanceMode = params.balanceMode ?? params.state.balanceMode;
  const signedCaps = params.signedCaps !== undefined ? params.signedCaps : params.state.signedCaps;
  if (balanceMode === 'capped_open') {
    if (
      !signedCaps ||
      !signedCaps.signatureVerified ||
      !signedCaps.signatureKeyId ||
      !KEY_ID_RE.test(signedCaps.signatureKeyId)
    ) {
      return { ok: false, status: 400, error: 'unsigned_caps_rejected' };
    }
  }
  const hubMasterGateState: HubMasterGateState = params.enabled
    ? (params.hubMasterGateState ?? (params.state.hubMasterGateState === 'off' ? 'on' : params.state.hubMasterGateState))
    : 'off';
  return {
    ok: true,
    state: {
      ...params.state,
      enabled: params.enabled,
      hubMasterGateState,
      hostOptInEnabled: params.enabled ? (params.hostOptInEnabled ?? true) : false,
      adminPanelEnabled: params.enabled ? (params.adminPanelEnabled ?? true) : false,
      clientMenuVisible: params.enabled ? (params.clientMenuVisible ?? true) : false,
      balanceMode,
      signedCaps,
    },
  };
}

export function registerArenaVenue(params: {
  state: CrossHostArenaPolicyState;
  actorRole: 'owner_superadmin' | 'host' | 'public';
  isOwnerTrustedDevice: boolean;
  venue: ArenaVenueRecord;
}): ArenaPolicyMutationResult {
  if (params.actorRole !== 'owner_superadmin' || !params.isOwnerTrustedDevice) {
    return { ok: false, status: 403, error: 'owner_superadmin_required' };
  }
  const { venue } = params;
  if (!venue.verified || !venue.ownerApproved) {
    return { ok: false, status: 400, error: 'unverified_venue_rejected' };
  }
  if (!venue.endpointHost.trim() || /[\s<>'"`]/.test(venue.endpointHost)) {
    return { ok: false, status: 400, error: 'invalid_endpoint' };
  }
  if (venue.kind === 'verified_host_venue') {
    const cleanHost = typeof venue.hostId === 'string' ? venue.hostId.trim().toLowerCase() : '';
    if (!HOST_ID_RE.test(cleanHost)) {
      return { ok: false, status: 400, error: 'invalid_host_id' };
    }
  }
  const requiredVerificationTier: VenueVerificationTier =
    venue.kind === 'dedicated_hub_linux_vps' ? 'hub-managed' : 'owner-verified';
  const nextVenues = [
    ...params.state.venues.filter((v) => v.venueId !== venue.venueId),
    { ...venue, requiredVerificationTier },
  ];
  return {
    ok: true,
    state: {
      ...params.state,
      venues: nextVenues,
    },
  };
}

export function issueCharacterPassport(params: {
  state: CrossHostArenaPolicyState;
  venueId: string;
  eventId?: CrossHostArenaEventId;
  snapshot: CharacterSnapshotInput;
  googleAccountId?: string | null;
  googleEmailVerified?: boolean;
  linkedServersForGoogleAccount?: number;
  recentPassportsForGoogleAccount?: number;
  activeVenuePlayers?: number;
  ttlMs?: number;
  now?: Date;
}): PassportIssueResult {
  if (!isCrossHostArenaActive(params.state)) {
    return { ok: false, status: 403, error: 'arena_disabled' };
  }
  if (params.eventId !== undefined && !isCrossHostEventAllowed(params.state, params.eventId)) {
    return { ok: false, status: 403, error: 'event_disabled' };
  }
  const antiSpam = params.state.antiSpam ?? {
    requireVerifiedGoogleLogin: true,
    maxServersPerGoogleAccount: DEFAULT_MAX_SERVERS_PER_GOOGLE_ACCOUNT,
    maxPassportsPerGoogleAccountPerMinute: DEFAULT_MAX_PASSPORTS_PER_ACCOUNT_PER_MINUTE,
  };
  if (antiSpam.requireVerifiedGoogleLogin) {
    const acct = typeof params.googleAccountId === 'string' ? params.googleAccountId.trim() : '';
    if (!acct || params.googleEmailVerified !== true) {
      return { ok: false, status: 403, error: 'verified_google_login_required' };
    }
  }
  if (
    typeof params.linkedServersForGoogleAccount === 'number' &&
    params.linkedServersForGoogleAccount > antiSpam.maxServersPerGoogleAccount
  ) {
    return { ok: false, status: 403, error: 'max_servers_per_google_account_exceeded' };
  }
  if (
    typeof params.recentPassportsForGoogleAccount === 'number' &&
    params.recentPassportsForGoogleAccount >= antiSpam.maxPassportsPerGoogleAccountPerMinute
  ) {
    return { ok: false, status: 429, error: 'passport_rate_limit_exceeded' };
  }
  const venue = params.state.venues.find(
    (v) => v.venueId === params.venueId && v.verified && v.ownerApproved,
  );
  if (!venue) {
    return { ok: false, status: 403, error: 'venue_not_found_or_unapproved' };
  }
  const maxPlayers = venue.maxConcurrentVenuePlayers ?? DEFAULT_MAX_CONCURRENT_VENUE_PLAYERS;
  if (typeof params.activeVenuePlayers === 'number' && params.activeVenuePlayers >= maxPlayers) {
    return { ok: false, status: 429, error: 'venue_player_cap_reached' };
  }
  const originHostId = params.snapshot.originHostId.trim().toLowerCase();
  if (!HOST_ID_RE.test(originHostId)) {
    return { ok: false, status: 400, error: 'invalid_host_id' };
  }

  let effectiveTotalStatPoints = 2000;
  let effectiveMaxItemLevel = 13;
  let effectiveMaxExcellentOptions = 2;

  if (params.state.balanceMode === 'capped_open') {
    const caps = params.state.signedCaps;
    if (!caps || !caps.signatureVerified || !caps.signatureKeyId) {
      return { ok: false, status: 403, error: 'missing_signed_caps' };
    }
    if (
      params.snapshot.totalStatPoints > caps.maxTotalStatPoints ||
      params.snapshot.maxItemLevel > caps.maxItemLevel ||
      params.snapshot.maxExcellentOptions > caps.maxExcellentOptions
    ) {
      return { ok: false, status: 403, error: 'exceeds_signed_caps' };
    }
    effectiveTotalStatPoints = params.snapshot.totalStatPoints;
    effectiveMaxItemLevel = params.snapshot.maxItemLevel;
    effectiveMaxExcellentOptions = params.snapshot.maxExcellentOptions;
  }

  const nowMs = (params.now ?? new Date()).getTime();
  const boundedTtl = Math.max(
    MIN_PASSPORT_TTL_MS,
    Math.min(params.ttlMs ?? MAX_PASSPORT_TTL_MS, MAX_PASSPORT_TTL_MS),
  );

  return {
    ok: true,
    passport: {
      passportId: randomUUID(),
      venueId: venue.venueId,
      originHostId,
      characterName: params.snapshot.characterName.trim(),
      characterClass: params.snapshot.characterClass.trim(),
      balanceMode: params.state.balanceMode,
      effectiveTotalStatPoints,
      effectiveMaxItemLevel,
      effectiveMaxExcellentOptions,
      oneWaySnapshot: true,
      allowOriginDbWriteBack: false,
      issuedAtMs: nowMs,
      expiresAtMs: nowMs + boundedTtl,
    },
  };
}

export function validateCharacterPassport(params: {
  state: CrossHostArenaPolicyState;
  passport: CharacterPassport;
  now?: Date;
}): PassportVerifyResult {
  if (!isCrossHostArenaActive(params.state)) {
    return { ok: false, status: 403, error: 'arena_disabled' };
  }
  if (!params.passport.oneWaySnapshot || params.passport.allowOriginDbWriteBack !== false) {
    return { ok: false, status: 403, error: 'writeback_forbidden' };
  }
  const nowMs = (params.now ?? new Date()).getTime();
  if (nowMs >= params.passport.expiresAtMs) {
    return { ok: false, status: 401, error: 'passport_expired' };
  }
  return { ok: true, passport: params.passport };
}
