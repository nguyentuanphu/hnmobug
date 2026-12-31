// LMD-AF-01: Hub Public Server Directory API (GET /api/directory/servers)
// Double fail-closed: requires hub-brain:public-directory ON AND featurePolicy not killed.
// Returns ONLY opted-in public && online hosts with { id, name, host, port, websiteUrl, seasons, region, authMode }.
// Strict SSRF, scheme, private-IP, GitHub, and PII scrubbing.

import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { DIRECTORY_LIST_TTL_MS, validatePublicServerUrl, type DirectoryEntry } from './directory.mts';
import { evaluateHostFeatures, isFeatureDisabledInSet, isKillSwitchActive, readFeaturePolicy } from './features.mts';
import type { Store } from './hub.mts';
import {
  defaultOwnerSwitchRegistryState,
  isOwnerSwitchEnabledForHost,
  type OwnerSwitchRegistryState,
} from './owner-switch-registry.mts';
import { normalizeSeasons, type Season } from './keys.mts';

export const OWNER_SWITCH_REGISTRY_KEY = 'config/owner-switch-registry-v1';
export const DIRECTORY_PREFIX = 'directory-codes/';
export const DEFAULT_GAME_PORT = 44406;
export const DIRECTORY_SERVERS_CACHE_HEADER = 'public, s-maxage=60, stale-while-revalidate=120';

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SECRET_RE = /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{6,}|whsec_[A-Za-z0-9]{6,}|gh[pousr]_[A-Za-z0-9]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/gi;
const FORBIDDEN_HOST_RE = /(?:github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org)/i;
const IPV4_IN_TEXT_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|1?\d\d?)\b/g;

export type DirectoryAuthMode = 'sso' | 'direct' | 'both';

export interface DirectoryServerPublicItem {
  id: string;
  name: string;
  host: string;
  port: number;
  websiteUrl: string;
  seasons: Season[];
  region: string;
  authMode: DirectoryAuthMode;
}

export interface DirectoryServersResponse {
  schemaVersion: 1;
  updatedAtUtc: string;
  servers: DirectoryServerPublicItem[];
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrReservedIp(host: string): boolean {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const ver = isIP(bare);
  if (ver === 4) return isPrivateOrReservedIpv4(bare);
  if (ver === 6) {
    const low = bare.toLowerCase();
    if (low === '::' || low === '::1') return true;
    if (low.startsWith('fc') || low.startsWith('fd')) return true;
    if (low.startsWith('fe8') || low.startsWith('fe9') || low.startsWith('fea') || low.startsWith('feb')) return true;
    if (low.startsWith('::ffff:')) {
      const mapped = low.slice('::ffff:'.length);
      if (isIP(mapped) === 4) return isPrivateOrReservedIpv4(mapped);
    }
    return false;
  }
  return false;
}

export function validateDirectoryWebsiteUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || FORBIDDEN_HOST_RE.test(trimmed)) return null;
  const safe = validatePublicServerUrl(trimmed);
  if (!safe) return null;
  let parsed: URL;
  try {
    parsed = new URL(safe);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host === 'metadata.google.internal') {
    return null;
  }
  if (isPrivateOrReservedIp(host)) return null;
  if (parsed.port) {
    const p = Number(parsed.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
  }
  return safe;
}

export function isValidPublicHostAndPort(host: unknown, port: unknown): { ok: true; host: string; port: number } | { ok: false } {
  if (typeof host !== 'string') return { ok: false };
  const h = host.trim().toLowerCase();
  if (!h || h.length > 253 || h.includes('@') || h.includes('/') || h.includes(' ') || FORBIDDEN_HOST_RE.test(h)) {
    return { ok: false };
  }
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h === 'metadata.google.internal') {
    return { ok: false };
  }
  if (isPrivateOrReservedIp(h)) return { ok: false };
  const p = typeof port === 'number' && Number.isInteger(port) ? port : DEFAULT_GAME_PORT;
  if (p < 1 || p > 65535) return { ok: false };
  return { ok: true, host: h, port: p };
}

