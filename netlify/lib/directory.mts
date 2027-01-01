// Opt-in Public Server Directory & hnmo.au/j/:code short join redirects (A5 Phone Reach).
// Zero player accounts stored; enforces HTTPS-only public targets with strict SSRF IP/domain checks and rate controls.
import { readHostLinkStatus } from './host-links.mts';
import { hasProtoPollutionKey, type Store } from './hub.mts';
import { CDN_HEADERS, purge } from './cdn.mts';
import { evaluateHostFeatures, isFeatureDisabledInSet, type FeaturePolicyConfig } from './features.mts';
import { normalizeSeasons, type Season } from './keys.mts';
import { mutate } from './ledger.mts';
import { cleanFolder } from './limits.mts';

// Option A (HUB-110-01): 24h hide TTL + 1x/12h sign-of-life; normal stop removes immediately; 7d grace for owner-verified.
export const DIRECTORY_LIST_TTL_MS = 24 * 3600_000;
export const DIRECTORY_OWNER_VERIFIED_GRACE_MS = 7 * 24 * 3600_000;
export const DIRECTORY_CODE_TTL_MS = 30 * 24 * 3600_000;
const DIRECTORY_PREFIX = 'directory-codes/';
const MACHINE_CODE_PREFIX = 'directory-machine/';

export const RESERVED_CODES = new Set([
  'api', 'admin', 'console', 'billing', 'hnmo', 'official', 'login', 'c', 'auth', 'account', 'panel', 'game', 'downloads', 'download',
  'support', 'privacy', 'terms', 'packages', 'directory', 'demo', 'setup', 'images', 'j',
  'health', 'robots', 'sitemap', 'assets', 'www', 'mail', 'static',
]);

const RESERVED_PREFIXES = ['admin', 'api', 'console', 'support', 'billing', 'hnmo', 'official'] as const;

export type ServerVerificationTier = 'unverified' | 'account-linked' | 'owner-verified';
export type ServerVerifiedBy = 'automatic-host-link' | 'owner-manual' | null;

export interface DirectoryEntry {
  code: string;
  machine: string;
  legacyMachine?: string;
  folder?: string;
  name: string;
  description: string;
  connectUrl: string;
  region: string;
  seasons: Season[];
  onlinePlayers: number;
  maxPlayers: number;
  listed: boolean;
  blocked?: boolean;
  verificationTier?: ServerVerificationTier;
  verifiedBy?: ServerVerifiedBy;
  revocationReason?: string | null;
  ownerVerifiedOrigin?: string | null;
  ownerVerifiedAt?: string | null;
  lastHeartbeatAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicDirectoryEntry {
  code: string;
  name: string;
  description: string;
  connectUrl: string;
  region: string;
  seasons: Season[];
  onlinePlayers: number;
  maxPlayers: number;
  verificationTier: ServerVerificationTier;
  verifiedBy: ServerVerifiedBy;
  revocationReason: string | null;
  lastHeartbeatAt: string;
  updatedAt: string;
}

export function cleanShortCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,22}[a-z0-9]$/.test(code) && !/^[a-z0-9]{3,24}$/.test(code)) return null;
  if (code.startsWith('xn--') || code.includes('--') || RESERVED_CODES.has(code)) return null;
  if (RESERVED_PREFIXES.some((prefix) => code.startsWith(`${prefix}-`))) return null;
  return code;
}

export function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(p => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

/** Rejects loopback/internal hostnames, bare/obfuscated/private IPs, IPv6 brackets, and single-label hosts. */
export function isUnsafeNonLoopbackHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (!host || host.includes(':')) return true;
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.localdomain')
    || host.endsWith('.arpa')
    || host === 'metadata'
  ) {
    return true;
  }
  // Reject bare integer, hex, or octal IP representations while allowing domains whose first label starts with digits.
  if (/^(\d+|0x[0-9a-f]+)(\.(\d+|0x[0-9a-f]+))*$/i.test(host)) {
    if (!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(host)) return true;
    if (isPrivateOrReservedIPv4(host)) return true;
  } else if (!host.includes('.') || host.startsWith('.') || host.endsWith('.')) {
    return true;
  }
  return false;
}

