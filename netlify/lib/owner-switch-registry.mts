// HBX-AF-01: Canonical Master Hub Owner Switch Registry (6-Tab Console).
// Every switch defaults OFF (false) and fails closed. enforceFeatureGates stays strictly false.
// Supports CAS revision bump (409 conflict) and instant per-host override/revoke.

import { createPrivateKey, createPublicKey, randomBytes, sign as edSign, verify as edVerify } from 'node:crypto';
import { keyIdOf } from './keys.mts';
import { cleanMachine } from './report.mts';

export type ConsoleTabNumber = 1 | 2 | 3 | 4 | 5 | 6;

export interface OwnerSwitchDefinition {
  key: string;
  tab: ConsoleTabNumber;
  defaultValue: false;
  parked?: boolean;
  titleEn: string;
  titleVi: string;
  signingDomain: string;
}

export const OWNER_SWITCH_REGISTRY: readonly OwnerSwitchDefinition[] = [
  // Tab 1 — Releases & Rollout
  { key: 'communityLinks.masterEnabled', tab: 1, defaultValue: false, titleEn: 'Community Links', titleVi: 'Liên kết Cộng đồng', signingDomain: 'HNMO-BRAIN-MANIFEST-V2\n' },
  { key: 'site:whats-new-110', tab: 1, defaultValue: false, titleEn: "What's New 1.1.0 Page", titleVi: 'Trang Có gì mới 1.1.0', signingDomain: 'HNMO-BRAIN-MANIFEST-V2\n' },

  // Tab 2 — Features & Kill-Switches
  { key: 'remote-admin', tab: 2, defaultValue: false, titleEn: 'Remote Admin Relay', titleVi: 'Điều khiển Từ xa', signingDomain: 'HNMO-REMOTE-ADMIN-V1\n' },
  { key: 'hub-brain:mobile-host-dashboard', tab: 2, defaultValue: false, titleEn: 'Mobile Host Dashboard', titleVi: 'Bảng điều khiển Di động', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'liveEventsConfig.Enabled', tab: 2, defaultValue: false, titleEn: 'Live Events Stream', titleVi: 'Luồng Sự kiện Trực tiếp', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'multiSeasonAccountConfig.Enabled', tab: 2, defaultValue: false, titleEn: 'Multi-Season Account', titleVi: 'Tài khoản Đa Season', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'botsPresets.hub_pro_ai_gm_assistant', tab: 2, defaultValue: false, titleEn: 'Hub Pro AI GM Assistant', titleVi: 'Trợ lý AI GM Hub', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'crossHostArena', tab: 2, defaultValue: false, titleEn: 'Cross-Host Arena', titleVi: 'Đấu trường Liên-Server', signingDomain: 'HNMO-CROSS-HOST-PASSPORT-V1\n' },
  { key: 'classicPlus15TransparentEffect.enabled', tab: 2, defaultValue: false, titleEn: 'Classic +15 Transparent', titleVi: 'Hiệu ứng +15 Trong suốt', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'transmog.enabled', tab: 2, defaultValue: false, titleEn: 'Transmog Wardrobe', titleVi: 'Tủ đồ Thời trang', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'classic_097d_quirks', tab: 2, defaultValue: false, titleEn: 'Classic 0.97d Quirks', titleVi: 'Tùy chọn Classic 0.97d', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 's6_s9_quirks_and_rules', tab: 2, defaultValue: false, titleEn: 'S6.3 & S9 Quirks & Rules', titleVi: 'Quy tắc Tùy chỉnh S6.3 & S9', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'fun_lucky_dupe_mode', tab: 2, defaultValue: false, titleEn: 'Fun / Lucky x2 Mode', titleVi: 'Chế độ Vui / May Mắn x2', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'public_item_trail', tab: 2, defaultValue: false, titleEn: 'Public Item Trail (Soi Server)', titleVi: 'Soi Server / Tra cứu Vật phẩm', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'inspect_equipment', tab: 2, defaultValue: false, titleEn: 'Equipment Inspect', titleVi: 'Xem trang bị', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'events_table_reminders', tab: 2, defaultValue: false, titleEn: 'Events Table & Reminders', titleVi: 'Bảng & Nhắc lịch Sự kiện', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'autoplay_human_loop', tab: 2, defaultValue: false, titleEn: 'Human-Like AutoPlay Loop', titleVi: 'AutoPlay Giống Người Chơi', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'smart_bots_v2', tab: 2, defaultValue: false, titleEn: 'Smarter Bots v2', titleVi: 'Bot Thông Minh v2', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'mobile_afk_companion', tab: 2, defaultValue: false, titleEn: 'Mobile AFK Companion', titleVi: 'Mobile AFK Companion', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },

  // Tab 3 — Hub Studio & Content Packs
  { key: 'map-studio:enabled', tab: 3, defaultValue: false, titleEn: 'Hub Map Studio', titleVi: 'Map Studio Hub', signingDomain: 'HNMO-MAP-OVERRIDE-V1\n' },
  { key: 'custom:titles-and-crest-glow', tab: 3, defaultValue: false, titleEn: 'Custom Titles & Crest Glow', titleVi: 'Danh hiệu & Hào quang Guild', signingDomain: 'HNMO-CUSTOM-PACK-V1\n' },
  { key: 'custom:shader-tint-reskin', tab: 3, defaultValue: false, titleEn: 'Shader-Tint Reskin', titleVi: 'Đổi màu Shader', signingDomain: 'HNMO-CUSTOM-PACK-V1\n' },
  { key: 'custom:monster-invasion-builder', tab: 3, defaultValue: false, titleEn: 'Monster & Invasion Builder', titleVi: 'Thiết kế Boss & Xâm lăng', signingDomain: 'HNMO-CUSTOM-PACK-V1\n' },
  { key: 'custom:map-weather-festival', tab: 3, defaultValue: false, titleEn: 'Map Weather & Festival', titleVi: 'Thời tiết & Lễ hội', signingDomain: 'HNMO-CUSTOM-PACK-V1\n' },
  { key: 'custom:rank-badge-and-rings', tab: 3, defaultValue: false, titleEn: 'PvM Rank Badge & Rings', titleVi: 'Huy hiệu PvM & Nhẫn', signingDomain: 'HNMO-CUSTOM-PACK-V1\n' },
  { key: 'hub-brain:preset-library', tab: 3, defaultValue: false, titleEn: 'Hub Preset Library', titleVi: 'Thư viện Preset Hub', signingDomain: 'HNMO-BRAIN-MANIFEST-V2\n' },
  { key: 'hub-brain:cloud-brand-studio', tab: 3, defaultValue: false, titleEn: 'Cloud Brand Studio', titleVi: 'Cloud Brand Studio', signingDomain: 'HNMO-BRAND-PACK-V1\n' },
  { key: 'hub-brain:holiday-scheduler', tab: 3, defaultValue: false, titleEn: 'Holiday Scheduler', titleVi: 'Lịch Sự kiện Lễ hội', signingDomain: 'HNMO-SEASONAL-PACK-V1\n' },

  // Tab 4 — Referrals, Engagement & Public Directory
  { key: 'referral:host-program', tab: 4, defaultValue: false, titleEn: 'Host Referral Program', titleVi: 'Giới thiệu Host', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'verified-partner-badge', tab: 4, defaultValue: false, titleEn: 'Verified Partner Badge', titleVi: 'Huy hiệu Đối tác', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'featured-hub-listing', tab: 4, defaultValue: false, titleEn: 'Featured Hub Listing', titleVi: 'Hiển thị Nổi bật', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'cross-host-arena-priority', tab: 4, defaultValue: false, titleEn: 'Cross-Host Priority', titleVi: 'Ưu tiên Liên-Server', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'engagement:daily-quests-pass', tab: 4, defaultValue: false, titleEn: 'Daily Quests & Pass', titleVi: 'Nhiệm vụ ngày & Pass', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'engagement:off-store', tab: 4, defaultValue: false, titleEn: 'Offline Personal Store', titleVi: 'Cửa hàng Offline', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'engagement:weekly-rankings', tab: 4, defaultValue: false, titleEn: 'Weekly Rankings', titleVi: 'Bảng xếp hạng Tuần', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'hub-brain:public-directory', tab: 4, defaultValue: false, titleEn: 'Public Server Directory', titleVi: 'Danh sách Server Công khai', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },

  // Tab 5 — Security, Privacy, Alerts & Diagnostics
  { key: 'hub-brain:anticheat-reputation-feed', tab: 5, defaultValue: false, titleEn: 'Anti-Cheat Reputation Feed', titleVi: 'Bảng tin Chống gian lận', signingDomain: 'HNMO-REPUTATION-FEED-V1\n' },
  { key: 'hub-brain:smart-diagnostics', tab: 5, defaultValue: false, titleEn: 'Hub Smart Diagnostics', titleVi: 'Chẩn đoán Thông minh', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'hubBrainV2.worldHeatmapTelemetry', tab: 5, defaultValue: false, titleEn: 'World Heatmap Telemetry', titleVi: 'Bản đồ nhiệt Thế giới', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'ownerAlerts', tab: 5, defaultValue: false, titleEn: 'Owner Discord/Telegram Alerts', titleVi: 'Cảnh báo Discord/Telegram', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'privacyTermsLinePublic', tab: 5, defaultValue: false, titleEn: 'Privacy/Terms Public Gate', titleVi: 'Cổng Quyền riêng tư', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },

  // Tab 6 — Billing & Parked Gates
  { key: 'stripeEnabled', tab: 6, defaultValue: false, parked: true, titleEn: 'Stripe Billing', titleVi: 'Thanh toán Stripe', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'enforceFeatureGates', tab: 6, defaultValue: false, parked: true, titleEn: 'Enforce Paid Feature Gates', titleVi: 'Khóa Tính năng Trả phí', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
  { key: 'EMAIL_SIGN_IN', tab: 6, defaultValue: false, parked: true, titleEn: 'Email OTP Sign-In', titleVi: 'Đăng nhập Email OTP', signingDomain: 'HNMO-FEATURE-POLICY-V1\n' },
] as const;

export interface OwnerSwitchRegistryState {
  schemaVersion: 1;
  enforceFeatureGates: false;
  switches: Record<string, boolean>;
  hostOverrides: Record<string, Record<string, boolean>>;
  revokedHosts: string[];
  revision: number;
  updatedAtUtc: string;
}

export function defaultOwnerSwitchRegistryState(): OwnerSwitchRegistryState {
  const switches: Record<string, boolean> = {};
  for (const def of OWNER_SWITCH_REGISTRY) {
    switches[def.key] = false;
  }
  return {
    schemaVersion: 1,
    enforceFeatureGates: false,
    switches,
    hostOverrides: {},
    revokedHosts: [],
    revision: 0,
    updatedAtUtc: new Date(0).toISOString(),
  };
}

export function isOwnerSwitchEnabledForHost(
  state: OwnerSwitchRegistryState | null | undefined,
  switchKey: string,
  hostId?: string,
): boolean {
  if (!state || state.schemaVersion !== 1) return false;
  const def = OWNER_SWITCH_REGISTRY.find((d) => d.key === switchKey);
  if (!def) return false;
  if (def.parked && state.switches[switchKey] !== true) return false;

  const cleanHost = hostId ? cleanMachine(hostId) : null;
  if (cleanHost && state.revokedHosts.includes(cleanHost)) return false;
  if (state.switches[switchKey] !== true) return false;

  if (cleanHost && state.hostOverrides[cleanHost] && switchKey in state.hostOverrides[cleanHost]) {
    return state.hostOverrides[cleanHost][switchKey] === true;
  }
  return true;
}

export function updateOwnerSwitchRegistryCas(params: {
  current: OwnerSwitchRegistryState;
  expectedRevision: number;
  updates?: Record<string, boolean>;
  hostId?: string;
  hostOverrides?: Record<string, boolean>;
  revokeHostId?: string;
  now?: Date;
}):
  | { ok: true; state: OwnerSwitchRegistryState }
  | { ok: false; status: 400 | 409; error: 'revision_conflict' | 'unknown_switch_key' | 'parked_switch_locked' } {
  if (params.expectedRevision !== params.current.revision) {
    return { ok: false, status: 409, error: 'revision_conflict' };
  }

  const nextSwitches = { ...params.current.switches };
  if (params.updates) {
    for (const [k, v] of Object.entries(params.updates)) {
      const def = OWNER_SWITCH_REGISTRY.find((d) => d.key === k);
      if (!def) return { ok: false, status: 400, error: 'unknown_switch_key' };
      if (k === 'enforceFeatureGates' && v === true) {
        return { ok: false, status: 400, error: 'parked_switch_locked' };
      }
      nextSwitches[k] = v === true;
    }
  }

  const nextOverrides = { ...params.current.hostOverrides };
  if (params.hostId && params.hostOverrides) {
    const clean = cleanMachine(params.hostId);
    if (clean) {
      nextOverrides[clean] = {
        ...(nextOverrides[clean] ?? {}),
        ...params.hostOverrides,
      };
    }
  }

  const nextRevoked = new Set(params.current.revokedHosts);
  if (params.revokeHostId) {
    const clean = cleanMachine(params.revokeHostId);
    if (clean) nextRevoked.add(clean);
  }

  return {
    ok: true,
    state: {
      schemaVersion: 1,
      enforceFeatureGates: false,
      switches: nextSwitches,
      hostOverrides: nextOverrides,
      revokedHosts: [...nextRevoked],
      revision: params.current.revision + 1,
      updatedAtUtc: (params.now ?? new Date()).toISOString(),
    },
  };
}

/**
 * Row 105 (draft): one owner switch for ALL non-revoked hosts at once.
 * Sets `switches[switchKey]` and clears per-host overrides for `switchKey` by default
 * so every host follows the single global value immediately.
 */
export function applyGlobalSwitchForAllHosts(params: {
  current: OwnerSwitchRegistryState;
  expectedRevision: number;
  switchKey: string;
  enabled: boolean;
  clearHostOverrides?: boolean;
  now?: Date;
}):
  | { ok: true; state: OwnerSwitchRegistryState; clearedOverrides: number }
  | { ok: false; status: 400 | 409; error: 'revision_conflict' | 'unknown_switch_key' | 'parked_switch_locked' } {
  const base = updateOwnerSwitchRegistryCas({
    current: params.current,
    expectedRevision: params.expectedRevision,
    updates: { [params.switchKey]: params.enabled === true },
    now: params.now,
  });
  if (!base.ok) {
    return base;
  }

  let clearedOverrides = 0;
  const nextOverrides: Record<string, Record<string, boolean>> = {};
  const shouldClear = params.clearHostOverrides !== false;
  for (const [hostId, overrides] of Object.entries(base.state.hostOverrides)) {
    if (shouldClear && params.switchKey in overrides) {
      const copy = { ...overrides };
      delete copy[params.switchKey];
      clearedOverrides++;
      if (Object.keys(copy).length > 0) {
        nextOverrides[hostId] = copy;
      }
    } else {
      nextOverrides[hostId] = overrides;
    }
  }

  return {
    ok: true,
    state: {
      ...base.state,
      hostOverrides: nextOverrides,
    },
    clearedOverrides,
  };
}

// HMB-AF-01: Per-Host Ed25519 Test Grants (HNMO-FEATURE-POLICY-V1\n) & Hub-BLOCKED Lockdown
export const HMB_FEATURE_KEYS = [
  'autoplay_human_loop',
  'smart_bots_v2',
  'mobile_afk_companion',
] as const;
export type HmbFeatureKey = (typeof HMB_FEATURE_KEYS)[number];
export const HMB_FEATURE_POLICY_DOMAIN = 'HNMO-FEATURE-POLICY-V1\n';

export interface PerHostTestGrantPayload {
  schemaVersion: 1;
  domain: 'HNMO-FEATURE-POLICY-V1';
  hostId: string;
  featureKeys: HmbFeatureKey[];
  grantMode: 'test_grant';
  permanent: boolean;
  issuedAtUtc: string;
  expiresAtUtc: string;
  nonce: string;
  revision: number;
}

export interface SignedPerHostTestGrantEnvelope {
  schemaVersion: 1;
  domain: 'HNMO-FEATURE-POLICY-V1';
  kid: string;
  signatureBase64Url: string;
  payload: PerHostTestGrantPayload;
}

function canonicalGrantJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalGrantJson(v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalGrantJson(v)}`).join(',')}}`;
}

