// 1.0.9 C1: Hub "Check from Internet" / "Kiểm tra từ Internet" reachability diagnostics.
// Zero persistence of raw requester IPs or probe results; strictly authenticated via signed Hub host-link
// Ed25519 receipt (`HNMO-HOST-LINK-V1\n`), requester-IP pinned, SSRF-hardened, and limited to HNMO public realm ports.
import { promises as dns, type LookupAddress } from 'node:dns';
import https from 'node:https';
import net, { isIP } from 'node:net';
import { isPrivateOrReservedIPv4, isUnsafeNonLoopbackHost } from './directory.mts';
import { clientIp, normalizeIp } from './hub.mts';
import { VALID_SEASONS, type Season } from './keys.mts';

export const TCP_PROBE_TIMEOUT_MS = 1800;
export const HTTPS_PROBE_TIMEOUT_MS = 2500;
export const DNS_TIMEOUT_MS = 1500;
export const MAX_TOTAL_CHECK_MS = 8500;
export const MAX_HTTPS_BODY_BYTES = 65_536;
export const MAX_HTTPS_REDIRECTS = 5;
export const PROBE_CONCURRENCY = 16;

export const DEFAULT_WEB_PORT = 8080;
export const DEFAULT_CONNECT_PORT = 44406;
export const DEFAULT_CLASSIC_CONNECT_PORT = 44405;
export const DEFAULT_GAME_BASE_PORT = 45901;
export const DEFAULT_CHAT_PORT = 45980;

export const SEASON_PORT_OFFSETS: Record<Season, number> = {
  s6: 0,
  s9: 100,
  arena: 200,
  classic: 300,
};

const SEASON_LABELS: Record<Season, { en: string; vi: string }> = {
  s6: { en: 'Season 6.3', vi: 'Season 6.3' },
  s9: { en: 'Season 9', vi: 'Season 9' },
  arena: { en: 'Arena', vi: 'Đấu trường' },
  classic: { en: 'Classic 0.97d', vi: 'Cổ điển 0.97d' },
};

// Official Cloudflare IPv4 & IPv6 CIDR ranges (https://www.cloudflare.com/ips/).
const CLOUDFLARE_IPV4_CIDRS: readonly string[] = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];

const CLOUDFLARE_IPV6_CIDRS: readonly string[] = [
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];

const RESERVED_IPV6_CIDRS: readonly string[] = [
  '::/128',
  '::1/128',
  '::ffff:0:0/96',
  '64:ff9b::/96',
  '64:ff9b:1::/48',
  '100::/64',
  '2001::/32',
  '2001:2::/48',
  '2001:10::/28',
  '2001:20::/28',
  '2001:db8::/32',
  '2002::/16',
  'fc00::/7',
  'fe80::/10',
  'fec0::/10',
  'ff00::/8',
];

/** What a host reads when the hub refuses the check, by the refusal's code. */
export const REFUSAL_TEXTS: Record<string, { detailEn: string; detailVi: string }> = {
  'post-only': {
    detailEn: 'Please use the button in the admin panel.',
    detailVi: 'Vui lòng dùng nút trong trang quản trị.',
  },
  'invalid-requester-ip': {
    detailEn: 'The Hub could not see your server\'s own public address. This also happens when its traffic leaves through Cloudflare (for example WARP).',
    detailVi: 'Hub không thấy địa chỉ công khai của máy chủ. Điều này cũng xảy ra khi máy chủ ra Internet qua Cloudflare (ví dụ WARP).',
  },
  'limit': {
    detailEn: 'Too many checks. Please try again later.',
    detailVi: 'Đã kiểm tra quá nhiều lần. Vui lòng thử lại sau.',
  },
  'too-big': {
    detailEn: 'The request is too large.',
    detailVi: 'Yêu cầu quá lớn.',
  },
  'invalid-json': {
    detailEn: 'The Hub could not read the request.',
    detailVi: 'Hub không đọc được yêu cầu.',
  },
  'invalid-machine': {
    detailEn: 'The Hub could not read this computer\'s id.',
    detailVi: 'Hub không đọc được mã của máy này.',
  },
  'host-link-unavailable': {
    detailEn: 'The Hub can\'t check host accounts right now. Please try again later.',
    detailVi: 'Hub tạm thời không kiểm tra được tài khoản host. Vui lòng thử lại sau.',
  },
  'proof-required': {
    detailEn: 'This server is not linked to a Hub account, or the link has expired. Please sign in again in the admin panel.',
    detailVi: 'Máy chủ này chưa liên kết với tài khoản Hub, hoặc liên kết đã hết hạn. Vui lòng đăng nhập lại trong trang quản trị.',
  },
  'not-linked': {
    detailEn: 'This server is not linked to a Hub account yet.',
    detailVi: 'Máy chủ này chưa liên kết với tài khoản Hub.',
  },
  'unlinked': {
    detailEn: 'The link with your Hub account was removed. Please sign in again in the admin panel.',
    detailVi: 'Liên kết với tài khoản Hub đã bị gỡ. Vui lòng đăng nhập lại trong trang quản trị.',
  },
  'superseded': {
    detailEn: 'This server has a newer link with a Hub account. Please sign in again in the admin panel.',
    detailVi: 'Máy chủ này đã có liên kết mới hơn với tài khoản Hub. Vui lòng đăng nhập lại trong trang quản trị.',
  },
  'link-revoked': {
    detailEn: 'The link with your Hub account is no longer valid. Please sign in again in the admin panel.',
    detailVi: 'Liên kết với tài khoản Hub không còn hiệu lực. Vui lòng đăng nhập lại trong trang quản trị.',
  },
  'account-deleted': {
    detailEn: 'The linked Hub account no longer exists.',
    detailVi: 'Tài khoản Hub đã liên kết không còn tồn tại.',
  },
  'account-disabled': {
    detailEn: 'The linked Hub account is disabled.',
    detailVi: 'Tài khoản Hub đã liên kết đang bị khóa.',
  },
  'caller-ip-forbidden': {
    detailEn: 'The Hub only tests the address your server asks from.',
    detailVi: 'Hub chỉ kiểm tra địa chỉ mà máy chủ của bạn dùng để gửi yêu cầu.',
  },
  'arbitrary-ports-forbidden': {
    detailEn: 'The Hub only tests HNMO\'s public ports.',
    detailVi: 'Hub chỉ kiểm tra các cổng công khai của HNMO.',
  },
  'invalid-port': {
    detailEn: 'One of the ports is not a public HNMO port, so it can\'t be tested.',
    detailVi: 'Có cổng không phải là cổng công khai của HNMO nên không kiểm tra được.',
  },
  'invalid-probe-ports': {
    detailEn: 'The Hub could not read the choice of ports.',
    detailVi: 'Hub không đọc được lựa chọn cổng.',
  },
  'invalid-classic-connect': {
    detailEn: 'The Hub could not read the choice of ports.',
    detailVi: 'Hub không đọc được lựa chọn cổng.',
  },
  'invalid-game-server-count': {
    detailEn: 'The number of game servers must be 1 to 6.',
    detailVi: 'Số máy chủ game phải từ 1 đến 6.',
  },
  'invalid-seasons': {
    detailEn: 'The Hub does not know one of the seasons.',
    detailVi: 'Hub không nhận ra một trong các mùa đã chọn.',
  },
  'nothing-to-check': {
    detailEn: 'There is nothing to check: no season is running and no domain is set.',
    detailVi: 'Không có gì để kiểm tra: chưa có mùa nào chạy và chưa đặt tên miền.',
  },
  'invalid-domain': {
    detailEn: 'This is not a valid domain. Example: https://play.example.com',
    detailVi: 'Tên miền không hợp lệ. Ví dụ: https://play.example.com',
  },
  'https-only': {
    detailEn: 'The domain must begin with https://',
    detailVi: 'Tên miền phải bắt đầu bằng https://',
  },
  'domain-target-forbidden': {
    detailEn: 'This domain does not point to your server\'s address. Please correct its DNS record.',
    detailVi: 'Tên miền này không trỏ về địa chỉ máy chủ của bạn. Vui lòng sửa bản ghi DNS.',
  },
};

