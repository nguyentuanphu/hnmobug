// VG-AF-01: Hub 30-Clip Admin Embedded Video Guides Manifest (schemaVersion: 2).
// Zero zip bloat: videos stream externally from download.hnmo.au or youtube-nocookie.com
// only on explicit user click. Strict origin allowlist & zero GitHub links.

import { createHash } from 'node:crypto';
import type { Store } from './hub.mts';
import { isValidLowerSha256 } from './manifest-integrity.mts';

export const GUIDES_MANIFEST_SCHEMA_VERSION = 2;
export const GUIDES_CDN_BASE_URL = 'https://download.hnmo.au/guides/';
export const GUIDES_MANIFEST_STORAGE_KEY = 'config/guides-manifest-v2';
export const GUIDES_MANIFEST_PREVIOUS_KEY = 'config/guides-manifest-v2-prev';
export const GUIDES_MANIFEST_AUDIT_KEY = 'config/guides-manifest-audit-v1';

export interface GuideLinkUpdate {
  guideId: string;
  en?: string | null;
  vi?: string | null;
}

export interface GuidesManifestAuditEntry {
  at: string;
  deviceId: string;
  action: 'update' | 'undo';
  guideIds: string[];
}

const ALLOWED_CDN_ORIGIN = 'https://download.hnmo.au';
const ALLOWED_YOUTUBE_EMBED_PREFIX = 'https://www.youtube-nocookie.com/embed/';
const FORBIDDEN_CODE_HOST_RE = /(?:github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org)/i;
const GUIDE_ID_RE = /^g(?:0[1-9]|[12][0-9]|30)-[a-z0-9-]+$/;

export interface LocalizedPair {
  en: string;
  vi: string;
}

export interface GuideCategory {
  categoryId:
    | 'setup-online'
    | 'branding-ui'
    | 'rates-drops-resets'
    | 'shops-cashshop-items'
    | 'bots-events-bosses'
    | 'guilds-security-backup';
  order: number;
  title: LocalizedPair;
}

export interface GuideVideoSource {
  kind: 'cdn-mp4' | 'youtube-unlisted';
  url: string;
  webmFallbackUrl?: string | null;
  posterUrl: string;
  sha256: string | null;
}

export interface GuideEntry {
  guideId: string;
  categoryId: GuideCategory['categoryId'];
  order: number;
  enabled: boolean;
  durationSeconds: number;
  routes: string[];
  title: LocalizedPair;
  summary: LocalizedPair;
  keywords: { en: string[]; vi: string[] };
  videoSources: { en: GuideVideoSource; vi: GuideVideoSource };
  captions: { en: string | null; vi: string | null };
  fallbackSteps: { en: string[]; vi: string[] };
}

export interface GuidesManifest {
  schemaVersion: typeof GUIDES_MANIFEST_SCHEMA_VERSION;
  updatedAtUtc: string;
  cdnBaseUrl: string;
  categories: GuideCategory[];
  guides: GuideEntry[];
}

export const GUIDE_CATEGORIES: readonly GuideCategory[] = [
  {
    categoryId: 'setup-online',
    order: 1,
    title: { en: 'Setup, Launch & Online', vi: 'Cài đặt, Khởi chạy & Online' },
  },
  {
    categoryId: 'branding-ui',
    order: 2,
    title: { en: 'Server Name, Branding & UI', vi: 'Tên server, Thương hiệu & Giao diện' },
  },
  {
    categoryId: 'rates-drops-resets',
    order: 3,
    title: { en: 'EXP, Drops, Upgrading & Resets', vi: 'EXP, Rơi đồ, Đập ngọc & Reset' },
  },
  {
    categoryId: 'shops-cashshop-items',
    order: 4,
    title: { en: 'Starter Kits, Shops, Cash Shop & Items', vi: 'Tân thủ, Cửa hàng, Cash Shop & Vật phẩm' },
  },
  {
    categoryId: 'bots-events-bosses',
    order: 5,
    title: { en: 'Bots, AutoPlay, Events & Bosses', vi: 'Bot AI, AutoPlay, Sự kiện & Boss' },
  },
  {
    categoryId: 'guilds-security-backup',
    order: 6,
    title: { en: 'Guilds, Security, Backup & Troubleshooting', vi: 'Guild, Bảo mật, Sao lưu & Khắc phục lỗi' },
  },
] as const;

type SeedTuple = readonly [
  guideId: string,
  categoryId: GuideCategory['categoryId'],
  order: number,
  durationSeconds: number,
  titleEn: string,
  titleVi: string,
  summaryEn: string,
  summaryVi: string,
  routes: readonly string[],
  kwEn: readonly string[],
  kwVi: readonly string[],
];

