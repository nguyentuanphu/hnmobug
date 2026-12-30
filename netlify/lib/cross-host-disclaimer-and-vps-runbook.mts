// HUB-110-CROSS-HOST-HOST-DISCLAIMER-AND-VPS-RUNBOOK: Mandatory first-time Host
// Disclaimer Consent Gate (EN + VI) before Cross-Host Arena opt-in, plus Dedicated
// Linux VPS Venue (--venue) operator config validator (public key ONLY, never private key).
import type { CrossHostArenaPolicyState } from './cross-host-arena-policy.mts';

export const HOST_DISCLAIMER_VERSION = '2026-12-30-v1';
const HOST_ID_RE = /^[0-9a-f]{16}$/;

export const HOST_DISCLAIMER_TEXT = {
  version: HOST_DISCLAIMER_VERSION,
  en: 'Cross-Host Giao Luu Arena is an optional as-is community feature (default OFF, removable anytime). Character passports are strictly 1-way read-only snapshots with zero write-back to your origin database. Hub enforces anti-cheat checks and reserves the right to revoke venue/host access.',
  vi: 'Đấu trường Giao Lưu Liên Máy Chủ là tính năng cộng đồng tùy chọn (mặc định TẮT, có thể gỡ bất cứ lúc nào). Hộ chiếu nhân vật chỉ là bản chụp 1 chiều chỉ đọc, tuyệt đối không ghi ngược vào cơ sở dữ liệu gốc. Hub áp dụng kiểm tra chống gian lận và có quyền thu hồi quyền tham gia.',
} as const;

export interface HostArenaDisclaimerConsent {
  hostId: string;
  accepted: true;
  consentVersion: string;
  acceptedAtUtc: string;
}

export type DisclaimerConsentResult =
  | { ok: true; consent: HostArenaDisclaimerConsent }
  | { ok: false; status: 400; error: 'invalid_host_id' | 'disclaimer_not_accepted' | 'version_mismatch' };

export type HostOptInCheckResult =
  | { ok: true; hostId: string; consentVersion: string }
  | {
      ok: false;
      status: 403;
      error:
        | 'hub_arena_disabled'
        | 'verified_google_login_required'
        | 'max_servers_per_google_account_exceeded'
        | 'disclaimer_consent_required';
    };

export interface VpsVenueOperatorConfig {
  systemdServiceName: string;
  isolatedPg16Db: boolean;
  cloudflareDnsOrTunnelConfigured: boolean;
  ufwFirewallEnabled: boolean;
  hubEd25519PublicKeyOnly: boolean;
  hasPrivateKeyOnVps: boolean;
}

export const VPS_VENUE_OPERATOR_CHECKLIST = [
  'Run dedicated Linux VPS venue with --venue under a hardened systemd service.',
  'Use an isolated PostgreSQL 16 database instance (never share origin host DBs).',
  'Front traffic with Cloudflare DNS + ufw firewall rules or cloudflared tunnel.',
  'Install Hub Ed25519 Public Key ONLY on the VPS (never deploy Hub or B1/B2 private keys).',
] as const;

export type VpsVenueValidationResult =
  | { ok: true; checklist: readonly string[] }
  | {
      ok: false;
      error:
        | 'private_key_forbidden_on_vps'
        | 'public_key_only_required'
        | 'isolated_pg16_required'
        | 'network_hardening_required'
        | 'invalid_systemd_service';
    };

export function recordHostArenaDisclaimerConsent(params: {
  rawHostId: string;
  acceptedCheckbox: boolean;
  consentVersion?: string;
  now?: Date;
}): DisclaimerConsentResult {
  const hostId = typeof params.rawHostId === 'string' ? params.rawHostId.trim().toLowerCase() : '';
  if (!HOST_ID_RE.test(hostId)) {
    return { ok: false, status: 400, error: 'invalid_host_id' };
  }
  if (params.acceptedCheckbox !== true) {
    return { ok: false, status: 400, error: 'disclaimer_not_accepted' };
  }
  const version = params.consentVersion ?? HOST_DISCLAIMER_VERSION;
  if (version !== HOST_DISCLAIMER_VERSION) {
    return { ok: false, status: 400, error: 'version_mismatch' };
  }
  return {
    ok: true,
    consent: {
      hostId,
      accepted: true,
      consentVersion: version,
      acceptedAtUtc: (params.now ?? new Date()).toISOString(),
    },
  };
}

export function canHostOptInToCrossHostArena(params: {
  hostId: string;
  consent: HostArenaDisclaimerConsent | null;
  arenaPolicy: CrossHostArenaPolicyState;
  googleAccountId?: string | null;
  googleEmailVerified?: boolean;
  linkedServersForGoogleAccount?: number;
}): HostOptInCheckResult {
  if (!params.arenaPolicy.enabled || params.arenaPolicy.hubMasterGateState === 'off') {
    return { ok: false, status: 403, error: 'hub_arena_disabled' };
  }
  const acct = typeof params.googleAccountId === 'string' ? params.googleAccountId.trim() : '';
  if (!acct || params.googleEmailVerified !== true) {
    return { ok: false, status: 403, error: 'verified_google_login_required' };
  }
  const maxServers = params.arenaPolicy.antiSpam?.maxServersPerGoogleAccount ?? 3;
  if (
    typeof params.linkedServersForGoogleAccount === 'number' &&
    params.linkedServersForGoogleAccount > maxServers
  ) {
    return { ok: false, status: 403, error: 'max_servers_per_google_account_exceeded' };
  }
  const hostId = params.hostId.trim().toLowerCase();
  if (
    !params.consent ||
    params.consent.hostId !== hostId ||
    params.consent.accepted !== true ||
    params.consent.consentVersion !== HOST_DISCLAIMER_VERSION
  ) {
    return { ok: false, status: 403, error: 'disclaimer_consent_required' };
  }
  return { ok: true, hostId, consentVersion: params.consent.consentVersion };
}

export function validateVpsVenueOperatorConfig(
  cfg: VpsVenueOperatorConfig,
): VpsVenueValidationResult {
  if (cfg.hasPrivateKeyOnVps) {
    return { ok: false, error: 'private_key_forbidden_on_vps' };
  }
  if (!cfg.hubEd25519PublicKeyOnly) {
    return { ok: false, error: 'public_key_only_required' };
  }
  if (!cfg.isolatedPg16Db) {
    return { ok: false, error: 'isolated_pg16_required' };
  }
  if (!cfg.cloudflareDnsOrTunnelConfigured && !cfg.ufwFirewallEnabled) {
    return { ok: false, error: 'network_hardening_required' };
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(cfg.systemdServiceName.trim())) {
    return { ok: false, error: 'invalid_systemd_service' };
  }
  return { ok: true, checklist: VPS_VENUE_OPERATOR_CHECKLIST };
}
