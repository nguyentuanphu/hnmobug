// The hub's store (Netlify Blobs, store "hub") and its records:
//   hosts/<machine>     the latest weekly report of a server and its last 12 weeks
//   setups/<machine>    a server's first-setup report: system, game, the host's name and contact, IP and country
//   seen/<licence id>   the computers a licence was seen on (2 or more: flagged for owner review, never auto-withdrawn)
//   licence-boots/<id>  active concurrent bootId entries per licence (TTL 2.5h, zero IPs)
//   config/licence-legacy-cutover  legacy machine ID cutover timestamp (UTC)
//   marks/<machine>     the developer's mark: a test machine of the developer's or a real host
//   requests/<id>       licence requests (the one-time secret only as a hash)
//   licences/<id>       licences issued here (withdrawn ones keep their date)
//   keys/licence        the licence key (lib/keys.mts)
//   shop-*, machine-licences/, pending-licences/, trials/, autoerror-keys/   the licence shop (lib/shop.mts)
//   pending/<…>         bug reports waiting for the daily GitHub Action; done/<…> once filed
//   devices/<id>        trusted browsers of the console
//   account-sessions/<id>, server-sessions/<machine>   sign-ins of accounts, and which of them a linked server has
//   limits/<day>/…      counters for the limits
import { getStore } from '@netlify/blobs';
import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { mutate, mutateText } from './ledger.mts';
import { buildKey } from './license.mts';
import { makeLicenceKey, type StoredKey } from './keys.mts';
import type { Setup, Weekly } from './report.mts';
import type { SourceTag } from './source.mts';

export type Store = ReturnType<typeof getStore>;

let testStore: Store | null = null;

/** Tests put a store in memory here (tests/memory-store.mts). */
export const useStoreForTests = (store: Store | null): void => {
  testStore = store;
};

export const hub = (): Store => testStore ?? getStore({ name: 'hub', consistency: 'strong' });

export interface HostRecord {
  machine: string;
  firstSeen: string;
  lastSeen: string;
  lastIp?: string;
  /** Country and nearest town of `lastIp`; erased with it. */
  lastCountry?: string;
  lastCity?: string;
  accountId?: string | null;
  licensee: string | null;
  licenceId: string | null;
  licenceExpires: string | null;
  licenceProblem: string | null;
  latest: Omit<Weekly, 'bugs'>;
  bugsSent: number;
  totalUptimeHours?: number;
  weeks: { at: string; peak: number; crashes: number; errors: number; online: number }[];
}

export interface RequestRecord {
  id: string;
  at: string;
  machine: string;
  version: string;
  licensee: string | null;
  name: string;
  contact: string;
  players: number;
  message: string;
  tokenHash: string;
  status: 'open' | 'issued' | 'declined';
  accountId?: string;
  folder?: string;
  licenceId?: string;
  licenceRevision?: number;
  licence?: string;
  decidedAt?: string;
}

export interface LicenceRecord {
  id: string;
  licensee: string;
  maxPlayers: number;
  expires: string | null;
  machine: string | null;
  issued: string;
  requestId: string | null;
  accountId?: string | null;
  revoked: string | null;
  file: string;
  /** Why it was withdrawn by the owner/refund/move or flagged for review (`concurrent-boot-ids`). */
  revokedReason?: string | null;
  /** Whether a withdrawal affects paid extras only (`extras`, keeping Free 10 + all features) or full licence (`full`). */
  revokedScope?: 'extras' | 'full' | null;
  /** Passive flag set when seen on 2 or more computers (never auto-withdraws). */
  sharedFlaggedAt?: string | null;
  sharedFlagReason?: string | null;
  /** The developer acknowledged multiple computers are allowed for this licence. */
  manyComputers?: boolean;
  /** Entitlement revision (kept aligned with shop ledger and L4 migrations). */
  revision?: number;
  /** Whether legacy (computer-name) machine IDs may still be used until a one-time verified move. */
  legacyAllowed?: boolean;
  /** True after a pre-switch licence completed its one-time move to a real machine ID. */
  legacyRetired?: boolean;
  migratedToMachine?: string | null;
  migratedFromLegacy?: string | null;
  migratedAt?: string | null;
  /** For a `second-machine` add-on child licence: the parent licence ID it extends. */
  parentLicenceId?: string | null;
  /** Cached allowed concurrent boots on a parent licence (`1 + active linked second-machine add-ons`). */
  allowedConcurrentBoots?: number;
  /** TOFU-pinned per-install Ed25519 SPKI DER (base64) keyed by canonical machine ID. */
  clientPubKeySpki?: Record<string, string>;
}