/**
 * Validates that a public game URL is strictly HTTPS, has no credentials/control chars, and is not targeting localhost,
 * RFC1918 private networks, cloud metadata (169.254/16), loopback, link-local, or numeric/hex obfuscated IPs.
 */
export function validatePublicServerUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length < 10 || trimmed.length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (!URL.canParse(trimmed)) return null;
  const url = new URL(trimmed);
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password || url.hash) return null;
  if (isUnsafeNonLoopbackHost(url.hostname)) return null;
  const hostLow = url.hostname.toLowerCase();
  if (hostLow === 'github.com' || hostLow.endsWith('.github.com') || hostLow.endsWith('.githubusercontent.com')) return null;

  return url.origin + (url.pathname === '/' ? '/' : url.pathname.replace(/\/+$/, '')) + url.search;
}

export function cleanDirectoryInput(body: Record<string, unknown>, machine: string): {
  code: string;
  folder: string;
  name: string;
  description: string;
  connectUrl: string;
  region: string;
  seasons: Season[];
  onlinePlayers: number;
  maxPlayers: number;
  listed: boolean;
} | null {
  if (hasProtoPollutionKey(body)) return null;
  const code = cleanShortCode(body.code);
  const connectUrl = validatePublicServerUrl(body.connectUrl);
  const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
  if (!code || !connectUrl || name.length < 2) return null;

  const description = typeof body.description === 'string' ? body.description.trim().replace(/\s+/g, ' ').slice(0, 160) : '';
  const region = typeof body.region === 'string' ? body.region.trim().slice(0, 24) : 'Global';
  const seasons = normalizeSeasons(body.seasons);
  const cleanSeasons: Season[] = seasons.length > 0 ? seasons : ['s6'];
  const onlinePlayers = Number.isInteger(body.onlinePlayers) ? Math.max(0, Math.min(100_000, body.onlinePlayers as number)) : 0;
  const maxPlayers = Number.isInteger(body.maxPlayers) ? Math.max(1, Math.min(100_000, body.maxPlayers as number)) : 10;
  const listed = body.listed !== false;
  const folder = cleanFolder(body.folder);
  void machine;
  return { code, folder, name, description, connectUrl, region: region || 'Global', seasons: cleanSeasons, onlinePlayers, maxPlayers, listed };
}

