// Source tracking for downloads (?from=…) and host setups (heardFrom).
// Stores only daily aggregate counters in Blobs — never IPs or user agents.
import type { Store } from './hub.mts';

export const ALLOWED_SOURCES = ['fb', 'yt', 'google', 'friend', 'other'] as const;
export type SourceTag = (typeof ALLOWED_SOURCES)[number];

/** Normalizes a ?from= or heardFrom tag to the allow-list; unknown non-empty values map to "other". */
export function cleanSource(value: unknown): SourceTag | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase().slice(0, 32);
  if (!trimmed) return null;
  return (ALLOWED_SOURCES as readonly string[]).includes(trimmed) ? (trimmed as SourceTag) : 'other';
}

export type DownloadCounts = Record<SourceTag, number>;

export function emptyDownloadCounts(): DownloadCounts {
  return { fb: 0, yt: 0, google: 0, friend: 0, other: 0 };
}

/** Increments the daily download counter for a ?from= tag without storing any IP. */
export async function recordDownloadSource(store: Store, day: string, rawFrom: unknown): Promise<SourceTag | null> {
  const tag = cleanSource(rawFrom);
  if (!tag) return null;
  const key = `stats/downloads/${day}`;
  const current = ((await store.get(key, { type: 'json' })) as Partial<DownloadCounts> | null) ?? {};
  const next: DownloadCounts = {
    fb: Number(current.fb ?? 0),
    yt: Number(current.yt ?? 0),
    google: Number(current.google ?? 0),
    friend: Number(current.friend ?? 0),
    other: Number(current.other ?? 0),
  };
  next[tag] += 1;
  await store.setJSON(key, next);
  return tag;
}

/** Reads all daily download counters and returns both per-day and total counts. */
export async function readDownloadStats(store: Store): Promise<{ total: DownloadCounts; byDay: { day: string; counts: DownloadCounts }[] }> {
  const { blobs } = await store.list({ prefix: 'stats/downloads/' });
  const total = emptyDownloadCounts();
  const byDay: { day: string; counts: DownloadCounts }[] = [];
  for (const blob of blobs) {
    const day = blob.key.slice('stats/downloads/'.length);
    const raw = (await store.get(blob.key, { type: 'json' })) as Partial<DownloadCounts> | null;
    if (!raw) continue;
    const counts: DownloadCounts = {
      fb: Number(raw.fb ?? 0),
      yt: Number(raw.yt ?? 0),
      google: Number(raw.google ?? 0),
      friend: Number(raw.friend ?? 0),
      other: Number(raw.other ?? 0),
    };
    for (const k of ALLOWED_SOURCES) total[k] += counts[k];
    byDay.push({ day, counts });
  }
  byDay.sort((a, b) => b.day.localeCompare(a.day));
  return { total, byDay };
}