export interface SetupRecord {
  machine: string;
  legacyMachine: string | null;
  legacyMachineVerified?: boolean;
  accountId?: string | null;
  folder?: string | null;
  at: string;
  firstAt: string;
  times: number;
  version: string;
  licensee: string | null;
  ip: string;
  country: string;
  /** The nearest town of `ip`; erased with it. */
  city?: string;
  system: Setup['system'];
  game: Setup['game'];
  host: Setup['host'];
  heardFrom?: SourceTag | null;
  test?: boolean;
}

/** A computer a licence was seen on: its id and the id earlier HNMO versions used for it. */
export interface SeenComputer { machine: string; legacy: string | null; first: string; last: string }
export interface SeenRecord { licenceId: string; computers: SeenComputer[] }

/** Computers seen in the last this many days count for the "2 or more computers" rule. */
export const SEEN_DAYS = 30;

/**
 * Notes that a licence was used on a computer (its id, and the old id it also had) and gives the computers it was seen on
 * lately. The same computer before and after the real machine id (its old id is the other's legacy id) counts once.
 */
export async function noteLicenceUse(store: Store, licenceId: string, machine: string, legacy: string | null, now: Date): Promise<SeenComputer[]> {
  const key = `seen/${licenceId}`;
  const ids = new Set([machine, legacy].filter((x): x is string => !!x));
  const at = now.toISOString();
  const since = now.getTime() - SEEN_DAYS * 24 * 3600 * 1000;
  return mutate<SeenRecord | null, SeenComputer[]>(store, key, async (cur) => {
    const record: SeenRecord = cur
      ? { licenceId: cur.licenceId || licenceId, computers: Array.isArray(cur.computers) ? cur.computers : [] }
      : { licenceId, computers: [] };
    const same = record.computers.filter((c) => ids.has(c.machine) || (c.legacy !== null && ids.has(c.legacy)));
    const others = record.computers.filter((c) => !same.includes(c));
    const oldId = legacy ?? same.map((c) => (c.machine !== machine ? c.machine : c.legacy)).find((x): x is string => !!x) ?? null;
    const first = same.reduce((min, c) => (c.first < min ? c.first : min), at);
    const nextComputers = [...others, { machine, legacy: oldId, first, last: at }];
    return {
      next: { licenceId, computers: nextComputers },
      result: nextComputers.filter((c) => Date.parse(c.last) >= since),
    };
  });
}

/**
 * Flags a licence seen on 2 or more computers lately for owner review (never auto-withdraws or auto-bans),
 * unless the developer allowed multiple computers for it. Returns whether the licence is already withdrawn.
 */
export async function withdrawIfShared(store: Store, licence: LicenceRecord, computers: SeenComputer[], now: Date): Promise<boolean> {
  if (licence.revoked) return true;
  if (computers.length < 2 || licence.manyComputers) return false;
  const reason = `seen on ${computers.length} computers: ${computers.map((c) => c.machine).join(', ')}`;
  const at = now.toISOString();
  await mutate<LicenceRecord, void>(store, `licences/${licence.id}`, async (cur) => {
    const base = cur ?? licence;
    if (base.revoked || base.manyComputers) return { keep: undefined };
    return {
      next: {
        ...base,
        sharedFlaggedAt: base.sharedFlaggedAt ?? at,
        sharedFlagReason: reason,
      },
      result: undefined,
    };
  });
  return false;
}

/** The developer's mark on a computer (console): one of the developer's test machines, or a real host. */
export interface MachineMark {
  machine: string;
  test: boolean;
  at: string;
  /** The developer's own computer: its signed policy lifts the folder limit and opens every function there (owner, 2026-12-21 and 26). Set only on a trusted device. */
  developer?: boolean;
}