function ipv4ToUint32(ip: string): number | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
}

function ipv6ToBigInt(ip: string): bigint | null {
  if (isIP(ip) !== 6) return null;
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const full = [...left, ...new Array<number>(missing).fill(0), ...right];
  let acc = 0n;
  for (const group of full) {
    acc = (acc << 16n) | BigInt(group);
  }
  return acc;
}

function matchIpv4Cidr(ipInt: number, cidr: string): boolean {
  const [baseStr, prefixStr] = cidr.split('/');
  const baseInt = ipv4ToUint32(baseStr);
  const prefix = Number(prefixStr);
  if (baseInt === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return ((ipInt & mask) >>> 0) === ((baseInt & mask) >>> 0);
}

function matchIpv6Cidr(ipBig: bigint, cidr: string): boolean {
  const [baseStr, prefixStr] = cidr.split('/');
  const baseBig = ipv6ToBigInt(baseStr);
  const prefix = Number(prefixStr);
  if (baseBig === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 128) return false;
  if (prefix === 0) return true;
  const shift = BigInt(128 - prefix);
  return (ipBig >> shift) === (baseBig >> shift);
}

/** Returns true only for publicly routable IPv4 or IPv6 addresses (blocks loopback, RFC1918, CGNAT, metadata, ULA, docs). */
export function isPublicReachableIp(rawIp: string): boolean {
  const norm = normalizeIp(rawIp);
  if (!norm) return false;
  const ver = isIP(norm);
  if (ver === 4) {
    if (isPrivateOrReservedIPv4(norm)) return false;
    const ipInt = ipv4ToUint32(norm);
    if (ipInt === null) return false;
    return !matchIpv4Cidr(ipInt, '192.88.99.0/24');
  }
  if (ver === 6) {
    const ipBig = ipv6ToBigInt(norm);
    if (ipBig === null) return false;
    return !RESERVED_IPV6_CIDRS.some((cidr) => matchIpv6Cidr(ipBig, cidr));
  }
  return false;
}

/** Returns true if `rawIp` belongs to Cloudflare's published edge IPv4 or IPv6 ranges. */
export function isCloudflareIp(rawIp: string): boolean {
  const norm = normalizeIp(rawIp);
  if (!norm) return false;
  const ver = isIP(norm);
  if (ver === 4) {
    const ipInt = ipv4ToUint32(norm);
    return ipInt !== null && CLOUDFLARE_IPV4_CIDRS.some((cidr) => matchIpv4Cidr(ipInt, cidr));
  }
  if (ver === 6) {
    const ipBig = ipv6ToBigInt(norm);
    return ipBig !== null && CLOUDFLARE_IPV6_CIDRS.some((cidr) => matchIpv6Cidr(ipBig, cidr));
  }
  return false;
}

/**
 * The asking host's address: the connection's own (Netlify's), never a header's. The hub isn't behind Cloudflare, and
 * Cloudflare's addresses are shared by all its customers, whose Workers can set CF-Connecting-IP to anybody's address;
 * a request from there is refused, so the hub can't be sent to somebody else's ports.
 */
export function resolveRequesterIp(req: Request, context: { ip?: string } = {}): { ok: true; ip: string } | { ok: false; error: string } {
  const socketIp = clientIp(req, context);
  if (!socketIp || isCloudflareIp(socketIp) || !isPublicReachableIp(socketIp)) {
    return { ok: false, error: 'invalid-requester-ip' };
  }
  return { ok: true, ip: socketIp };
}

export type ReachabilityRole = 'web' | 'connect' | 'classicConnect' | 'game' | 'chat' | 'httpsRoot' | 'seasonsJson';

export interface PlannedTcpProbe {
  key: string;
  realm: Season | null;
  role: 'web' | 'connect' | 'classicConnect' | 'game' | 'chat';
  port: number;
  serverIndex?: number;
}

export interface ParsedReachabilityInput {
  seasons: Season[];
  probePorts: boolean;
  webPort: number | null;
  tcpProbes: PlannedTcpProbe[];
  domain: string | null;
  hostname: string | null;
}

/** Strict allow-list for HNMO public realm & web ports (never admin 8095+, DB 55432, bridge 54405+/55900+, privileged <1024 except 443). */
export function isAllowedHnmoPublicPort(port: number, role?: PlannedTcpProbe['role']): boolean {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  // Explicit defense-in-depth exclusions: privileged (<1024 except 443), AdminPanel (8095-8099), DB, bridge & dynamic >= 49152.
  if (port < 1024 && port !== 443) return false;
  if (port >= 8095 && port <= 8099) return false;
  if (port === 3306 || port === 5432 || port === 6379 || (port >= 55432 && port <= 55439)) return false;
  if (port >= 49152) return false;

  const isWeb = port === 443 || port === 8443 || (port >= 8080 && port <= 8094);
  const isConnect = [0, 100, 200, 300].some((off) => port >= 44405 + off && port <= 44499 + off);
  const isGame = [0, 100, 200, 300].some((off) => port >= 45901 + off && port <= 45979 + off);
  const isChat = [0, 100, 200, 300].some((off) => port >= 45980 + off && port <= 45999 + off);

  if (role === 'web') return isWeb;
  if (role === 'connect') return isConnect;
  if (role === 'classicConnect') return isConnect;
  if (role === 'game') return isGame;
  if (role === 'chat') return isChat;
  return isWeb || isConnect || isGame || isChat;
}

/** Validates an HTTPS-only public domain origin (`https://<hostname>` with default port 443, no IP literal, no path/query/creds). */
export function validateReachabilityDomain(raw: unknown): { ok: true; origin: string; hostname: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'invalid-domain' };
  const trimmed = raw.trim();
  if (trimmed.length < 10 || trimmed.length > 253 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: 'invalid-domain' };
  }
  if (!URL.canParse(trimmed)) return { ok: false, error: 'invalid-domain' };
  const url = new URL(trimmed);
  if (url.protocol !== 'https:') {
    return { ok: false, error: 'https-only' };
  }
  if (url.username || url.password || url.hash || url.search) {
    return { ok: false, error: 'invalid-domain' };
  }
  if (url.port && url.port !== '443') {
    return { ok: false, error: 'invalid-domain' };
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    return { ok: false, error: 'invalid-domain' };
  }
  const hostname = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (!hostname || isIP(hostname) !== 0 || isUnsafeNonLoopbackHost(hostname) || hostname.length > 253) {
    return { ok: false, error: 'invalid-domain' };
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(hostname)) {
    return { ok: false, error: 'invalid-domain' };
  }
  return { ok: true, origin: `https://${hostname}`, hostname };
}

