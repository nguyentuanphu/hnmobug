// GitHub Actions OIDC verification for Hub release signing & publishing endpoints.
// Pins immutable GitHub repository_id + repository_owner_id, exact workflow_ref / job_workflow_ref,
// environment, event_name, ref, audience, short lifetime, and single-use jti replay protection.
import { createHash, createPublicKey, verify as cryptoVerify, type JsonWebKey as NodeJsonWebKey } from 'node:crypto';
import { canonicalHubOrigin } from './accounts.mts';
import { type Store } from './hub.mts';
import { appendManagedKeyAudit, listManagedKeyAuditSafe, type ManagedKeyAuditEntry } from './hub-keys.mts';
import { mutate } from './ledger.mts';

export const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
export const GITHUB_OIDC_JWKS_URL = `${GITHUB_OIDC_ISSUER}/.well-known/jwks`;
export const OIDC_MIGRATION_KEY = 'config/oidc-migration';
const OIDC_JTI_PREFIX = 'oidc-jti/';
const JWKS_TTL_MS = 10 * 60_000;
const CLOCK_SKEW_SEC = 60;
const MAX_TOKEN_LIFETIME_SEC = 3600;

export const GITHUB_OWNER_ID = '19284506';
export const GITHUB_OWNER_LOGIN = 'nguyentuanphu';

export const GITHUB_OIDC_TARGETS = {
  hnmo: {
    repositoryId: '1456124987',
    repositoryOwnerId: GITHUB_OWNER_ID,
    repository: 'nguyentuanphu/HNMO',
    repositoryOwner: GITHUB_OWNER_LOGIN,
    environment: 'release-signing',
    workflowFile: '.github/workflows/hnmo-package.yml',
    allowedEvents: new Set(['push']),
  },
  dktx: {
    repositoryId: '1499904548',
    repositoryOwnerId: GITHUB_OWNER_ID,
    repository: 'nguyentuanphu/dktx',
    repositoryOwner: GITHUB_OWNER_LOGIN,
    environment: 'hvr-release',
    workflowFile: '.github/workflows/ci.yml',
    allowedEvents: new Set(['push', 'workflow_dispatch']),
  },
  reports: {
    // Pinned by immutable private repository_id + owner_id without naming the private repository in public code.
    repositoryId: '1500171765',
    repositoryOwnerId: GITHUB_OWNER_ID,
    repository: null as string | null,
    repositoryOwner: GITHUB_OWNER_LOGIN,
    environment: null as string | null,
    workflowFile: '.github/workflows/reports-to-issues.yml',
    allowedEvents: new Set(['schedule', 'workflow_dispatch']),
  },
} as const;

export type GithubOidcTarget = keyof typeof GITHUB_OIDC_TARGETS;

export interface GithubOidcClaims {
  iss: string;
  aud: string | string[];
  sub: string;
  jti: string;
  exp: number;
  iat: number;
  nbf?: number;
  repository: string;
  repository_id: string | number;
  repository_owner: string;
  repository_owner_id: string | number;
  workflow_ref?: string;
  job_workflow_ref?: string;
  ref?: string;
  event_name?: string;
  environment?: string;
  sha?: string;
}

export interface OidcMigrationState {
  hnmoOidcSeenAt: string | null;
  hnmoOidcLastUsedAt: string | null;
  hnmoOidcLastRef: string | null;
  hnmoOidcLastAction: string | null;
  hmacRetired: boolean;
  hmacRetiredAt: string | null;
  hnmoHmacLastUsedAt: string | null;
  dktxOidcLastUsedAt: string | null;
  dktxOidcLastRef: string | null;
  dktxOidcLastAction: string | null;
  reportsOidcLastUsedAt: string | null;
  reportsOidcLastRef: string | null;
  reportsOidcLastAction: string | null;
}

