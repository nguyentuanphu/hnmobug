// The newest release (config/latest) is ONE record that three writers share: the package workflow's publish, the
// console's "latest" and its unpublish. Every write is a read with its ETag and a conditional write (onlyIfMatch, or
// onlyIfNew when the record does not exist yet); on a conflict the state is read again and the decision made again, up to
// 6 times. So two releases published at the same time, or a publish racing the console, cannot overwrite each other
// from a stale read. See lib/updates.mts (LatestRelease) for the fields.
import { purge } from './cdn.mts';
import type { Store } from './hub.mts';
import type { LatestRelease } from './updates.mts';

export const LATEST_KEY = 'config/latest';
export const TAG = /^\d+\.\d+\.\d+$/;
export const MAX_ATTEMPTS = 6;

/** Negative when a is older than b. */
export const compareTags = (a: string, b: string): number => {
  const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
const higher = (a: string, b: string): string => (!a ? b : !b ? a : compareTags(a, b) >= 0 ? a : b);

/**
 * Returns the newest release tag with macOS assets (`''` means explicitly none; `undefined` on legacy pre-feature
 * records falls back to `latest.tag`).
 */
export function effectiveMacosTag(latest: Pick<LatestRelease, 'tag' | 'macosTag'> | null | undefined): string | null {
  if (!latest?.tag) return null;
  if (latest.macosTag === '') return null;
  if (typeof latest.macosTag === 'string' && TAG.test(latest.macosTag)) return latest.macosTag;
  return latest.tag;
}

/** True when the currently advertised `latest.tag` itself includes verified macOS assets. */
export function hasCurrentMacos(latest: Pick<LatestRelease, 'tag' | 'macosTag'> | null | undefined): boolean {
  if (!latest?.tag) return false;
  const mac = effectiveMacosTag(latest);
  return mac !== null && mac === latest.tag;
}

/** Reads a stored record in any of its formats (the first one had only tag, url, notes, published). */
export function normalizeLatest(raw: unknown): LatestRelease | null {
  const r = raw as Partial<LatestRelease> | null;
  if (!r || typeof r !== 'object' || typeof r.tag !== 'string') return null;
  const tag = r.tag;
  const highWaterTag = higher(typeof r.highWaterTag === 'string' && TAG.test(r.highWaterTag) ? r.highWaterTag : '', TAG.test(tag) ? tag : '');
  return {
    tag,
    url: typeof r.url === 'string' ? r.url : '',
    notes: typeof r.notes === 'string' ? r.notes : '',
    published: typeof r.published === 'string' ? r.published : '',
    highWaterTag,
    revision: Number.isInteger(r.revision) && (r.revision as number) >= 0 ? (r.revision as number) : 0,
    ...(r.frozen === true ? { frozen: true } : {}),
    ...(typeof r.manifestSha256 === 'string' && /^[0-9a-f]{64}$/i.test(r.manifestSha256) ? { manifestSha256: r.manifestSha256 } : {}),
    ...(typeof r.macosTag === 'string' && (r.macosTag === '' || TAG.test(r.macosTag)) ? { macosTag: r.macosTag } : {}),
    ...(typeof r.macosPublished === 'string' && r.macosPublished ? { macosPublished: r.macosPublished } : {}),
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
}

export type LatestOutcome<R> = { busy: true } | { busy: false; result: R; committed: LatestRelease | null };

/**
 * Runs `decide` on the current record and writes what it returns (no `next`: nothing is written). A lost race is read
 * again and decided again. The high-water tag never goes down here, and the revision goes up by one on every write.
 */
export async function updateLatest<R>(store: Store, decide: (current: LatestRelease | null) => { next?: NextLatest; result: R }): Promise<LatestOutcome<R>> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const read = await store.getWithMetadata(LATEST_KEY, { type: 'json', consistency: 'strong' });
    if (read && !read.etag) throw new Error('Missing ETag for config/latest');
    const current = read ? normalizeLatest(read.data) : null;
    const { next, result } = decide(current);
    if (!next) return { busy: false, result, committed: null };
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
    };
    const written = await store.setJSON(LATEST_KEY, record, read ? { onlyIfMatch: read.etag } : { onlyIfNew: true });
    if (written.modified) return { busy: false, result, committed: record };
    if (attempt + 1 < MAX_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, Math.random() * (4 << Math.min(attempt, 4))));
  }
  return { busy: true };
}

/** Drops the CDN's cached answers about the newest release; false when that failed (they then refresh within a day). */
export const purgeLatest = (): Promise<boolean> => purge('latest');
