// HUB-110-02: Own address under hnmo.au (path-first /s/<slug>, strict slug validation, lookalike protection, 30d cooldown).
import { purge } from './cdn.mts';
import {
  listAllDirectoryEntries,
  RESERVED_CODES,
  resolveDirectoryVerification,
  validatePublicServerUrl,
  type DirectoryEntry,
} from './directory.mts';
import type { Store } from './hub.mts';

export const SUBDOMAIN_PREFIX = 'subdomains/';
export const MACHINE_SUBDOMAIN_PREFIX = 'subdomain-machine/';
export const SUBDOMAIN_COOLDOWN_MS = 30 * 24 * 3600_000;

export type CustomSubdomainStatus = 'pending-review' | 'active' | 'reserved' | 'suspended' | 'released';

export interface ServerSubdomainRecord {
  slug: string;
  addressForm: 'path' | 'subdomain';
  fqdn: string | null;
  machine: string;
  code: string;
  targetConnectUrl: string;
  status: CustomSubdomainStatus;
  lookalikeReasons?: string[];
  verifiedAt: string | null;
  releasedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export const EXTENDED_RESERVED_SLUGS = new Set([
  ...RESERVED_CODES,
  'hnmo', 'official', 'staff', 'owner', 'mod', 'moderator', 'console', 'relay', 'status', 'cdn',
  'docs', 'guide', 'guides', 'help', 'billing', 'pay', 'shop', 'store', 'market', 's', 'p', 'u',
  'ns1', 'ns2', 'ftp', 'smtp', 'imap', 'pop', 'mx', 'root', 'system', 'security', 'verify',
  'verified', 'trust', 'abuse', 'dmca', 'legal', 'blog', 'news', 'events', 'contests', 'presets',
  'packs', 'backup', 'vault', 'live', 'armory', 'arena', 'classic', 's6', 's9', 'season6',
  'season9', 'test', 'staging', 'dev', 'sandbox', 'null', 'undefined', 'none', 'localhost',
]);

const RESERVED_SKELETONS = new Set(Array.from(EXTENDED_RESERVED_SLUGS, (w) => toConfusableSkeleton(w)));

export function toConfusableSkeleton(raw: string): string {
  const s = raw.toLowerCase();
  if (/[^\x20-\x7e]/.test(s)) return '';
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    if (two === 'rn') { out += 'm'; i++; continue; }
    if (two === 'vv') { out += 'w'; i++; continue; }
    if (two === 'cl') { out += 'd'; i++; continue; }
    const ch = s[i];
    if (ch === '-') continue;
    if (ch === '0') out += 'o';
    else if (ch === '1' || ch === 'i') out += 'l';
    else if (ch === '3') out += 'e';
    else if (ch === '4') out += 'a';
    else if (ch === '5') out += 's';
    else if (ch === '6') out += 'g';
    else if (ch === '7') out += 't';
    else if (ch === '8') out += 'b';
    else if (/[a-z0-9]/.test(ch)) out += ch;
  }
  return out.replace(/([a-z0-9])\1{2,}/g, '$1$1');
}

export function damerauLevenshtein(a: string, b: string): number {
  const la = a.length;
  const lb = b.length;
  if (la === 0) return lb;
  if (lb === 0) return la;
  const dp: number[][] = Array.from({ length: la + 1 }, () => new Array<number>(lb + 1).fill(0));
  for (let i = 0; i <= la; i++) dp[i][0] = i;
  for (let j = 0; j <= lb; j++) dp[0][j] = j;
  for (let i = 1; i <= la; i++) {
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + cost);
      }
      dp[i][j] = best;
    }
  }
  return dp[la][lb];
}

export function cleanSlug(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (/[^\x20-\x7e]/.test(raw)) return null;
  const slug = raw.trim().toLowerCase();
  if (slug.startsWith('xn--') || slug.includes('--')) return null;
  if (!/^[a-z0-9][a-z0-9-]{2,28}[a-z0-9]$/.test(slug)) return null;
  if (EXTENDED_RESERVED_SLUGS.has(slug)) return null;
  if (slug.startsWith('hnmo-') || slug.startsWith('official-') || slug.endsWith('-official') || slug.endsWith('-hnmo')) {
    return null;
  }
  const skeleton = toConfusableSkeleton(slug);
  if (!skeleton) return null;
  if (RESERVED_SKELETONS.has(skeleton)) return null;
  if (skeleton.startsWith('hnmo') || skeleton.startsWith('offlclal') || skeleton.endsWith('hnmo') || skeleton.endsWith('offlclal')) {
    return null;
  }
  return slug;
}