/** Parses and strictly validates realm selection, port customization bounds, and optional HTTPS domain. */
export function parseReachabilityRequest(body: Record<string, unknown>): { ok: true; value: ParsedReachabilityInput } | { ok: false; error: string } {
  // Never accept caller-supplied IPs or arbitrary port lists / admin / DB / bridge ports.
  if (body.ip !== undefined || body.targetIp !== undefined || body.host !== undefined) {
    return { ok: false, error: 'caller-ip-forbidden' };
  }
  if (body.ports !== undefined || body.adminPort !== undefined || body.databasePort !== undefined || body.bridgePort !== undefined) {
    return { ok: false, error: 'arbitrary-ports-forbidden' };
  }

  let domain: string | null = null;
  let hostname: string | null = null;
  if (body.domain !== undefined && body.domain !== null && body.domain !== '') {
    const domCheck = validateReachabilityDomain(body.domain);
    if (!domCheck.ok) return domCheck;
    domain = domCheck.origin;
    hostname = domCheck.hostname;
  }

  if (body.probePorts !== undefined && typeof body.probePorts !== 'boolean') {
    return { ok: false, error: 'invalid-probe-ports' };
  }
  const probePorts = body.probePorts !== false;

  const validSeasonSet = new Set<string>(VALID_SEASONS);
  let seasons: Season[] = probePorts ? ['s6'] : [];
  if (body.seasons !== undefined) {
    if (!Array.isArray(body.seasons)) return { ok: false, error: 'invalid-seasons' };
    const seen = new Set<Season>();
    for (const item of body.seasons) {
      if (typeof item !== 'string') return { ok: false, error: 'invalid-seasons' };
      const clean = item.trim().toLowerCase();
      if (!validSeasonSet.has(clean)) return { ok: false, error: 'invalid-seasons' };
      seen.add(clean as Season);
    }
    seasons = [...seen];
  }

  if (!probePorts && !domain) {
    return { ok: false, error: 'nothing-to-check' };
  }
  if (probePorts && seasons.length === 0 && !domain) {
    return { ok: false, error: 'nothing-to-check' };
  }

  // Web port: null skips web TCP probe; omitted defaults to 8080 when probing ports.
  let webPort: number | null = probePorts ? DEFAULT_WEB_PORT : null;
  if (body.webPort !== undefined) {
    if (body.webPort === null) {
      webPort = null;
    } else if (typeof body.webPort === 'number' && isAllowedHnmoPublicPort(body.webPort, 'web')) {
      webPort = body.webPort;
    } else {
      return { ok: false, error: 'invalid-port' };
    }
  }

  let connectBase = DEFAULT_CONNECT_PORT;
  if (body.connectPort !== undefined) {
    if (typeof body.connectPort !== 'number' || !Number.isInteger(body.connectPort) || body.connectPort < 44405 || body.connectPort > 44499) {
      return { ok: false, error: 'invalid-port' };
    }
    connectBase = body.connectPort;
  }

  if (body.includeClassicConnect !== undefined && typeof body.includeClassicConnect !== 'boolean') {
    return { ok: false, error: 'invalid-classic-connect' };
  }
  const includeClassicConnect = body.includeClassicConnect === true;
  let classicConnectBase = DEFAULT_CLASSIC_CONNECT_PORT;
  if (body.classicConnectPort !== undefined) {
    if (typeof body.classicConnectPort !== 'number' || !Number.isInteger(body.classicConnectPort) || body.classicConnectPort < 44405 || body.classicConnectPort > 44499) {
      return { ok: false, error: 'invalid-port' };
    }
    classicConnectBase = body.classicConnectPort;
  }

  let gameBasePorts: number[] = [DEFAULT_GAME_BASE_PORT];
  if (body.gamePorts !== undefined) {
    if (!Array.isArray(body.gamePorts) || body.gamePorts.length === 0 || body.gamePorts.length > 6) {
      return { ok: false, error: 'invalid-port' };
    }
    const seenGame = new Set<number>();
    for (const p of body.gamePorts) {
      if (typeof p !== 'number' || !Number.isInteger(p) || p < 45901 || p > 45979) {
        return { ok: false, error: 'invalid-port' };
      }
      seenGame.add(p);
    }
    gameBasePorts = [...seenGame];
  } else if (body.gameServerCount !== undefined) {
    if (typeof body.gameServerCount !== 'number' || !Number.isInteger(body.gameServerCount) || body.gameServerCount < 1 || body.gameServerCount > 6) {
      return { ok: false, error: 'invalid-game-server-count' };
    }
    gameBasePorts = Array.from({ length: body.gameServerCount }, (_, idx) => DEFAULT_GAME_BASE_PORT + idx);
  }

  let chatBasePort: number | null = DEFAULT_CHAT_PORT;
  if (body.chatPort !== undefined) {
    if (body.chatPort === null) {
      chatBasePort = null;
    } else if (typeof body.chatPort === 'number' && Number.isInteger(body.chatPort) && body.chatPort >= 45980 && body.chatPort <= 45999) {
      chatBasePort = body.chatPort;
    } else {
      return { ok: false, error: 'invalid-port' };
    }
  }

  const tcpProbes: PlannedTcpProbe[] = [];
  const seenPorts = new Set<number>();
  const pushTcp = (probe: PlannedTcpProbe): boolean => {
    if (!isAllowedHnmoPublicPort(probe.port, probe.role)) return false;
    if (seenPorts.has(probe.port)) return true;
    seenPorts.add(probe.port);
    tcpProbes.push(probe);
    return true;
  };

  if (probePorts) {
    if (webPort !== null && !pushTcp({ key: `web:${webPort}`, realm: null, role: 'web', port: webPort })) {
      return { ok: false, error: 'invalid-port' };
    }
    for (const season of seasons) {
      const offset = SEASON_PORT_OFFSETS[season];
      const connectPort = connectBase + offset;
      if (!pushTcp({ key: `${season}:connect:${connectPort}`, realm: season, role: 'connect', port: connectPort })) {
        return { ok: false, error: 'invalid-port' };
      }
      if (includeClassicConnect) {
        const classicPort = classicConnectBase + offset;
        if (!pushTcp({ key: `${season}:classicConnect:${classicPort}`, realm: season, role: 'classicConnect', port: classicPort })) {
          return { ok: false, error: 'invalid-port' };
        }
      }
      for (let i = 0; i < gameBasePorts.length; i++) {
        const gamePort = gameBasePorts[i] + offset;
        if (!pushTcp({ key: `${season}:game:${gamePort}`, realm: season, role: 'game', port: gamePort, serverIndex: i })) {
          return { ok: false, error: 'invalid-port' };
        }
      }
      if (chatBasePort !== null) {
        const chatPort = chatBasePort + offset;
        if (!pushTcp({ key: `${season}:chat:${chatPort}`, realm: season, role: 'chat', port: chatPort })) {
          return { ok: false, error: 'invalid-port' };
        }
      }
    }
  }

  if (tcpProbes.length === 0 && !domain) {
    return { ok: false, error: 'nothing-to-check' };
  }

  return {
    ok: true,
    value: {
      seasons,
      probePorts,
      webPort,
      tcpProbes,
      domain,
      hostname,
    },
  };
}