/** Whether a computer is a test machine: the developer's mark first, else what the server said (HNMO_TEST_HOST). */
export const isTestMachine = (said: boolean | undefined, mark: MachineMark | undefined): boolean => mark ? mark.test : said === true;

export interface Device { id: string; name: string; added: string; lastSeen: string }

/** The console's sign-in, set in the browser on first use: the password's hash and the authenticator key. */
export interface ConsoleCredentials { passwordHash: string; totpSecret: string; made: string }

/** The sign-in: the one set in the browser, or (older setups) the site settings CONSOLE_PASSWORD_HASH and CONSOLE_TOTP_SECRET. */
export async function consoleCredentials(store: Store): Promise<ConsoleCredentials | null> {
  const saved = (await store.get('config/console', { type: 'json' })) as ConsoleCredentials | null;
  if (saved) return saved;
  const passwordHash = process.env.CONSOLE_PASSWORD_HASH || '';
  const totpSecret = process.env.CONSOLE_TOTP_SECRET || '';
  return passwordHash && totpSecret ? { passwordHash, totpSecret, made: '' } : null;
}

export const tokenHash = (token: string): string => createHash('sha256').update(`hnmo-request|${token}`).digest('hex');

/**
 * The licence request a server proves it made: its id, the one-time secret only that server knows, and the same computer
 * (or the id earlier HNMO versions used for it). Null when any of it doesn't match.
 */
export async function authenticRequest(store: Store, body: Record<string, unknown>, machine: string, legacy: string | null): Promise<RequestRecord | null> {
  const id = typeof body.request === 'string' ? body.request.slice(0, 60) : '';
  const token = typeof body.token === 'string' ? body.token : '';
  const record = id ? (await store.get(`requests/${id}`, { type: 'json' })) as RequestRecord | null : null;
  const given = Buffer.from(tokenHash(token));
  const sameComputer = record !== null && (record.machine === machine || (legacy !== null && record.machine === legacy));
  return record && sameComputer && given.length === record.tokenHash.length && timingSafeEqual(given, Buffer.from(record.tokenHash)) ? record : null;
}
const MIN_LICENCE_KEY_SECRET = 32;

const masterLicenceSecret = (env: NodeJS.ProcessEnv = process.env): string | null => {
  const raw = env.LICENCE_KEY_SECRET ?? '';
  return raw.length >= MIN_LICENCE_KEY_SECRET ? raw : null;
};

/** Domain-separated account secret specs resolved from env override or HKDF-SHA256 over `LICENCE_KEY_SECRET`. */
export const HUB_SECRET_SPECS = {
  accountSession: { envName: 'ACCOUNT_SESSION_SECRET', info: 'hnmo-hub-session-v1/account', minLength: 32, format: 'buffer' as const },
  accountPii: { envName: 'ACCOUNT_PII_SECRET', info: 'hnmo-hub-pii-v1/account', minLength: 32, format: 'sha256-buffer' as const },
  accountHash: { envName: 'ACCOUNT_HASH_SALT', info: 'hnmo-hub-hash-v1/account', minLength: 16, format: 'hex' as const },
} as const;

export type HubSecretId = keyof typeof HUB_SECRET_SPECS;
export type SecretSource = 'env' | 'derived' | 'missing';

export interface HubSecretSpec {
  readonly envName: string;
  readonly info: string;
  readonly minLength: number;
  readonly format: 'buffer' | 'sha256-buffer' | 'hex';
}

/**
 * Resolves a hub secret/salt from `spec.envName` when configured, or derives 32 bytes via HKDF-SHA256 from
 * `LICENCE_KEY_SECRET` bound to `spec.info`. Fails closed when both the env override and master secret are missing,
 * or when a non-empty env override is shorter than `spec.minLength`.
 */