export function isRecordInCooldown(rec: ServerSubdomainRecord, nowMs: number): boolean {
  if (rec.status !== 'released' || !rec.releasedAt) return false;
  const relMs = Date.parse(rec.releasedAt);
  return Number.isFinite(relMs) && nowMs - relMs < SUBDOMAIN_COOLDOWN_MS;
}

export async function listAllSubdomains(store: Store): Promise<ServerSubdomainRecord[]> {
  const { blobs } = await store.list({ prefix: SUBDOMAIN_PREFIX });
  const out: ServerSubdomainRecord[] = [];
  for (const blob of blobs.slice(0, 1000)) {
    const rec = (await store.get(blob.key, { type: 'json' })) as ServerSubdomainRecord | null;
    if (rec) out.push(rec);
  }
  return out;
}

export interface SlugCheckResult {
  ok: boolean;
  slug?: string;
  reason?: string;
  holdForReview?: boolean;
  lookalikeReasons?: string[];
}

export async function evaluateSlugClaim(
  store: Store,
  rawSlug: unknown,
  machine: string,
  now = new Date(),
): Promise<SlugCheckResult> {
  const slug = cleanSlug(rawSlug);
  if (!slug) return { ok: false, reason: 'invalid-or-reserved-slug' };

  const skeleton = toConfusableSkeleton(slug);
  const nowMs = now.getTime();
  const existing = (await store.get(`${SUBDOMAIN_PREFIX}${slug}`, { type: 'json' })) as ServerSubdomainRecord | null;
  if (existing && existing.machine !== machine) {
    if (existing.status === 'suspended' || existing.status === 'reserved' || existing.status === 'active' || existing.status === 'pending-review') {
      return { ok: false, reason: 'slug-taken' };
    }
    if (isRecordInCooldown(existing, nowMs)) {
      return { ok: false, reason: 'slug-in-cooldown' };
    }
  }

  const allSubs = await listAllSubdomains(store);
  const dirEntries = await listAllDirectoryEntries(store);
  const holdReasons: string[] = [];

  for (const other of allSubs) {
    if (other.machine === machine) continue;
    const activeLike = other.status === 'active' || other.status === 'pending-review' || other.status === 'reserved' || isRecordInCooldown(other, nowMs);
    if (!activeLike) continue;
    const otherSkel = toConfusableSkeleton(other.slug);
    if (!otherSkel) continue;
    if (otherSkel === skeleton) {
      return { ok: false, reason: 'lookalike-existing-slug' };
    }
    if (other.status === 'active' && other.slug.length >= 8 && damerauLevenshtein(skeleton, otherSkel) <= 2) {
      holdReasons.push(`similar-to-slug:${other.slug}`);
    }
  }

  for (const rw of EXTENDED_RESERVED_SLUGS) {
    if (rw.length < 5) continue;
    const rwSkel = toConfusableSkeleton(rw);
    if (rwSkel && damerauLevenshtein(skeleton, rwSkel) <= 1) {
      holdReasons.push(`similar-to-reserved:${rw}`);
      break;
    }
  }

  for (const entry of dirEntries) {
    if (entry.machine === machine || entry.blocked) continue;
    const ver = await resolveDirectoryVerification(store, entry, now);
    if (ver.verificationTier !== 'owner-verified') continue;
    const nameSkel = toConfusableSkeleton(entry.name);
    if (!nameSkel) continue;
    if (nameSkel === skeleton) {
      return { ok: false, reason: 'lookalike-verified-server' };
    }
    if (damerauLevenshtein(skeleton, nameSkel) <= 1) {
      holdReasons.push(`similar-to-verified:${entry.code}`);
    } else if (nameSkel.length >= 6 && skeleton.includes(nameSkel)) {
      holdReasons.push(`contains-verified:${entry.code}`);
    }
  }

  return {
    ok: true,
    slug,
    holdForReview: true,
    ...(holdReasons.length > 0 ? { lookalikeReasons: holdReasons } : {}),
  };
}