const DEFAULT_MIGRATION_STATE: OidcMigrationState = {
  hnmoOidcSeenAt: null,
  hnmoOidcLastUsedAt: null,
  hnmoOidcLastRef: null,
  hnmoOidcLastAction: null,
  hmacRetired: false,
  hmacRetiredAt: null,
  hnmoHmacLastUsedAt: null,
  dktxOidcLastUsedAt: null,
  dktxOidcLastRef: null,
  dktxOidcLastAction: null,
  reportsOidcLastUsedAt: null,
  reportsOidcLastRef: null,
  reportsOidcLastAction: null,
};

export interface GithubJwk {
  kid?: string;
  kty?: string;
  use?: string;
  alg?: string;
  [key: string]: unknown;
}

let cachedJwks: { keys: GithubJwk[]; fetchedAt: number } | null = null;
let testJwksFetcher: typeof fetch | null = null;

export function useGithubJwksFetcherForTests(fetcher: typeof fetch | null): void {
  testJwksFetcher = fetcher;
  cachedJwks = null;
}

export function clearGithubJwksCacheForTests(): void {
  cachedJwks = null;
}

export function githubOidcAudience(env: NodeJS.ProcessEnv = process.env): string {
  const custom = (env.GITHUB_OIDC_AUDIENCE || '').trim();
  if (custom && URL.canParse(custom)) {
    const parsed = new URL(custom);
    if (parsed.protocol === 'https:') return parsed.origin;
  }
  return canonicalHubOrigin(env);
}

const DKTX_TAG_REF_RE = /^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+(?:[.-][0-9A-Za-z.-]+)?$/;

function matchesTargetPolicy(target: GithubOidcTarget, claims: GithubOidcClaims): boolean {
  const spec = GITHUB_OIDC_TARGETS[target];
  if (String(claims.repository_id ?? '') !== spec.repositoryId) return false;
  if (String(claims.repository_owner_id ?? '') !== spec.repositoryOwnerId) return false;
  if (claims.repository_owner !== spec.repositoryOwner) return false;

  const repo = typeof claims.repository === 'string' ? claims.repository : '';
  if (spec.repository !== null) {
    if (repo !== spec.repository) return false;
  } else {
    const prefix = `${spec.repositoryOwner}/`;
    if (!repo.startsWith(prefix) || repo.length <= prefix.length || repo.slice(prefix.length).includes('/')) {
      return false;
    }
  }

  if (spec.environment === null) {
    if (claims.environment !== undefined && claims.environment !== '') return false;
  } else if (claims.environment !== spec.environment) {
    return false;
  }

  const eventName = typeof claims.event_name === 'string' ? claims.event_name : '';
  if (!spec.allowedEvents.has(eventName)) return false;

  const ref = typeof claims.ref === 'string' ? claims.ref : '';
  if (target === 'hnmo' || target === 'reports') {
    if (ref !== 'refs/heads/main') return false;
  } else {
    if (eventName === 'workflow_dispatch') {
      if (ref !== 'refs/heads/main') return false;
    } else if (eventName === 'push') {
      if (!DKTX_TAG_REF_RE.test(ref)) return false;
    } else {
      return false;
    }
  }

  const expectedWorkflowRef = `${repo}/${spec.workflowFile}@${ref}`;
  if (claims.workflow_ref !== expectedWorkflowRef) return false;
  if (typeof claims.job_workflow_ref !== 'string' || claims.job_workflow_ref !== expectedWorkflowRef) return false;
  return true;
}

const ALLOWED_ALGS: Record<string, string> = {
  RS256: 'RSA-SHA256',
};

const isMatchingRsaSigJwk = (k: GithubJwk, kid: string): boolean =>
  k.kid === kid &&
  k.kty === 'RSA' &&
  (k.alg === undefined || k.alg === 'RS256') &&
  (!k.use || k.use === 'sig');

async function loadGithubJwks(send: typeof fetch, forceRefresh: boolean, nowMs: number): Promise<GithubJwk[]> {
  if (!forceRefresh && cachedJwks && nowMs - cachedJwks.fetchedAt < JWKS_TTL_MS) {
    return cachedJwks.keys;
  }
  const res = await send(GITHUB_OIDC_JWKS_URL, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`jwks-http-${res.status}`);
  const data = (await res.json()) as { keys?: unknown };
  if (!data || !Array.isArray(data.keys)) throw new Error('jwks-bad-json');
  const keys = data.keys.filter((k): k is GithubJwk => Boolean(k && typeof k === 'object' && !Array.isArray(k)));
  cachedJwks = { keys, fetchedAt: nowMs };
  return keys;
}

