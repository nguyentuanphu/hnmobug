// What a host may use, by the kind of its account (owner, 25 Dec 2026): a switch for every function, once for all hosts
// without a Google account, once for all hosts with one, and per single host, which goes first. The keys and the
// defaults are those of HNMO (server/src/Integrity/HostFeatureRules.cs); a key must never be renamed.
import { cleanMachine } from './report.mts';

export interface HostFunction {
  key: string;
  name: { en: string; vi: string };
  /** Whether hosts without a Google account have it by default. */
  offline: boolean;
  /** Whether it is off for everybody until it is switched on for a single host. */
  singleHostOnly?: boolean;
}

export interface HostFunctionGroup {
  name: { en: string; vi: string };
  functions: HostFunction[];
}

const off = (key: string, vi: string, en: string): HostFunction => ({ key, name: { en, vi }, offline: false });
const on = (key: string, vi: string, en: string): HostFunction => ({ key, name: { en, vi }, offline: true });

export const HOST_FUNCTION_GROUPS: readonly HostFunctionGroup[] = [
  { name: { vi: 'Tiền và cửa hàng', en: 'Money and shops' }, functions: [
    off('cash-shop', 'Cash shop', 'Cash shop'), off('coin-top-up', 'Nạp xu', 'Coin top-up'), off('bank', 'Ngân hàng', 'Bank'),
    off('escrow', 'Giao dịch trung gian', 'Escrow'), off('web-market', 'Chợ trên web', 'Web market'), off('item-auction', 'Đấu giá món đồ', 'Item auction'),
    off('vip', 'VIP', 'VIP'), off('daily-check-in', 'Quà đăng nhập hằng ngày', 'Daily check-in'), off('coin-quests', 'Nhiệm vụ thưởng xu', 'Quests which give coins')] },
  { name: { vi: 'Mở ra Internet và điều khiển từ xa', en: 'Internet and remote control' }, functions: [
    off('public-web-address', 'Địa chỉ web công khai', 'Public web address'), off('own-domain', 'Tên miền riêng', 'Own domain'), off('open-ports', 'Mở cổng trên router', 'Open router ports'),
    off('remote-control', 'Điều khiển bằng HVR', 'Control with HVR'), off('remote-admin-panel', 'Admin panel từ máy khác', 'Admin panel from another computer'),
    on('tailscale', 'Chơi qua Tailscale', 'Play over Tailscale'), on('phone-play', 'Chơi trên điện thoại', 'Play on a phone')] },
  { name: { vi: 'Trang web và thương hiệu', en: 'Website and brand' }, functions: [
    off('community-pages', 'Xếp hạng, sảnh danh vọng, danh sách khoá', 'Rankings, hall of fame, ban list'), off('live-view', 'Xem trực tiếp', 'Live view'), off('own-brand', 'Tên và logo riêng', 'Own name and logo')] },
  { name: { vi: 'Công cụ quản lý', en: 'Tools for the host' }, functions: [
    off('game-data-editing', 'Sửa sâu dữ liệu game', 'Deep editing of game data'), on('rates', 'Chỉnh EXP, rơi đồ, Zen', 'Change EXP, drops and zen'),
    off('activity-history', 'Nhật ký hoạt động', 'Activity history'), off('duplicate-items-page', 'Trang quét đồ trùng', 'Duplicate items page'), off('charts', 'Biểu đồ', 'Charts'),
    off('api-keys', 'Khoá API', 'API keys'), off('assistant', 'Trợ lý AI', 'AI assistant'), off('advanced-anti-cheat', 'Chống gian lận nâng cao', 'Advanced anti-cheat'), on('admin-team', 'Thêm admin và GM', 'More admins and GMs')] },
  { name: { vi: 'Trong game', en: 'In the game' }, functions: [
    off('several-seasons', 'Nhiều season cùng lúc', 'Several seasons at once'), off('offline-training', 'Treo máy sau khi thoát', 'Training after logout'),
    on('bots', 'Bot', 'Bots'), { ...off('test-bots', 'Bot thử của nhà phát triển', 'Developer test bots'), singleHostOnly: true },
    on('own-events', 'Sự kiện riêng', 'Own events'), on('gifts', 'Quà tặng', 'Gifts'), on('castle-siege', 'Công thành', 'Castle Siege'), on('guild-war', 'Guild War', 'Guild war')] },
];