const GUIDE_SEEDS: readonly SeedTuple[] = [
  ['g01-first-time-setup', 'setup-online', 1, 58, 'First-Time Server Setup', 'Thiết lập máy chủ lần đầu', 'Launch HNMO Server.exe from a dedicated folder with zero collisions.', 'Mở HNMO Server.exe từ thư mục riêng, không trùng thư mục Client.', ['/setup', '/finish-setup'], ['setup', 'install', 'folder', 'launcher'], ['cai dat', 'thiet lap', 'thu muc']],
  ['g02-web-desktop-client-launch', 'setup-online', 2, 48, 'Web & Desktop Client Launch', 'Mở Web & Desktop Client', 'Run the game client from its own HNMO-Client folder with Office PC compat mode.', 'Chạy client game từ thư mục HNMO-Client riêng, hỗ trợ chế độ máy văn phòng.', ['/finish-setup', '/download'], ['client', 'web', 'desktop', 'office gpu', 'compat'], ['mo game', 'ban web', 'may van phong']],
  ['g03-one-click-cloudflare-tunnel', 'setup-online', 3, 52, '1-Click Online with Friends', 'Mở Online 1 chạm (Cloudflare Tunnel)', 'Share your server online with friends using Cloudflare Tunnel with zero port forwarding.', 'Mở online cho bạn bè qua Cloudflare Tunnel mà không cần mở port modem.', ['/finish-setup', '/host-settings'], ['online', 'cloudflare', 'tunnel', 'friends', 'share'], ['mo online', 'chia se', 'khong mo port']],
  ['g04-advanced-online-hosting', 'setup-online', 4, 55, 'Advanced Online Hosting', 'Mở Online nâng cao (Tailscale / VPS / Tên miền)', 'Configure Tailscale, Linux VPS, or a custom HTTPS domain.', 'Cấu hình Tailscale, Linux VPS hoặc tên miền HTTPS riêng.', ['/host-settings', '/network-analyzer'], ['tailscale', 'vps', 'domain', 'https', 'port'], ['ten mien', 'may chu ao', 'mang rieng']],
  ['g05-admin-login-and-gm', 'setup-online', 5, 45, 'Admin Login & GM Permissions', 'Đăng nhập Admin & phân quyền GM', 'Sign in with Google OAuth or cookie-blocked fallback and assign GM roles.', 'Đăng nhập bằng Google OAuth hoặc mã cục bộ và phân quyền GM.', ['/setup', '/api-keys', '/accounts'], ['login', 'google', 'cookie', 'gm', 'role', 'permission'], ['dang nhap', 'phan quyen', 'quan tri']],

  ['g06-server-name-and-tagline', 'branding-ui', 6, 40, 'Server Name, Tagline & Description', 'Tên server, khẩu hiệu & mô tả', 'Set your server name, tagline, and description across Launcher, Web, and Hub.', 'Đặt tên server, khẩu hiệu và mô tả hiển thị trên Launcher, Web và Hub.', ['/brand', '/finish-setup'], ['name', 'tagline', 'description', 'title'], ['ten server', 'mo ta', 'khau hieu']],
  ['g07-custom-branding-assets', 'branding-ui', 7, 50, 'Custom Branding (Logo, Icon & Backgrounds)', 'Tùy biến logo, icon & hình nền', 'Upload HTTPS-verified logo, icon, and launcher/web backgrounds.', 'Cập nhật logo, icon và hình nền launcher/web qua liên kết HTTPS hợp lệ.', ['/brand', '/website-appearance'], ['logo', 'icon', 'background', 'theme', 'brand'], ['thuong hieu', 'hinh nen', 'giao dien']],
  ['g08-community-links-and-motd', 'branding-ui', 8, 42, 'Community Links & In-Game MOTD', 'Link cộng đồng (Discord/Zalo) & thông báo', 'Configure Discord/Zalo community links and in-game welcome notices.', 'Thiết lập link Discord/Zalo cộng đồng và thông báo chào mừng trong game.', ['/website-appearance', '/host-settings'], ['discord', 'zalo', 'community', 'motd', 'notice'], ['cong dong', 'thong bao', 'chao mung']],
  ['g09-multi-season-and-subservers', 'branding-ui', 9, 54, 'Multi-Season & Sub-Servers', 'Quản lý đa Season & sub-server', 'Manage S6.3, S9, Classic 0.97d, and PK/Non-PK/VIP sub-servers.', 'Quản lý các Season S6.3, S9, Classic 0.97d và kênh PK/Non-PK/VIP.', ['/seasons', '/season-plan'], ['season', 'classic', 's9', 's6', 'sub-server', 'pk', 'vip'], ['da season', 'phien ban', 'kenh']],
  ['g10-language-and-timezone', 'branding-ui', 10, 38, 'EN/VI Language & Server Timezone', 'Ngôn ngữ EN/VI & múi giờ', 'Switch EN/VI interface language and align event timetables to local time.', 'Chuyển đổi ngôn ngữ EN/VI và đồng bộ lịch sự kiện theo múi giờ.', ['/host-settings', '/timetable'], ['language', 'english', 'vietnamese', 'timezone', 'clock'], ['ngon ngu', 'tieng viet', 'mui gio', 'gio su kien']],

  ['g11-difficulty-presets', 'rates-drops-resets', 11, 44, '1-Click Difficulty Presets', 'Preset độ khó 1 chạm', 'Apply Easy, Medium, or Hard difficulty presets safely.', 'Áp dụng nhanh gói độ khó Dễ, Vừa hoặc Khó chỉ với 1 chạm.', ['/finish-setup', '/host-settings'], ['preset', 'easy', 'medium', 'hard', 'difficulty'], ['do kho', 'de', 'vua', 'kho', 'nhanh']],
  ['g12-exp-master-party-rates', 'rates-drops-resets', 12, 50, 'EXP, Master & Party Rates', 'Tỉ lệ EXP, Master EXP & Party', 'Tune base EXP, Master EXP, Party bonus, and reset/level scaling.', 'Điều chỉnh EXP cơ bản, Master EXP, thưởng tổ đội và hệ số theo cấp.', ['/game-configuration', '/rates'], ['exp', 'master exp', 'party', 'level', 'scaling'], ['kinh nghiem', 'diem master', 'to doi']],
  ['g13-drop-rates-zen-jewels', 'rates-drops-resets', 13, 52, 'Drop Rates, Zen & Jewels', 'Tỉ lệ rơi đồ, Zen & Ngọc', 'Adjust Zen, Bless/Soul/Life/Chaos, Excellent, Luck, Skill, and Socket drops.', 'Cân chỉnh tỉ lệ rơi Zen, ngọc Bless/Soul/Life/Chaos, đồ Hoàn Hảo và Socket.', ['/game-configuration', '/drops'], ['drop', 'zen', 'bless', 'soul', 'life', 'chaos', 'exl', 'socket'], ['roi do', 'ngoc', 'tinh nang', 'may man']],
  ['g14-jewel-upgrade-and-chaos', 'rates-drops-resets', 14, 56, 'Jewel Upgrading & Chaos Machine', 'Đập ngọc & máy Chaos', 'Configure +1..+15 upgrade rates and Chaos Machine mixes for Wings/Fenrir.', 'Thiết lập tỉ lệ đập đồ +1..+15 và xoay máy Chaos tạo Cánh/Fenrir.', ['/chaos-machine', '/s6-events'], ['upgrade', '+15', 'chaos machine', 'wings', 'fenrir', 'dinorant'], ['dap ngoc', 'ep canh', 'quay do']],
  ['g15-reset-and-grand-reset', 'rates-drops-resets', 15, 48, 'Reset & Grand Reset Rules', 'Luật Reset & Grand Reset', 'Set Reset/Grand Reset level requirements, Zen/Jewel costs, and stat rules.', 'Cấu hình cấp độ yêu cầu, phí Zen/Ngọc và điểm cộng khi Reset/Grand Reset.', ['/resets', '/game-configuration'], ['reset', 'grand reset', 'cost', 'points', 'keep stats'], ['chuyen sinh', 'giu diem', 'phi reset']],

  ['g16-starter-kits', 'shops-cashshop-items', 16, 44, 'Starter Kits', 'Quà tân thủ & trang bị khởi đầu', 'Customize newborn gear, weapons, Zen, and starting stats.', 'Tùy chỉnh trang bị tân thủ, vũ khí, Zen và điểm khởi tạo nhân vật.', ['/onboarding', '/starter-kit'], ['starter', 'newborn', 'welcome', 'kit', 'zen'], ['tan thu', 'qua khoi dau', 'trang bi dau']],
  ['g17-merchant-shops-hot-reload', 'shops-cashshop-items', 17, 58, 'Merchant Shops & Hot-Reload', 'Cửa hàng NPC & ngọc skill Elf', 'Add items and Group 12 Elf skill orbs without slot overlap and hot-reload.', 'Thêm vật phẩm, ngọc Elf (Group 12) tránh đè slot và áp dụng nóng.', ['/merchants', '/items'], ['shop', 'npc', 'merchant', 'orb', 'group 12', 'slot', 'overlap', 'reload'], ['cua hang', 'them do', 'de slot', 'ap dung ngay']],
  ['g18-cash-shop-and-pricing', 'shops-cashshop-items', 18, 52, 'Cash Shop (X-Shop) & Pricing', 'Cash Shop & giá WCoin', 'Manage WCoinC/WCoinP/Goblin Points prices and fix not-for-sale items.', 'Thiết lập giá WCoinC/WCoinP/Goblin Points và sửa lỗi vật phẩm không bán.', ['/cash-shop', '/x-shop'], ['cash shop', 'x-shop', 'wcoin', 'goblin', 'not for sale', 'price'], ['shop x', 'dinh gia', 'khong ban']],
  ['g19-accounts-coins-grant-unstuck', 'shops-cashshop-items', 19, 46, 'Accounts, Coin Top-Up & Unstuck', 'Tài khoản, nạp Coin, phát đồ & kẹt nhân vật', 'Top up account coins, grant items directly, and unstuck characters.', 'Nạp Coin cho tài khoản, trao vật phẩm trực tiếp và gỡ kẹt nhân vật.', ['/accounts', '/characters', '/bank-top-ups'], ['account', 'top-up', 'grant item', 'unstuck', 'coin'], ['tai khoan', 'nap coin', 'phat do', 'go ket']],
  ['g20-hd-visuals-transmog-dropguide', 'shops-cashshop-items', 20, 50, 'HD Visuals, Transmog & Drop Guide', 'Đồ họa HD, Transmog & +15 trong suốt', 'Enable +7..+15 HD glow, Transmog wardrobe, Classic +15 transparent, and Drop Guide.', 'Bật hào quang HD +7..+15, Transmog, +15 trong suốt và tra cứu rơi đồ.', ['/website-appearance', '/armory', '/drops'], ['hd', 'glow', '+15', 'transparent', 'transmog', 'drop guide'], ['do hoa', 'trong suot', 'thoi trang', 'tra roi do']],

  ['g21-ai-player-bots', 'bots-events-bosses', 21, 52, 'AI Player Bots', 'Bot AI (preset, đồ, Anti-KS)', 'Spawn AI player bots with gear presets, map coordinates, and Anti-KS.', 'Tạo Bot người chơi AI với preset đồ, tọa độ map và chế độ nhường bãi.', ['/bots', '/players'], ['bot', 'ai', 'preset', 'gear', 'anti-ks', 'coords'], ['bot nguoi choi', 'toa do', 'nhuong bai']],
  ['g22-autoplay-loot-offstore', 'bots-events-bosses', 22, 48, 'AutoPlay, Smart Loot & Off-Store', 'AutoPlay, lọc nhặt đồ & Off-Store', 'Configure AutoPlay policy, smart loot filters, and offline personal stores.', 'Cấu hình chính sách AutoPlay, lọc nhặt đồ thông minh và treo bán Offline.', ['/ultimate-autoplay', '/off-store'], ['autoplay', 'loot filter', 'off-store', 'off-attack'], ['tu dong choi', 'loc do', 'treo ban']],
  ['g23-classic-events-schedule', 'bots-events-bosses', 23, 50, 'Classic Event Schedules & Rewards', 'Lịch & thưởng sự kiện (BC, DS, CC, IT)', 'Schedule Blood Castle, Devil Square, Chaos Castle, Illusion Temple, and Golden Invasion.', 'Đặt lịch và phần thưởng cho Blood Castle, Devil Square, Chaos Castle và Rồng Vàng.', ['/s6-events', '/timetable'], ['blood castle', 'devil square', 'chaos castle', 'illusion', 'golden'], ['su kien', 'lich', 'rong vang']],
  ['g24-world-bosses', 'bots-events-bosses', 24, 48, 'World Bosses', 'Boss thế giới & bảng rơi', 'Tune Kundun, Selupan, Erohim, and Medusa spawn timers, HP, and drops.', 'Chỉnh thời gian hồi sinh, máu/sát thương và đồ rơi của Boss Kundun, Selupan, Erohim, Medusa.', ['/s9-events', '/bosses', '/monsters'], ['boss', 'kundun', 'selupan', 'erohim', 'medusa', 'timer', 'hp'], ['boss the gioi', 'hoi sinh', 'roi do']],
  ['g25-engagement-and-cross-host', 'bots-events-bosses', 25, 54, 'Engagement Suite & Cross-Host Arena', 'Nhiệm vụ ngày, BXH tuần & Liên-Server', 'Manage Daily Quests, Free Pass, Weekly Rankings, and opt-in Cross-Host Arena.', 'Quản lý Nhiệm vụ ngày, Free Pass, BXH tuần và Đấu trường Liên-Server.', ['/engagement', '/cross-host-arena'], ['daily quest', 'battle pass', 'weekly', 'ranking', 'cross-host', 'arena'], ['nhiem vu ngay', 'bang xep hang', 'lien server']],

  ['g26-guilds-siege-pvp', 'guilds-security-backup', 26, 54, 'Guilds, Castle Siege & PvP/PK Rules', 'Guild, Công Thành Chiến & luật PK theo map', 'Manage guilds, alliances, Castle Siege schedules, and per-map PK rules.', 'Quản lý Guild, liên minh, lịch Công Thành Chiến và luật PK từng bản đồ.', ['/guilds', '/castle-siege', '/arena-settings'], ['guild', 'alliance', 'castle siege', 'pvp', 'pk'], ['bang hoi', 'cong thanh', 'luat pk']],
  ['g27-anticheat-limits-bans-logs', 'guilds-security-backup', 27, 50, 'Anti-Cheat, Limits, Bans & Trade Logs', 'Chống hack, giới hạn & log giao dịch', 'Set IP/account limits, anti-cheat rules, bans/mutes, and inspect trade/dupe logs.', 'Thiết lập giới hạn IP/tài khoản, chống hack, khóa tài khoản và xem log giao dịch.', ['/anti-cheat', '/activity-log', '/banned-words'], ['anti-cheat', 'ban', 'mute', 'limit', 'dupe', 'trade log'], ['chong gian lan', 'khoa acc', 'nhat ky']],
  ['g28-undo-restore-backups', 'guilds-security-backup', 28, 52, 'Undo, Restore & .hnmo Backups', 'Hoàn tác, sao lưu .hnmo & chuyển máy', 'Use one-click undo/restore and export .hnmo backups to migrate to a new PC.', 'Dùng hoàn tác/khôi phục 1 chạm và xuất gói .hnmo để chuyển sang máy mới.', ['/setup', '/maintenance-tools', '/backups'], ['backup', 'restore', 'undo', 'hnmo', 'migrate', 'new pc'], ['sao luu', 'khoi phuc', 'hoan tac', 'chuyen may']],
  ['g29-one-click-safe-auto-update', 'guilds-security-backup', 29, 44, '1-Click Safe Auto-Update', 'Cập nhật 1 chạm an toàn', 'Apply signed HNMO updates with automatic backup and zero data loss.', 'Cập nhật HNMO có chữ ký số kèm sao lưu tự động, không mất dữ liệu.', ['/updates', '/hnmo-update'], ['update', 'upgrade', 'rollback', 'safe', 'version'], ['cap nhat', 'nang cap', 'khong mat du lieu']],
  ['g30-top-5-quick-fixes', 'guilds-security-backup', 30, 56, 'Top 5 Quick Fixes', '5 lỗi nhanh thường gặp', 'Resolve No data installed, folder collision, UNC path, blocked cookies, and office GPU issues.', 'Xử lý nhanh lỗi thiếu dữ liệu, trùng thư mục, đường dẫn mạng UNC, chặn cookie và GPU văn phòng.', ['/crash-watch', '/video-guides', '/setup'], ['fix', 'no data', 'collision', 'unc', 'cookie', 'office gpu', 'black screen'], ['sua loi', 'khong co du lieu', 'trung thu muc', 'chan cookie']],
];