export function extractBearerJwt(req: Request): { present: false } | { present: true; token: string | null } {
  const raw = req.headers.get('authorization');
  if (raw === null || !raw.trim()) return { present: false };
  const trimmed = raw.trim();
  if (!/^Bearer\s+/i.test(trimmed)) return { present: true, token: null };
  const token = trimmed.replace(/^Bearer\s+/i, '').trim();
  if (!token || token.length > 16_384 || token.split('.').length !== 3) {
    return { present: true, token: null };
  }
  return { present: true, token };
}

function decodeBase64UrlJson<T>(part: string): T | null {
  try {
    if (!part || !/^[A-Za-z0-9_-]+$/.test(part)) return null;
    const raw = Buffer.from(part, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : null;
  } catch {
    return null;
  }
}

export async function readOidcMigrationStateSafe(store: Store): Promise<OidcMigrationState> {
  try {
    const raw = (await store.get(OIDC_MIGRATION_KEY, { type: 'json' })) as Partial<OidcMigrationState> | null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_MIGRATION_STATE };
    return {
      hnmoOidcSeenAt: typeof raw.hnmoOidcSeenAt === 'string' ? raw.hnmoOidcSeenAt : null,
      hnmoOidcLastUsedAt: typeof raw.hnmoOidcLastUsedAt === 'string' ? raw.hnmoOidcLastUsedAt : null,
      hnmoOidcLastRef: typeof raw.hnmoOidcLastRef === 'string' ? raw.hnmoOidcLastRef : null,
      hnmoOidcLastAction: typeof raw.hnmoOidcLastAction === 'string' ? raw.hnmoOidcLastAction : null,
      hmacRetired: raw.hmacRetired === true,
      hmacRetiredAt: typeof raw.hmacRetiredAt === 'string' ? raw.hmacRetiredAt : null,
      hnmoHmacLastUsedAt: typeof raw.hnmoHmacLastUsedAt === 'string' ? raw.hnmoHmacLastUsedAt : null,
      dktxOidcLastUsedAt: typeof raw.dktxOidcLastUsedAt === 'string' ? raw.dktxOidcLastUsedAt : null,
      dktxOidcLastRef: typeof raw.dktxOidcLastRef === 'string' ? raw.dktxOidcLastRef : null,
      dktxOidcLastAction: typeof raw.dktxOidcLastAction === 'string' ? raw.dktxOidcLastAction : null,
      reportsOidcLastUsedAt: typeof raw.reportsOidcLastUsedAt === 'string' ? raw.reportsOidcLastUsedAt : null,
      reportsOidcLastRef: typeof raw.reportsOidcLastRef === 'string' ? raw.reportsOidcLastRef : null,
      reportsOidcLastAction: typeof raw.reportsOidcLastAction === 'string' ? raw.reportsOidcLastAction : null,
    };
  } catch {
    return { ...DEFAULT_MIGRATION_STATE };
  }
}

export async function recordHnmoHmacUse(store: Store, now = new Date()): Promise<void> {
  try {
    const cur = (await store.get(OIDC_MIGRATION_KEY, { type: 'json' })) as Partial<OidcMigrationState> | null;
    await store.setJSON(OIDC_MIGRATION_KEY, {
      ...DEFAULT_MIGRATION_STATE,
      ...(cur && typeof cur === 'object' ? cur : {}),
      hnmoHmacLastUsedAt: now.toISOString(),
    });
  } catch {
    // Non-fatal telemetry marker; ignore transient Blobs write failures.
  }
}