export function issuePerHostTestGrant(params: {
  hostId: string;
  featureKeys: readonly HmbFeatureKey[];
  permanent?: boolean;
  ttlSeconds?: number;
  revision: number;
  privateKeyPem: string;
  publicKeyPem: string;
  now?: Date;
}): { ok: true; envelope: SignedPerHostTestGrantEnvelope } | { ok: false; error: string } {
  const hostId = cleanMachine(params.hostId);
  if (!hostId || !/^[0-9a-f]{16}$/.test(hostId)) return { ok: false, error: 'invalid_host_id' };
  const validKeys = [...new Set(params.featureKeys)].filter((k): k is HmbFeatureKey =>
    (HMB_FEATURE_KEYS as readonly string[]).includes(k),
  );
  if (validKeys.length === 0) return { ok: false, error: 'empty_feature_keys' };
  if (!Number.isInteger(params.revision) || params.revision < 0) return { ok: false, error: 'invalid_revision' };

  const now = params.now ?? new Date();
  const permanent = params.permanent === true;
  const ttlSec = permanent ? 365 * 24 * 3600 : Math.max(60, Math.floor(params.ttlSeconds ?? 30 * 24 * 3600));
  const payload: PerHostTestGrantPayload = {
    schemaVersion: 1,
    domain: 'HNMO-FEATURE-POLICY-V1',
    hostId,
    featureKeys: validKeys,
    grantMode: 'test_grant',
    permanent,
    issuedAtUtc: now.toISOString(),
    expiresAtUtc: new Date(now.getTime() + ttlSec * 1000).toISOString(),
    nonce: `g_${randomBytes(8).toString('hex')}`,
    revision: params.revision,
  };

  const signingBytes = Buffer.concat([
    Buffer.from(HMB_FEATURE_POLICY_DOMAIN, 'utf8'),
    Buffer.from(canonicalGrantJson(payload), 'utf8'),
  ]);
  const signatureBase64Url = edSign(null, signingBytes, createPrivateKey(params.privateKeyPem)).toString('base64url');
  return {
    ok: true,
    envelope: {
      schemaVersion: 1,
      domain: 'HNMO-FEATURE-POLICY-V1',
      kid: keyIdOf(params.publicKeyPem),
      signatureBase64Url,
      payload,
    },
  };
}