function buildGuideEntry(seed: SeedTuple): GuideEntry {
  const [
    guideId,
    categoryId,
    order,
    durationSeconds,
    titleEn,
    titleVi,
    summaryEn,
    summaryVi,
    routes,
    kwEn,
    kwVi,
  ] = seed;

  return {
    guideId,
    categoryId,
    order,
    enabled: true,
    durationSeconds,
    routes: [...routes],
    title: { en: titleEn, vi: titleVi },
    summary: { en: summaryEn, vi: summaryVi },
    keywords: { en: [...kwEn], vi: [...kwVi] },
    videoSources: {
      en: {
        kind: 'cdn-mp4',
        url: `${GUIDES_CDN_BASE_URL}${guideId}-en.mp4`,
        webmFallbackUrl: `${GUIDES_CDN_BASE_URL}${guideId}-en.webm`,
        posterUrl: `${GUIDES_CDN_BASE_URL}${guideId}-en.webp`,
        sha256: null,
      },
      vi: {
        kind: 'cdn-mp4',
        url: `${GUIDES_CDN_BASE_URL}${guideId}-vi.mp4`,
        webmFallbackUrl: `${GUIDES_CDN_BASE_URL}${guideId}-vi.webm`,
        posterUrl: `${GUIDES_CDN_BASE_URL}${guideId}-vi.webp`,
        sha256: null,
      },
    },
    captions: { en: null, vi: null },
    fallbackSteps: {
      en: [
        `Open ${routes[0]} in the HNMO Admin Panel.`,
        summaryEn,
        'Save changes and verify status in the server overview.',
      ],
      vi: [
        `Mở mục ${routes[0]} trong bảng điều khiển HNMO Admin.`,
        summaryVi,
        'Lưu thay đổi và kiểm tra trạng thái ở màn hình tổng quan.',
      ],
    },
  };
}

