// HBX-AF-01: Canonical Master Hub Owner Switch Registry (6-Tab Console).
// Every switch defaults OFF (false) and fails closed. enforceFeatureGates stays strictly false.
// Supports CAS revision bump (409 conflict) and instant per-host override/revoke.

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