export async function claimSubdomain(
  store: Store,
  opts: { machine: string; code: string; slug: string; targetConnectUrl: string },
  now = new Date(),
): Promise<{ ok: true; record: ServerSubdomainRecord } | { ok: false; error: string; status: number }> {
  const safeUrl = validatePublicServerUrl(opts.targetConnectUrl);
  if (!safeUrl) return { ok: false, error: 'invalid-connect-url', status: 400 };

  const dirEntry = (await store.get(`directory-codes/${opts.code}`, { type: 'json' })) as DirectoryEntry | null;
  if (!dirEntry || dirEntry.machine !== opts.machine || dirEntry.blocked) {
    return { ok: false, error: 'directory-entry-required', status: 403 };
  }

  const check = await evaluateSlugClaim(store, opts.slug, opts.machine, now);
  if (!check.ok || !check.slug) {
    const status = check.reason === 'slug-taken' || check.reason === 'slug-in-cooldown' || check.reason?.startsWith('lookalike-') ? 409 : 400;
    return { ok: false, error: check.reason ?? 'invalid-slug', status };
  }

  const nowIso = now.toISOString();
  const prevSlug = (await store.get(`${MACHINE_SUBDOMAIN_PREFIX}${opts.machine}`, { type: 'text' })) as string | null;
  if (prevSlug && prevSlug !== check.slug) {
    const prevRec = (await store.get(`${SUBDOMAIN_PREFIX}${prevSlug}`, { type: 'json' })) as ServerSubdomainRecord | null;
    if (prevRec && prevRec.machine === opts.machine && prevRec.status !== 'released') {
      await store.setJSON(`${SUBDOMAIN_PREFIX}${prevSlug}`, {
        ...prevRec,
        status: 'released',
        releasedAt: nowIso,
        updatedAt: nowIso,
      } satisfies ServerSubdomainRecord);
    }
  }

  const existing = (await store.get(`${SUBDOMAIN_PREFIX}${check.slug}`, { type: 'json' })) as ServerSubdomainRecord | null;
  const record: ServerSubdomainRecord = {
    slug: check.slug,
    addressForm: 'path',
    fqdn: null,
    machine: opts.machine,
    code: opts.code,
    targetConnectUrl: safeUrl,
    status: existing?.machine === opts.machine && existing.status === 'active' ? 'active' : 'pending-review',
    ...(check.lookalikeReasons ? { lookalikeReasons: check.lookalikeReasons } : {}),
    verifiedAt: existing?.machine === opts.machine ? existing.verifiedAt : null,
    releasedAt: null,
    createdAt: existing?.machine === opts.machine ? existing.createdAt : nowIso,
    updatedAt: nowIso,
  };
  await store.setJSON(`${SUBDOMAIN_PREFIX}${check.slug}`, record);
  await store.set(`${MACHINE_SUBDOMAIN_PREFIX}${opts.machine}`, check.slug);
  await purge(`subdomain-${check.slug}`);
  return { ok: true, record };
}

export async function releaseSubdomainForMachine(
  store: Store,
  machine: string,
  now = new Date(),
): Promise<{ released: boolean; slug: string | null }> {
  const slug = (await store.get(`${MACHINE_SUBDOMAIN_PREFIX}${machine}`, { type: 'text' })) as string | null;
  if (!slug) return { released: false, slug: null };
  const rec = (await store.get(`${SUBDOMAIN_PREFIX}${slug}`, { type: 'json' })) as ServerSubdomainRecord | null;
  const nowIso = now.toISOString();
  if (rec && rec.machine === machine) {
    await store.setJSON(`${SUBDOMAIN_PREFIX}${slug}`, {
      ...rec,
      status: 'released',
      releasedAt: nowIso,
      updatedAt: nowIso,
    } satisfies ServerSubdomainRecord);
  }
  await store.delete(`${MACHINE_SUBDOMAIN_PREFIX}${machine}`);
  await purge(`subdomain-${slug}`);
  return { released: true, slug };
}