export function resolveHubSecret(
  spec: HubSecretSpec,
  env: NodeJS.ProcessEnv = process.env,
): { value: Buffer | string; source: 'env' | 'derived' } {
  const raw = (env[spec.envName] || '').trim();
  if (raw.length > 0) {
    if (raw.length < spec.minLength) {
      throw new Error(`${spec.envName} is shorter than ${spec.minLength} characters`);
    }
    const value = spec.format === 'sha256-buffer'
      ? createHash('sha256').update(raw, 'utf8').digest()
      : spec.format === 'buffer'
        ? Buffer.from(raw, 'utf8')
        : raw;
    return { value, source: 'env' };
  }
  const master = masterLicenceSecret(env);
  if (!master) {
    throw new Error(`${spec.envName} (or LICENCE_KEY_SECRET >= ${MIN_LICENCE_KEY_SECRET} chars) is missing or invalid`);
  }
  const derived = Buffer.from(
    hkdfSync('sha256', Buffer.from(master, 'utf8'), Buffer.alloc(0), Buffer.from(spec.info, 'utf8'), 32),
  );
  return {
    value: spec.format === 'hex' ? derived.toString('hex') : derived,
    source: 'derived',
  };
}

/** Reports whether a hub secret is supplied by env, derived via HKDF, or missing (never returns secret material). */
export function hubSecretSource(spec: Pick<HubSecretSpec, 'envName' | 'minLength'>, env: NodeJS.ProcessEnv = process.env): SecretSource {
  const raw = (env[spec.envName] || '').trim();
  if (raw.length >= spec.minLength) return 'env';
  if (raw.length === 0 && masterLicenceSecret(env)) return 'derived';
  return 'missing';
}

/** Returns per-secret resolution status (`env` | `derived` | `missing`) for Keys & secrets diagnostics. */
export function hubSecretStatuses(env: NodeJS.ProcessEnv = process.env): Record<HubSecretId, SecretSource> {
  return {
    accountSession: hubSecretSource(HUB_SECRET_SPECS.accountSession, env),
    accountPii: hubSecretSource(HUB_SECRET_SPECS.accountPii, env),
    accountHash: hubSecretSource(HUB_SECRET_SPECS.accountHash, env),
  };
}

const IP_HASH_HKDF_INFO = 'hnmo-hub-ip-hash-v1';
let cachedIpSaltMaster: string | null = null;
let cachedIpSaltDerived: string | null = null;
let ephemeralIpSalt: string | null = null;
let warnedEphemeralIpSalt = false;

const isProductionEnv = (env: NodeJS.ProcessEnv): boolean =>
  env.NODE_ENV === 'production' || env.NETLIFY === 'true' || env.CONTEXT === 'production';

/**
 * Resolves the salt used by `ipHash` without any hardcoded fallback literal:
 * 1. Explicit non-blank `HUB_SALT` env var (exact value preserved for existing deployments).
 * 2. HKDF-SHA256 derivation from `LICENCE_KEY_SECRET` (>= 32 chars) for deterministic hashing across cold starts.
 * 3. Fails closed in production/Netlify when neither is set; otherwise warns once and uses a process-random 256-bit salt.
 */
export function resolveIpHashSalt(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.HUB_SALT;
  if (typeof explicit === 'string' && explicit.trim().length > 0) return explicit;
  const master = masterLicenceSecret(env);
  if (master) {
    if (cachedIpSaltMaster === master && cachedIpSaltDerived) return cachedIpSaltDerived;
    const derived = Buffer.from(
      hkdfSync('sha256', Buffer.from(master, 'utf8'), Buffer.alloc(0), Buffer.from(IP_HASH_HKDF_INFO, 'utf8'), 32),
    ).toString('hex');
    cachedIpSaltMaster = master;
    cachedIpSaltDerived = derived;
    return derived;
  }
  if (isProductionEnv(env)) {
    throw new Error('HUB_SALT (or LICENCE_KEY_SECRET >= 32 chars) is required for ipHash');
  }
  if (!ephemeralIpSalt) {
    ephemeralIpSalt = randomBytes(32).toString('hex');
    if (!warnedEphemeralIpSalt) {
      warnedEphemeralIpSalt = true;
      console.warn('[hub] HUB_SALT and LICENCE_KEY_SECRET are unset; using a process-random ephemeral salt for ipHash');
    }
  }
  return ephemeralIpSalt;
}

/** Computes a 16-hex salted SHA-256 hash. */
export const ipHash = (ip: string): string =>
  createHash('sha256').update(resolveIpHashSalt() + ip).digest('hex').slice(0, 16);