const FUNCTIONS = new Map(HOST_FUNCTION_GROUPS.flatMap((g) => g.functions).map((f) => [f.key, f]));
export const HOST_FUNCTION_KEYS: readonly string[] = [...FUNCTIONS.keys()];

/** The limits which count when no number is set; `null`: only the licence decides. */
export const HOST_LIMIT_DEFAULTS = { offline: { players: 3, bots: 10 }, linked: { players: null, bots: null } } as const;
export const MAX_HOST_LIMIT = 100_000;

/** The feature id with which HNMO opens the page of the test bots; it counts only when the signed policy names it. */
export const TEST_BOTS_FEATURE_ID = 'scale-bots:test-bots';

/** What was switched. Whatever is missing keeps its default. */
export interface HostSwitches {
  features: Record<string, boolean>;
  players: number | null;
  bots: number | null;
  /** Optional signed raised free player cap from the 5-host referral gift (Row 49). Ignored by 1.0.9 servers. */
  referralPlayers?: number | null;
}

export type HostKind = 'offline' | 'linked';

export interface HostRulesConfig {
  offline: HostSwitches;
  linked: HostSwitches;
  hosts: Record<string, HostSwitches>;
}

/** What a server gets: only its own switches, never those of other hosts. */
export interface SignedHostRules {
  offline: HostSwitches | null;
  linked: HostSwitches | null;
  host: HostSwitches | null;
}

const limit = (value: unknown, min: number): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= MAX_HOST_LIMIT ? value : null;

export const isEmptySwitches = (s: HostSwitches): boolean =>
  Object.keys(s.features).length === 0 && s.players === null && s.bots === null && (s.referralPlayers ?? null) === null;

/** Takes known functions and sensible numbers; for a kind of host, what equals the default is left out. */
export function normalizeHostSwitches(raw: unknown, kind?: HostKind): HostSwitches {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const given = obj.features && typeof obj.features === 'object' && !Array.isArray(obj.features) ? obj.features as Record<string, unknown> : {};
  const features: Record<string, boolean> = {};
  for (const [key, f] of FUNCTIONS) {
    const value = Object.hasOwn(given, key) ? given[key] : undefined;
    if (typeof value !== 'boolean') continue;
    if (kind && (f.singleHostOnly || value === (kind === 'linked' || f.offline))) continue;
    features[key] = value;
  }
  return { features, players: limit(obj.players, 1), bots: limit(obj.bots, 0) };
}

export function normalizeHostRules(raw: unknown): HostRulesConfig {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const hosts: Record<string, HostSwitches> = {};
  if (obj.hosts && typeof obj.hosts === 'object' && !Array.isArray(obj.hosts)) {
    for (const [key, value] of Object.entries(obj.hosts as Record<string, unknown>)) {
      const machine = cleanMachine(key);
      const switches = normalizeHostSwitches(value);
      if (machine && !isEmptySwitches(switches)) hosts[machine] = switches;
    }
  }
  return { offline: normalizeHostSwitches(obj.offline, 'offline'), linked: normalizeHostSwitches(obj.linked, 'linked'), hosts };
}

