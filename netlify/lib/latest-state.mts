// The newest release (config/latest) is ONE record that three writers share: the package workflow's publish, the
// console's "latest" and its unpublish. Every write is a read with its ETag and a conditional write (onlyIfMatch, or
// onlyIfNew when the record does not exist yet); on a conflict the state is read again and the decision made again, up to
// 6 times. So two releases published at the same time, or a publish racing the console, cannot overwrite each other
// from a stale read. See lib/updates.mts (LatestRelease) for the fields.
import { randomInt } from 'node:crypto';
import { purge } from './cdn.mts';
import type { Store } from './hub.mts';
import { SHA256, VALID_OS_TARGETS } from './release-files.mts';
import type { LatestRelease, MacosHistoryEntry } from './updates.mts';

export const LATEST_KEY = 'config/latest';
export const PURGE_PENDING_KEY = 'purge-pending/latest';
export const TAG = /^\d+\.\d+\.\d+$/;
export const COMMIT_SHA = /^[0-9a-f]{7,64}$/i;
export const LEGACY_MACOS_CUTOFF_TAG = '1.0.7';
export const MAX_ATTEMPTS = 6;
const MAX_MACOS_HISTORY = 32;

/** Negative when a is older than b. */
export const compareTags = (a: string, b: string): number => {
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
const higher = (a: string, b: string): string => (!a ? b : !b ? a : compareTags(a, b) >= 0 ? a : b);

/** True when `latest` is a legacy pre-macosTag record (<= 1.0.7 with `macosTag` absent and not malformed). */
export function isLegacyPreMacosRecord(
  latest: Pick<LatestRelease, 'tag' | 'macosTag' | 'macosMalformed'> | null | undefined,
): boolean {
  return Boolean(
    latest?.tag
    && TAG.test(latest.tag)
    && compareTags(latest.tag, LEGACY_MACOS_CUTOFF_TAG) <= 0
    && latest.macosTag === undefined
    && !latest.macosMalformed,
  );
}

/** Merges verified macOS entries, optionally clamping to `<= maxTag`, deduplicating by tag, and sorting ascending. */
export function mergeMacosHistory(
  existing: readonly MacosHistoryEntry[] | undefined,
  addition?: MacosHistoryEntry | null,
  maxTag?: string,
): MacosHistoryEntry[] {
  const byTag = new Map<string, MacosHistoryEntry>();
  const add = (entry: MacosHistoryEntry | null | undefined) => {
    if (!entry || typeof entry.tag !== 'string' || !TAG.test(entry.tag)) return;
    if (maxTag && TAG.test(maxTag) && compareTags(entry.tag, maxTag) > 0) return;
    byTag.set(entry.tag, {
      tag: entry.tag,
      published: typeof entry.published === 'string' ? entry.published : '',
      ...(typeof entry.manifestSha256 === 'string' && SHA256.test(entry.manifestSha256)
        ? { manifestSha256: entry.manifestSha256 }
        : {}),
      ...(typeof entry.commitSha === 'string' && COMMIT_SHA.test(entry.commitSha)
        ? { commitSha: entry.commitSha.toLowerCase() }
        : {}),
    });
  };
  if (Array.isArray(existing)) for (const item of existing) add(item);
  add(addition);
  return [...byTag.values()]
    .sort((a, b) => compareTags(a.tag, b.tag))
    .slice(-MAX_MACOS_HISTORY);
}

/** Returns the newest verified macOS entry in `history` with tag <= `maxTag` (or null). */
export function latestVerifiedMacosFromHistory(
  history: readonly MacosHistoryEntry[] | undefined,
  maxTag: string,
): MacosHistoryEntry | null {
  if (!Array.isArray(history) || !TAG.test(maxTag)) return null;
  let best: MacosHistoryEntry | null = null;
  for (const entry of history) {
    if (!entry || typeof entry.tag !== 'string' || !TAG.test(entry.tag)) continue;
    if (compareTags(entry.tag, maxTag) > 0) continue;
    if (!best || compareTags(entry.tag, best.tag) > 0) best = entry;
  }
  return best;
}

/**
 * Returns the newest verified macOS release tag (`''` means explicitly none -> `null`).
 * Legacy fallback to `latest.tag` applies ONLY to uncorrupted pre-feature records (`<= 1.0.7` with missing `macosTag`).
 * Missing or malformed `macosTag` on newer tags never infers `latest.tag`, falling back only to previous verified
 * history `<= latest.tag` (or `null` if none exists).
 */
export function effectiveMacosTag(
  latest: Pick<LatestRelease, 'tag' | 'macosTag' | 'macosHistory' | 'macosMalformed'> | null | undefined,
): string | null {
  if (!latest?.tag || !TAG.test(latest.tag)) return null;
  if (latest.macosTag === '') return null;
  const tag = latest.tag;
  if (!latest.macosMalformed && typeof latest.macosTag === 'string' && TAG.test(latest.macosTag)) {
    if (compareTags(latest.macosTag, tag) <= 0) return latest.macosTag;
    return latestVerifiedMacosFromHistory(latest.macosHistory, tag)?.tag ?? null;
  }
  // Explicit malformed `macosTag` (raw object or flagged by normalizeLatest) never triggers <= 1.0.7 legacy fallback.
  if (latest.macosMalformed || latest.macosTag !== undefined) {
    return latestVerifiedMacosFromHistory(latest.macosHistory, tag)?.tag ?? null;
  }
  // Missing `macosTag` (`undefined`): fall back to `latest.tag` ONLY for pre-feature legacy records (<= 1.0.7).
  if (compareTags(tag, LEGACY_MACOS_CUTOFF_TAG) <= 0) return tag;
  return latestVerifiedMacosFromHistory(latest.macosHistory, tag)?.tag ?? null;
}

/** Resolves the effective macOS tag together with its publish timestamp and pinned manifest digest. */
export function effectiveMacosMetadata(latest: LatestRelease | null | undefined): {
  tag: string | null;
  published: string;
  manifestSha256: string | null;
} {
  const macTag = effectiveMacosTag(latest);
  if (!macTag || !latest) return { tag: null, published: '', manifestSha256: null };
  if (macTag === latest.tag) {
    return {
      tag: macTag,
      published: latest.published,
      manifestSha256: latest.macosManifestSha256 ?? null,
    };
  }
  const fromHistory = latest.macosHistory?.find((e) => e.tag === macTag);
  return {
    tag: macTag,
    published: fromHistory?.published || (latest.macosTag === macTag ? (latest.macosPublished ?? '') : ''),
    manifestSha256: fromHistory?.manifestSha256 ?? (latest.macosTag === macTag ? (latest.macosManifestSha256 ?? null) : null),
  };
}

/** True when the currently advertised `latest.tag` itself includes verified macOS assets. */
export function hasCurrentMacos(
  latest: Pick<LatestRelease, 'tag' | 'macosTag' | 'macosHistory' | 'macosMalformed'> | null | undefined,
): boolean {
  if (!latest?.tag) return false;
  const mac = effectiveMacosTag(latest);
  return mac !== null && mac === latest.tag;
}

/** Reads a stored record in any of its formats (the first one had only tag, url, notes, published). */
export function normalizeLatest(raw: unknown): LatestRelease | null {
  const r = raw as Partial<LatestRelease> & { macosTag?: unknown; targetManifestSha256?: unknown } | null;
  if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.tag !== 'string') return null;
  const tag = r.tag;
  const highWaterTag = higher(typeof r.highWaterTag === 'string' && TAG.test(r.highWaterTag) ? r.highWaterTag : '', TAG.test(tag) ? tag : '');

  let macosTag: string | undefined;
  let macosMalformed = false;
  if (r.macosTag !== undefined) {
    if (r.macosTag === '') {
      macosTag = '';
    } else if (typeof r.macosTag === 'string' && TAG.test(r.macosTag)) {
      if (tag === '') {
        macosTag = '';
      } else if (TAG.test(tag) && compareTags(r.macosTag, tag) > 0) {
        macosMalformed = true;
      } else {
        macosTag = r.macosTag;
      }
    } else {
      macosMalformed = true;
    }
  }

  const macosHistory = mergeMacosHistory(Array.isArray(r.macosHistory) ? r.macosHistory : undefined);
  let targetManifestSha256: Record<string, string> | undefined;
  if (r.targetManifestSha256 && typeof r.targetManifestSha256 === 'object' && !Array.isArray(r.targetManifestSha256)) {
    const cleanTargets: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.targetManifestSha256 as Record<string, unknown>)) {
      if (VALID_OS_TARGETS.has(k) && typeof v === 'string' && SHA256.test(v)) cleanTargets[k] = v;
    }
    if (Object.keys(cleanTargets).length > 0) targetManifestSha256 = cleanTargets;
  }

  return {
    tag,
    url: typeof r.url === 'string' ? r.url : '',
    notes: typeof r.notes === 'string' ? r.notes : '',
    published: typeof r.published === 'string' ? r.published : '',
    highWaterTag,
    revision: Number.isInteger(r.revision) && (r.revision as number) >= 0 ? (r.revision as number) : 0,
    ...(r.frozen === true ? { frozen: true } : {}),
    ...(typeof r.manifestSha256 === 'string' && SHA256.test(r.manifestSha256) ? { manifestSha256: r.manifestSha256 } : {}),
    ...(macosTag !== undefined ? { macosTag } : {}),
    ...(typeof r.macosPublished === 'string' && r.macosPublished ? { macosPublished: r.macosPublished } : {}),
    ...(typeof r.macosManifestSha256 === 'string' && SHA256.test(r.macosManifestSha256) ? { macosManifestSha256: r.macosManifestSha256 } : {}),
    ...(typeof r.macosCommitSha === 'string' && COMMIT_SHA.test(r.macosCommitSha) ? { macosCommitSha: r.macosCommitSha.toLowerCase() } : {}),
    ...(macosHistory.length > 0 ? { macosHistory } : {}),
    ...(targetManifestSha256 ? { targetManifestSha256 } : {}),
    ...(macosMalformed ? { macosMalformed: true } : {}),
  };
}