export function verifyPerHostTestGrant(params: {
  envelope: SignedPerHostTestGrantEnvelope;
  publicKeyPem: string;
  expectedHostId: string;
  revokedHosts?: readonly string[];
  hubBlocked?: boolean;
  clockHighWaterUtc?: string | null;
  now?: Date;
}):
  | { ok: true; featureKeys: HmbFeatureKey[]; nextClockHighWaterUtc: string }
  | { ok: false; reason: string } {
  const hostId = cleanMachine(params.expectedHostId);
  if (!hostId || !/^[0-9a-f]{16}$/.test(hostId)) return { ok: false, reason: 'invalid_host_id' };
  if (params.hubBlocked === true || (params.revokedHosts ?? []).map((h) => h.toLowerCase()).includes(hostId)) {
    return { ok: false, reason: 'host_revoked_or_blocked' };
  }

  const env = params.envelope;
  if (!env || env.schemaVersion !== 1 || env.domain !== 'HNMO-FEATURE-POLICY-V1' || !env.payload) {
    return { ok: false, reason: 'invalid_envelope' };
  }
  if (env.kid !== keyIdOf(params.publicKeyPem)) {
    return { ok: false, reason: 'kid_mismatch' };
  }

  const signingBytes = Buffer.concat([
    Buffer.from(HMB_FEATURE_POLICY_DOMAIN, 'utf8'),
    Buffer.from(canonicalGrantJson(env.payload), 'utf8'),
  ]);
  const sigOk = edVerify(null, signingBytes, createPublicKey(params.publicKeyPem), Buffer.from(env.signatureBase64Url, 'base64url'));
  if (!sigOk) return { ok: false, reason: 'invalid_signature' };

  if (env.payload.hostId !== hostId) return { ok: false, reason: 'host_mismatch' };

  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const issuedMs = Date.parse(env.payload.issuedAtUtc);
  if (!Number.isFinite(issuedMs) || issuedMs > nowMs + 5 * 60_000) {
    return { ok: false, reason: 'future_issued_at' };
  }

  if (params.clockHighWaterUtc) {
    const hwmMs = Date.parse(params.clockHighWaterUtc);
    if (Number.isFinite(hwmMs) && nowMs < hwmMs) {
      return { ok: false, reason: 'clock_rollback_detected' };
    }
  }

  if (!env.payload.permanent) {
    const expMs = Date.parse(env.payload.expiresAtUtc);
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      return { ok: false, reason: 'grant_expired' };
    }
  }

  const featureKeys = (env.payload.featureKeys ?? []).filter((k): k is HmbFeatureKey =>
    (HMB_FEATURE_KEYS as readonly string[]).includes(k),
  );
  const hwmPrev = params.clockHighWaterUtc ? Date.parse(params.clockHighWaterUtc) : 0;
  const nextClockHighWaterUtc = new Date(Math.max(nowMs, Number.isFinite(hwmPrev) ? hwmPrev : 0)).toISOString();
  return { ok: true, featureKeys, nextClockHighWaterUtc };
}