export async function upsertDirectoryEntry(
  store: Store,
  machine: string,
  input: NonNullable<ReturnType<typeof cleanDirectoryInput>>,
  now = new Date(),
  legacyMachine?: string | null,
): Promise<{ ok: true; entry: DirectoryEntry } | { ok: false; error: string; status: number }> {
  const codeKey = `${DIRECTORY_PREFIX}${input.code}`;
  const prevCode = (await store.get(`${MACHINE_CODE_PREFIX}${machine}`, { type: 'text' })) as string | null;
  let prev: DirectoryEntry | null = null;
  if (prevCode && prevCode !== input.code) {
    prev = (await store.get(`${DIRECTORY_PREFIX}${prevCode}`, { type: 'json' })) as DirectoryEntry | null;
  }

  const cleanLegacy = legacyMachine && legacyMachine !== machine ? legacyMachine : undefined;
  const prevLegacy = prev?.machine === machine && prev.legacyMachine && prev.legacyMachine !== machine
    ? prev.legacyMachine : undefined;
  const at = now.toISOString();
  const outcome = await mutate<
    DirectoryEntry,
    { ok: true; entry: DirectoryEntry } | { ok: false; error: string; status: number }
  >(store, codeKey, async (existing) => {
    if (existing && existing.machine !== machine) {
      const staleCode = now.getTime() - Date.parse(existing.updatedAt) > DIRECTORY_CODE_TTL_MS;
      if (!staleCode) return { keep: { ok: false, error: 'code-taken', status: 409 } };
    }
    if (existing?.blocked) {
      return { keep: { ok: false, error: 'code-blocked', status: 403 } };
    }
    const existingLegacy = existing?.machine === machine && existing.legacyMachine && existing.legacyMachine !== machine
      ? existing.legacyMachine : undefined;
    const persistedLegacy = cleanLegacy ?? existingLegacy ?? prevLegacy;
    const sameMachineExisting = existing?.machine === machine ? existing : prev;
    let nextOrigin = '';
    try { nextOrigin = new URL(input.connectUrl).origin; } catch {}
    const prevOrigin = sameMachineExisting?.ownerVerifiedOrigin
      || (() => {
        try { return sameMachineExisting?.connectUrl ? new URL(sameMachineExisting.connectUrl).origin : ''; } catch { return ''; }
      })();
    const originChanged = Boolean(sameMachineExisting && prevOrigin && nextOrigin && prevOrigin !== nextOrigin);
    const linkStatus = await readHostLinkStatus(store, machine);
    const legacyStatus = !linkStatus.active && persistedLegacy ? await readHostLinkStatus(store, persistedLegacy) : null;
    const isAccountLinked = linkStatus.active || Boolean(legacyStatus?.active);
    const wasOwnerVerified = sameMachineExisting?.verificationTier === 'owner-verified' && sameMachineExisting?.verifiedBy === 'owner-manual';
    const keepOwnerVerified = wasOwnerVerified && isAccountLinked && !originChanged;

    let verificationTier: ServerVerificationTier = 'unverified';
    let verifiedBy: ServerVerifiedBy = null;
    let revocationReason: string | null = null;
    if (keepOwnerVerified) {
      verificationTier = 'owner-verified';
      verifiedBy = 'owner-manual';
    } else if (isAccountLinked) {
      verificationTier = 'account-linked';
      verifiedBy = 'automatic-host-link';
      if (wasOwnerVerified && originChanged) revocationReason = 'url-changed';
    } else if (linkStatus.revoked) {
      revocationReason = linkStatus.reason === 'unlinked' ? 'account-unlinked' : (linkStatus.reason ?? 'account-unlinked');
    } else if (sameMachineExisting?.revocationReason) {
      revocationReason = sameMachineExisting.revocationReason;
    }

    const entry: DirectoryEntry = {
      code: input.code,
      machine,
      ...(persistedLegacy ? { legacyMachine: persistedLegacy } : {}),
      ...(input.folder ? { folder: input.folder } : {}),
      name: input.name,
      description: input.description,
      connectUrl: input.connectUrl,
      region: input.region,
      seasons: input.seasons,
      onlinePlayers: input.onlinePlayers,
      maxPlayers: input.maxPlayers,
      listed: input.listed,
      verificationTier,
      verifiedBy,
      revocationReason,
      ...(keepOwnerVerified && sameMachineExisting?.ownerVerifiedOrigin ? { ownerVerifiedOrigin: sameMachineExisting.ownerVerifiedOrigin } : {}),
      ...(keepOwnerVerified && sameMachineExisting?.ownerVerifiedAt ? { ownerVerifiedAt: sameMachineExisting.ownerVerifiedAt } : {}),
      lastHeartbeatAt: at,
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
    };
    return { next: entry, result: { ok: true, entry } };
  });

  if (!outcome.ok) return outcome;
  if (prev && prev.machine === machine && prevCode && prevCode !== input.code) {
    await store.delete(`${DIRECTORY_PREFIX}${prevCode}`);
  }
  await store.set(`${MACHINE_CODE_PREFIX}${machine}`, input.code);
  await purge('directory');
  return outcome;
}