export async function readLatest(store: Store): Promise<LatestRelease | null> {
  return normalizeLatest(await store.get(LATEST_KEY, { type: 'json' }));
}

/** What a writer wants the record to become; the high-water tag and the revision are kept by updateLatest. */
export interface NextLatest {
  tag: string;
  url: string;
  notes: string;
  published: string;
  frozen?: boolean;
  manifestSha256?: string;
  macosTag?: string;
  macosPublished?: string;
  macosManifestSha256?: string;
  macosCommitSha?: string;
  macosHistory?: MacosHistoryEntry[];
  targetManifestSha256?: Record<string, string>;
}

/**
 * Computes the next macOS fields (`macosTag`, `macosPublished`, `macosManifestSha256`, `macosHistory`) inside CAS
 * for a publish or console save to `tag`, enforcing that `macosTag` never exceeds `tag` and never infers readiness.
 */
export function computeNextMacosState(params: {
  tag: string;
  published: string;
  hasMacos: boolean | undefined;
  macosManifestSha256?: string;
  macosCommitSha?: string;
  current: LatestRelease | null;
  priorVerifiedLegacy?: MacosHistoryEntry | null;
  clampToTarget: boolean;
}): Pick<NextLatest, 'macosTag' | 'macosPublished' | 'macosManifestSha256' | 'macosCommitSha' | 'macosHistory'> {
  const { tag, published, hasMacos, macosManifestSha256, macosCommitSha, current, priorVerifiedLegacy, clampToTarget } = params;
  const maxTag = clampToTarget ? tag : undefined;

  if (hasMacos === true) {
    const inheritedCommit =
      !macosCommitSha
      && current?.macosTag === tag
      && current?.macosCommitSha
      && (!macosManifestSha256 || current.macosManifestSha256 === macosManifestSha256)
        ? current.macosCommitSha
        : undefined;
    const effectiveCommit = macosCommitSha || inheritedCommit;
    const history = mergeMacosHistory(
      current?.macosHistory,
      {
        tag,
        published,
        ...(macosManifestSha256 ? { manifestSha256: macosManifestSha256 } : {}),
        ...(effectiveCommit ? { commitSha: effectiveCommit } : {}),
      },
      maxTag,
    );
    return {
      macosTag: tag,
      ...(macosManifestSha256 ? { macosManifestSha256 } : {}),
      ...(effectiveCommit ? { macosCommitSha: effectiveCommit } : {}),
      ...(history.length > 0 ? { macosHistory: history } : {}),
    };
  }

  if (hasMacos === false) {
    const candidates: MacosHistoryEntry[] = [...(current?.macosHistory ?? [])];
    if (
      current?.macosTag
      && !current.macosMalformed
      && TAG.test(current.macosTag)
      && current.macosTag !== tag
      && compareTags(current.macosTag, tag) < 0
    ) {
      candidates.push({
        tag: current.macosTag,
        published: current.macosTag === current.tag ? current.published : (current.macosPublished ?? ''),
        ...(current.macosManifestSha256 ? { manifestSha256: current.macosManifestSha256 } : {}),
        ...(current.macosCommitSha ? { commitSha: current.macosCommitSha } : {}),
      });
    } else if (
      priorVerifiedLegacy
      && current
      && isLegacyPreMacosRecord(current)
      && current.tag === priorVerifiedLegacy.tag
      && compareTags(priorVerifiedLegacy.tag, tag) < 0
    ) {
      candidates.push(priorVerifiedLegacy);
    }

    // `tag` itself failed `hasMacos`, so exclude `tag` and any retracted tags > `tag`.
    const filtered = mergeMacosHistory(candidates).filter((e) => compareTags(e.tag, tag) < 0);
    const winner = filtered.length > 0 ? filtered[filtered.length - 1] : null;
    if (winner) {
      return {
        macosTag: winner.tag,
        ...(winner.published ? { macosPublished: winner.published } : {}),
        ...(winner.manifestSha256 ? { macosManifestSha256: winner.manifestSha256 } : {}),
        ...(winner.commitSha ? { macosCommitSha: winner.commitSha } : {}),
        macosHistory: filtered,
      };
    }
    return {
      macosTag: '',
      ...(filtered.length > 0 ? { macosHistory: filtered } : {}),
    };
  }

  // `hasMacos === undefined` (e.g. console save without UPDATES_URL): preserve existing verified state <= tag.
  const filtered = mergeMacosHistory(current?.macosHistory, null, maxTag);
  if (
    current?.macosTag
    && !current.macosMalformed
    && TAG.test(current.macosTag)
    && compareTags(current.macosTag, tag) <= 0
  ) {
    const pub = current.macosTag === current.tag ? current.published : current.macosPublished;
    return {
      macosTag: current.macosTag,
      ...(pub ? { macosPublished: pub } : {}),
      ...(current.macosManifestSha256 ? { macosManifestSha256: current.macosManifestSha256 } : {}),
      ...(current.macosCommitSha ? { macosCommitSha: current.macosCommitSha } : {}),
      ...(filtered.length > 0 ? { macosHistory: filtered } : {}),
    };
  }
  const fallback = latestVerifiedMacosFromHistory(filtered, tag);
  if (fallback) {
    return {
      macosTag: fallback.tag,
      ...(fallback.published ? { macosPublished: fallback.published } : {}),
      ...(fallback.manifestSha256 ? { macosManifestSha256: fallback.manifestSha256 } : {}),
      ...(fallback.commitSha ? { macosCommitSha: fallback.commitSha } : {}),
      macosHistory: filtered,
    };
  }
  return {
    ...(current?.macosTag !== undefined || current?.macosMalformed ? { macosTag: '' } : {}),
    ...(filtered.length > 0 ? { macosHistory: filtered } : {}),
  };
}