export async function retireHnmoHmacKey(
  store: Store,
  deviceId: string,
  now = new Date(),
): Promise<{ ok: true; state: OidcMigrationState; audit: ManagedKeyAuditEntry[] } | { ok: false; status: 409; reason: string }> {
  const at = now.toISOString();
  const outcome = await mutate<
    OidcMigrationState | null,
    { ok: true; state: OidcMigrationState; newlyRetired: boolean } | { ok: false; reason: string }
  >(store, OIDC_MIGRATION_KEY, async (current) => {
    const base = { ...DEFAULT_MIGRATION_STATE, ...(current ?? {}) };
    if (!base.hnmoOidcSeenAt) {
      return { keep: { ok: false, reason: 'oidc-not-verified-yet' } };
    }
    if (base.hmacRetired) {
      return { keep: { ok: true, state: base, newlyRetired: false } };
    }
    const next: OidcMigrationState = { ...base, hmacRetired: true, hmacRetiredAt: at };
    return { next, result: { ok: true, state: next, newlyRetired: true } };
  });

  if (!outcome.ok) return { ok: false, status: 409, reason: outcome.reason };
  const audit = outcome.newlyRetired
    ? await appendManagedKeyAudit(store, {
        timestamp: at,
        deviceId: deviceId || 'unknown',
        purpose: 'release-publish',
        action: 'retire-hmac',
      })
    : await listManagedKeyAuditSafe(store, 20);
  return { ok: true, state: outcome.state, audit };
}

/**
 * Verifies a GitHub Actions OIDC Bearer JWT strictly against pinned repo IDs, workflow_ref,
 * environment, audience, lifetime, signature (with JWKS rotation refetch), and single-use `jti`.
 */