/** Checks what the console sends. Unlike the reading above it refuses, so nothing is dropped without a word. */
export function parseHostSwitches(raw: unknown, kind?: HostKind): HostSwitches | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!obj.features || typeof obj.features !== 'object' || Array.isArray(obj.features)) return null;
  for (const [key, value] of Object.entries(obj.features as Record<string, unknown>)) {
    const f = FUNCTIONS.get(key);
    if (!f || typeof value !== 'boolean' || (kind && f.singleHostOnly)) return null;
  }
  if (obj.players != null && limit(obj.players, 1) === null) return null;
  if (obj.bots != null && limit(obj.bots, 0) === null) return null;
  return normalizeHostSwitches(obj, kind);
}

/**
 * The part of the rules one server gets. The switches under a former id of the computer still count: all of them when
 * the id is proven (`grant`), only what is switched off when it is just claimed (`restrict`).
 */
export function hostRulesFor(config: HostRulesConfig, machine: string, legacy?: { grant?: string | null; restrict?: string | null } | null): SignedHostRules | undefined {
  const of = (id: string | null | undefined): HostSwitches | undefined => { const m = cleanMachine(id); return m ? config.hosts[m] : undefined; };
  const own = of(machine), proven = of(legacy?.grant), claimed = of(legacy?.restrict);
  const claimedOff = Object.fromEntries(Object.entries(claimed?.features ?? {}).filter(([, value]) => !value));
  const host: HostSwitches = {
    features: { ...claimedOff, ...proven?.features, ...own?.features },
    players: own?.players ?? proven?.players ?? null,
    bots: own?.bots ?? proven?.bots ?? null,
  };
  const sent = (s: HostSwitches) => isEmptySwitches(s) ? null : s;
  const rules = { offline: sent(config.offline), linked: sent(config.linked), host: sent(host) };
  return rules.offline || rules.linked || rules.host ? rules : undefined;
}

/**
 * The switches of one of the developer's own computers: every function is open there without a Google account, and only
 * the licence limits players (owner, 2026-12-26). What is switched for that computer by hand goes first.
 */
export function developerRules(rules: SignedHostRules | undefined): SignedHostRules {
  const own = rules?.host;
  return {
    offline: rules?.offline ?? null,
    linked: rules?.linked ?? null,
    host: {
      features: { ...Object.fromEntries(HOST_FUNCTION_KEYS.map((key) => [key, true])), ...own?.features },
      players: own?.players ?? MAX_HOST_LIMIT,
      bots: own?.bots ?? MAX_HOST_LIMIT,
      ...(own?.referralPlayers != null ? { referralPlayers: own.referralPlayers } : {}),
    },
  };
}

export const FIVE_HOST_REFERRAL_PLAYER_LIMIT = 25;
const FREE_LINKED_PLAYER_LIMIT = 10;

/**
 * Attaches `host.referralPlayers = 25` (a signed field of its own, separate from lower-only `host.players`)
 * when a linked host has at least 5 qualified referred hosts (Row 49). 1.0.9 servers ignore the field.
 * Does NOT attach the gift when the owner explicitly set a lower limit (< 10) for this host or for linked hosts.
 */
export function applyReferralPlayerLimit(
  rules: SignedHostRules | undefined,
  qualifiedReferredHosts: number,
): SignedHostRules | undefined {
  if (!Number.isFinite(qualifiedReferredHosts) || qualifiedReferredHosts < 5) {
    return rules;
  }

  const hostLimit = rules?.host?.players ?? null;
  if (hostLimit !== null && hostLimit < FREE_LINKED_PLAYER_LIMIT) {
    return rules;
  }

  const linkedLimit = rules?.linked?.players ?? null;
  if (hostLimit === null && linkedLimit !== null && linkedLimit < FREE_LINKED_PLAYER_LIMIT) {
    return rules;
  }

  return {
    offline: rules?.offline ?? null,
    linked: rules?.linked ?? null,
    host: {
      features: { ...(rules?.host?.features ?? {}) },
      players: hostLimit,
      bots: rules?.host?.bots ?? null,
      referralPlayers: FIVE_HOST_REFERRAL_PLAYER_LIMIT,
    },
  };
}