export async function licenceKey(store: Store): Promise<StoredKey | null> {
  return (await store.get('keys/licence', { type: 'json' })) as StoredKey | null;
}

/** Returns `keys/licence`, creating one atomically if absent (used by signing endpoints). */
export async function ensureLicenceKey(store: Store): Promise<StoredKey> {
  const existing = await licenceKey(store);
  if (existing) return existing;
  const made = makeLicenceKey();
  const saved = await store.setJSON('keys/licence', made, { onlyIfNew: true });
  return saved.modified === false ? (await licenceKey(store))! : made;
}

/** The keys a licence may be signed with: the HNMO build key and, once made, the licence key. */
export async function licenceKeys(store: Store): Promise<string[]> {
  const key = await licenceKey(store);
  return key ? [buildKey(), key.publicPem] : [buildKey()];
}

/** Counts one more for a limit; false when it was reached. */
export async function countOnce(store: Store, key: string, limit: number): Promise<boolean> {
  return mutateText<boolean>(store, key, async (current) => {
    const count = Number(current ?? 0);
    if (count >= limit) return { keep: false };
    return { next: String(count + 1), result: true };
  });
}

/** How many records are read at once: one at a time made the console slow as hosts and requests grew (owner, 21 Nov). */
export const READ_AT_ONCE = 16;

export async function listJson<T>(store: Store, prefix: string, max = 1000): Promise<T[]> {
  const { blobs } = await store.list({ prefix });
  const keys = blobs.slice(0, max).map((blob) => blob.key);
  const values: (T | null)[] = new Array(keys.length).fill(null);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < keys.length) {
      const index = next++;
      values[index] = (await store.get(keys[index], { type: 'json' })) as T | null;
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_AT_ONCE, keys.length) }, worker));
  return values.filter((value): value is T => value !== null && value !== undefined);
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });

export const methodNotAllowed = (allow: string, error = 'method_not_allowed'): Response =>
  json({ error }, 405, { Allow: allow });

export function requireJsonContentType(req: Request): Response | null {
  const ct = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') {
    return json({ error: 'unsupported_media_type' }, 415);
  }
  return null;
}

const PROTO_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Returns true if an object graph contains own prototype-pollution keys (`__proto__`, `constructor`, `prototype`). */
export function hasProtoPollutionKey(value: unknown, depth = 0): boolean {
  if (depth > 16 || !value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => hasProtoPollutionKey(item, depth + 1));
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (PROTO_POLLUTION_KEYS.has(key)) return true;
    if (hasProtoPollutionKey((value as Record<string, unknown>)[key], depth + 1)) return true;
  }
  return false;
}

export const clientIp = (req: Request, context: { ip?: string }): string => {
  const raw = context.ip || req.headers.get('x-nf-client-connection-ip') || '';
  return normalizeIp(raw);
};

/**
 * Normalizes IPv4, IPv4-mapped IPv6 (`::ffff:192.0.2.1` / `::ffff:c000:201`), and IPv6 addresses into
 * canonical lowercase RFC 5952 form; returns `''` for empty or invalid non-IP strings.
 */
export function normalizeIp(raw: string): string {
  if (typeof raw !== 'string') return '';
  let candidate = raw.trim();
  if (!candidate) return '';
  if (candidate.startsWith('[') && candidate.endsWith(']')) candidate = candidate.slice(1, -1);
  const zoneIdx = candidate.indexOf('%');
  if (zoneIdx > 0) candidate = candidate.slice(0, zoneIdx);
  const kind = isIP(candidate);
  if (kind === 4) {
    return candidate.split('.').map((octet) => String(Number(octet))).join('.');
  }
  if (kind !== 6) return '';
  let canonicalHost = '';
  try {
    canonicalHost = new URL(`http://[${candidate}]/`).hostname;
  } catch {
    return '';
  }
  const inner = canonicalHost.startsWith('[') && canonicalHost.endsWith(']')
    ? canonicalHost.slice(1, -1).toLowerCase()
    : canonicalHost.toLowerCase();
  // Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:192.0.2.1 or ::ffff:c000:201 -> 192.0.2.1).
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(inner);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return inner;
}

