// Owner-locked Hub remote feature switch, emergency global kill-switch, per-host overrides, and Ed25519 signed policy.
// Exact state semantics (owner, 16 Dec 2026):
//   - Commercial switch `enforceFeatureGates` defaults OFF (`false`): all catalog features default ON, AND all shop add-ons
//     (`addon: 'feature'`) tied to them are hidden/rejected so nobody pays for free features.
//   - Independent Emergency Kill-Switch (`globalDisable`) & per-host overrides (`hostOverrides[machine]`) ALWAYS apply
//     even while `enforceFeatureGates` is OFF; killing a feature globally also hides any shop add-on tied to it.
import {
  clearCorruptEarnedAlert,
  evaluateEarnedReferralGifts,
  hashGoogleAccountId,
  isEarnedGiftActive,
  migrateLegacyMachineEarnedGifts,
  persistEarnedAccountGifts,
  readEarnedAccountGifts,
  readReferralStepsFromStore,
  recordCorruptEarnedAlert,
  type ReferralEarnedGiftRecord,
} from './referral-steps.mts';
import { developerRules, hostRulesFor, isEmptySwitches, normalizeHostRules, TEST_BOTS_FEATURE_ID, type HostKind, type HostRulesConfig, type HostSwitches, type SignedHostRules } from './host-rules.mts';
import { ensureLicenceKey, type MachineMark, type Store } from './hub.mts';
import { mergeFeatureIds, normalizeFeatureIds, privatePem, signPayload, VALID_SEASONS, type Season } from './keys.mts';
import { mutate } from './ledger.mts';
import { readLimits } from './limits.mts';
import { verifyWithPems } from './license.mts';
import { cleanMachine } from './report.mts';

const REFERRAL_TIMEGATE_RECORDS_STORE_KEY = 'referral/timegate-records-v1';

export const FEATURE_POLICY_DOMAIN = 'HNMO-FEATURE-POLICY-V1\n';
export const FEATURE_POLICY_TTL_DAYS = 14;
export const SEASON_SWITCH_AUDIT_KEY = 'audit/season-switches';
export const MAX_SEASON_SWITCH_AUDIT = 100;
export const MAX_PENDING_SEASON_AUDIT = 20;
export const MAX_PENDING_SEASON_AUDIT_BYTES = 64 * 1024;
export const MAX_SEASON_REASON_LENGTH = 300;
export const MAX_SEASON_MACHINE_IDS = 500;
export const SIGNED_SEASON_ACTOR = 'owner';
export const GENERIC_RESTRICTED_REASON_EN = 'This realm is temporarily unavailable.';
export const GENERIC_RESTRICTED_REASON_VI = 'Season này tạm thời không khả dụng.';
const FEATURES_CONFIG_KEY = 'config/features';
const DAY_MS = 24 * 3600 * 1000;
const VALID_SEASON_SET = new Set<string>(VALID_SEASONS);
const ISO_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const RAW_MACHINE_ID_RE = /^[0-9a-f]{8,32}$/i;
const UNSAFE_REASON_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069]/g;

export type SeasonSwitchMode = 'turn-off' | 'emergency-stop';
export type SeasonSwitchScope = 'global' | 'hosts';
export type SeasonSwitchAction = SeasonSwitchMode | 'turn-on';

export interface SeasonSwitchRule {
  season: Season;
  mode: SeasonSwitchMode;
  scope: SeasonSwitchScope;
  /** Sorted lowercase hex machine IDs when `scope === 'hosts'`; always `[]` when `scope === 'global'`. */
  machineIds: string[];
  reasonEn: string;
  reasonVi: string;
  /** Optional canonical UTC ISO-8601 expiry timestamp (`...Z`), or `null` for indefinite. */
  until: string | null;
  updatedAt: string;
  /** Owner-only audit actor (console trusted device ID). Never sent verbatim to game hosts. */
  updatedBy: string;
}

export interface SignedSeasonSwitch {
  season: Season;
  mode: SeasonSwitchMode;
  /** Convenience mirror guaranteed to equal `mode === 'emergency-stop'`. */
  emergencyStop: boolean;
  scope: SeasonSwitchScope;
  /** Always `[]` for `global`; strictly `[recipientMachineId]` for `hosts` (never leaks other hosts' IDs). */
  machineIds: string[];
  reasonEn: string;
  reasonVi: string;
  until: string | null;
  updatedAt: string;
  updatedBy: string;
}

export interface SeasonSwitchAuditEntry {
  timestamp: string;
  deviceId: string;
  season: Season;
  action: SeasonSwitchAction;
  revision: number;
  before: SeasonSwitchRule | null;
  after: SeasonSwitchRule | null;
}

export interface ConsoleSeasonEntry {
  season: Season;
  active: boolean;
  expired: boolean;
  rule: SeasonSwitchRule | null;
}

export interface FeatureMeta {
  id: string;
  name: { en: string; vi: string };
  summary: { en: string; vi: string };
  defaultOff?: boolean;
}

export const FEATURE_CATALOG: readonly FeatureMeta[] = [
  {
    id: 'payments-vip',
    name: { en: 'Commercial Payment & VIP Pack', vi: 'Thanh toán & VIP thương mại' },
    summary: { en: 'Real-money VietQR / PayOS / Stripe top-ups, milestones, VIP packages', vi: 'Nạp tiền VietQR / PayOS / Stripe thật, mốc nạp, gói VIP' },
  },
  {
    id: 'ultimate-autoplay',
    name: { en: 'Ultimate Autoplay Pro (Alt+Z)', vi: 'Tự đánh nâng cao Pro (Alt+Z)' },
    summary: { en: 'Advanced recovery, return-to-spot, party rejoin, boss alerts, VIP gates', vi: 'Hồi phục an toàn, quay lại bãi, vào lại party, cảnh báo boss, khóa VIP' },
  },
  {
    id: 'studio-content',
    name: { en: 'Studio Custom Content Pack', vi: 'Studio tùy chỉnh nội dung' },
    summary: { en: '3D World Editor, 2D Spawn Editor, Terrain Editor, Item Glow, Import Server', vi: 'Sửa bản đồ 3D/2D, địa hình, hào quang vật phẩm, nhập server cũ' },
  },
  {
    id: 'scale-bots',
    name: { en: 'Scale Bots & Ecosystem AI', vi: 'Hệ sinh thái Bot quy mô lớn' },
    summary: { en: '20–200+ concurrent AI bots, automated progression, event simulation', vi: '20–200+ bot cùng lúc, tự cày cấp, mô phỏng sự kiện & kinh tế' },
  },
  {
    id: 'enterprise-security',
    name: { en: 'Enterprise Anti-Dupe & Shield Ops', vi: 'Chống dupe, DDoS Shield & Vận hành' },
    summary: { en: 'Item Trace, Duplicate Freeze, strict Anti-Cheat, HNMO Shield, RBAC, Multi-World, HA', vi: 'Truy vết vật phẩm, khóa dupe, Anti-Cheat chặt, Shield, phân quyền GM, HA' },
  },
  {
    id: 'whitelabel-classic',
    name: { en: 'White-Label Clients & Classic 0.97d', vi: 'Client riêng & Classic 0.97d' },
    summary: { en: 'Branded PC/Android/iOS apps, Auto-Tunnel, standalone Classic 0.97d realm', vi: 'App Android/iOS/PC thương hiệu riêng, Auto-Tunnel, server Classic 0.97d' },
  },
  {
    id: 'directory',
    name: { en: 'Public Server Directory & /j Links', vi: 'Danh sách server công khai & /j' },
    summary: { en: 'Opt-in hnmo.au/directory listing and hnmo.au/j/... join redirects', vi: 'Đăng ký danh sách công khai hnmo.au/directory và link rút gọn hnmo.au/j/...' },
  },
];

