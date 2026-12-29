// Public answers that change only when the developer changes them (the licence packages, the directory, etc.) are kept
// on Netlify's CDN for a day and served stale for a week while one function call refreshes them, so servers and website
// visitors don't each run a function (owner, 2026-11-28: as few function calls as possible). Saving them in the console
// purges their tag.
// Exception: `latest` and `download-policy` use a strict 60s CDN TTL (zero stale-while-revalidate) so download/update
// toggles take effect within 60s across Netlify and Cloudflare caches even if edge purge is delayed.
import { purgeCache } from '@netlify/cache';

const SHORT_CDN_TAGS = new Set(['latest', 'download-policy']);

export const CDN_HEADERS = (tag: string): Record<string, string> => {
  if (SHORT_CDN_TAGS.has(tag)) {
    return {
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'Netlify-CDN-Cache-Control': 'public, durable, max-age=60, stale-while-revalidate=0',
      'Cloudflare-CDN-Cache-Control': 'public, max-age=60, stale-while-revalidate=0',
      'CDN-Cache-Control': 'public, max-age=60, stale-while-revalidate=0',
      'Netlify-Cache-Tag': tag,
      'Cache-Tag': tag,
    };
  }
  return {
    'Cache-Control': 'public, max-age=0, must-revalidate',
    // The mark for the servers must not stay old for a day when a purge failed: at most 24 function calls a day for all.
    'Netlify-CDN-Cache-Control': tag === 'host-mark'
      ? 'public, durable, max-age=3600, stale-while-revalidate=0'
      : 'public, durable, max-age=86400, stale-while-revalidate=604800',
    'Netlify-Cache-Tag': tag,
    'Cache-Tag': tag,
  };
};

let purger: (tags: string[]) => Promise<void> = async (tags) => {
  // Only a deployed function has the credentials; elsewhere (tests, local runs) there is nothing to purge.
  if (!process.env.NETLIFY && !process.env.SITE_ID) return;
  await purgeCache({ tags });
};

/** Tests record the purges instead. */
export const usePurgerForTests = (fn: ((tags: string[]) => Promise<void>) | null): void => {
  purger = fn ?? (async () => {});
};

/** Purges cached answers by tag; a failure only means they refresh within a day. False when the purge failed. */
export async function purge(...tags: string[]): Promise<boolean> {
  try {
    await purger(tags);
    return true;
  } catch {
    // The CDN copy expires by itself.
    return false;
  }
}