export type LatestOutcome<R> =
  | { busy: true }
  | { busy: false; result: R; committed: LatestRelease | null; previous: LatestRelease | null };

/**
 * Runs `decide` on the current record and writes what it returns (no `next`: nothing is written). A lost race is read
 * again and decided again. The high-water tag never goes down here, and the revision goes up by one on every write.
 */
export async function updateLatest<R>(
  store: Store,
  decide: (current: LatestRelease | null) => { next?: NextLatest; result: R },
): Promise<LatestOutcome<R>> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const read = await store.getWithMetadata(LATEST_KEY, { type: 'json', consistency: 'strong' });
    if (read && !read.etag) throw new Error('Missing ETag for config/latest');
    const current = read ? normalizeLatest(read.data) : null;
    const { next, result } = decide(current);
    if (!next) return { busy: false, result, committed: null, previous: current };
    const record: LatestRelease = {
      tag: next.tag,
      url: next.url,
      notes: next.notes,
      published: next.published,
      highWaterTag: higher(current?.highWaterTag ?? '', TAG.test(next.tag) ? next.tag : ''),
      revision: (current?.revision ?? 0) + 1,
      ...(next.frozen ? { frozen: true } : {}),
      ...(next.manifestSha256 ? { manifestSha256: next.manifestSha256 } : {}),
      ...(next.macosTag !== undefined ? { macosTag: next.macosTag } : {}),
      ...(next.macosPublished ? { macosPublished: next.macosPublished } : {}),
      ...(next.macosManifestSha256 ? { macosManifestSha256: next.macosManifestSha256 } : {}),
      ...(next.macosCommitSha ? { macosCommitSha: next.macosCommitSha } : {}),
      ...(next.macosHistory && next.macosHistory.length > 0 ? { macosHistory: next.macosHistory } : {}),
      ...(next.targetManifestSha256 && Object.keys(next.targetManifestSha256).length > 0
        ? { targetManifestSha256: next.targetManifestSha256 }
        : {}),
    };
    const written = await store.setJSON(LATEST_KEY, record, read ? { onlyIfMatch: read.etag } : { onlyIfNew: true });
    if (written.modified) return { busy: false, result, committed: record, previous: current };
    if (attempt + 1 < MAX_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, randomInt(0, (4 << Math.min(attempt, 4)) + 1)));
  }
  return { busy: true };
}