export const DEFAULT_GUIDES_MANIFEST: GuidesManifest = {
  schemaVersion: GUIDES_MANIFEST_SCHEMA_VERSION,
  updatedAtUtc: '2026-12-30T07:20:00Z',
  cdnBaseUrl: GUIDES_CDN_BASE_URL,
  categories: GUIDE_CATEGORIES.map((c) => ({ ...c, title: { ...c.title } })),
  guides: GUIDE_SEEDS.map(buildGuideEntry),
};

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  'youtu.be',
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

/**
 * Normalizes a pasted YouTube URL (youtu.be, watch?v=, embed/, shorts/) into
 * a strict privacy-enhanced https://www.youtube-nocookie.com/embed/<id> URL.
 */
export function normalizeYouTubeEmbedUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || FORBIDDEN_CODE_HOST_RE.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;

  const segments = parsed.pathname.split('/').filter(Boolean);
  let videoId: string | null = null;
  if (host === 'youtu.be') {
    videoId = segments.length === 1 ? segments[0] : null;
  } else if (parsed.pathname === '/watch') {
    videoId = parsed.searchParams.get('v');
  } else if (segments.length === 2 && (segments[0] === 'embed' || segments[0] === 'shorts')) {
    videoId = segments[1];
  }

  if (!videoId || !YOUTUBE_ID_RE.test(videoId)) return null;
  return `${ALLOWED_YOUTUBE_EMBED_PREFIX}${videoId}`;
}

