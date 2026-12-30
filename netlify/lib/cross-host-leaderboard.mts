// HUB-110-CROSS-HOST-LEADERBOARD-AND-VOUCHER: Display-only Cross-Host Leaderboard
// ingestion/read module + optional Origin-Decided Title Voucher (originHostDecidesGrant: true,
// forcesItemsOrPower: false, writeBackToOriginDb: false) aligned to cross-host-venue-policy.schema.json.
import { randomUUID } from 'node:crypto';
import {
  isCrossHostArenaActive,
  type ArenaBalanceMode,
  type ArenaVenueKind,
  type CrossHostArenaPolicyState,
} from './cross-host-arena-policy.mts';

const KEY_ID_RE = /^[0-9a-f]{16}$/;
const MAX_MATCH_HISTORY = 500;
export const DEFAULT_VOUCHER_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface MatchParticipantResult {
  displayName: string;
  hostTag: string;
  classCode: string;
  outcome: 'win' | 'loss' | 'draw';
  score: number;
}

export interface CrossHostMatchResult {
  schemaVersion: 1;
  matchId: string;
  nonce: string;
  venueId: string;
  venueType: ArenaVenueKind;
  rulesMode: ArenaBalanceMode;
  matchFormat: string;
  startedAtUtc: string;
  endedAtUtc: string;
  durationSeconds: number;
  displayOnly: true;
  disclaimer: string;
  disputedFlag: boolean;
  participants: readonly MatchParticipantResult[];
  signatureDomain: string;
  venueKid: string;
  venueSignature: string;
}

export interface LeaderboardStanding {
  displayName: string;
  hostTag: string;
  wins: number;
  losses: number;
  draws: number;
  matches: number;
  winRate: number;
}

export interface CrossHostLeaderboardStore {
  matches: CrossHostMatchResult[];
  seenNonces: string[];
}

export interface TitleRewardVoucher {
  schemaVersion: 1;
  voucherId: string;
  matchId: string;
  passportId: string;
  recipientDisplayName: string;
  recipientHostTag: string;
  awardedTier: 'champion' | 'finalist' | 'participant';
  suggestedTitleCode: string;
  originHostDecidesGrant: true;
  forcesItemsOrPower: false;
  writeBackToOriginDb: false;
  issuedAtUtc: string;
  expiresAtUtc: string;
  signatureDomain: 'HNMO-CROSS-HOST-VOUCHER-V1';
  hubKid: string;
}

export type MatchIngestResult =
  | { ok: true; store: CrossHostLeaderboardStore }
  | {
      ok: false;
      status: 400 | 403 | 409;
      error:
        | 'arena_disabled'
        | 'display_only_required'
        | 'venue_not_found_or_unapproved'
        | 'venue_type_mismatch'
        | 'invalid_venue_signature'
        | 'duplicate_match_or_nonce';
    };

export type VoucherIssueResult =
  | { ok: true; voucher: TitleRewardVoucher }
  | {
      ok: false;
      status: 400 | 403;
      error:
        | 'arena_disabled'
        | 'invalid_hub_kid'
        | 'match_not_found_or_disputed'
        | 'recipient_not_in_match';
    };

export function createCrossHostLeaderboardStore(): CrossHostLeaderboardStore {
  return { matches: [], seenNonces: [] };
}

export function ingestCrossHostMatchResult(params: {
  policy: CrossHostArenaPolicyState;
  store: CrossHostLeaderboardStore;
  result: CrossHostMatchResult;
}): MatchIngestResult {
  const { policy, store, result } = params;
  if (!isCrossHostArenaActive(policy)) {
    return { ok: false, status: 403, error: 'arena_disabled' };
  }
  if (result.displayOnly !== true) {
    return { ok: false, status: 400, error: 'display_only_required' };
  }
  const venue = policy.venues.find(
    (v) => v.venueId === result.venueId && v.verified && v.ownerApproved,
  );
  if (!venue) {
    return { ok: false, status: 403, error: 'venue_not_found_or_unapproved' };
  }
  if (venue.kind !== result.venueType) {
    return { ok: false, status: 400, error: 'venue_type_mismatch' };
  }
  if (!KEY_ID_RE.test(result.venueKid) || !result.venueSignature.trim()) {
    return { ok: false, status: 403, error: 'invalid_venue_signature' };
  }
  if (
    store.seenNonces.includes(result.nonce) ||
    store.matches.some((m) => m.matchId === result.matchId)
  ) {
    return { ok: false, status: 409, error: 'duplicate_match_or_nonce' };
  }

  return {
    ok: true,
    store: {
      matches: [...store.matches, result].slice(-MAX_MATCH_HISTORY),
      seenNonces: [...store.seenNonces, result.nonce].slice(-MAX_MATCH_HISTORY),
    },
  };
}