/**
 * Computes whether `download-policy` CDN cache must be purged from the committed `(previous, committed)` transition.
 * Never depends on pre-CAS reads.
 */
export function shouldPurgeDownloadPolicy(previous: LatestRelease | null, committed: LatestRelease | null): boolean {
  if (!committed) return false;
  const prevComingSoon = Boolean(previous?.tag && !hasCurrentMacos(previous));
  const nextComingSoon = Boolean(committed.tag && !hasCurrentMacos(committed));
  if (prevComingSoon || nextComingSoon) return true;
  const prevMac = effectiveMacosTag(previous);
  const nextMac = effectiveMacosTag(committed);
  return Boolean(prevMac && !nextMac);
}

/** Drops the CDN's cached answers about the newest release; false when that failed (they then refresh within a day). */
export const purgeLatest = (): Promise<boolean> => purge('latest');

/**
 * Executes requested CDN purges along with any pending failed tags from `PURGE_PENDING_KEY`, saving remaining
 * failures only when a purge actually failed so clean publishes leave no extra store keys.
 */
export async function executePurgesWithPending(
  store: Store,
  tags: readonly ('latest' | 'download-policy')[],
): Promise<boolean> {
  const pending = (await store.get(PURGE_PENDING_KEY, { type: 'json' })) as { tags?: unknown } | null;
  const pendingTags = Array.isArray(pending?.tags)
    ? pending.tags.filter((t): t is 'latest' | 'download-policy' => t === 'latest' || t === 'download-policy')
    : [];
  const wantLatest = tags.includes('latest') || pendingTags.includes('latest');
  const wantPolicy = tags.includes('download-policy') || pendingTags.includes('download-policy');
  if (!wantLatest && !wantPolicy) return true;

  const [okLatest, okPolicy] = await Promise.all([
    wantLatest ? purge('latest') : Promise.resolve(true),
    wantPolicy ? purge('download-policy') : Promise.resolve(true),
  ]);
  const remaining: ('latest' | 'download-policy')[] = [];
  if (wantLatest && !okLatest) remaining.push('latest');
  if (wantPolicy && !okPolicy) remaining.push('download-policy');
  if (remaining.length > 0) {
    await store.setJSON(PURGE_PENDING_KEY, { tags: remaining });
    return false;
  }
  if (pendingTags.length > 0) {
    await store.delete(PURGE_PENDING_KEY);
  }
  return true;
}