export function isAllowedGuideMediaUrl(
  rawUrl: unknown,
  kind: 'cdn' | 'youtube-unlisted' = 'cdn',
): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  const trimmed = rawUrl.trim();
  if (FORBIDDEN_CODE_HOST_RE.test(trimmed)) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;

  if (kind === 'youtube-unlisted') {
    return trimmed.startsWith(ALLOWED_YOUTUBE_EMBED_PREFIX) && trimmed.length > ALLOWED_YOUTUBE_EMBED_PREFIX.length;
  }
  return parsed.origin === ALLOWED_CDN_ORIGIN && parsed.pathname.startsWith('/guides/');
}

function containsForbiddenCodeHostText(text: string): boolean {
  return FORBIDDEN_CODE_HOST_RE.test(text);
}

function validateVideoSource(src: GuideVideoSource): string | null {
  if (src.kind === 'cdn-mp4') {
    if (!isAllowedGuideMediaUrl(src.url, 'cdn')) return 'invalid_cdn_video_url';
    if (src.webmFallbackUrl && !isAllowedGuideMediaUrl(src.webmFallbackUrl, 'cdn')) {
      return 'invalid_cdn_webm_url';
    }
  } else if (src.kind === 'youtube-unlisted') {
    if (!isAllowedGuideMediaUrl(src.url, 'youtube-unlisted')) return 'invalid_youtube_embed_url';
  } else {
    return 'invalid_video_kind';
  }

  if (!isAllowedGuideMediaUrl(src.posterUrl, 'cdn')) return 'invalid_poster_url';
  if (src.sha256 !== null && !isValidLowerSha256(src.sha256)) return 'invalid_sha256';
  return null;
}