export interface TcpProbeOutcome {
  ok: boolean;
  latencyMs: number;
  errorCode?: 'timeout' | 'refused' | 'unreachable' | 'error' | 'no-time';
}

export interface HttpsGetOutcome {
  ok: boolean;
  statusCode: number | null;
  redirected: boolean;
  bodyText?: string;
  latencyMs: number;
  errorCode?: 'timeout' | 'tls' | 'redirect-off-domain' | 'redirect-http' | 'redirect-loop' | 'redirect-3xx' | 'network' | 'too-big' | 'http-status';
  redirectTargetHost?: string;
}

export interface ReachabilityDeps {
  resolveDns?: (hostname: string) => Promise<string[]>;
  probeTcp?: (ip: string, port: number, timeoutMs: number) => Promise<TcpProbeOutcome>;
  probeHttps?: (opts: {
    origin: string;
    hostname: string;
    path: string;
    pinnedIps: string[];
    followSameOriginRedirects: boolean;
    timeoutMs: number;
  }) => Promise<HttpsGetOutcome>;
  now?: () => Date;
}

/** Resolves A and AAAA records for `hostname` directly via DNS (skipping local `/etc/hosts`). */
export async function defaultResolveDns(hostname: string): Promise<string[]> {
  const [v4Res, v6Res] = await Promise.allSettled([
    dns.resolve4(hostname),
    dns.resolve6(hostname),
  ]);
  const ips: string[] = [];
  if (v4Res.status === 'fulfilled') ips.push(...v4Res.value);
  if (v6Res.status === 'fulfilled') ips.push(...v6Res.value);
  return [...new Set(ips.map((ip) => normalizeIp(ip)).filter(Boolean))];
}

/** The result, or `late` when it isn't there in time (whatever it still does then is no longer waited for). */
async function within<T>(work: Promise<T>, ms: number, late: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<T>((resolve) => { timer = setTimeout(() => resolve(late), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies that every DNS-resolved IP of `hostname` is publicly routable AND is
 * the verified `requesterIp` (blocking SSRF & third-party targets). A domain behind Cloudflare shows only Cloudflare's
 * addresses, so nothing tells whose it is: the hub doesn't fetch it ('behind-cloudflare').
 */
export async function resolveAndVerifyDomainTarget(
  hostname: string,
  requesterIp: string,
  resolveDns: (hostname: string) => Promise<string[]> = defaultResolveDns,
): Promise<
  | { ok: true; ips: string[] }
  | { ok: false; reason: 'dns-unresolved' | 'behind-cloudflare' | 'unsafe-ip' | 'ip-mismatch' | 'ip-family-mismatch' }
> {
  let rawIps: string[];
  try {
    rawIps = await within(resolveDns(hostname), DNS_TIMEOUT_MS, []);
  } catch {
    return { ok: false, reason: 'dns-unresolved' };
  }
  const ips = [...new Set(rawIps.map((ip) => normalizeIp(ip)).filter(Boolean))];
  if (ips.length === 0) {
    return { ok: false, reason: 'dns-unresolved' };
  }

  let sawCloudflare = false;
  let sawSameFamilyMismatch = false;
  let sawFamilyMismatch = false;
  const requesterFamily = isIP(requesterIp);
  for (const ip of ips) {
    if (!isPublicReachableIp(ip)) {
      return { ok: false, reason: 'unsafe-ip' };
    }
    if (ip === requesterIp) continue;
    if (isCloudflareIp(ip)) {
      sawCloudflare = true;
      continue;
    }
    // Keep dual-stack mismatches strictly fail-closed, but distinguish IPv4 vs IPv6 mismatch for clear EN+VI feedback.
    if (requesterFamily !== 0 && isIP(ip) !== requesterFamily) {
      sawFamilyMismatch = true;
    } else {
      sawSameFamilyMismatch = true;
    }
  }
  if (sawSameFamilyMismatch) {
    return { ok: false, reason: 'ip-mismatch' };
  }
  if (sawFamilyMismatch) {
    return { ok: false, reason: 'ip-family-mismatch' };
  }

  return sawCloudflare ? { ok: false, reason: 'behind-cloudflare' } : { ok: true, ips };
}

/** Performs a minimal TCP connect probe with zero payload sent and immediate socket teardown. */
export function defaultProbeTcp(ip: string, port: number, timeoutMs = TCP_PROBE_TIMEOUT_MS): Promise<TcpProbeOutcome> {
  const start = Date.now();
  return new Promise<TcpProbeOutcome>((resolve) => {
    let settled = false;
    const finish = (outcome: TcpProbeOutcome) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(outcome);
    };

    const socket = net.createConnection({ host: ip, port });
    socket.setTimeout(timeoutMs);

    socket.once('connect', () => {
      finish({ ok: true, latencyMs: Date.now() - start });
    });

    socket.once('timeout', () => {
      finish({ ok: false, latencyMs: Date.now() - start, errorCode: 'timeout' });
    });

    socket.once('error', (err: NodeJS.ErrnoException) => {
      const code = err?.code === 'ECONNREFUSED'
        ? 'refused'
        : (err?.code === 'ETIMEDOUT' ? 'timeout' : (err?.code === 'EHOSTUNREACH' || err?.code === 'ENETUNREACH' ? 'unreachable' : 'error'));
      finish({ ok: false, latencyMs: Date.now() - start, errorCode: code });
    });
  });
}

function makePinnedLookup(hostname: string, pinnedIps: string[]) {
  const ordered = [...pinnedIps].sort((a, b) => (isIP(a) === 4 ? 0 : 1) - (isIP(b) === 4 ? 0 : 1));
  return (
    requestedHost: string,
    opts: unknown,
    cb?: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
  ) => {
    const callback = typeof opts === 'function' ? (opts as typeof cb) : cb;
    if (!callback) return;
    if (requestedHost.toLowerCase() !== hostname.toLowerCase() || ordered.length === 0) {
      const err = new Error('Pinned lookup host mismatch') as NodeJS.ErrnoException;
      err.code = 'ENOTFOUND';
      callback(err, '');
      return;
    }
    const wantAll = Boolean(opts && typeof opts === 'object' && (opts as { all?: boolean }).all);
    if (wantAll) {
      callback(
        null,
        ordered.map((ip) => ({ address: ip, family: isIP(ip) === 6 ? 6 : 4 })),
      );
      return;
    }
    const chosen = ordered[0];
    callback(null, chosen, isIP(chosen) === 6 ? 6 : 4);
  };
}

function singlePinnedHttpsGet(opts: {
  hostname: string;
  path: string;
  pinnedIps: string[];
  timeoutMs: number;
}): Promise<{
  statusCode: number;
  location?: string;
  bodyText: string;
}> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: opts.hostname,
        port: 443,
        path: opts.path,
        method: 'GET',
        rejectUnauthorized: true,
        servername: opts.hostname,
        lookup: makePinnedLookup(opts.hostname, opts.pinnedIps) as never,
        headers: {
          Host: opts.hostname,
          'User-Agent': 'HNMO-Hub-Reachability/1.0',
          Accept: 'application/json, text/html;q=0.9',
          Connection: 'close',
        },
        timeout: opts.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;
        const rejectOnce = (err: Error) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= MAX_HTTPS_BODY_BYTES) {
            chunks.push(chunk);
          } else {
            const err = new Error('Response body too large') as NodeJS.ErrnoException;
            err.code = 'ERR_TOO_BIG';
            res.destroy();
            req.destroy();
            rejectOnce(err);
          }
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          const locHeader = res.headers.location;
          const location = Array.isArray(locHeader) ? locHeader[0] : locHeader;
          resolve({
            statusCode: res.statusCode ?? 0,
            location,
            bodyText: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', rejectOnce);
      },
    );
    req.on('timeout', () => {
      const err = new Error('HTTPS request timed out') as NodeJS.ErrnoException;
      err.code = 'ETIMEDOUT';
      req.destroy(err);
    });
    req.on('error', reject);
    // `timeout` above only counts silence; a site which sends a byte now and then is cut off here.
    const hardLimit = setTimeout(() => req.destroy(Object.assign(new Error('HTTPS request timed out'), { code: 'ETIMEDOUT' })), opts.timeoutMs);
    req.on('close', () => clearTimeout(hardLimit));
    req.end();
  });
}