export function getCrossHostLeaderboard(
  store: CrossHostLeaderboardStore,
  limit = 50,
): LeaderboardStanding[] {
  const byPlayer = new Map<string, LeaderboardStanding>();
  for (const match of store.matches) {
    if (match.disputedFlag) continue;
    for (const p of match.participants) {
      const key = `${p.hostTag}::${p.displayName}`;
      const existing = byPlayer.get(key) ?? {
        displayName: p.displayName,
        hostTag: p.hostTag,
        wins: 0,
        losses: 0,
        draws: 0,
        matches: 0,
        winRate: 0,
      };
      existing.matches += 1;
      if (p.outcome === 'win') existing.wins += 1;
      else if (p.outcome === 'loss') existing.losses += 1;
      else existing.draws += 1;
      existing.winRate = existing.matches > 0 ? Number((existing.wins / existing.matches).toFixed(4)) : 0;
      byPlayer.set(key, existing);
    }
  }

  return Array.from(byPlayer.values())
    .sort((a, b) => b.wins - a.wins || b.winRate - a.winRate || b.matches - a.matches)
    .slice(0, Math.max(1, limit));
}

export function issueOriginDecidedTitleVoucher(params: {
  policy: CrossHostArenaPolicyState;
  store: CrossHostLeaderboardStore;
  matchId: string;
  passportId: string;
  recipientDisplayName: string;
  recipientHostTag: string;
  awardedTier: 'champion' | 'finalist' | 'participant';
  suggestedTitleCode: string;
  hubKid: string;
  ttlMs?: number;
  now?: Date;
}): VoucherIssueResult {
  if (!isCrossHostArenaActive(params.policy)) {
    return { ok: false, status: 403, error: 'arena_disabled' };
  }
  if (!KEY_ID_RE.test(params.hubKid)) {
    return { ok: false, status: 400, error: 'invalid_hub_kid' };
  }
  const match = params.store.matches.find((m) => m.matchId === params.matchId && !m.disputedFlag);
  if (!match) {
    return { ok: false, status: 403, error: 'match_not_found_or_disputed' };
  }
  const found = match.participants.some(
    (p) => p.displayName === params.recipientDisplayName && p.hostTag === params.recipientHostTag,
  );
  if (!found) {
    return { ok: false, status: 400, error: 'recipient_not_in_match' };
  }

  const nowMs = (params.now ?? new Date()).getTime();
  const ttlMs = Math.max(60_000, Math.min(params.ttlMs ?? DEFAULT_VOUCHER_TTL_MS, DEFAULT_VOUCHER_TTL_MS));
  return {
    ok: true,
    voucher: {
      schemaVersion: 1,
      voucherId: randomUUID(),
      matchId: match.matchId,
      passportId: params.passportId,
      recipientDisplayName: params.recipientDisplayName,
      recipientHostTag: params.recipientHostTag,
      awardedTier: params.awardedTier,
      suggestedTitleCode: params.suggestedTitleCode,
      originHostDecidesGrant: true,
      forcesItemsOrPower: false,
      writeBackToOriginDb: false,
      issuedAtUtc: new Date(nowMs).toISOString(),
      expiresAtUtc: new Date(nowMs + ttlMs).toISOString(),
      signatureDomain: 'HNMO-CROSS-HOST-VOUCHER-V1',
      hubKid: params.hubKid,
    },
  };
}