export async function resolveDirectoryVerification(
  store: Store,
  entry: DirectoryEntry,
  now = new Date(),
): Promise<{
  verificationTier: ServerVerificationTier;
  verifiedBy: ServerVerifiedBy;
  revocationReason: string | null;
  lastHeartbeatAt: string;
}> {
  const lastHeartbeatAt = entry.lastHeartbeatAt ?? entry.updatedAt;
  if (entry.blocked) {
    return {
      verificationTier: 'unverified',
      verifiedBy: null,
      revocationReason: entry.revocationReason ?? 'blocked',
      lastHeartbeatAt,
    };
  }
  const linkStatus = await readHostLinkStatus(store, entry.machine);
  const legacyStatus = !linkStatus.active && entry.legacyMachine ? await readHostLinkStatus(store, entry.legacyMachine) : null;
  const activeLink = linkStatus.active || Boolean(legacyStatus?.active);
  if (!activeLink) {
    const rawReason = linkStatus.revoked
      ? (linkStatus.reason ?? 'account-unlinked')
      : (legacyStatus?.revoked ? (legacyStatus.reason ?? 'account-unlinked') : (entry.revocationReason ?? null));
    const reason = rawReason === 'unlinked' ? 'account-unlinked' : rawReason;
    return {
      verificationTier: 'unverified',
      verifiedBy: null,
      revocationReason: reason,
      lastHeartbeatAt,
    };
  }

  const lastMs = Date.parse(lastHeartbeatAt);
  const staleGraceExpired = Number.isFinite(lastMs) && (now.getTime() - lastMs > DIRECTORY_OWNER_VERIFIED_GRACE_MS);
  let currentOrigin = '';
  try { currentOrigin = new URL(entry.connectUrl).origin; } catch {}
  const originMismatch = Boolean(entry.ownerVerifiedOrigin && currentOrigin && entry.ownerVerifiedOrigin !== currentOrigin);

  if (entry.verificationTier === 'owner-verified' && entry.verifiedBy === 'owner-manual') {
    if (staleGraceExpired) {
      return {
        verificationTier: 'account-linked',
        verifiedBy: 'automatic-host-link',
        revocationReason: 'stale-heartbeat',
        lastHeartbeatAt,
      };
    }
    if (originMismatch) {
      return {
        verificationTier: 'account-linked',
        verifiedBy: 'automatic-host-link',
        revocationReason: 'url-changed',
        lastHeartbeatAt,
      };
    }
    return {
      verificationTier: 'owner-verified',
      verifiedBy: 'owner-manual',
      revocationReason: null,
      lastHeartbeatAt,
    };
  }

  return {
    verificationTier: 'account-linked',
    verifiedBy: 'automatic-host-link',
    revocationReason: entry.revocationReason ?? null,
    lastHeartbeatAt,
  };
}

export async function listPublicDirectory(
  store: Store,
  now = new Date(),
  policy?: FeaturePolicyConfig,
): Promise<PublicDirectoryEntry[]> {
  const { blobs } = await store.list({ prefix: DIRECTORY_PREFIX });
  const nowMs = now.getTime();
  const out: PublicDirectoryEntry[] = [];
  for (const blob of blobs.slice(0, 500)) {
    const item = (await store.get(blob.key, { type: 'json' })) as DirectoryEntry | null;
    if (!item || !item.listed || item.blocked) continue;
    if (policy && isFeatureDisabledInSet('directory', new Set(evaluateHostFeatures(policy, item.machine, [], { restrict: item.legacyMachine }).disabledFeatures))) continue;
    const heartbeat = item.lastHeartbeatAt ?? item.updatedAt;
    if (nowMs - Date.parse(heartbeat) > DIRECTORY_LIST_TTL_MS) continue;
    const safeUrl = validatePublicServerUrl(item.connectUrl);
    if (!safeUrl) continue;
    const verification = await resolveDirectoryVerification(store, item, now);
    out.push({
      code: item.code,
      name: item.name,
      description: item.description,
      connectUrl: safeUrl,
      region: item.region,
      seasons: item.seasons,
      onlinePlayers: item.onlinePlayers,
      maxPlayers: item.maxPlayers,
      verificationTier: verification.verificationTier,
      verifiedBy: verification.verifiedBy,
      revocationReason: verification.revocationReason,
      lastHeartbeatAt: verification.lastHeartbeatAt,
      updatedAt: item.updatedAt,
    });
  }
  return out.sort((a, b) => b.onlinePlayers - a.onlinePlayers || b.updatedAt.localeCompare(a.updatedAt));
}

export async function listAllDirectoryEntries(store: Store): Promise<DirectoryEntry[]> {
  const { blobs } = await store.list({ prefix: DIRECTORY_PREFIX });
  const list: DirectoryEntry[] = [];
  for (const blob of blobs.slice(0, 500)) {
    const item = (await store.get(blob.key, { type: 'json' })) as DirectoryEntry | null;
    if (item) list.push(item);
  }
  return list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export { CDN_HEADERS };