export interface CloneSighting {
  fingerprint: string;
  machine: string;
  legacyMachine: string | null;
  ip?: string;
  ipHash?: string;
  netHash?: string;
  firstSeen: string;
  lastSeen: string;
  pings?: string[];
}

export interface CloneRecord {
  licenceId: string;
  firstRun: CloneSighting;
  sightings: CloneSighting[];
  flagged: boolean;
  flaggedAt: string | null;
  reason: string | null;
}

export const buildFingerprint = (info: {
  machine: string;
  legacyMachine?: string | null;
  fingerprint?: unknown;
  os?: string;
  arch?: string;
  cpu?: string;
  cores?: number;
  ramGb?: number;
}): string => {
  if (typeof info.fingerprint === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(info.fingerprint.trim())) {
    return info.fingerprint.trim();
  }
  const canonical = JSON.stringify({
    machine: info.machine,
    os: (info.os ?? '').trim().toLowerCase(),
    arch: (info.arch ?? '').trim().toLowerCase(),
    cpu: (info.cpu ?? '').trim().toLowerCase(),
    cores: info.cores ?? 0,
    ramGb: info.ramGb ?? 0,
  });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 24);
};

/**
 * Passive hardware-fingerprint clone detection: records the first-run fingerprint per licence and flags
 * unrelated host fingerprints in the hub without taking any action on the host, storing player data, or
 * using IP addresses / IP prefixes for licence flagging.
 */
export async function noteCloneSighting(
  store: Store,
  licenceId: string,
  info: {
    machine: string;
    legacyMachine?: string | null;
    fingerprint?: unknown;
    os?: string;
    arch?: string;
    cpu?: string;
    cores?: number;
    ramGb?: number;
    ip?: string;
  },
  now: Date,
): Promise<CloneRecord> {
  const key = `clones/${licenceId}`;
  const existing = (await store.get(key, { type: 'json' })) as CloneRecord | null;
  const at = now.toISOString();
  const fp = buildFingerprint(info);
  const legacy = info.legacyMachine && info.legacyMachine !== info.machine ? info.legacyMachine : null;

  if (!existing) {
    const firstRun: CloneSighting = { fingerprint: fp, machine: info.machine, legacyMachine: legacy, firstSeen: at, lastSeen: at, pings: [at] };
    const created: CloneRecord = { licenceId, firstRun, sightings: [firstRun], flagged: false, flaggedAt: null, reason: null };
    await store.setJSON(key, created);
    return created;
  }

  const sameHardwareOrLegacy = (s: CloneSighting) =>
    s.fingerprint === fp
    || s.machine === info.machine
    || (legacy !== null && (s.machine === legacy || s.legacyMachine === legacy))
    || (s.legacyMachine !== null && s.legacyMachine === info.machine);

  const MAX_RECENT_PINGS = 16;
  const pingsOf = (s: CloneSighting): string[] =>
    Array.isArray(s.pings) && s.pings.length
      ? s.pings
      : (s.firstSeen === s.lastSeen ? [s.firstSeen] : [s.firstSeen, s.lastSeen]);

  const matchedIdx = existing.sightings.findIndex((s) => s.fingerprint === fp && s.machine === info.machine);
  const matched = matchedIdx >= 0 ? existing.sightings[matchedIdx] : null;
  const sightings = matched
    ? existing.sightings.map((s, idx) => (idx === matchedIdx
      ? {
          ...s,
          lastSeen: at,
          pings: [...pingsOf(s), at].slice(-MAX_RECENT_PINGS),
        }
      : s))
    : [...existing.sightings, { fingerprint: fp, machine: info.machine, legacyMachine: legacy, firstSeen: at, lastSeen: at, pings: [at] }];

  let flagged = existing.flagged;
  let flaggedAt = existing.flaggedAt;
  let reason = existing.reason;

  const unrelatedFingerprint = !sameHardwareOrLegacy(existing.firstRun);

  if (!flagged && unrelatedFingerprint) {
    flagged = true;
    flaggedAt = at;
    reason = 'unrelated host fingerprint';
  }

  const updated: CloneRecord = { ...existing, sightings, flagged, flaggedAt, reason };
  await store.setJSON(key, updated);
  return updated;
}