/**
 * Performs an HTTPS-only GET to a pinned IP set (no DNS rebinding), enforcing strict redirect rules:
 * - When `followSameOriginRedirects` is true (used for `/`), follows up to 5 same-origin HTTPS hops and fails closed on HTTP/off-domain redirects.
 * - When `followSameOriginRedirects` is false (used for `/data/seasons.json`), fails closed on any 3xx redirect.
 */
export async function defaultProbeHttps(opts: {
  origin: string;
  hostname: string;
  path: string;
  pinnedIps: string[];
  followSameOriginRedirects: boolean;
  timeoutMs: number;
}): Promise<HttpsGetOutcome> {
  const start = Date.now();
  let currentPath = opts.path;
  let redirected = false;
  const maxHops = opts.followSameOriginRedirects ? MAX_HTTPS_REDIRECTS : 1;

  for (let hop = 0; hop < maxHops; hop++) {
    try {
      const res = await singlePinnedHttpsGet({
        hostname: opts.hostname,
        path: currentPath,
        pinnedIps: opts.pinnedIps,
        timeoutMs: Math.max(400, opts.timeoutMs - (Date.now() - start)),
      });

      if (res.statusCode >= 300 && res.statusCode <= 399) {
        if (!opts.followSameOriginRedirects) {
          return {
            ok: false,
            statusCode: res.statusCode,
            redirected: true,
            latencyMs: Date.now() - start,
            errorCode: 'redirect-3xx',
          };
        }
        if (!res.location) {
          return {
            ok: false,
            statusCode: res.statusCode,
            redirected: true,
            latencyMs: Date.now() - start,
            errorCode: 'redirect-loop',
          };
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(res.location, `${opts.origin}${currentPath}`);
        } catch {
          return {
            ok: false,
            statusCode: res.statusCode,
            redirected: true,
            latencyMs: Date.now() - start,
            errorCode: 'redirect-off-domain',
          };
        }
        if (nextUrl.protocol !== 'https:') {
          return {
            ok: false,
            statusCode: res.statusCode,
            redirected: true,
            latencyMs: Date.now() - start,
            errorCode: 'redirect-http',
            redirectTargetHost: nextUrl.hostname,
          };
        }
        // Reject credentialed redirects (`user:pass@host`) as well as cross-host or non-443 redirects.
        if (
          nextUrl.username ||
          nextUrl.password ||
          nextUrl.hostname.toLowerCase() !== opts.hostname.toLowerCase() ||
          (nextUrl.port && nextUrl.port !== '443')
        ) {
          return {
            ok: false,
            statusCode: res.statusCode,
            redirected: true,
            latencyMs: Date.now() - start,
            errorCode: 'redirect-off-domain',
            redirectTargetHost: nextUrl.hostname,
          };
        }
        redirected = true;
        currentPath = `${nextUrl.pathname}${nextUrl.search}`;
        continue;
      }

      if (res.statusCode === 200) {
        return {
          ok: true,
          statusCode: 200,
          redirected,
          bodyText: res.bodyText,
          latencyMs: Date.now() - start,
        };
      }

      return {
        ok: false,
        statusCode: res.statusCode,
        redirected,
        latencyMs: Date.now() - start,
        errorCode: 'http-status',
      };
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      const code = e?.code === 'ETIMEDOUT' || e?.code === 'ESOCKETTIMEDOUT'
        ? 'timeout'
        : e?.code === 'ERR_TOO_BIG'
          ? 'too-big'
          : (typeof e?.code === 'string' && (e.code.startsWith('ERR_TLS') || e.code.includes('CERT') || e.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || e.code === 'DEPTH_ZERO_SELF_SIGNED_CERT'))
            ? 'tls'
            : 'network';
      return {
        ok: false,
        statusCode: null,
        redirected,
        latencyMs: Date.now() - start,
        errorCode: code,
      };
    }
  }

  return {
    ok: false,
    statusCode: null,
    redirected: true,
    latencyMs: Date.now() - start,
    errorCode: 'redirect-loop',
  };
}

export interface ReachabilityCheckItem {
  key: string;
  kind: 'tcp' | 'https';
  realm: Season | null;
  role: ReachabilityRole;
  port: number;
  target: string;
  status: 'pass' | 'fail' | 'untested';
  ok: boolean;
  latencyMs: number;
  httpStatus?: number | null;
  redirected?: boolean;
  errorCode?: string;
  titleEn: string;
  titleVi: string;
  detailEn: string;
  detailVi: string;
  remediationEn: string | null;
  remediationVi: string | null;
}

export interface ReachabilityReport {
  ok: boolean;
  checkedAt: string;
  machine: string;
  requesterIp: string;
  domain: string | null;
  summary: {
    total: number;
    passed: number;
    failed: number;
    /** The hub couldn't try it: says nothing about the host's network. */
    untested: number;
  };
  items: ReachabilityCheckItem[];
}

function formatHostPort(ip: string, port: number): string {
  return isIP(ip) === 6 ? `[${ip}]:${port}` : `${ip}:${port}`;
}

function tcpTitles(probe: PlannedTcpProbe): { titleEn: string; titleVi: string } {
  const realmEn = probe.realm ? SEASON_LABELS[probe.realm].en : '';
  const realmVi = probe.realm ? SEASON_LABELS[probe.realm].vi : '';
  switch (probe.role) {
    case 'web':
      return { titleEn: `Web Game Port (${probe.port})`, titleVi: `Cổng Web Game (${probe.port})` };
    case 'connect':
      return { titleEn: `${realmEn} ConnectServer (${probe.port})`, titleVi: `${realmVi} ConnectServer (${probe.port})` };
    case 'classicConnect':
      return { titleEn: `${realmEn} Classic Connect (${probe.port})`, titleVi: `${realmVi} Classic Connect (${probe.port})` };
    case 'game': {
      const gsNum = (probe.serverIndex ?? 0) + 1;
      return { titleEn: `${realmEn} GameServer #${gsNum} (${probe.port})`, titleVi: `${realmVi} GameServer #${gsNum} (${probe.port})` };
    }
    case 'chat':
      return { titleEn: `${realmEn} ChatServer (${probe.port})`, titleVi: `${realmVi} ChatServer (${probe.port})` };
  }
}