export async function verifyGithubOidcToken(
  token: string,
  store: Store,
  target: GithubOidcTarget,
  actionLabel: string,
  options: {
    now?: Date;
    env?: NodeJS.ProcessEnv;
    send?: typeof fetch;
  } = {},
): Promise<{ ok: true; claims: GithubOidcClaims } | { ok: false; reason: string }> {
  const now = options.now ?? new Date();
  const env = options.env ?? process.env;
  const send = options.send ?? testJwksFetcher ?? fetch;

  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'bad-jwt' };
  const [hB64, pB64, sB64] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(sB64)) return { ok: false, reason: 'bad-sig-encoding' };

  const header = decodeBase64UrlJson<{ alg?: unknown; kid?: unknown; typ?: unknown }>(hB64);
  if (!header) return { ok: false, reason: 'bad-header' };
  if (header.typ !== undefined && header.typ !== 'JWT') return { ok: false, reason: 'bad-typ' };
  const alg = typeof header.alg === 'string' ? header.alg : '';
  const digestAlg = Object.prototype.hasOwnProperty.call(ALLOWED_ALGS, alg) ? ALLOWED_ALGS[alg] : undefined;
  if (!digestAlg) return { ok: false, reason: 'bad-alg' };
  const kid = typeof header.kid === 'string' ? header.kid.trim() : '';
  if (!kid || kid.length > 128) return { ok: false, reason: 'missing-kid' };

  const claims = decodeBase64UrlJson<GithubOidcClaims>(pB64);
  if (!claims) return { ok: false, reason: 'bad-claims' };

  const expectedAud = githubOidcAudience(env);
  const audValid =
    claims.aud === expectedAud ||
    (Array.isArray(claims.aud) && claims.aud.length === 1 && claims.aud[0] === expectedAud);
  if (claims.iss !== GITHUB_OIDC_ISSUER || !audValid) return { ok: false, reason: 'bad-iss-or-aud' };

  const nowSec = Math.floor(now.getTime() / 1000);
  if (
    typeof claims.exp !== 'number' ||
    !Number.isFinite(claims.exp) ||
    typeof claims.iat !== 'number' ||
    !Number.isFinite(claims.iat) ||
    claims.exp < claims.iat ||
    claims.exp - claims.iat > MAX_TOKEN_LIFETIME_SEC ||
    claims.exp <= nowSec - CLOCK_SKEW_SEC ||
    claims.iat > nowSec + CLOCK_SKEW_SEC ||
    (claims.nbf !== undefined &&
      (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf > nowSec + CLOCK_SKEW_SEC))
  ) {
    return { ok: false, reason: 'expired-or-time' };
  }

  if (typeof claims.jti !== 'string' || claims.jti.length < 8 || claims.jti.length > 256) {
    return { ok: false, reason: 'bad-jti' };
  }

  if (!matchesTargetPolicy(target, claims)) {
    return { ok: false, reason: 'policy-mismatch' };
  }

  // Fetch JWKS and look up matching `kid`; bypass cache once on unknown `kid` to handle key rotation.
  let keys: GithubJwk[];
  try {
    keys = await loadGithubJwks(send, false, now.getTime());
  } catch {
    return { ok: false, reason: 'jwks-unavailable' };
  }
  let jwk = keys.find((k) => isMatchingRsaSigJwk(k, kid));
  if (!jwk) {
    try {
      keys = await loadGithubJwks(send, true, now.getTime());
      jwk = keys.find((k) => isMatchingRsaSigJwk(k, kid));
    } catch {
      return { ok: false, reason: 'jwks-unavailable' };
    }
  }
  if (!jwk) return { ok: false, reason: 'unknown-kid' };

  try {
    const pubKey = createPublicKey({ key: jwk as unknown as NodeJsonWebKey, format: 'jwk' });
    const verified = cryptoVerify(
      digestAlg,
      Buffer.from(`${hB64}.${pB64}`, 'ascii'),
      pubKey,
      Buffer.from(sB64, 'base64url'),
    );
    if (!verified) return { ok: false, reason: 'bad-signature' };
  } catch {
    return { ok: false, reason: 'bad-key-or-signature' };
  }

  // Enforce atomic single-use `jti` replay protection with expiry cleanup.
  const jtiHash = createHash('sha256').update(`${target}|${claims.jti}`, 'utf8').digest('hex').slice(0, 32);
  const jtiKey = `${OIDC_JTI_PREFIX}${target}/${jtiHash}`;
  const untilSec = Math.floor(claims.exp) + CLOCK_SKEW_SEC;
  const existing = (await store.get(jtiKey, { type: 'json' })) as { until?: number } | null;
  if (existing && (existing.until ?? 0) > nowSec) return { ok: false, reason: 'jti-replay' };
  if (existing) {
    await store.setJSON(jtiKey, { until: untilSec });
  } else {
    const inserted = await store.setJSON(jtiKey, { until: untilSec }, { onlyIfNew: true });
    if (!inserted.modified) return { ok: false, reason: 'jti-replay' };
  }

  for (const blob of (await store.list({ prefix: `${OIDC_JTI_PREFIX}${target}/` })).blobs) {
    if (blob.key === jtiKey) continue;
    const old = (await store.get(blob.key, { type: 'json' })) as { until?: number } | null;
    if (!old || (old.until ?? 0) <= nowSec) await store.delete(blob.key);
  }

  const at = now.toISOString();
  await mutate<OidcMigrationState | null, void>(store, OIDC_MIGRATION_KEY, async (cur) => {
    const base = { ...DEFAULT_MIGRATION_STATE, ...(cur ?? {}) };
    if (target === 'hnmo') {
      return {
        next: {
          ...base,
          hnmoOidcSeenAt: base.hnmoOidcSeenAt ?? (claims.ref === 'refs/heads/main' ? at : null),
          hnmoOidcLastUsedAt: at,
          hnmoOidcLastRef: claims.ref ?? null,
          hnmoOidcLastAction: actionLabel,
        },
        result: undefined,
      };
    }
    if (target === 'reports') {
      return {
        next: {
          ...base,
          reportsOidcLastUsedAt: at,
          reportsOidcLastRef: claims.ref ?? null,
          reportsOidcLastAction: actionLabel,
        },
        result: undefined,
      };
    }
    return {
      next: {
        ...base,
        dktxOidcLastUsedAt: at,
        dktxOidcLastRef: claims.ref ?? null,
        dktxOidcLastAction: actionLabel,
      },
      result: undefined,
    };
  }).catch(() => {});

  return { ok: true, claims };
}