export function validateGuidesManifest(
  candidate: GuidesManifest,
): { ok: true } | { ok: false; error: string } {
  if (!candidate || typeof candidate !== 'object') return { ok: false, error: 'invalid_manifest' };
  if (candidate.schemaVersion !== GUIDES_MANIFEST_SCHEMA_VERSION) {
    return { ok: false, error: 'invalid_schema_version' };
  }
  if (!isAllowedGuideMediaUrl(candidate.cdnBaseUrl, 'cdn')) {
    return { ok: false, error: 'invalid_cdn_base_url' };
  }
  if (!Array.isArray(candidate.categories) || candidate.categories.length !== 6) {
    return { ok: false, error: 'invalid_category_count' };
  }
  const categoryIds = new Set(candidate.categories.map((c) => c.categoryId));
  if (categoryIds.size !== 6) return { ok: false, error: 'duplicate_category_id' };

  if (!Array.isArray(candidate.guides) || candidate.guides.length !== 30) {
    return { ok: false, error: 'invalid_guide_count' };
  }

  const seenIds = new Set<string>();
  const seenOrders = new Set<number>();
  const groupCounts = new Map<string, number>();

  for (const g of candidate.guides) {
    if (!GUIDE_ID_RE.test(g.guideId)) return { ok: false, error: `invalid_guide_id:${g.guideId}` };
    if (seenIds.has(g.guideId)) return { ok: false, error: `duplicate_guide_id:${g.guideId}` };
    seenIds.add(g.guideId);

    if (!Number.isInteger(g.order) || g.order < 1 || g.order > 30 || seenOrders.has(g.order)) {
      return { ok: false, error: `invalid_order:${g.guideId}` };
    }
    seenOrders.add(g.order);

    if (!categoryIds.has(g.categoryId)) {
      return { ok: false, error: `unknown_category:${g.guideId}` };
    }
    groupCounts.set(g.categoryId, (groupCounts.get(g.categoryId) ?? 0) + 1);

    if (!Number.isInteger(g.durationSeconds) || g.durationSeconds < 30 || g.durationSeconds > 60) {
      return { ok: false, error: `invalid_duration:${g.guideId}` };
    }
    if (!Array.isArray(g.routes) || g.routes.length === 0) {
      return { ok: false, error: `missing_routes:${g.guideId}` };
    }

    const textBlob = [
      g.title.en,
      g.title.vi,
      g.summary.en,
      g.summary.vi,
      ...g.keywords.en,
      ...g.keywords.vi,
      ...g.fallbackSteps.en,
      ...g.fallbackSteps.vi,
    ].join('\n');
    if (containsForbiddenCodeHostText(textBlob)) {
      return { ok: false, error: `forbidden_code_host_text:${g.guideId}` };
    }

    const enErr = validateVideoSource(g.videoSources.en);
    if (enErr) return { ok: false, error: `${enErr}:${g.guideId}:en` };
    const viErr = validateVideoSource(g.videoSources.vi);
    if (viErr) return { ok: false, error: `${viErr}:${g.guideId}:vi` };

    if (g.captions.en && !isAllowedGuideMediaUrl(g.captions.en, 'cdn')) {
      return { ok: false, error: `invalid_caption_url:${g.guideId}:en` };
    }
    if (g.captions.vi && !isAllowedGuideMediaUrl(g.captions.vi, 'cdn')) {
      return { ok: false, error: `invalid_caption_url:${g.guideId}:vi` };
    }
  }

  for (const cat of candidate.categories) {
    if (groupCounts.get(cat.categoryId) !== 5) {
      return { ok: false, error: `invalid_group_size:${cat.categoryId}` };
    }
  }

  return { ok: true };
}