function tcpRemediation(probe: PlannedTcpProbe): { en: string; vi: string } {
  if (probe.role === 'web') {
    return {
      en: `Open TCP port ${probe.port} in your OS firewall and forward TCP ${probe.port} on your router, or use Cloudflare Tunnel with HTTPS domain.`,
      vi: `Mở cổng TCP ${probe.port} trong tường lửa và mở port forwarding TCP ${probe.port} trên router, hoặc dùng Cloudflare Tunnel với tên miền HTTPS.`,
    };
  }
  if (probe.role === 'classicConnect') {
    return {
      en: `If external Windows desktop clients connect directly, open TCP port ${probe.port} in OS firewall and router port forwarding (web-only/tunnel hosts can leave this closed).`,
      vi: `Nếu client Windows bên ngoài kết nối trực tiếp, hãy mở cổng TCP ${probe.port} trên tường lửa và port forwarding của router (nếu chỉ chơi web/tunnel có thể giữ đóng).`,
    };
  }
  return {
    en: `Ensure this realm is running, allow TCP port ${probe.port} in OS firewall, and forward TCP ${probe.port} on your router to this host.`,
    vi: `Đảm bảo cụm máy chủ này đang chạy, cho phép cổng TCP ${probe.port} trong tường lửa và mở port forwarding TCP ${probe.port} trên router về máy chủ này.`,
  };
}

function buildTcpItem(probe: PlannedTcpProbe, requesterIp: string, outcome: TcpProbeOutcome): ReachabilityCheckItem {
  const { titleEn, titleVi } = tcpTitles(probe);
  const target = formatHostPort(requesterIp, probe.port);
  if (outcome.ok) {
    return {
      key: probe.key,
      kind: 'tcp',
      realm: probe.realm,
      role: probe.role,
      port: probe.port,
      target,
      status: 'pass',
      ok: true,
      latencyMs: outcome.latencyMs,
      titleEn,
      titleVi,
      detailEn: `TCP port ${probe.port} is reachable from the Internet.`,
      detailVi: `Cổng TCP ${probe.port} kết nối được từ Internet.`,
      remediationEn: null,
      remediationVi: null,
    };
  }

  const noIpv6 = outcome.errorCode === 'unreachable' && isIP(requesterIp) === 6;
  if (noIpv6 || outcome.errorCode === 'error' || outcome.errorCode === 'no-time') {
    return {
      key: probe.key,
      kind: 'tcp',
      realm: probe.realm,
      role: probe.role,
      port: probe.port,
      target,
      status: 'untested',
      ok: false,
      latencyMs: outcome.latencyMs,
      errorCode: noIpv6 ? 'no-ipv6' : outcome.errorCode,
      titleEn,
      titleVi,
      detailEn: noIpv6
        ? `Port ${probe.port} was not tested: your server asked over IPv6 and the Hub could not reach it that way.`
        : `Port ${probe.port} was not tested: the Hub could not finish this test.`,
      detailVi: noIpv6
        ? `Chưa kiểm tra được cổng ${probe.port}: máy chủ của bạn kết nối bằng IPv6 và Hub không kết nối lại được qua IPv6.`
        : `Chưa kiểm tra được cổng ${probe.port}: Hub không hoàn thành được lần kiểm tra này.`,
      remediationEn: noIpv6 ? 'Try again over IPv4, or ask a friend outside your network to open your address.' : 'Please try again in a few minutes.',
      remediationVi: noIpv6 ? 'Hãy thử lại qua IPv4, hoặc nhờ bạn bè ở ngoài mạng của bạn mở địa chỉ máy chủ.' : 'Vui lòng thử lại sau vài phút.',
    };
  }

  const detail = outcome.errorCode === 'refused'
    ? {
        en: `Connection refused on TCP port ${probe.port} (nothing listening or blocked).`,
        vi: `Cổng TCP ${probe.port} từ chối kết nối (chưa bật dịch vụ hoặc bị chặn).`,
      }
    : outcome.errorCode === 'unreachable'
      ? {
          en: `Network unreachable for TCP port ${probe.port}.`,
          vi: `Không định tuyến được tới cổng TCP ${probe.port}.`,
        }
      : {
          en: `Timed out connecting to TCP port ${probe.port} (firewall/NAT/ISP block).`,
          vi: `Hết thời gian chờ khi kết nối cổng TCP ${probe.port} (tường lửa, chưa mở NAT hoặc nhà mạng chặn).`,
        };
  const rem = tcpRemediation(probe);
  return {
    key: probe.key,
    kind: 'tcp',
    realm: probe.realm,
    role: probe.role,
    port: probe.port,
    target,
    status: 'fail',
    ok: false,
    latencyMs: outcome.latencyMs,
    errorCode: outcome.errorCode ?? 'error',
    titleEn,
    titleVi,
    detailEn: detail.en,
    detailVi: detail.vi,
    remediationEn: rem.en,
    remediationVi: rem.vi,
  };
}