function scrubPublicText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(EMAIL_RE, '')
    .replace(SECRET_RE, '')
    .replace(IPV4_IN_TEXT_RE, '')
    .replace(FORBIDDEN_HOST_RE, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeAuthMode(raw: unknown): DirectoryAuthMode {
  return raw === 'sso' || raw === 'direct' ? raw : 'both';
}

export function publicDirectoryServerId(machineId: string): string {
  return `srv-${createHash('sha256').update(`hnmo-dir-public-id\n${machineId.trim().toLowerCase()}`).digest('hex').slice(0, 12)}`;
}

export function matchesDirectoryServerId(serverPublicId: string, queryId: string): boolean {
  const clean = queryId.trim().toLowerCase();
  if (!clean) return false;
  if (serverPublicId.toLowerCase() === clean) return true;
  if (/^[0-9a-f]{16}$/.test(clean)) {
    return serverPublicId.toLowerCase() === publicDirectoryServerId(clean);
  }
  return false;
}

export async function listDirectoryServers(
  store: Store,
  now = new Date(),
): Promise<DirectoryServersResponse> {
  const updatedAtUtc = now.toISOString();
  const [registryState, featurePolicy] = await Promise.all([
    store.get(OWNER_SWITCH_REGISTRY_KEY, { type: 'json' }).catch(() => null) as Promise<OwnerSwitchRegistryState | null>,
    readFeaturePolicy(store).catch(() => null),
  ]);

  const effectiveRegistry = registryState ?? defaultOwnerSwitchRegistryState();
  if (!isOwnerSwitchEnabledForHost(effectiveRegistry, 'hub-brain:public-directory')) {
    return { schemaVersion: 1, updatedAtUtc, servers: [] };
  }
  if (!featurePolicy || isKillSwitchActive(featurePolicy, 'directory') || isKillSwitchActive(featurePolicy, 'hub-brain:public-directory')) {
    return { schemaVersion: 1, updatedAtUtc, servers: [] };
  }

  const { blobs } = await store.list({ prefix: DIRECTORY_PREFIX });
  const nowMs = now.getTime();
  const servers: DirectoryServerPublicItem[] = [];

  for (const blob of blobs.slice(0, 500)) {
    const raw = (await store.get(blob.key, { type: 'json' })) as (DirectoryEntry & {
      public?: boolean;
      online?: boolean;
      host?: string;
      port?: number;
      authMode?: unknown;
    }) | null;
    if (!raw || raw.listed !== true || raw.blocked === true) continue;
    if (raw.public === false || raw.online === false) continue;

    if (!isOwnerSwitchEnabledForHost(effectiveRegistry, 'hub-brain:public-directory', raw.machine)) continue;
    const hostEval = evaluateHostFeatures(featurePolicy, raw.machine, [], { restrict: raw.legacyMachine });
    if (isFeatureDisabledInSet('directory', new Set(hostEval.disabledFeatures))) continue;
    if (isFeatureDisabledInSet('hub-brain:public-directory', new Set(hostEval.disabledFeatures))) continue;

    const heartbeat = raw.lastHeartbeatAt ?? raw.updatedAt;
    const hbMs = Date.parse(heartbeat);
    if (!Number.isFinite(hbMs) || nowMs - hbMs > DIRECTORY_LIST_TTL_MS) continue;

    const websiteUrl = validateDirectoryWebsiteUrl(raw.connectUrl);
    if (!websiteUrl) continue;
    const parsedWebsite = new URL(websiteUrl);
    const hostCheck = isValidPublicHostAndPort(raw.host ?? parsedWebsite.hostname, raw.port ?? DEFAULT_GAME_PORT);
    if (!hostCheck.ok) continue;

    const name = scrubPublicText(raw.name, 64);
    if (!name) continue;
    const region = scrubPublicText(raw.region || 'GLOBAL', 16) || 'GLOBAL';
    const seasons = normalizeSeasons(raw.seasons);

    const publicId = publicDirectoryServerId(raw.machine);
    servers.push({
      id: publicId,
      name,
      host: hostCheck.host,
      port: hostCheck.port,
      websiteUrl,
      seasons: seasons.length > 0 ? seasons : ['s6'],
      region,
      authMode: normalizeAuthMode(raw.authMode),
    });
  }

  return {
    schemaVersion: 1,
    updatedAtUtc,
    servers,
  };
}