export function computeGuidesManifestEtag(manifest: GuidesManifest): string {
  const hash = createHash('sha256')
    .update(JSON.stringify(manifest))
    .digest('hex')
    .slice(0, 24);
  return `"guides-v2-${hash}"`;
}

export const ADMIN_ONLY_GUIDE_IDS = new Set<string>(['g21-ai-player-bots']);

/** Strips admin-only bot guides and bot labels from public Hub responses. */
export function stripAdminOnlyGuidesForPublic(manifest: GuidesManifest): GuidesManifest {
  return {
    ...manifest,
    categories: manifest.categories.map((cat) =>
      cat.categoryId === 'bots-events-bosses'
        ? {
            ...cat,
            categoryId: 'events-bosses' as GuideCategory['categoryId'],
            title: { en: 'AutoPlay, Events & Bosses', vi: 'AutoPlay, Sự kiện & Boss' },
          }
        : cat,
    ),
    guides: manifest.guides
      .filter((g) => !ADMIN_ONLY_GUIDE_IDS.has(g.guideId))
      .map((g) =>
        g.categoryId === 'bots-events-bosses'
          ? { ...g, categoryId: 'events-bosses' as GuideCategory['categoryId'] }
          : g,
      ),
  };
}

export async function readGuidesManifest(store: Store): Promise<GuidesManifest> {
  try {
    const stored = (await store.get(GUIDES_MANIFEST_STORAGE_KEY, {
      type: 'json',
    })) as GuidesManifest | null;
    if (stored && validateGuidesManifest(stored).ok) {
      return stored;
    }
  } catch {
    // Fall back to deterministic built-in 30-clip manifest
  }
  return DEFAULT_GUIDES_MANIFEST;
}

export async function saveGuidesManifestOverride(
  store: Store,
  candidate: GuidesManifest,
): Promise<{ ok: true; etag: string } | { ok: false; error: string }> {
  const checked = validateGuidesManifest(candidate);
  if (!checked.ok) return checked;
  await store.setJSON(GUIDES_MANIFEST_STORAGE_KEY, candidate as never);
  return { ok: true, etag: computeGuidesManifestEtag(candidate) };
}