export function evaluateHostHmbEntitlements(params: {
  hostId: string;
  registryState: OwnerSwitchRegistryState;
  hubBlocked?: boolean;
  testGrantEnvelope?: SignedPerHostTestGrantEnvelope | null;
  publicKeyPem?: string;
  clockHighWaterUtc?: string | null;
  referralUnlocks?: readonly HmbFeatureKey[];
  now?: Date;
}): {
  lockedDown: boolean;
  gameServerAllowed: boolean;
  localAdminPanelAllowed: boolean;
  remoteAdminAllowed: boolean;
  unlocked: Record<HmbFeatureKey, boolean>;
} {
  const hostId = cleanMachine(params.hostId) ?? '';
  const isRevoked =
    params.hubBlocked === true ||
    !hostId ||
    params.registryState.revokedHosts.map((h) => h.toLowerCase()).includes(hostId);

  if (isRevoked) {
    return {
      lockedDown: true,
      gameServerAllowed: false,
      localAdminPanelAllowed: false,
      remoteAdminAllowed: false,
      unlocked: {
        autoplay_human_loop: false,
        smart_bots_v2: false,
        mobile_afk_companion: false,
      },
    };
  }

  const grantSet = new Set<HmbFeatureKey>();
  if (params.testGrantEnvelope && params.publicKeyPem) {
    const verified = verifyPerHostTestGrant({
      envelope: params.testGrantEnvelope,
      publicKeyPem: params.publicKeyPem,
      expectedHostId: hostId,
      revokedHosts: params.registryState.revokedHosts,
      hubBlocked: params.hubBlocked,
      clockHighWaterUtc: params.clockHighWaterUtc,
      now: params.now,
    });
    if (verified.ok) {
      for (const k of verified.featureKeys) grantSet.add(k);
    }
  }

  const refSet = new Set<HmbFeatureKey>(params.referralUnlocks ?? []);
  const overrides = params.registryState.hostOverrides[hostId] ?? {};

  const unlocked = {
    autoplay_human_loop: Boolean(
      params.registryState.switches.autoplay_human_loop ||
        overrides.autoplay_human_loop ||
        grantSet.has('autoplay_human_loop') ||
        refSet.has('autoplay_human_loop'),
    ),
    smart_bots_v2: Boolean(
      params.registryState.switches.smart_bots_v2 ||
        overrides.smart_bots_v2 ||
        grantSet.has('smart_bots_v2') ||
        refSet.has('smart_bots_v2'),
    ),
    mobile_afk_companion: Boolean(
      params.registryState.switches.mobile_afk_companion ||
        overrides.mobile_afk_companion ||
        grantSet.has('mobile_afk_companion') ||
        refSet.has('mobile_afk_companion'),
    ),
  };

  return {
    lockedDown: false,
    gameServerAllowed: true,
    localAdminPanelAllowed: true,
    remoteAdminAllowed: true,
    unlocked,
  };
}