export const DEFAULT_OFF_FEATURE_CATALOG: readonly FeatureMeta[] = [
  {
    id: 'engagement:daily-quests-pass',
    name: { en: 'Daily Quests & Pass (1.1.0)', vi: 'Nhiệm vụ ngày & Pass (1.1.0)' },
    summary: { en: 'Opt-in daily quest & pass progression (default OFF until owner-enabled)', vi: 'Tiến trình nhiệm vụ ngày & Pass tùy chọn (mặc định TẮT cho đến khi bật)' },
    defaultOff: true,
  },
  {
    id: 'engagement:off-store',
    name: { en: 'Offline Personal Store (1.1.0)', vi: 'Cửa hàng cá nhân Offline (1.1.0)' },
    summary: { en: 'Opt-in offline personal store (default OFF until owner-enabled)', vi: 'Cửa hàng cá nhân offline tùy chọn (mặc định TẮT cho đến khi bật)' },
    defaultOff: true,
  },
  {
    id: 'engagement:weekly-rankings',
    name: { en: 'Weekly Rankings (1.1.0)', vi: 'Bảng xếp hạng tuần (1.1.0)' },
    summary: { en: 'Opt-in weekly leaderboard rankings (default OFF until owner-enabled)', vi: 'Bảng xếp hạng tuần tùy chọn (mặc định TẮT cho đến khi bật)' },
    defaultOff: true,
  },
  {
    id: 'referral:host-program',
    name: { en: 'Host Referral Exclusive-Unlock Program (1.1.1)', vi: 'Chương trình Giới thiệu Host (1.1.1)' },
    summary: { en: 'Opt-in host referral exclusive unlocks (default OFF until owner-enabled)', vi: 'Mở khóa độc quyền khi giới thiệu Host (mặc định TẮT cho đến khi bật)' },
    defaultOff: true,
  },
  {
    id: 'hub-brain:preset-library',
    name: { en: 'Hub Preset Library', vi: 'Thư viện Preset Hub' },
    summary: { en: 'Ed25519-signed preset packs (default OFF)', vi: 'Gói preset ký số Ed25519 (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'hub-brain:cloud-brand-studio',
    name: { en: 'Cloud Brand Studio', vi: 'Cloud Brand Studio' },
    summary: { en: 'Signed brand pack uploader & optimizer (default OFF)', vi: 'Tải lên và tối ưu gói thương hiệu ký số (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'hub-brain:public-directory',
    name: { en: 'Public Server Directory', vi: 'Danh sách Server Công khai' },
    summary: { en: 'Double opt-in hnmo.au/servers listing (default OFF)', vi: 'Danh sách công khai hnmo.au/servers (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'hub-brain:anticheat-reputation-feed',
    name: { en: 'Global Anti-Cheat Reputation Feed', vi: 'Bảng Tin Tín Nhiệm Chống Gian Lận' },
    summary: { en: 'Signed anonymized reputation advisory feed (default OFF)', vi: 'Bảng tin tín nhiệm ẩn danh ký số (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'hub-brain:smart-diagnostics',
    name: { en: 'Hub Smart Diagnostics', vi: 'Chẩn Đoán Thông Minh Hub' },
    summary: { en: 'On-demand redacted < 10 KB diagnostics & health score (default OFF)', vi: 'Chẩn đoán ẩn danh < 10 KB theo yêu cầu (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'hub-brain:holiday-scheduler',
    name: { en: 'Holiday & Seasonal Scheduler', vi: 'Lịch Sự Kiện Lễ Hội' },
    summary: { en: 'Signed seasonal/holiday preset packs (default OFF)', vi: 'Gói sự kiện lễ hội ký số (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'hub-brain:mobile-host-dashboard',
    name: { en: 'Mobile Host Dashboard Relay', vi: 'Bảng Điều Khiển Di Động' },
    summary: { en: 'Mobile host remote relay actions (default OFF)', vi: 'Điều khiển từ xa trên di động (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'map-studio:enabled',
    name: { en: 'Hub-Hosted Map Studio', vi: 'Map Studio trên Hub' },
    summary: { en: 'Ed25519-signed map overrides (default OFF until Tier 2 or owner-enabled)', vi: 'Gói chỉnh sửa bản đồ ký Ed25519 (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'custom:titles-and-crest-glow',
    name: { en: 'Custom Titles & Guild Crest Glow', vi: 'Danh hiệu & Hào quang Guild' },
    summary: { en: 'Signed overhead titles & guild crest glow (default OFF)', vi: 'Danh hiệu & hào quang Guild ký số (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'custom:shader-tint-reskin',
    name: { en: 'Shader-Tint Item & Wing Reskin', vi: 'Đổi màu Shader Vật phẩm & Cánh' },
    summary: { en: 'Config-only shader tint reskins < 5 KB (default OFF)', vi: 'Đổi màu shader < 5 KB (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'custom:monster-invasion-builder',
    name: { en: 'Custom Monster & Invasion Builder', vi: 'Thiết kế Boss & Xâm lăng' },
    summary: { en: 'Signed server-authoritative custom invasions (default OFF)', vi: 'Quái & sự kiện xâm lăng ký số (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'custom:map-weather-festival',
    name: { en: 'Map Weather & Festival Mode', vi: 'Thời tiết & Lễ hội Bản đồ' },
    summary: { en: 'Client weather & festival VFX overrides (default OFF)', vi: 'Hiệu ứng thời tiết & lễ hội (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'custom:rank-badge-and-rings',
    name: { en: 'PvM Rank Badge & Fun Transform Rings', vi: 'Huy hiệu PvM & Nhẫn Biến hình' },
    summary: { en: 'PvM-only rank badges & safezone fun transform rings (default OFF)', vi: 'Huy hiệu PvM & nhẫn biến hình (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'dev-qa:bot-studio',
    name: { en: 'Dev/QA Client Bot Studio', vi: 'Studio Bot Dev/QA' },
    summary: { en: 'Ed25519-leased Dev/QA client bot runner & private reports (default OFF)', vi: 'Chạy bot QA/Dev ký số Ed25519 & báo cáo riêng tư (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'inspect_equipment',
    name: { en: 'Player Equipment Inspect (1.1.0)', vi: 'Xem Trang Bị Người Chơi (1.1.0)' },
    summary: { en: 'Right-click / /inspect equipment modal with player privacy opt-out (default OFF)', vi: 'Xem trang bị qua chuột phải hoặc /inspect có ẩn riêng tư (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'events_table_reminders',
    name: { en: 'Events Table & Reminders (1.1.0)', vi: 'Bảng Sự Kiện & Nhắc Lịch (1.1.0)' },
    summary: { en: 'Live event timetable HUD with 5m/1m pre-event reminders (default OFF)', vi: 'Bảng lịch sự kiện & nhắc trước 5 phút/1 phút (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'classic_097d_quirks',
    name: { en: 'Classic 0.97d Quirks (1.1.0)', vi: 'Tùy chọn Classic 0.97d Cổ điển (1.1.0)' },
    summary: { en: 'Opt-in 6 Classic 0.97d quirks toggles (default OFF)', vi: '6 tùy chọn hành vi Classic 0.97d cổ điển (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 's6_s9_quirks_and_rules',
    name: { en: 'S6.3 & S9 Quirks & Custom Rules (1.1.0)', vi: 'Quy tắc Tùy chỉnh S6.3 & S9 (1.1.0)' },
    summary: { en: 'Opt-in 10 S6.3/S9 combat & item custom rules (default OFF)', vi: '10 tùy chọn chiến đấu & vật phẩm S6.3/S9 (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'fun_lucky_dupe_mode',
    name: { en: 'Fun / Lucky x2 Mode (1.1.0)', vi: 'Chế độ Vui / May Mắn x2 (1.1.0)' },
    summary: { en: 'Opt-in Lucky x2 / GM /dup with FunCloneTag & purge (default OFF)', vi: 'Nhân đôi may mắn /dup gắn thẻ FunCloneTag & dọn sạch (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'public_item_trail',
    name: { en: 'Public Item Trail / Soi Server (1.1.0)', vi: 'Tra cứu Vật phẩm Công khai / Soi Server (1.1.0)' },
    summary: { en: 'Opt-in public high-value item trail & provenance (default OFF)', vi: 'Tra cứu lịch sử & nguồn gốc vật phẩm công khai (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'autoplay_human_loop',
    name: { en: 'Human-Like AutoPlay Loop (1.1.0)', vi: 'AutoPlay Giống Người (1.1.0)' },
    summary: { en: 'Human-like AutoPlay loop: auto-reset, auto-stat, map progression, anti-PK (default OFF)', vi: 'Tự đánh giống người: tự reset, cộng điểm, chuyển map, tránh PK (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'smart_bots_v2',
    name: { en: 'Smart Bots v2 (1.1.0)', vi: 'Bot Thông minh v2 (1.1.0)' },
    summary: { en: 'Yield-to-player smart bots with dynamic population & natural cycle (default OFF)', vi: 'Bot thông minh nhường bãi, điều chỉnh số lượng và chu kỳ tự nhiên (mặc định TẮT)' },
    defaultOff: true,
  },
  {
    id: 'mobile_afk_companion',
    name: { en: 'Mobile AFK Companion (1.1.0)', vi: 'Trợ lý AFK Di động (1.1.0)' },
    summary: { en: 'Zero-3D mobile AFK status, loot feed & 4 quick actions (default OFF)', vi: 'Theo dõi AFK di động siêu nhẹ, vật phẩm & 4 thao tác nhanh (mặc định TẮT)' },
    defaultOff: true,
  },
];

export const HMB_SWITCH_KEYS = ['autoplay_human_loop', 'smart_bots_v2', 'mobile_afk_companion'] as const;

export const ALL_CATALOG_FEATURE_IDS = FEATURE_CATALOG.map((f) => f.id);
export const DEFAULT_ON_CATALOG_FEATURE_IDS = ALL_CATALOG_FEATURE_IDS;
export const DEFAULT_OFF_CATALOG_FEATURE_IDS = DEFAULT_OFF_FEATURE_CATALOG.map((f) => f.id);
export const ALL_REGISTERED_FEATURE_IDS = [...ALL_CATALOG_FEATURE_IDS, ...DEFAULT_OFF_CATALOG_FEATURE_IDS];

export interface HostFeatureOverride {
  disable?: string[];
  enable?: string[];
  note?: string;
  updatedAt?: string;
}

export interface HostFeatureGrantEntry {
  featureKey: string;
  permanent: boolean;
  expiresAtUtc: string | null;
  issuedAtUtc: string;
}

export interface HostTimedGrant {
  hostId: string;
  featureKeys: string[];
  permanent: boolean;
  expiresAtUtc: string | null;
  issuedAtUtc: string;
  perFeature?: Record<string, HostFeatureGrantEntry>;
}

export interface FeaturePolicyConfig {
  enforceFeatureGates: boolean;
  globalDisable: string[];
  globalEnable?: string[];
  hostOverrides: Record<string, HostFeatureOverride>;
  hostGrants?: Record<string, HostTimedGrant>;
  seasonSwitches: Partial<Record<Season, SeasonSwitchRule>>;
  /** What hosts without and with a Google account may use, and single hosts. */
  hostRules: HostRulesConfig;
  revision: number;
  updatedAt: string | null;
}

export interface FeatureEvaluation {
  enforceFeatureGates: boolean;
  globalDisable: string[];
  enabledFeatures: string[];
  disabledFeatures: string[];
}

export interface SignedFeaturePolicy extends FeatureEvaluation {
  version: 1;
  machine: string;
  revision: number;
  issuedAt: string;
  expiresAt: string;
  /** Active (non-expired) season switches affecting this host only; `[]` when none. Optional when verifying pre-i335 policies. */
  seasonSwitches?: SignedSeasonSwitch[];
  /**
   * The owner's "One folder per computer" switch. HNMO 1.0.8 lets more folders run only when this is signed as false;
   * the unsigned `limits.enforce` beside it is for older servers. Optional when verifying older policies.
   */
  folderLimitEnforced?: boolean;
  /** One of the developer's own computers: no folder limit there, whatever the switch says. Left out for every other host. */
  developerMachine?: boolean;
  /** The switched functions and limits for this host (HNMO 1.0.9); left out when nothing is switched. */
  hostRules?: SignedHostRules;
  /** Active timed feature expiries (UTC ISO) for offline verification, keyed by featureId. */
  featureExpiries?: Record<string, string>;
  /** Base64 UTF-8 JSON of the signed claims above (omitted only if no hub licence key exists yet). */
  payload?: string;
  /** Base64 Ed25519 signature over `HNMO-FEATURE-POLICY-V1\n` + payload UTF-8 bytes. */
  signature?: string;
}

export const DEFAULT_FEATURE_POLICY: FeaturePolicyConfig = {
  enforceFeatureGates: false,
  globalDisable: [],
  globalEnable: [],
  hostOverrides: {},
  hostGrants: {},
  seasonSwitches: {},
  hostRules: normalizeHostRules(null),
  revision: 0,
  updatedAt: null,
};

const cleanNote = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, 160);
  return trimmed || undefined;
};

const cleanRawMachineId = (value: unknown): string | null =>
  typeof value === 'string' && RAW_MACHINE_ID_RE.test(value) ? value.toLowerCase() : null;

const cleanActor = (value: unknown): string => {
  if (typeof value !== 'string') return 'unknown';
  const cleaned = value.replace(UNSAFE_REASON_CHARS_RE, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return cleaned || 'unknown';
};

const cleanSeasonReason = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(UNSAFE_REASON_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > MAX_SEASON_REASON_LENGTH) return null;
  return cleaned;
};

/** Parses an ISO-8601 timestamp with explicit timezone (`Z` or `±HH:MM`) and rejects calendar rollovers. */
export function parseIsoUtcTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const m = ISO_UTC_RE.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const ms = m[7] ? Number(m[7].padEnd(3, '0')) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const localAsUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms));
  if (
    localAsUtc.getUTCFullYear() !== year
    || localAsUtc.getUTCMonth() !== month - 1
    || localAsUtc.getUTCDate() !== day
  ) {
    return null;
  }
  let offsetMs = 0;
  if (m[8]) {
    const offH = Number(m[9]);
    const offM = Number(m[10]);
    if (offH > 23 || offM > 59) return null;
    offsetMs = (offH * 60 + offM) * 60_000 * (m[8] === '+' ? 1 : -1);
  }
  const utcMs = localAsUtc.getTime() - offsetMs;
  if (!Number.isFinite(utcMs)) return null;
  return new Date(utcMs).toISOString();
}

function normalizeMachineIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const scanCap = Math.min(value.length, MAX_SEASON_MACHINE_IDS);
  for (let i = 0; i < scanCap; i++) {
    const m = cleanRawMachineId(value[i]);
    if (!m) continue;
    seen.add(m);
    if (seen.size >= MAX_SEASON_MACHINE_IDS) break;
  }
  return [...seen].sort();
}

function normalizeSeasonSwitchRule(keySeason: string, raw: unknown): SeasonSwitchRule | null {
  if (!VALID_SEASON_SET.has(keySeason) || !raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const season = keySeason as Season;
  if (obj.season !== undefined && obj.season !== season) return null;
  if (obj.mode !== 'turn-off' && obj.mode !== 'emergency-stop') return null;
  if (obj.scope !== 'global' && obj.scope !== 'hosts') return null;
  const machineIds = obj.scope === 'hosts' ? normalizeMachineIdList(obj.machineIds) : [];
  if (obj.scope === 'hosts' && machineIds.length === 0) return null;
  const reasonEn = cleanSeasonReason(obj.reasonEn);
  const reasonVi = cleanSeasonReason(obj.reasonVi);
  if (!reasonEn || !reasonVi) return null;
  let until: string | null = null;
  if (obj.until !== undefined && obj.until !== null && obj.until !== '') {
    until = parseIsoUtcTimestamp(obj.until);
    if (!until) return null;
  }
  const updatedAt = parseIsoUtcTimestamp(obj.updatedAt) ?? '';
  if (!updatedAt) return null;
  const updatedBy = cleanActor(obj.updatedBy);
  return {
    season,
    mode: obj.mode,
    scope: obj.scope,
    machineIds,
    reasonEn,
    reasonVi,
    until,
    updatedAt,
    updatedBy,
  };
}

export function normalizeSeasonSwitches(raw: unknown): Partial<Record<Season, SeasonSwitchRule>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: Partial<Record<Season, SeasonSwitchRule>> = {};
  for (const season of VALID_SEASONS) {
    if (!Object.prototype.hasOwnProperty.call(obj, season)) continue;
    const rule = normalizeSeasonSwitchRule(season, obj[season]);
    if (rule) out[season] = rule;
  }
  return out;
}

export function normalizeFeatureConfig(raw: unknown): FeaturePolicyConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_FEATURE_POLICY, hostOverrides: {}, seasonSwitches: {}, hostRules: normalizeHostRules(null) };
  const obj = raw as Record<string, unknown>;
  const hostOverrides: Record<string, HostFeatureOverride> = {};
  if (obj.hostOverrides && typeof obj.hostOverrides === 'object' && !Array.isArray(obj.hostOverrides)) {
    for (const [k, v] of Object.entries(obj.hostOverrides as Record<string, unknown>)) {
      if (Object.keys(hostOverrides).length >= 500) break;
      const m = cleanMachine(k);
      if (!m || !v || typeof v !== 'object' || Array.isArray(v)) continue;
      const entry = v as Record<string, unknown>;
      const disable = normalizeFeatureIds(entry.disable);
      const enable = normalizeFeatureIds(entry.enable);
      const note = cleanNote(entry.note);
      if (disable.length === 0 && enable.length === 0 && !note) continue;
      hostOverrides[m] = {
        ...(disable.length ? { disable } : {}),
        ...(enable.length ? { enable } : {}),
        ...(note ? { note } : {}),
        ...(typeof entry.updatedAt === 'string' ? { updatedAt: entry.updatedAt.slice(0, 40) } : {}),
      };
    }
  }
  const hostGrants: Record<string, HostTimedGrant> = {};
  if (obj.hostGrants && typeof obj.hostGrants === 'object' && !Array.isArray(obj.hostGrants)) {
    for (const [k, v] of Object.entries(obj.hostGrants as Record<string, unknown>)) {
      if (Object.keys(hostGrants).length >= 500) break;
      const m = cleanMachine(k);
      if (!m || !v || typeof v !== 'object' || Array.isArray(v)) continue;
      const entry = v as Record<string, unknown>;
      const perFeature: Record<string, HostFeatureGrantEntry> = {};
      if (entry.perFeature && typeof entry.perFeature === 'object' && !Array.isArray(entry.perFeature)) {
        for (const [fk, fv] of Object.entries(entry.perFeature as Record<string, unknown>)) {
          const [normKey] = normalizeFeatureIds([fk]);
          if (!normKey || !fv || typeof fv !== 'object' || Array.isArray(fv)) continue;
          const fe = fv as Record<string, unknown>;
          const perm = fe.permanent === true;
          const exp = perm ? null : parseIsoUtcTimestamp(fe.expiresAtUtc);
          const iss = parseIsoUtcTimestamp(fe.issuedAtUtc) ?? '';
          if (!perm && !exp) continue;
          perFeature[normKey] = { featureKey: normKey, permanent: perm, expiresAtUtc: exp, issuedAtUtc: iss };
        }
      }
      const legacyKeys = normalizeFeatureIds(entry.featureKeys);
      const legacyPerm = entry.permanent === true;
      const legacyExp = legacyPerm ? null : parseIsoUtcTimestamp(entry.expiresAtUtc);
      const legacyIss = parseIsoUtcTimestamp(entry.issuedAtUtc) ?? '';
      if (Object.keys(perFeature).length === 0 && legacyKeys.length > 0 && (legacyPerm || legacyExp)) {
        for (const fk of legacyKeys) {
          perFeature[fk] = { featureKey: fk, permanent: legacyPerm, expiresAtUtc: legacyExp, issuedAtUtc: legacyIss };
        }
      }
      const keys = Object.keys(perFeature).sort();
      if (keys.length === 0) continue;
      const allPerm = keys.every((fk) => perFeature[fk].permanent);
      const earliestExp = keys
        .map((fk) => perFeature[fk].expiresAtUtc)
        .filter((x): x is string => Boolean(x))
        .sort()[0] ?? null;
      hostGrants[m] = {
        hostId: m,
        featureKeys: keys,
        permanent: allPerm,
        expiresAtUtc: allPerm ? null : earliestExp,
        issuedAtUtc: legacyIss,
        perFeature,
      };
    }
  }
  return {
    enforceFeatureGates: obj.enforceFeatureGates === true,
    globalDisable: normalizeFeatureIds(obj.globalDisable),
    globalEnable: normalizeFeatureIds(obj.globalEnable),
    hostOverrides,
    hostGrants,
    seasonSwitches: normalizeSeasonSwitches(obj.seasonSwitches),
    hostRules: normalizeHostRules(obj.hostRules),
    revision: typeof obj.revision === 'number' && Number.isInteger(obj.revision) && obj.revision >= 0 ? obj.revision : 0,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt.slice(0, 40) : null,
  };
}

export function buildHmbSwitchMap(config: FeaturePolicyConfig): Record<(typeof HMB_SWITCH_KEYS)[number], boolean> {
  const enabled = new Set(normalizeFeatureIds(config.globalEnable));
  return {
    autoplay_human_loop: enabled.has('autoplay_human_loop'),
    smart_bots_v2: enabled.has('smart_bots_v2'),
    mobile_afk_companion: enabled.has('mobile_afk_companion'),
  };
}

export function listActiveHostGrants(config: FeaturePolicyConfig, now = new Date()): HostTimedGrant[] {
  const nowMs = now.getTime();
  const out: HostTimedGrant[] = [];
  for (const grant of Object.values(config.hostGrants ?? {})) {
    const activePerFeature: Record<string, HostFeatureGrantEntry> = {};
    if (grant.perFeature) {
      for (const [fk, fe] of Object.entries(grant.perFeature)) {
        if (fe.permanent || (fe.expiresAtUtc && Date.parse(fe.expiresAtUtc) > nowMs)) {
          activePerFeature[fk] = fe;
        }
      }
    } else if (grant.permanent || (grant.expiresAtUtc && Date.parse(grant.expiresAtUtc) > nowMs)) {
      for (const fk of grant.featureKeys) {
        activePerFeature[fk] = {
          featureKey: fk,
          permanent: grant.permanent,
          expiresAtUtc: grant.expiresAtUtc,
          issuedAtUtc: grant.issuedAtUtc,
        };
      }
    }
    const keys = Object.keys(activePerFeature).sort();
    if (keys.length === 0) continue;
    const allPerm = keys.every((fk) => activePerFeature[fk].permanent);
    const earliestExp = keys
      .map((fk) => activePerFeature[fk].expiresAtUtc)
      .filter((x): x is string => Boolean(x))
      .sort()[0] ?? null;
    out.push({
      hostId: grant.hostId,
      featureKeys: keys,
      permanent: allPerm,
      expiresAtUtc: allPerm ? null : earliestExp,
      issuedAtUtc: grant.issuedAtUtc,
      perFeature: activePerFeature,
    });
  }
  return out;
}

export async function readFeaturePolicy(store: Store): Promise<FeaturePolicyConfig> {
  return normalizeFeatureConfig(await store.get(FEATURES_CONFIG_KEY, { type: 'json' }));
}

export interface FeaturePolicyPatch {
  enforceFeatureGates?: boolean;
  globalDisable?: string[];
  globalEnable?: string[];
  globalToggle?: { featureId: string; enabled: boolean };
  hostOverride?: {
    machine: string;
    disable?: string[];
    enable?: string[];
    note?: string;
  };
  hostGrant?:
    | { op: 'grant'; machine: string; featureKeys: string[]; permanent: boolean; expiresAtUtc: string | null }
    | { op: 'revoke'; machine: string; featureKey?: string; featureKeys?: string[] };
  /** Replaces the switches of a kind of host, or of one host. */
  hostRules?: Partial<Record<HostKind, HostSwitches>> & { host?: { machine: string; switches: HostSwitches } };
}

export async function saveFeaturePolicy(
  store: Store,
  patch: FeaturePolicyPatch,
  now = new Date(),
): Promise<FeaturePolicyConfig> {
  const at = now.toISOString();
  return mutate<FeaturePolicyConfig, FeaturePolicyConfig>(store, FEATURES_CONFIG_KEY, async (stored) => {
    const current = normalizeFeatureConfig(stored);
    const nextOverrides = { ...current.hostOverrides };
    if (patch.hostOverride) {
      const m = cleanMachine(patch.hostOverride.machine);
      if (!m) throw new Error('invalid machine');
      const disable = normalizeFeatureIds(patch.hostOverride.disable ?? []);
      const enable = normalizeFeatureIds(patch.hostOverride.enable ?? []);
      const note = cleanNote(patch.hostOverride.note);
      if (disable.length === 0 && enable.length === 0 && !note) {
        delete nextOverrides[m];
      } else {
        nextOverrides[m] = {
          ...(disable.length ? { disable } : {}),
          ...(enable.length ? { enable } : {}),
          ...(note ? { note } : {}),
          updatedAt: at,
        };
      }
    }
    const nextGrants: Record<string, HostTimedGrant> = { ...(current.hostGrants ?? {}) };
    if (patch.hostGrant) {
      const m = cleanMachine(patch.hostGrant.machine);
      if (!m) throw new Error('invalid machine');
      const existing = nextGrants[m];
      const perFeature: Record<string, HostFeatureGrantEntry> = { ...(existing?.perFeature ?? {}) };
      if (!existing?.perFeature && existing) {
        for (const fk of existing.featureKeys) {
          perFeature[fk] = {
            featureKey: fk,
            permanent: existing.permanent,
            expiresAtUtc: existing.expiresAtUtc,
            issuedAtUtc: existing.issuedAtUtc,
          };
        }
      }
      if (patch.hostGrant.op === 'revoke') {
        const revokeKeys = normalizeFeatureIds([
          ...(patch.hostGrant.featureKey ? [patch.hostGrant.featureKey] : []),
          ...(patch.hostGrant.featureKeys ?? []),
        ]);
        if (revokeKeys.length === 0) {
          delete nextGrants[m];
        } else {
          for (const rk of revokeKeys) delete perFeature[rk];
          const remaining = Object.keys(perFeature).sort();
          if (remaining.length === 0) {
            delete nextGrants[m];
          } else {
            const allPerm = remaining.every((fk) => perFeature[fk].permanent);
            const earliestExp = remaining.map((fk) => perFeature[fk].expiresAtUtc).filter((x): x is string => Boolean(x)).sort()[0] ?? null;
            nextGrants[m] = {
              hostId: m,
              featureKeys: remaining,
              permanent: allPerm,
              expiresAtUtc: allPerm ? null : earliestExp,
              issuedAtUtc: existing?.issuedAtUtc ?? at,
              perFeature,
            };
          }
        }
      } else {
        const keys = normalizeFeatureIds(patch.hostGrant.featureKeys);
        if (keys.length === 0) throw new Error('invalid featureKeys');
        for (const fk of keys) {
          perFeature[fk] = {
            featureKey: fk,
            permanent: patch.hostGrant.permanent,
            expiresAtUtc: patch.hostGrant.permanent ? null : patch.hostGrant.expiresAtUtc,
            issuedAtUtc: at,
          };
        }
        const allKeys = Object.keys(perFeature).sort();
        const allPerm = allKeys.every((fk) => perFeature[fk].permanent);
        const earliestExp = allKeys.map((fk) => perFeature[fk].expiresAtUtc).filter((x): x is string => Boolean(x)).sort()[0] ?? null;
        nextGrants[m] = {
          hostId: m,
          featureKeys: allKeys,
          permanent: allPerm,
          expiresAtUtc: allPerm ? null : earliestExp,
          issuedAtUtc: at,
          perFeature,
        };
      }
    }
    const hostRules = { ...current.hostRules, ...(patch.hostRules?.offline ? { offline: patch.hostRules.offline } : {}), ...(patch.hostRules?.linked ? { linked: patch.hostRules.linked } : {}) };
    if (patch.hostRules?.host) {
      const m = cleanMachine(patch.hostRules.host.machine);
      if (!m) throw new Error('invalid machine');
      hostRules.hosts = { ...hostRules.hosts, [m]: patch.hostRules.host.switches };
      if (isEmptySwitches(hostRules.hosts[m])) delete hostRules.hosts[m];
    }
    const pendingAudit = readPendingSeasonAudit(stored);
    const nextGlobalEnableSet = new Set(
      patch.globalEnable !== undefined ? normalizeFeatureIds(patch.globalEnable) : normalizeFeatureIds(current.globalEnable),
    );
    if (patch.globalToggle) {
      const [validId] = normalizeFeatureIds([patch.globalToggle.featureId]);
      if (!validId) throw new Error('invalid featureId');
      if (patch.globalToggle.enabled) nextGlobalEnableSet.add(validId);
      else nextGlobalEnableSet.delete(validId);
    }
    const next: StoredFeaturePolicyDoc = {
      enforceFeatureGates: typeof patch.enforceFeatureGates === 'boolean' ? patch.enforceFeatureGates : current.enforceFeatureGates,
      globalDisable: patch.globalDisable !== undefined ? normalizeFeatureIds(patch.globalDisable) : current.globalDisable,
      globalEnable: [...nextGlobalEnableSet].sort(),
      hostOverrides: nextOverrides,
      hostGrants: nextGrants,
      seasonSwitches: current.seasonSwitches,
      hostRules,
      revision: current.revision + 1,
      updatedAt: at,
      ...(pendingAudit.length ? { pendingSeasonAudit: pendingAudit } : {}),
    };
    return { next, result: { enforceFeatureGates: next.enforceFeatureGates, globalDisable: next.globalDisable, globalEnable: next.globalEnable, hostOverrides: next.hostOverrides, hostGrants: next.hostGrants, seasonSwitches: next.seasonSwitches, hostRules: next.hostRules, revision: next.revision, updatedAt: next.updatedAt } };
  });
}

export type SeasonSwitchInput =
  | { season: Season; action: 'turn-on' }
  | {
      season: Season;
      action: SeasonSwitchMode;
      scope: SeasonSwitchScope;
      machineIds: string[];
      reasonEn: string;
      reasonVi: string;
      until: string | null;
    };

export function validateSeasonSwitchInput(
  raw: unknown,
  now = new Date(),
): { ok: true; input: SeasonSwitchInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'body' };
  }
  const obj = raw as Record<string, unknown>;
  const seasonRaw = typeof obj.season === 'string' ? obj.season.trim().toLowerCase() : '';
  if (!VALID_SEASON_SET.has(seasonRaw)) return { ok: false, error: 'season' };
  const season = seasonRaw as Season;
  const action = obj.action;
  if (action === 'turn-on') {
    return { ok: true, input: { season, action: 'turn-on' } };
  }
  if (action !== 'turn-off' && action !== 'emergency-stop') {
    return { ok: false, error: 'action' };
  }
  const scope = obj.scope;
  if (scope !== 'global' && scope !== 'hosts') {
    return { ok: false, error: 'scope' };
  }
  let machineIds: string[] = [];
  if (scope === 'hosts') {
    if (!Array.isArray(obj.machineIds) || obj.machineIds.length === 0 || obj.machineIds.length > MAX_SEASON_MACHINE_IDS) {
      return { ok: false, error: 'machineIds' };
    }
    const seen = new Set<string>();
    for (let i = 0; i < obj.machineIds.length; i++) {
      const m = cleanRawMachineId(obj.machineIds[i]);
      if (!m) return { ok: false, error: 'machineIds' };
      seen.add(m);
      if (seen.size > MAX_SEASON_MACHINE_IDS) {
        return { ok: false, error: 'machineIds' };
      }
    }
    if (seen.size === 0) {
      return { ok: false, error: 'machineIds' };
    }
    machineIds = [...seen].sort();
  }
  const reasonEn = cleanSeasonReason(obj.reasonEn);
  if (!reasonEn) return { ok: false, error: 'reasonEn' };
  const reasonVi = cleanSeasonReason(obj.reasonVi);
  if (!reasonVi) return { ok: false, error: 'reasonVi' };
  let until: string | null = null;
  if (obj.until !== undefined && obj.until !== null && obj.until !== '') {
    const parsed = parseIsoUtcTimestamp(obj.until);
    if (!parsed || Date.parse(parsed) <= now.getTime()) {
      return { ok: false, error: 'until' };
    }
    until = parsed;
  }
  return {
    ok: true,
    input: { season, action, scope, machineIds, reasonEn, reasonVi, until },
  };
}

export function isSeasonSwitchActive(rule: SeasonSwitchRule | null | undefined, now = new Date()): boolean {
  if (!rule) return false;
  if (rule.until === null) return true;
  const ms = Date.parse(rule.until);
  return Number.isFinite(ms) && ms > now.getTime();
}

export function buildConsoleSeasonView(
  config: Pick<FeaturePolicyConfig, 'seasonSwitches'>,
  now = new Date(),
): ConsoleSeasonEntry[] {
  return VALID_SEASONS.map((season) => {
    const rule = config.seasonSwitches?.[season] ?? null;
    const active = isSeasonSwitchActive(rule, now);
    return {
      season,
      active,
      expired: Boolean(rule && !active),
      rule,
    };
  });
}

/**
 * Evaluates active (non-expired) season switches that apply to `machine` (plus optional legacy IDs for
 * restrictive matching only). Never includes unrelated rules or other hosts' machine IDs.
 *
 * Unauthenticated `legacy.restrict` matching redacts free-text `reasonEn`/`reasonVi` to generic messages and
 * never echoes the legacy ID. Targeting metadata (`season`, `mode`, `emergencyStop`, `until`, `updatedAt`) is
 * intentionally kept because hosts need it to enforce the restriction, honor auto-expiry, and satisfy the signed
 * `HNMO-FEATURE-POLICY-V1` claim schema.
 */
export function evaluateSeasonSwitches(
  config: Pick<FeaturePolicyConfig, 'seasonSwitches'>,
  machine: string,
  now = new Date(),
  legacy?: LegacyMachineScope | null,
): SignedSeasonSwitch[] {
  const cleanM = cleanMachine(machine);
  if (!cleanM) return [];
  const grantL = distinctLegacyMachine(cleanM, legacy?.grant);
  const restrictL = distinctLegacyMachine(cleanM, legacy?.restrict);
  const out: SignedSeasonSwitch[] = [];
  for (const season of VALID_SEASONS) {
    const rule = config.seasonSwitches?.[season];
    if (!rule || !isSeasonSwitchActive(rule, now)) continue;
    let restrictOnlyMatch = false;
    if (rule.scope === 'hosts') {
      const directOrGrantHit = rule.machineIds.includes(cleanM)
        || (grantL !== null && rule.machineIds.includes(grantL));
      const restrictHit = !directOrGrantHit && restrictL !== null && rule.machineIds.includes(restrictL);
      if (!directOrGrantHit && !restrictHit) continue;
      restrictOnlyMatch = restrictHit;
    }
    out.push({
      season: rule.season,
      mode: rule.mode,
      emergencyStop: rule.mode === 'emergency-stop',
      scope: rule.scope,
      machineIds: rule.scope === 'global' ? [] : [cleanM],
      reasonEn: restrictOnlyMatch ? GENERIC_RESTRICTED_REASON_EN : rule.reasonEn,
      reasonVi: restrictOnlyMatch ? GENERIC_RESTRICTED_REASON_VI : rule.reasonVi,
      until: rule.until,
      updatedAt: rule.updatedAt,
      updatedBy: SIGNED_SEASON_ACTOR,
    });
  }
  return out;
}

const cloneSeasonRule = (rule: SeasonSwitchRule | null | undefined): SeasonSwitchRule | null =>
  rule ? { ...rule, machineIds: [...rule.machineIds] } : null;

const seasonAuditKey = (entry: SeasonSwitchAuditEntry): string =>
  `${entry.revision}:${entry.timestamp}:${entry.season}:${entry.action}`;

function normalizeSeasonAuditEntry(item: unknown): SeasonSwitchAuditEntry | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const r = item as Record<string, unknown>;
  if (
    typeof r.timestamp !== 'string'
    || typeof r.deviceId !== 'string'
    || typeof r.season !== 'string'
    || !VALID_SEASON_SET.has(r.season)
    || (r.action !== 'turn-off' && r.action !== 'emergency-stop' && r.action !== 'turn-on')
    || typeof r.revision !== 'number'
    || !Number.isInteger(r.revision)
    || r.revision < 0
  ) {
    return null;
  }
  const season = r.season as Season;
  return {
    timestamp: r.timestamp,
    deviceId: cleanActor(r.deviceId),
    season,
    action: r.action,
    revision: r.revision,
    before: r.before ? normalizeSeasonSwitchRule(season, r.before) : null,
    after: r.after ? normalizeSeasonSwitchRule(season, r.after) : null,
  };
}

function compactPendingSeasonAudit(entries: readonly SeasonSwitchAuditEntry[]): SeasonSwitchAuditEntry[] {
  const sorted = [...entries].sort((a, b) => (b.revision - a.revision) || b.timestamp.localeCompare(a.timestamp));
  const out: SeasonSwitchAuditEntry[] = [];
  let bytes = 2;
  for (const entry of sorted) {
    if (out.length >= MAX_PENDING_SEASON_AUDIT) break;
    const entryBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8') + (out.length > 0 ? 1 : 0);
    if (out.length > 0 && bytes + entryBytes > MAX_PENDING_SEASON_AUDIT_BYTES) break;
    out.push(entry);
    bytes += entryBytes;
  }
  return out;
}

function readPendingSeasonAudit(raw: unknown): SeasonSwitchAuditEntry[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const pending = (raw as Record<string, unknown>).pendingSeasonAudit;
  if (!Array.isArray(pending)) return [];
  const out: SeasonSwitchAuditEntry[] = [];
  for (const item of pending) {
    const clean = normalizeSeasonAuditEntry(item);
    if (clean) out.push(clean);
    if (out.length >= MAX_SEASON_SWITCH_AUDIT) break;
  }
  return compactPendingSeasonAudit(out);
}

function mergeAuditEntries(
  incoming: readonly SeasonSwitchAuditEntry[],
  existing: readonly SeasonSwitchAuditEntry[],
): SeasonSwitchAuditEntry[] {
  const seen = new Set<string>();
  const combined: SeasonSwitchAuditEntry[] = [];
  for (const entry of [...incoming, ...existing]) {
    const key = seasonAuditKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(entry);
  }
  combined.sort((a, b) => (b.revision - a.revision) || b.timestamp.localeCompare(a.timestamp));
  return combined.slice(0, MAX_SEASON_SWITCH_AUDIT);
}

interface StoredFeaturePolicyDoc extends FeaturePolicyConfig {
  pendingSeasonAudit?: SeasonSwitchAuditEntry[];
}

async function flushPendingSeasonAudit(store: Store, knownPending?: readonly SeasonSwitchAuditEntry[]): Promise<SeasonSwitchAuditEntry[] | null> {
  const pending = knownPending ? [...knownPending] : readPendingSeasonAudit(await store.get(FEATURES_CONFIG_KEY, { type: 'json' }));
  if (pending.length === 0) return null;
  const audit = await mutate<SeasonSwitchAuditEntry[], SeasonSwitchAuditEntry[]>(
    store,
    SEASON_SWITCH_AUDIT_KEY,
    async (stored) => {
      const existing: SeasonSwitchAuditEntry[] = [];
      if (Array.isArray(stored)) {
        for (const item of stored) {
          const clean = normalizeSeasonAuditEntry(item);
          if (clean) existing.push(clean);
        }
      }
      const next = mergeAuditEntries(pending, existing);
      return { next, result: next };
    },
  );
  const flushedKeys = new Set(pending.map(seasonAuditKey));
  await mutate<StoredFeaturePolicyDoc, void>(store, FEATURES_CONFIG_KEY, async (stored) => {
    const current = normalizeFeatureConfig(stored);
    const remaining = readPendingSeasonAudit(stored).filter((entry) => !flushedKeys.has(seasonAuditKey(entry)));
    const next: StoredFeaturePolicyDoc = remaining.length > 0
      ? { ...current, pendingSeasonAudit: remaining }
      : { ...current };
    return { next, result: undefined };
  });
  return audit;
}

async function readStoredSeasonAuditEntries(store: Store): Promise<SeasonSwitchAuditEntry[]> {
  const raw = await store.get(SEASON_SWITCH_AUDIT_KEY, { type: 'json' });
  if (!Array.isArray(raw)) return [];
  const out: SeasonSwitchAuditEntry[] = [];
  for (const item of raw) {
    const clean = normalizeSeasonAuditEntry(item);
    if (clean) out.push(clean);
  }
  return out;
}

export interface SeasonSwitchAuditReadResult {
  audit: SeasonSwitchAuditEntry[];
  auditPending: boolean;
  auditError: boolean;
}

export async function readSeasonSwitchAuditWithStatus(
  store: Store,
  limit = 50,
): Promise<SeasonSwitchAuditReadResult> {
  if (!Number.isFinite(limit) || limit <= 0) {
    return { audit: [], auditPending: false, auditError: false };
  }
  let pending: SeasonSwitchAuditEntry[] = [];
  let readConfigFailed = false;
  try {
    pending = readPendingSeasonAudit(await store.get(FEATURES_CONFIG_KEY, { type: 'json' }));
  } catch {
    readConfigFailed = true;
  }
  if (pending.length > 0) {
    try {
      const flushed = await flushPendingSeasonAudit(store, pending);
      if (flushed) return { audit: flushed.slice(0, limit), auditPending: false, auditError: false };
    } catch {
      try {
        const existing = await readStoredSeasonAuditEntries(store);
        return { audit: mergeAuditEntries(pending, existing).slice(0, limit), auditPending: true, auditError: true };
      } catch {
        return { audit: pending.slice(0, limit), auditPending: true, auditError: true };
      }
    }
  }
  try {
    const existing = await readStoredSeasonAuditEntries(store);
    return { audit: existing.slice(0, limit), auditPending: false, auditError: readConfigFailed };
  } catch {
    return { audit: [], auditPending: false, auditError: true };
  }
}

export async function listSeasonSwitchAuditSafe(store: Store, limit = 50): Promise<SeasonSwitchAuditEntry[]> {
  return (await readSeasonSwitchAuditWithStatus(store, limit)).audit;
}

/**
 * Atomically saves a season switch change and stages its before/after audit entry inside `config/features`,
 * then idempotently flushes pending entries into `audit/season-switches` so no silent audit gap can occur
 * if the second store write fails. Flush errors are caught after commit and reported via `auditPending: true`.
 */
export async function saveSeasonSwitchWithAudit(
  store: Store,
  input: SeasonSwitchInput,
  deviceId: string,
  now = new Date(),
): Promise<{ policy: FeaturePolicyConfig; entry: SeasonSwitchAuditEntry; audit: SeasonSwitchAuditEntry[]; auditPending: boolean }> {
  const at = now.toISOString();
  const actor = cleanActor(deviceId);
  const changed = await mutate<
    StoredFeaturePolicyDoc,
    { policy: FeaturePolicyConfig; entry: SeasonSwitchAuditEntry; pending: SeasonSwitchAuditEntry[] }
  >(store, FEATURES_CONFIG_KEY, async (stored) => {
    const current = normalizeFeatureConfig(stored);
    const before = cloneSeasonRule(current.seasonSwitches[input.season] ?? null);
    const nextSwitches: Partial<Record<Season, SeasonSwitchRule>> = { ...current.seasonSwitches };
    let after: SeasonSwitchRule | null = null;
    if (input.action === 'turn-on') {
      delete nextSwitches[input.season];
    } else {
      after = {
        season: input.season,
        mode: input.action,
        scope: input.scope,
        machineIds: input.scope === 'global' ? [] : [...input.machineIds].sort(),
        reasonEn: input.reasonEn,
        reasonVi: input.reasonVi,
        until: input.until,
        updatedAt: at,
        updatedBy: actor,
      };
      nextSwitches[input.season] = cloneSeasonRule(after)!;
    }
    const policy: FeaturePolicyConfig = {
      ...current,
      seasonSwitches: nextSwitches,
      revision: current.revision + 1,
      updatedAt: at,
    };
    const entry: SeasonSwitchAuditEntry = {
      timestamp: at,
      deviceId: actor,
      season: input.season,
      action: input.action,
      revision: policy.revision,
      before,
      after,
    };
    const pending = compactPendingSeasonAudit(mergeAuditEntries([entry], readPendingSeasonAudit(stored)));
    const next: StoredFeaturePolicyDoc = { ...policy, pendingSeasonAudit: pending };
    return { next, result: { policy, entry, pending } };
  });

  let flushed: SeasonSwitchAuditEntry[] | null = null;
  let auditPending = false;
  try {
    flushed = await flushPendingSeasonAudit(store, changed.pending);
  } catch {
    auditPending = true;
  }
  let audit: SeasonSwitchAuditEntry[];
  if (flushed) {
    audit = flushed;
  } else {
    try {
      const existing = await readStoredSeasonAuditEntries(store);
      audit = mergeAuditEntries(changed.pending, existing);
    } catch {
      audit = mergeAuditEntries(changed.pending, []);
    }
  }
  return { policy: changed.policy, entry: changed.entry, audit, auditPending };
}

export function isFeatureDisabledInSet(featureId: string, disabled: ReadonlySet<string>): boolean {
  if (disabled.has(featureId)) return true;
  const sep = featureId.indexOf(':');
  return sep > 0 && disabled.has(featureId.slice(0, sep));
}

export function isKillSwitchActive(config: Pick<FeaturePolicyConfig, 'globalDisable'>, featureId: string): boolean {
  return isFeatureDisabledInSet(featureId, new Set(config.globalDisable));
}

function distinctLegacyMachine(machine: string | null | undefined, legacyMachine?: string | null): string | null {
  const cleanM = cleanMachine(machine);
  const cleanL = cleanMachine(legacyMachine);
  return cleanL && cleanL !== cleanM ? cleanL : null;
}

export interface LegacyMachineScope {
  /** Legacy machine ID whose ownership was cryptographically verified (eligible for enable/licence inheritance). */
  grant?: string | null;
  /** Caller-supplied legacy machine ID checked restrictively for disable overrides only. */
  restrict?: string | null;
}

/**
 * Returns `legacyMachine` only when a verified, non-revoked/non-expired signed licence explicitly proves binding to
 * that legacy machine ID (never trusts an unauthenticated caller-supplied legacyMachine claim).
 */
export function verifiedLegacyMachine(
  machine: string | null | undefined,
  legacyMachine: string | null | undefined,
  parsed: { valid: boolean; machine?: string | null; id?: string | null } | null,
  stored?: { machine?: string | null; revoked?: string | null; expires?: string | null } | null,
  today?: string,
): string | null {
  const cleanM = cleanMachine(machine);
  const cleanL = distinctLegacyMachine(cleanM, legacyMachine);
  if (!cleanM || !cleanL || !parsed?.valid) return null;
  if (stored?.revoked) return null;
  if (stored?.expires && today && stored.expires < today) return null;
  const storedBound = cleanMachine(stored?.machine);
  if (storedBound && storedBound !== cleanL && storedBound !== cleanM) return null;
  const parsedBound = cleanMachine(parsed.machine);
  if (parsedBound) {
    return parsedBound === cleanL ? cleanL : null;
  }
  return storedBound === cleanL ? cleanL : null;
}

/** Returns normalized disabled feature IDs for a host (global kill-switch + per-host disable on machine or legacyMachine). */
export function hostDisabledFeatures(
  config: Pick<FeaturePolicyConfig, 'globalDisable'> & { hostOverrides?: FeaturePolicyConfig['hostOverrides'] },
  machine?: string | null,
  legacyMachine?: string | null,
): string[] {
  const cleanM = cleanMachine(machine);
  const cleanL = distinctLegacyMachine(cleanM, legacyMachine);
  const primaryOverride = cleanM ? config.hostOverrides?.[cleanM] : undefined;
  const legacyOverride = cleanL ? config.hostOverrides?.[cleanL] : undefined;
  return mergeFeatureIds(config.globalDisable, primaryOverride?.disable, legacyOverride?.disable);
}

/**
 * Evaluates effective enabled and disabled feature sets for a machine and its valid signed licence features.
 * Unverified `legacy.restrict` IDs may only disable features; `legacy.grant` must only be passed after verifying ownership.
 */
export function evaluateHostFeatures(
  config: Pick<FeaturePolicyConfig, 'enforceFeatureGates' | 'globalDisable'> & {
    globalEnable?: FeaturePolicyConfig['globalEnable'];
    hostOverrides?: FeaturePolicyConfig['hostOverrides'];
    hostGrants?: FeaturePolicyConfig['hostGrants'];
  },
  machine: string,
  licenceFeatures: readonly string[] = [],
  legacy?: LegacyMachineScope | null,
  now = new Date(),
  referralUnlocks: readonly string[] = [],
): FeatureEvaluation {
  const cleanM = cleanMachine(machine);
  const grantL = distinctLegacyMachine(cleanM, legacy?.grant);
  const restrictL = distinctLegacyMachine(cleanM, legacy?.restrict);
  const primaryOverride = cleanM ? config.hostOverrides?.[cleanM] : undefined;
  const grantOverride = grantL ? config.hostOverrides?.[grantL] : undefined;
  const globalDisable = normalizeFeatureIds(config.globalDisable);
  const globalEnable = normalizeFeatureIds(config.globalEnable);
  const disabledFeatures = mergeFeatureIds(
    hostDisabledFeatures(config, cleanM, grantL),
    restrictL && restrictL !== grantL ? config.hostOverrides?.[restrictL]?.disable : undefined,
  );
  const disabledSet = new Set(disabledFeatures);

  const nowMs = now.getTime();
  const activeGrantFeatures: string[] = [];
  for (const gMachine of [cleanM, grantL]) {
    if (!gMachine) continue;
    const grant = config.hostGrants?.[gMachine];
    if (!grant) continue;
    if (grant.perFeature) {
      for (const [fk, fe] of Object.entries(grant.perFeature)) {
        if (fe.permanent || (fe.expiresAtUtc && Date.parse(fe.expiresAtUtc) > nowMs)) {
          activeGrantFeatures.push(fk);
        }
      }
    } else if (grant.permanent || (grant.expiresAtUtc && Date.parse(grant.expiresAtUtc) > nowMs)) {
      activeGrantFeatures.push(...grant.featureKeys);
    }
  }

  const licensed = normalizeFeatureIds(licenceFeatures);
  const hostEnable = mergeFeatureIds(primaryOverride?.enable, grantOverride?.enable);
  const extraUnlocks = mergeFeatureIds(globalEnable, activeGrantFeatures, normalizeFeatureIds(referralUnlocks));
  const candidates = config.enforceFeatureGates
    ? mergeFeatureIds(licensed, hostEnable, extraUnlocks)
    : mergeFeatureIds(DEFAULT_ON_CATALOG_FEATURE_IDS, licensed, hostEnable, extraUnlocks);

  const enabledFeatures = candidates.filter((id) => !isFeatureDisabledInSet(id, disabledSet));
  return {
    enforceFeatureGates: config.enforceFeatureGates,
    globalDisable,
    enabledFeatures,
    disabledFeatures,
  };
}

export async function buildSignedFeaturePolicy(
  store: Store,
  machine: string,
  licenceFeatures: readonly string[] = [],
  now = new Date(),
  preloadedConfig?: FeaturePolicyConfig,
  legacy?: LegacyMachineScope | null,
): Promise<SignedFeaturePolicy> {
  const config = preloadedConfig ?? await readFeaturePolicy(store);
  const cleanM = cleanMachine(machine) ?? '0'.repeat(16);
  const { readReferralTimeGateState, evaluateReferralTierEntitlements } = await import('./referral-timegate-entitlement.mts');
  const tgState = await readReferralTimeGateState(store);

  // Resolve Google account hash from referral records or host-links using the exact same hash helper as account-portal.mts.
  const matchedRec = tgState.records.find(
    (r) => typeof r.referrerMachineId === 'string' && r.referrerMachineId.toLowerCase() === cleanM && typeof r.referrerGoogleIdHash === 'string' && r.referrerGoogleIdHash.length > 0,
  );
  let googleAccountHash = matchedRec?.referrerGoogleIdHash ?? null;
  if (!googleAccountHash) {
    const link = (await store.get(`host-links/${cleanM}`, { type: 'json' })) as { accountId?: unknown; active?: unknown; deleted?: unknown; disabled?: unknown } | null;
    if (link && link.active !== false && link.deleted !== true && link.disabled !== true && typeof link.accountId === 'string' && link.accountId.trim().length > 0) {
      googleAccountHash = hashGoogleAccountId(link.accountId.trim());
    }
  }
  const accountKey = googleAccountHash ?? `machine:${cleanM}`;

  const refEntitlement = evaluateReferralTierEntitlements({
    config: tgState.config,
    records: tgState.records,
    machineId: cleanM,
    referrerGoogleIdHash: googleAccountHash ?? undefined,
    now,
  });

  // Strict read of earned gifts: record owner alert on corruption and throw so Hub never signs a policy missing earned gifts.
  const earnedRead = await readEarnedAccountGifts(store, accountKey);
  if (!earnedRead.ok) {
    if (earnedRead.corrupt) {
      await recordCorruptEarnedAlert(store, accountKey, now);
    }
    throw new Error(`Unable to read earned referral gifts for ${accountKey}`);
  }
  await clearCorruptEarnedAlert(store, accountKey);
  let earnedRecords: ReferralEarnedGiftRecord[] = [...earnedRead.gifts];

  // If Google account hash is known, move (not copy) any legacy machine:<id> gifts into the account file.
  if (googleAccountHash) {
    const legacyMachineRead = await readEarnedAccountGifts(store, `machine:${cleanM}`);
    if (!legacyMachineRead.ok) {
      if (legacyMachineRead.corrupt) {
        await recordCorruptEarnedAlert(store, `machine:${cleanM}`, now);
      }
      throw new Error(`Unable to read legacy earned referral gifts for machine:${cleanM}`);
    }
    const activeLegacy = legacyMachineRead.migratedTo
      ? []
      : legacyMachineRead.gifts.filter((g) => isEarnedGiftActive(g, now));

    if (activeLegacy.length > 0) {
      earnedRecords = [...earnedRecords, ...activeLegacy];
      try {
        const migrated = await migrateLegacyMachineEarnedGifts(store, cleanM, googleAccountHash, now);
        if (migrated !== null) {
          earnedRecords = migrated;
        }
      } catch (err) {
        console.error('Failed to migrate legacy earned referral gifts:', err);
      }
    }
  }

  // Filter out expired gifts (Auto Play itself stays permanent with expiresAtUtc === null).
  const activeEarnedGifts = earnedRecords.filter((g) => isEarnedGiftActive(g, now)).map((g) => g.gift);

  let stepUnlocks: string[] = [];
  if (refEntitlement.revoked) {
    // Revoked machine/account gets no referral unlocks and no new awards written.
    stepUnlocks = [];
  } else if (!tgState.config.enabled) {
    // Program OFF: already-earned active gifts stay, no new gifts may be awarded.
    stepUnlocks = evaluateEarnedReferralGifts({ schemaVersion: 1, steps: [], history: [], updatedAtUtc: now.toISOString() }, 0, activeEarnedGifts);
  } else {
    const stepsRes = await readReferralStepsFromStore(store, now);
    if (!stepsRes.ok) {
      // Unreadable/corrupt steps: award nothing, keep only already-earned active gifts.
      stepUnlocks = evaluateEarnedReferralGifts({ schemaVersion: 1, steps: [], history: [], updatedAtUtc: now.toISOString() }, 0, activeEarnedGifts);
    } else {
      const qualifiedReferred = countQualifiedReferredHostsFromRecords(tgState.records, cleanM, googleAccountHash);
      try {
        const persisted = await persistEarnedAccountGifts(store, accountKey, stepsRes.config, qualifiedReferred, now, earnedRecords.filter((g) => isEarnedGiftActive(g, now)));
        const activeAfterPersist = persisted.filter((g) => isEarnedGiftActive(g, now)).map((g) => g.gift);
        stepUnlocks = evaluateEarnedReferralGifts(stepsRes.config, qualifiedReferred, activeAfterPersist);
      } catch (err) {
        // Write failure must not break the whole policy; still compute unlocks from what we read.
        console.error('Failed to persist earned referral gifts:', err);
        stepUnlocks = evaluateEarnedReferralGifts(stepsRes.config, qualifiedReferred, activeEarnedGifts);
      }
    }
  }

  // Use ONLY saved steps (never hardcoded DEFAULT_HMB_REFERRAL_LADDER / refEntitlement.hmbUnlocks).
  const referralUnlocks = refEntitlement.revoked ? [] : stepUnlocks;
  const evaluated = evaluateHostFeatures(config, cleanM, licenceFeatures, legacy, now, referralUnlocks);
  const seasonSwitches = evaluateSeasonSwitches(config, cleanM, now, legacy);
  // Only the mark set in the console counts, never what a server says about itself.
  const mark = (await store.get(`marks/${cleanM}`, { type: 'json' })) as MachineMark | null;
  const developerMachine = mark?.developer === true;
  const switched = hostRulesFor(config.hostRules, cleanM, legacy);
  const hostRules = developerMachine ? developerRules(switched) : switched;
  // The test bots open only when the policy names them, also while the switch for sold features is off.
  const enabledFeatures = hostRules?.host?.features['test-bots'] === true && !isFeatureDisabledInSet(TEST_BOTS_FEATURE_ID, new Set(evaluated.disabledFeatures))
    ? mergeFeatureIds(evaluated.enabledFeatures, [TEST_BOTS_FEATURE_ID])
    : evaluated.enabledFeatures;

  const featureExpiries: Record<string, string> = {};
  const nowMs = now.getTime();
  for (const gMachine of [cleanM, cleanMachine(legacy?.grant)]) {
    if (!gMachine) continue;
    const grant = config.hostGrants?.[gMachine];
    if (!grant) continue;
    const entries = grant.perFeature
      ? Object.values(grant.perFeature)
      : grant.featureKeys.map((fk) => ({
          featureKey: fk,
          permanent: grant.permanent,
          expiresAtUtc: grant.expiresAtUtc,
        }));
    for (const fe of entries) {
      if (!enabledFeatures.includes(fe.featureKey)) continue;
      if (!fe.permanent && fe.expiresAtUtc && Date.parse(fe.expiresAtUtc) > nowMs) {
        const prev = featureExpiries[fe.featureKey];
        if (!prev || Date.parse(fe.expiresAtUtc) > Date.parse(prev)) {
          featureExpiries[fe.featureKey] = fe.expiresAtUtc;
        }
      }
    }
  }

  const issuedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + FEATURE_POLICY_TTL_DAYS * DAY_MS).toISOString();
  const claims = {
    version: 1 as const,
    machine: cleanM,
    enforceFeatureGates: evaluated.enforceFeatureGates,
    globalDisable: evaluated.globalDisable,
    enabledFeatures,
    disabledFeatures: evaluated.disabledFeatures,
    revision: config.revision,
    issuedAt,
    expiresAt,
    seasonSwitches,
    folderLimitEnforced: !developerMachine && (await readLimits(store)).enforce,
    ...(developerMachine ? { developerMachine } : {}),
    ...(hostRules ? { hostRules } : {}),
    ...(Object.keys(featureExpiries).length > 0 ? { featureExpiries } : {}),
  };

  const hasWrapSecret = typeof process.env.LICENCE_KEY_SECRET === 'string' && process.env.LICENCE_KEY_SECRET.length >= 32;
  if (!hasWrapSecret) {
    return claims;
  }
  const key = await ensureLicenceKey(store);
  const payloadBytes = Buffer.from(JSON.stringify(claims), 'utf8');
  const signature = signPayload(FEATURE_POLICY_DOMAIN, payloadBytes, privatePem(key));
  return {
    ...claims,
    payload: payloadBytes.toString('base64'),
    signature,
  };
}

function countQualifiedReferredHostsFromRecords(
  records: ReadonlyArray<{ stage?: unknown; referrerMachineId?: unknown; referrerGoogleIdHash?: unknown }>,
  cleanM: string,
  googleAccountHash: string | null,
): number {
  if (!Array.isArray(records)) return 0;
  return records.filter((r) => {
    if (!r || r.stage !== 'Qualified') return false;
    if (googleAccountHash) {
      return typeof r.referrerGoogleIdHash === 'string' && r.referrerGoogleIdHash === googleAccountHash;
    }
    return typeof r.referrerMachineId === 'string' && r.referrerMachineId.toLowerCase() === cleanM;
  }).length;
}

/** Whether the owner switched developer test bots on for this host (or marked it as a developer machine without switching them off). */
export async function isTestBotsEnabledForHost(store: Store, machine: string): Promise<boolean> {
  const cleanM = cleanMachine(machine);
  if (!cleanM) return false;
  const [config, mark] = await Promise.all([
    readFeaturePolicy(store),
    store.get(`marks/${cleanM}`, { type: 'json' }) as Promise<MachineMark | null>,
  ]);
  const evaluated = evaluateHostFeatures(config, cleanM);
  const developerMachine = mark?.developer === true;
  const switched = hostRulesFor(config.hostRules, cleanM);
  const hostRules = developerMachine ? developerRules(switched) : switched;
  return hostRules?.host?.features['test-bots'] === true
    && !isFeatureDisabledInSet(TEST_BOTS_FEATURE_ID, new Set(evaluated.disabledFeatures));
}

const listsEqual = (a: unknown, b: readonly string[]): boolean =>
  Array.isArray(a) && a.length === b.length && a.every((v, idx) => v === b[idx]);

function isValidSignedSeasonSwitch(item: unknown, recipientMachine: string): item is SignedSeasonSwitch {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const s = item as Record<string, unknown>;
  if (typeof s.season !== 'string' || !VALID_SEASON_SET.has(s.season)) return false;
  if (s.mode !== 'turn-off' && s.mode !== 'emergency-stop') return false;
  if (typeof s.emergencyStop !== 'boolean' || s.emergencyStop !== (s.mode === 'emergency-stop')) return false;
  if (s.scope !== 'global' && s.scope !== 'hosts') return false;
  if (!Array.isArray(s.machineIds) || !s.machineIds.every((id) => typeof id === 'string')) return false;
  if (s.scope === 'global' && s.machineIds.length !== 0) return false;
  if (s.scope === 'hosts' && (s.machineIds.length !== 1 || s.machineIds[0] !== recipientMachine)) return false;
  if (typeof s.reasonEn !== 'string' || cleanSeasonReason(s.reasonEn) !== s.reasonEn) return false;
  if (typeof s.reasonVi !== 'string' || cleanSeasonReason(s.reasonVi) !== s.reasonVi) return false;
  if (s.until !== null && (typeof s.until !== 'string' || parseIsoUtcTimestamp(s.until) !== s.until)) return false;
  if (typeof s.updatedAt !== 'string' || parseIsoUtcTimestamp(s.updatedAt) !== s.updatedAt) return false;
  if (s.updatedBy !== SIGNED_SEASON_ACTOR) return false;
  return true;
}

function seasonSwitchesEqual(a: unknown, b: unknown, recipientMachine: string): boolean {
  if (a === undefined && b === undefined) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length > VALID_SEASONS.length) return false;
  const seenSeasons = new Set<string>();
  for (let i = 0; i < a.length; i++) {
    if (!isValidSignedSeasonSwitch(a[i], recipientMachine) || !isValidSignedSeasonSwitch(b[i], recipientMachine)) return false;
    const x = a[i];
    const y = b[i];
    if (seenSeasons.has(x.season)) return false;
    seenSeasons.add(x.season);
    if (
      x.season !== y.season
      || x.mode !== y.mode
      || x.emergencyStop !== y.emergencyStop
      || x.scope !== y.scope
      || !listsEqual(x.machineIds, y.machineIds)
      || x.reasonEn !== y.reasonEn
      || x.reasonVi !== y.reasonVi
      || x.until !== y.until
      || x.updatedAt !== y.updatedAt
      || x.updatedBy !== y.updatedBy
    ) {
      return false;
    }
  }
  return true;
}

/** Verifies an Ed25519-signed feature policy envelope against trusted hub public keys. */
export function verifySignedFeaturePolicy(
  policy: SignedFeaturePolicy,
  publicPems: string | string[],
  now = new Date(),
): boolean {
  if (!policy || typeof policy.payload !== 'string' || typeof policy.signature !== 'string') return false;
  const pems = Array.isArray(publicPems) ? publicPems : [publicPems];
  const payloadBytes = Buffer.from(policy.payload, 'base64');
  const message = Buffer.concat([Buffer.from(FEATURE_POLICY_DOMAIN, 'utf8'), payloadBytes]);
  if (!verifyWithPems(pems, message, policy.signature)) return false;
  try {
    const claims = JSON.parse(payloadBytes.toString('utf8')) as Record<string, unknown>;
    if (claims.version !== 1 || claims.machine !== policy.machine) return false;
    if (claims.enforceFeatureGates !== policy.enforceFeatureGates) return false;
    if (claims.revision !== policy.revision) return false;
    if (claims.issuedAt !== policy.issuedAt || claims.expiresAt !== policy.expiresAt) return false;
    if (!listsEqual(claims.globalDisable, policy.globalDisable)) return false;
    if (!listsEqual(claims.enabledFeatures, policy.enabledFeatures)) return false;
    if (!listsEqual(claims.disabledFeatures, policy.disabledFeatures)) return false;
    if (!seasonSwitchesEqual(claims.seasonSwitches, policy.seasonSwitches, policy.machine)) return false;
    if (claims.folderLimitEnforced !== policy.folderLimitEnforced) return false;
    if (claims.developerMachine !== policy.developerMachine) return false;
    if (JSON.stringify(claims.hostRules) !== JSON.stringify(policy.hostRules)) return false;
    const exp = Date.parse(String(claims.expiresAt ?? ''));
    if (!Number.isFinite(exp) || exp <= now.getTime()) return false;
    return true;
  } catch {
    return false;
  }
}

export type FeaturePolicyEvalStatus =
  | 'Valid'
  | 'Missing'
  | 'Malformed'
  | 'UnsupportedVersion'
  | 'InvalidSignature'
  | 'EnvelopeMismatch'
  | 'MachineMismatch'
  | 'Expired'
  | 'StaleRevision'
  | 'ClockRollback';

export interface FeaturePolicyEvalContext {
  machineId: string;
  legacyMachineId?: string | null;
  nowUtc?: string;
  persistedRevision?: number;
  persistedIssuedAtUtc?: string | null;
  persistedClockHighWaterUtc?: string | null;
  lastVerifiedGlobalDisable?: string[];
  lastVerifiedDisabledFeatures?: string[];
  stateCorrupt?: boolean;
}

export interface FeaturePolicyEvalResult {
  status: FeaturePolicyEvalStatus;
  isVerified: boolean;
  enforceFeatureGates: boolean;
  globalDisable: string[];
  disabledFeatures: string[];
  isFeatureDisabled: (featureId: string) => boolean;
}

export function evaluateSignedFeaturePolicy(
  policy: Partial<SignedFeaturePolicy> | null | undefined,
  publicPems: string | string[],
  ctx: FeaturePolicyEvalContext,
): FeaturePolicyEvalResult {
  const retainedGlobal = normalizeFeatureIds(ctx.lastVerifiedGlobalDisable ?? []);
  const retainedDisabled = mergeFeatureIds(retainedGlobal, ctx.lastVerifiedDisabledFeatures ?? []);
  const failClosed = (status: FeaturePolicyEvalStatus): FeaturePolicyEvalResult => ({
    status,
    isVerified: false,
    enforceFeatureGates: false,
    globalDisable: retainedGlobal,
    disabledFeatures: retainedDisabled,
    isFeatureDisabled: (featureId: string) => isFeatureDisabledInSet(featureId, new Set(retainedDisabled)),
  });

  if (ctx.stateCorrupt) return failClosed('Malformed');
  if (!policy) return failClosed('Missing');
  if (typeof policy.payload !== 'string' || !policy.payload || typeof policy.signature !== 'string' || !policy.signature) {
    return failClosed('InvalidSignature');
  }

  const pems = Array.isArray(publicPems) ? publicPems : [publicPems];
  let payloadBytes: Buffer;
  try {
    payloadBytes = Buffer.from(policy.payload, 'base64');
  } catch {
    return failClosed('Malformed');
  }
  const message = Buffer.concat([Buffer.from(FEATURE_POLICY_DOMAIN, 'utf8'), payloadBytes]);
  if (!verifyWithPems(pems, message, policy.signature)) {
    return failClosed('InvalidSignature');
  }

  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(payloadBytes.toString('utf8')) as Record<string, unknown>;
  } catch {
    return failClosed('Malformed');
  }

  if (claims.version !== 1 || (policy.version !== undefined && policy.version !== 1)) {
    return failClosed('UnsupportedVersion');
  }

  if (
    claims.enforceFeatureGates !== policy.enforceFeatureGates
    || JSON.stringify(claims.hostRules) !== JSON.stringify(policy.hostRules)
    || claims.machine !== policy.machine
    || claims.revision !== policy.revision
    || claims.issuedAt !== policy.issuedAt
    || claims.expiresAt !== policy.expiresAt
  ) {
    return failClosed('EnvelopeMismatch');
  }

  const claimMachine = typeof claims.machine === 'string' ? claims.machine.toLowerCase() : '';
  if (!claimMachine || claimMachine !== ctx.machineId.toLowerCase()) {
    return failClosed('MachineMismatch');
  }

  const nowMs = ctx.nowUtc ? Date.parse(ctx.nowUtc) : Date.now();
  if (ctx.persistedClockHighWaterUtc) {
    const hwMs = Date.parse(ctx.persistedClockHighWaterUtc);
    if (Number.isFinite(hwMs) && nowMs < hwMs) {
      return failClosed('ClockRollback');
    }
  }

  const issuedMs = Date.parse(String(claims.issuedAt ?? ''));
  const expMs = Date.parse(String(claims.expiresAt ?? ''));
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expMs) || expMs <= nowMs || (expMs - issuedMs) > FEATURE_POLICY_TTL_DAYS * DAY_MS) {
    return failClosed('Expired');
  }

  const claimRev = typeof claims.revision === 'number' ? claims.revision : -1;
  const persistedRev = ctx.persistedRevision ?? 0;
  if (claimRev < persistedRev) {
    return failClosed('StaleRevision');
  }
  if (claimRev === persistedRev && ctx.persistedIssuedAtUtc) {
    const prevIssuedMs = Date.parse(ctx.persistedIssuedAtUtc);
    if (Number.isFinite(prevIssuedMs) && issuedMs <= prevIssuedMs) {
      return failClosed('StaleRevision');
    }
  }

  const globalDisable = normalizeFeatureIds(claims.globalDisable);
  const disabledFeatures = mergeFeatureIds(globalDisable, Array.isArray(claims.disabledFeatures) ? claims.disabledFeatures as string[] : undefined);
  const disabledSet = new Set(disabledFeatures);
  return {
    status: 'Valid',
    isVerified: true,
    enforceFeatureGates: claims.enforceFeatureGates === true,
    globalDisable,
    disabledFeatures,
    isFeatureDisabled: (featureId: string) => isFeatureDisabledInSet(featureId, disabledSet),
  };
}

interface StoredLicenceLike {
  id?: string;
  machine?: string | null;
  revoked?: string | null;
  expires?: string | null;
  features?: string[];
  bonusFeatures?: string[];
}

/**
 * Resolves effective active signed/bonus licence features for a machine (plus an optional cryptographically verified
 * `authenticatedLegacyMachine` ID) from decoded licence + store ledger record.
 */
export async function activeMachineLicenceFeatures(
  store: Store,
  machine: string,
  today: string,
  parsed: { valid: boolean; reason?: string; id?: string | null; machine?: string | null; features?: string[]; expires?: string | null } | null,
  stored?: StoredLicenceLike | null,
  authenticatedLegacyMachine?: string | null,
): Promise<string[]> {
  const cleanM = cleanMachine(machine);
  if (!cleanM) return [];
  const cleanL = distinctLegacyMachine(cleanM, authenticatedLegacyMachine);
  const candidates = cleanL ? [cleanM, cleanL] : [cleanM];

  if (parsed?.valid && parsed.machine) {
    const bound = cleanMachine(parsed.machine);
    if (!bound || !candidates.includes(bound)) return [];
  }

  let rec = stored ?? null;
  const licenceId = parsed?.valid ? (parsed.id ?? null) : null;
  if (!rec && licenceId) {
    rec = (await store.get(`licences/${licenceId}`, { type: 'json' })) as StoredLicenceLike | null;
  }
  const noPresentedLicence = !parsed || (!parsed.valid && parsed.reason === 'none');
  if (!rec && noPresentedLicence) {
    for (const candidate of candidates) {
      const mappedId = await store.get(`machine-licences/${candidate}`, { type: 'text' });
      if (typeof mappedId === 'string' && mappedId) {
        rec = (await store.get(`licences/${mappedId}`, { type: 'json' })) as StoredLicenceLike | null;
        if (rec) break;
      }
    }
  }
  if (rec?.revoked) return [];
  if (rec?.expires && rec.expires < today) return [];
  if (rec?.machine) {
    const recBound = cleanMachine(rec.machine);
    if (!recBound || !candidates.includes(recBound)) return [];
  }
  if (parsed && !parsed.valid && parsed.reason !== 'none') return [];
  return mergeFeatureIds(parsed?.valid ? parsed.features : undefined, rec?.features, rec?.bonusFeatures);
}