export const IP_VIEW_AUDIT_KEY = 'audit/ip-views';
const MAX_IP_VIEW_AUDIT = 100;

export const CLIENT_KEY_RESET_AUDIT_KEY = 'audit/client-key-resets';
const MAX_CLIENT_KEY_RESET_AUDIT = 100;

export interface ClientKeyResetAuditEntry {
  timestamp: string;
  deviceId: string;
  licenceId: string;
  machine: string;
  removed: boolean;
}

/** Records every owner-initiated heartbeat key reset into a capped durable audit list. */
export async function appendClientKeyResetAudit(store: Store, entry: ClientKeyResetAuditEntry): Promise<ClientKeyResetAuditEntry[]> {
  return mutate<ClientKeyResetAuditEntry[], ClientKeyResetAuditEntry[]>(store, CLIENT_KEY_RESET_AUDIT_KEY, async (cur) => {
    const existing = Array.isArray(cur) ? cur : [];
    const next = [entry, ...existing].slice(0, MAX_CLIENT_KEY_RESET_AUDIT);
    return { next, result: next };
  });
}

export interface IpViewAuditEntry {
  timestamp: string;
  deviceId: string;
  action: 'state' | 'limits' | 'ip-audit' | 'hosts';
  count?: number;
}

/** Records every authenticated Console IP view into a capped durable audit list. */
export async function appendIpViewAudit(store: Store, entry: IpViewAuditEntry): Promise<IpViewAuditEntry[]> {
  return mutate<IpViewAuditEntry[], IpViewAuditEntry[]>(store, IP_VIEW_AUDIT_KEY, async (cur) => {
    const existing = Array.isArray(cur) ? cur : [];
    const next = [entry, ...existing].slice(0, MAX_IP_VIEW_AUDIT);
    return { next, result: next };
  });
}

export async function listIpViewAuditSafe(store: Store, limit = 50): Promise<IpViewAuditEntry[]> {
  try {
    const raw = await store.get(IP_VIEW_AUDIT_KEY, { type: 'json' });
    if (!Array.isArray(raw)) return [];
    const out: IpViewAuditEntry[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const r = item as Record<string, unknown>;
      if (
        typeof r.timestamp !== 'string' ||
        typeof r.deviceId !== 'string' ||
        (r.action !== 'state' && r.action !== 'limits' && r.action !== 'ip-audit' && r.action !== 'hosts')
      ) {
        continue;
      }
      out.push({
        timestamp: r.timestamp,
        deviceId: r.deviceId,
        action: r.action,
        ...(typeof r.count === 'number' ? { count: r.count } : {}),
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

export interface UpdateCheckRecord {
  licenceId: string;
  machineId: string;
  buildStamp: string;
  lastSeen: string;
  ip?: string;
}

const updateTokenSecret = (): Buffer => {
  const s = (process.env.UPDATE_TOKEN_SECRET || '').trim();
  if (s.length < 20) throw new Error('UPDATE_TOKEN_SECRET missing or shorter than 20 characters');
  return createHash('sha256').update(`hnmo-update|${s}`).digest();
};

/** Mints a short-lived signed update token for one licence + machine + manifest version. */
export function signUpdateToken(claims: { licenceId: string; machineId: string; legacyMachineId?: string | null; buildStamp: string; version: string; test?: boolean; exp: number }): string {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${body}.${createHmac('sha256', updateTokenSecret()).update(body).digest('base64url')}`;
}

/** Constant-time UTF-8 string comparison with byte-length pre-check. */
export function safeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length > 0 && bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/** Verifies a short-lived signed update token and returns its claims if unexpired. */
export function verifyUpdateToken<T extends { exp: number }>(token: string | undefined, nowMs = Date.now()): T | null {
  if (!token || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expected = createHmac('sha256', updateTokenSecret()).update(body).digest('base64url');
  if (mac.length !== expected.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
    return typeof parsed.exp === 'number' && parsed.exp > nowMs ? parsed : null;
  } catch {
    return null;
  }
}