function buildHttpsFailureItem(
  key: string,
  role: 'httpsRoot' | 'seasonsJson',
  target: string,
  titleEn: string,
  titleVi: string,
  outcome: HttpsGetOutcome,
): ReachabilityCheckItem {
  let detailEn = `HTTPS check failed for ${target}.`;
  let detailVi = `Kiểm tra HTTPS thất bại cho ${target}.`;
  let remEn = 'Verify your HTTPS domain, TLS certificate, and origin web service are reachable from the Internet.';
  let remVi = 'Kiểm tra lại tên miền HTTPS, chứng chỉ TLS và dịch vụ web nguồn có truy cập được từ Internet hay không.';

  switch (outcome.errorCode) {
    case 'redirect-3xx':
      detailEn = `${target} returned HTTP ${outcome.statusCode} redirect (expected 200 JSON without 3xx redirect).`;
      detailVi = `${target} trả về chuyển hướng HTTP ${outcome.statusCode} (cần HTTP 200 JSON không qua chuyển hướng 3xx).`;
      remEn = 'Set Cloudflare SSL/TLS mode to Full (matching origin) and disable Redirect/Page Rules affecting /data/*.';
      remVi = 'Đặt Cloudflare SSL/TLS sang chế độ Full (khớp với máy chủ nguồn) và tắt quy tắc chuyển hướng ảnh hưởng tới /data/*.';
      break;
    case 'redirect-http':
      detailEn = `${target} redirected to plain HTTP (downgrade refused).`;
      detailVi = `${target} chuyển hướng về HTTP thường (bị từ chối vì không phải HTTPS).`;
      remEn = 'Enable "Always Use HTTPS" in Cloudflare and remove any HTTP redirect rules on your origin.';
      remVi = 'Bật "Always Use HTTPS" trong Cloudflare và bỏ quy tắc chuyển hướng xuống HTTP.';
      break;
    case 'redirect-off-domain':
      detailEn = `${target} redirected off-domain (${outcome.redirectTargetHost ?? 'external'}).`;
      detailVi = `${target} chuyển hướng sang tên miền khác (${outcome.redirectTargetHost ?? 'bên ngoài'}).`;
      remEn = 'Point your domain / Cloudflare Public Hostname directly to your HNMO web service without external redirects.';
      remVi = 'Trỏ tên miền / Cloudflare Public Hostname thẳng về dịch vụ web HNMO, không chuyển hướng ra ngoài.';
      break;
    case 'redirect-loop':
      detailEn = `${target} exceeded maximum redirects.`;
      detailVi = `${target} chuyển hướng quá nhiều lần.`;
      remEn = 'Check Cloudflare SSL/TLS mode (use Full instead of Flexible if origin serves HTTPS) to fix redirect loops.';
      remVi = 'Kiểm tra chế độ Cloudflare SSL/TLS (đổi sang Full nếu máy chủ nguồn chạy HTTPS) để tránh vòng lặp chuyển hướng.';
      break;
    case 'tls':
      detailEn = `TLS/SSL certificate verification failed for ${target}.`;
      detailVi = `Xác minh chứng chỉ TLS/SSL thất bại cho ${target}.`;
      remEn = 'Ensure a valid public TLS certificate is installed (or proxy via Cloudflare with valid edge SSL).';
      remVi = 'Đảm bảo chứng chỉ TLS hợp lệ đã được cài đặt (hoặc bật proxy qua Cloudflare với SSL hợp lệ).';
      break;
    case 'timeout':
      detailEn = `Timed out waiting for HTTPS response from ${target}.`;
      detailVi = `Hết thời gian chờ phản hồi HTTPS từ ${target}.`;
      remEn = 'Check that your HNMO web bridge / Cloudflare Tunnel is running and reachable on HTTPS 443.';
      remVi = 'Kiểm tra cầu nối web HNMO / Cloudflare Tunnel đang chạy và nhận kết nối HTTPS cổng 443.';
      break;
    case 'http-status':
      detailEn = `${target} returned HTTP ${outcome.statusCode}.`;
      detailVi = `${target} trả về HTTP ${outcome.statusCode}.`;
      remEn = 'Verify your reverse proxy / Cloudflare Tunnel Public Hostname points to http://localhost:<WebPort> and HNMO is running.';
      remVi = 'Kiểm tra reverse proxy / Cloudflare Tunnel Public Hostname trỏ đúng về http://localhost:<WebPort> và HNMO đang chạy.';
      break;
    default:
      break;
  }

  return {
    key,
    kind: 'https',
    realm: null,
    role,
    port: 443,
    target,
    status: 'fail',
    ok: false,
    latencyMs: outcome.latencyMs,
    httpStatus: outcome.statusCode,
    redirected: outcome.redirected,
    errorCode: outcome.errorCode ?? 'network',
    titleEn,
    titleVi,
    detailEn,
    detailVi,
    remediationEn: remEn,
    remediationVi: remVi,
  };
}

/** Runs bounded-concurrency TCP & HTTPS reachability probes against `requesterIp` and optional verified `domain`. */
export async function runReachabilityCheck(
  input: ParsedReachabilityInput,
  machine: string,
  requesterIp: string,
  deps: ReachabilityDeps = {},
): Promise<
  | { ok: true; report: ReachabilityReport }
  | { ok: false; status: number; error: string; detailEn?: string; detailVi?: string }
