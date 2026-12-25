// Small helpers for records that several workers may change at once: a strong read that keeps the entry's tag, and a
// conditional write (Netlify Blobs onlyIfMatch / onlyIfNew) that loses cleanly when another worker wrote first. A change
// is computed again from the newest record, a bounded number of times; running out of tries is a transient error (the
// caller answers "try again later"), never a half-applied change.
import type { Store } from './hub.mts';

export const MAX_TRIES = 8;

/** A storage problem that a retry may fix: lost the race too often, or the store failed. Not a case for a human. */
export class TransientError extends Error {
  constructor(message = 'storage busy') {
    super(message);
    this.name = 'TransientError';
  }
}

export interface Versioned<T> { value: T | null; etag: string | null }

export async function readVersioned<T>(store: Store, key: string): Promise<Versioned<T>> {
  const found = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' }) as { data: T; etag?: string } | null;
  return found ? { value: found.data, etag: found.etag ?? null } : { value: null, etag: null };
}

/** Writes only when the entry is still the one that was read (or still absent); false when another worker got there first. */
export async function writeVersioned<T>(store: Store, key: string, value: T, etag: string | null): Promise<boolean> {
  const result = etag === null
    ? await store.setJSON(key, value as never, { onlyIfNew: true })
    : await store.setJSON(key, value as never, { onlyIfMatch: etag });
  return result.modified !== false;
}

export type Change<T, R> = { next: T; result: R } | { keep: R };

/**
 * Reads the record, lets `change` compute its next state, and writes it conditionally; on a lost race it starts over from
 * the newest record. `keep` ends without writing. The function runs more than once, so it must not have side effects.
 */
export async function mutate<T, R>(store: Store, key: string, change: (current: T | null) => Promise<Change<T, R>>): Promise<R> {
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    const { value, etag } = await readVersioned<T>(store, key);
    const outcome = await change(value);
    if ('keep' in outcome) return outcome.keep;
    if (await writeVersioned(store, key, outcome.next, etag)) return outcome.result;
    await new Promise(resolve => setTimeout(resolve, 2 * (attempt + 1)));
  }
  throw new TransientError();
}

/**
 * Plain-text counterpart to `mutate`: reads with strong consistency and writes conditionally via `onlyIfNew` / `onlyIfMatch`.
 */
export async function mutateText<R>(
  store: Store,
  key: string,
  change: (current: string | null) => Promise<Change<string, R>>,
): Promise<R> {
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    const found = await store.getWithMetadata(key, { type: 'text', consistency: 'strong' }) as { data: string; etag?: string } | null;
    const value = found ? found.data : null;
    const etag = found?.etag ?? null;
    const outcome = await change(value);
    if ('keep' in outcome) return outcome.keep;
    const write = etag === null
      ? await store.set(key, outcome.next, { onlyIfNew: true })
      : await store.set(key, outcome.next, { onlyIfMatch: etag });
    if (write.modified !== false) return outcome.result;
    await new Promise(resolve => setTimeout(resolve, 2 * (attempt + 1)));
  }
  throw new TransientError();
}