export async function readGuidesManifestAudit(store: Store, limit = 30): Promise<GuidesManifestAuditEntry[]> {
  try {
    const raw = (await store.get(GUIDES_MANIFEST_AUDIT_KEY, { type: 'json' })) as GuidesManifestAuditEntry[] | null;
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, Math.max(1, limit));
  } catch {
    return [];
  }
}

async function appendGuidesManifestAudit(store: Store, entry: GuidesManifestAuditEntry): Promise<GuidesManifestAuditEntry[]> {
  const prev = await readGuidesManifestAudit(store, 50);
  const next = [entry, ...prev].slice(0, 50);
  await store.setJSON(GUIDES_MANIFEST_AUDIT_KEY, next as never);
  return next;
}

export async function updateGuideYouTubeLinksWithAudit(
  store: Store,
  updates: GuideLinkUpdate[],
  deviceId: string,
  nowIso = new Date().toISOString(),
): Promise<
  | { ok: true; etag: string; manifest: GuidesManifest; audit: GuidesManifestAuditEntry[]; canUndo: boolean }
  | { ok: false; error: string }
> {
  if (!Array.isArray(updates) || updates.length === 0) {
    return { ok: false, error: 'empty_updates' };
  }

  const current = await readGuidesManifest(store);
  const next: GuidesManifest = structuredClone(current);
  const byId = new Map(next.guides.map((g) => [g.guideId, g]));
  const changedIds: string[] = [];

  for (const item of updates) {
    if (!item || typeof item.guideId !== 'string') return { ok: false, error: 'invalid_guide_id' };
    const entry = byId.get(item.guideId);
    if (!entry) return { ok: false, error: `unknown_guide_id:${item.guideId}` };

    let touched = false;
    for (const lang of ['en', 'vi'] as const) {
      const rawVal = item[lang];
      if (rawVal === undefined) continue;
      if (rawVal === null || (typeof rawVal === 'string' && !rawVal.trim())) {
        // Empty value restores the default CDN placeholder URL.
        const fallback = DEFAULT_GUIDES_MANIFEST.guides.find((g) => g.guideId === item.guideId)?.videoSources[lang];
        if (fallback) {
          entry.videoSources[lang] = structuredClone(fallback);
          touched = true;
        }
        continue;
      }
      const embedUrl = normalizeYouTubeEmbedUrl(rawVal);
      if (!embedUrl) return { ok: false, error: `invalid_youtube_url:${item.guideId}:${lang}` };
      entry.videoSources[lang] = {
        kind: 'youtube-unlisted',
        url: embedUrl,
        webmFallbackUrl: null,
        posterUrl: entry.videoSources[lang].posterUrl,
        sha256: null,
      };
      touched = true;
    }

    if (touched && !changedIds.includes(item.guideId)) {
      changedIds.push(item.guideId);
    }
  }

  if (changedIds.length === 0) return { ok: false, error: 'no_changes' };
  next.updatedAtUtc = nowIso;

  const saved = await saveGuidesManifestOverride(store, next);
  if (!saved.ok) return saved;
  await store.setJSON(GUIDES_MANIFEST_PREVIOUS_KEY, current as never);
  const audit = await appendGuidesManifestAudit(store, {
    at: nowIso,
    deviceId: String(deviceId || 'owner'),
    action: 'update',
    guideIds: changedIds,
  });
  return { ok: true, etag: saved.etag, manifest: next, audit, canUndo: true };
}

export async function undoGuidesManifestOverrideWithAudit(
  store: Store,
  deviceId: string,
  nowIso = new Date().toISOString(),
): Promise<{ ok: true; etag: string; manifest: GuidesManifest; audit: GuidesManifestAuditEntry[]; canUndo: boolean }> {
  const prev = (await store.get(GUIDES_MANIFEST_PREVIOUS_KEY, { type: 'json' }).catch(() => null)) as GuidesManifest | null;
  const target = prev && validateGuidesManifest(prev).ok ? prev : DEFAULT_GUIDES_MANIFEST;
  await store.setJSON(GUIDES_MANIFEST_STORAGE_KEY, target as never);
  await store.delete(GUIDES_MANIFEST_PREVIOUS_KEY).catch(() => {});
  const audit = await appendGuidesManifestAudit(store, {
    at: nowIso,
    deviceId: String(deviceId || 'owner'),
    action: 'undo',
    guideIds: [],
  });
  return {
    ok: true,
    etag: computeGuidesManifestEtag(target),
    manifest: target,
    audit,
    canUndo: false,
  };
}