> {
  const resolveDns = deps.resolveDns ?? defaultResolveDns;
  const probeTcp = deps.probeTcp ?? defaultProbeTcp;
  const probeHttps = deps.probeHttps ?? defaultProbeHttps;
  const now = deps.now ? deps.now() : new Date();
  const deadlineMs = Date.now() + MAX_TOTAL_CHECK_MS;

  let pinnedDomainIps: string[] = [];
  let dnsUnresolved = false;
  let behindCloudflare = false;

  if (input.domain && input.hostname) {
    const dnsVerdict = await resolveAndVerifyDomainTarget(input.hostname, requesterIp, resolveDns);
    if (!dnsVerdict.ok) {
      if (dnsVerdict.reason === 'ip-family-mismatch') {
        const reqFam = isIP(requesterIp) === 6 ? 'IPv6' : 'IPv4';
        const dnsFam = reqFam === 'IPv6' ? 'IPv4' : 'IPv6';
        return {
          ok: false,
          status: 403,
          error: 'domain-target-forbidden',
          detailEn: `Your request reached the Hub over ${reqFam}, but this domain resolves to a ${dnsFam} address. Direct domain checks require matching IPv4/IPv6 family, or proxy the domain through Cloudflare.`,
          detailVi: `Yêu cầu tới Hub dùng ${reqFam}, nhưng tên miền phân giải ra địa chỉ ${dnsFam}. Kiểm tra tên miền trực tiếp yêu cầu khớp cùng họ IPv4/IPv6, hoặc bật proxy tên miền qua Cloudflare.`,
        };
      }
      if (dnsVerdict.reason === 'unsafe-ip' || dnsVerdict.reason === 'ip-mismatch') {
        return { ok: false, status: 403, error: 'domain-target-forbidden', ...REFUSAL_TEXTS['domain-target-forbidden'] };
      }
      behindCloudflare = dnsVerdict.reason === 'behind-cloudflare';
      dnsUnresolved = !behindCloudflare;
    } else {
      pinnedDomainIps = dnsVerdict.ips;
    }
  }

  const tcpItems: ReachabilityCheckItem[] = new Array(input.tcpProbes.length);
  const tcpTask = async (): Promise<void> => {
    if (input.tcpProbes.length === 0) return;
    let nextIdx = 0;
    const worker = async (): Promise<void> => {
      while (nextIdx < input.tcpProbes.length) {
        const idx = nextIdx++;
        const probe = input.tcpProbes[idx];
        const remaining = deadlineMs - Date.now();
        if (remaining <= 100) {
          tcpItems[idx] = buildTcpItem(probe, requesterIp, { ok: false, latencyMs: 0, errorCode: 'no-time' });
          continue;
        }
        const outcome = await probeTcp(requesterIp, probe.port, Math.min(TCP_PROBE_TIMEOUT_MS, remaining));
        tcpItems[idx] = buildTcpItem(probe, requesterIp, outcome);
      }
    };
    const workers = Math.min(PROBE_CONCURRENCY, input.tcpProbes.length);
    await Promise.all(Array.from({ length: workers }, worker));
  };

  // Run HTTPS probes concurrently with the TCP worker pool so closed/dropping TCP ports never starve `/` or `/data/seasons.json`.
  const httpsItems: ReachabilityCheckItem[] = [];
  const httpsTask = async (): Promise<void> => {
    if (!input.domain || !input.hostname) return;
    const rootTarget = `${input.domain}/`;
    const seasonsTarget = `${input.domain}/data/seasons.json`;
    if (behindCloudflare) {
      httpsItems.push({
        key: 'https:root',
        kind: 'https',
        realm: null,
        role: 'httpsRoot',
        port: 443,
        target: rootTarget,
        status: 'untested',
        ok: false,
        latencyMs: 0,
        httpStatus: null,
        errorCode: 'behind-cloudflare',
        titleEn: 'HTTPS Website (/)',
        titleVi: 'Website HTTPS (/)',
        detailEn: `${input.hostname} is behind Cloudflare, so the Hub can't see that it is yours and doesn't open it.`,
        detailVi: `${input.hostname} nằm sau Cloudflare nên Hub không xác nhận được tên miền là của bạn và không mở nó.`,
        remediationEn: `Open ${rootTarget} yourself on a phone with mobile data (Wi-Fi off).`,
        remediationVi: `Hãy tự mở ${rootTarget} trên điện thoại bằng dữ liệu di động (tắt Wi-Fi).`,
      });
      return;
    }
    if (dnsUnresolved) {
      httpsItems.push(
        {
          key: 'https:root',
          kind: 'https',
          realm: null,
          role: 'httpsRoot',
          port: 443,
          target: rootTarget,
          status: 'fail',
          ok: false,
          latencyMs: 0,
          httpStatus: null,
          redirected: false,
          errorCode: 'dns-unresolved',
          titleEn: 'HTTPS Website (/)',
          titleVi: 'Website HTTPS (/)',
          detailEn: `DNS lookup returned no public IP for ${input.hostname}.`,
          detailVi: `Không phân giải được DNS công khai cho tên miền ${input.hostname}.`,
          remediationEn: 'Create an A/AAAA DNS record pointing your domain to this server IP or Cloudflare.',
          remediationVi: 'Tạo bản ghi DNS A/AAAA trỏ tên miền về IP máy chủ này hoặc qua Cloudflare.',
        },
        {
          key: 'https:seasonsJson',
          kind: 'https',
          realm: null,
          role: 'seasonsJson',
          port: 443,
          target: seasonsTarget,
          status: 'fail',
          ok: false,
          latencyMs: 0,
          httpStatus: null,
          redirected: false,
          errorCode: 'dns-unresolved',
          titleEn: 'Realm list (/data/seasons.json)',
          titleVi: 'Danh sách cụm (/data/seasons.json)',
          detailEn: `DNS lookup returned no public IP for ${input.hostname}.`,
          detailVi: `Không phân giải được DNS công khai cho tên miền ${input.hostname}.`,
          remediationEn: 'Fix DNS first so /data/seasons.json can be reached over HTTPS.',
          remediationVi: 'Hãy cấu hình DNS trước để truy cập được /data/seasons.json qua HTTPS.',
        },
      );
      return;
    }

    const remaining = Math.max(400, Math.min(HTTPS_PROBE_TIMEOUT_MS, deadlineMs - Date.now()));
    const late: HttpsGetOutcome = { ok: false, statusCode: null, redirected: false, latencyMs: remaining, errorCode: 'timeout' };
    const [rootOutcome, seasonsOutcome] = await Promise.all([
      within(probeHttps({
        origin: input.domain,
        hostname: input.hostname,
        path: '/',
        pinnedIps: pinnedDomainIps,
        followSameOriginRedirects: true,
        timeoutMs: remaining,
      }), remaining, late),
      within(probeHttps({
        origin: input.domain,
        hostname: input.hostname,
        path: '/data/seasons.json',
        pinnedIps: pinnedDomainIps,
        followSameOriginRedirects: false,
        timeoutMs: remaining,
      }), remaining, late),
    ]);

    if (rootOutcome.ok) {
      httpsItems.push({
        key: 'https:root',
        kind: 'https',
        realm: null,
        role: 'httpsRoot',
        port: 443,
        target: rootTarget,
        status: 'pass',
        ok: true,
        latencyMs: rootOutcome.latencyMs,
        httpStatus: rootOutcome.statusCode ?? 200,
        redirected: rootOutcome.redirected,
        titleEn: 'HTTPS Website (/)',
        titleVi: 'Website HTTPS (/)',
        detailEn: rootOutcome.redirected ? 'HTTP 200 OK (same-origin HTTPS redirect).' : 'HTTP 200 OK (/).',
        detailVi: rootOutcome.redirected ? 'HTTP 200 OK (chuyển hướng HTTPS cùng tên miền).' : 'HTTP 200 OK (/).',
        remediationEn: null,
        remediationVi: null,
      });
    } else {
      httpsItems.push(buildHttpsFailureItem('https:root', 'httpsRoot', rootTarget, 'HTTPS Website (/)', 'Website HTTPS (/)', rootOutcome));
    }

    if (!seasonsOutcome.ok) {
      httpsItems.push(
        buildHttpsFailureItem(
          'https:seasonsJson',
          'seasonsJson',
          seasonsTarget,
          'Realm list (/data/seasons.json)',
          'Danh sách cụm (/data/seasons.json)',
          seasonsOutcome,
        ),
      );
    } else {
      let validJsonObject = false;
      try {
        const parsed = JSON.parse(seasonsOutcome.bodyText ?? '') as unknown;
        validJsonObject = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
      } catch {
        validJsonObject = false;
      }
      if (validJsonObject) {
        httpsItems.push({
          key: 'https:seasonsJson',
          kind: 'https',
          realm: null,
          role: 'seasonsJson',
          port: 443,
          target: seasonsTarget,
          status: 'pass',
          ok: true,
          latencyMs: seasonsOutcome.latencyMs,
          httpStatus: seasonsOutcome.statusCode ?? 200,
          redirected: false,
          titleEn: 'Realm list (/data/seasons.json)',
          titleVi: 'Danh sách cụm (/data/seasons.json)',
          detailEn: 'HTTP 200 JSON (no 3xx redirect).',
          detailVi: 'HTTP 200 JSON (không chuyển hướng 3xx).',
          remediationEn: null,
          remediationVi: null,
        });
      } else {
        httpsItems.push({
          key: 'https:seasonsJson',
          kind: 'https',
          realm: null,
          role: 'seasonsJson',
          port: 443,
          target: seasonsTarget,
          status: 'fail',
          ok: false,
          latencyMs: seasonsOutcome.latencyMs,
          httpStatus: seasonsOutcome.statusCode ?? 200,
          redirected: false,
          errorCode: 'invalid-json',
          titleEn: 'Realm list (/data/seasons.json)',
          titleVi: 'Danh sách cụm (/data/seasons.json)',
          detailEn: '/data/seasons.json did not return a valid JSON object.',
          detailVi: '/data/seasons.json không trả về đối tượng JSON hợp lệ.',
          remediationEn: 'Ensure Cloudflare Access/WAF is not serving an HTML challenge page on /data/seasons.json and the origin serves valid JSON.',
          remediationVi: 'Kiểm tra Cloudflare Access/WAF không chặn /data/seasons.json bằng trang HTML và máy chủ nguồn trả về JSON hợp lệ.',
        });
      }
    }
  };

  await Promise.all([tcpTask(), httpsTask()]);

  const items = [...tcpItems, ...httpsItems];
  const passed = items.filter((item) => item.ok).length;
  const untested = items.filter((item) => item.status === 'untested').length;
  const failed = items.length - passed - untested;

  return {
    ok: true,
    report: {
      ok: passed === items.length && items.length > 0,
      checkedAt: now.toISOString(),
      machine,
      requesterIp,
      domain: input.domain,
      summary: {
        total: items.length,
        passed,
        failed,
        untested,
      },
      items,
    },
  };
}
