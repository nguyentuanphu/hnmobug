// The package workflow tells the hub that a release is on the update storage (POST /api/publish-release), so the
// download link and the servers' update check follow by themselves (owner, 2026-11-29). It may only set the newest
// release's version: the same as the console's "latest" does, never more, and never an older version (going back stays a
// console action). The request is signed with RELEASE_PUBLISH_KEY (a secret shared with the workflow, kept only in
// Netlify's settings and the Actions secrets): HMAC-SHA256 over "publish-release\n<tag>\n<unix seconds>".
import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
import { clientIp, ipHash, json, type Store } from './hub.mts';
import { releaseStorage, saveLatest, type LatestRelease } from './updates.mts';

/** A request is good for this long before and after its timestamp; a signature is remembered as long. */
export const WINDOW_SECONDS = 300;
/** Bad requests one address may send in one lockout period before it is refused outright. */
export const MAX_BAD = 5;
export const LOCKOUT_SECONDS = 900;
const MIN_KEY_LENGTH = 32;
const TAG = /^\d+\.\d+\.\d+$/;

export const publishMessage = (tag: string, timestamp: string): string => `publish-release\n${tag}\n${timestamp}`;
export const publishSignature = (key: string, tag: string, timestamp: string): string =>
  createHmac('sha256', key).update(publishMessage(tag, timestamp)).digest('hex');

const versionParts = (tag: string): number[] => tag.split('.').map(Number);
/** Negative when a is older than b. */
const compareTags = (a: string, b: string): number => {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};

const refused = (): Response => json({ error: 'refused' }, 403);

/** Whether the release's HNMO.zip is on the update storage (a HEAD request; redirects are not followed). */
async function archiveExists(tag: string): Promise<boolean | null> {
  const base = releaseStorage();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/releases/${encodeURIComponent(tag)}/HNMO.zip`, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8000) });
    return res.status === 200;
  } catch {
    return null;
  }
}

export async function publishRelease(req: Request, context: { ip?: string }, store: Store, now = new Date(Date.now())): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const secret = (process.env.RELEASE_PUBLISH_KEY || '').trim();
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const who = ipHash(`publish|${clientIp(req, context)}`);
  const lockKey = `limits/publish/${Math.floor(nowSeconds / LOCKOUT_SECONDS)}/${who}`;
  if (Number((await store.get(lockKey)) ?? 0) >= MAX_BAD) return json({ error: 'refused' }, 429, { 'Retry-After': String(LOCKOUT_SECONDS) });
  const bad = async (): Promise<Response> => {
    await store.set(lockKey, String(Number((await store.get(lockKey)) ?? 0) + 1));
    return refused();
  };

  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.length > 2000) return await bad();
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return await bad();
  }
  const tag = typeof body.tag === 'string' ? body.tag : '';
  const stamp = typeof body.timestamp === 'number' || typeof body.timestamp === 'string' ? String(body.timestamp) : '';
  const signature = typeof body.signature === 'string' ? body.signature.toLowerCase() : '';
  if (secret.length < MIN_KEY_LENGTH || !TAG.test(tag) || tag.length > 40 || !/^\d{1,12}$/.test(stamp) || !/^[0-9a-f]{64}$/.test(signature)) return await bad();

  const expected = Buffer.from(publishSignature(secret, tag, stamp), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return await bad();

  // Signed correctly from here on: a timestamp outside the window or a signature already used is still refused.
  if (Math.abs(nowSeconds - Number(stamp)) > WINDOW_SECONDS) return await bad();
  const used = `publish-used/${createHash('sha256').update(signature).digest('hex').slice(0, 32)}`;
  const seen = (await store.get(used, { type: 'json' })) as { until: number } | null;
  if (seen && seen.until > nowSeconds) return await bad();
  const claim = { until: nowSeconds + 2 * WINDOW_SECONDS };
  if (seen) await store.setJSON(used, claim);
  else if (!(await store.setJSON(used, claim, { onlyIfNew: true })).modified) return await bad();
  // Markers older than their window are dropped (one small list, only on a valid request).
  for (const blob of (await store.list({ prefix: 'publish-used/' })).blobs) {
    if (blob.key === used) continue;
    const old = (await store.get(blob.key, { type: 'json' })) as { until: number } | null;
    if (!old || old.until <= nowSeconds) await store.delete(blob.key);
  }

  const current = (await store.get('config/latest', { type: 'json' })) as LatestRelease | null;
  if (current?.tag && TAG.test(current.tag)) {
    if (compareTags(tag, current.tag) < 0) return json({ error: 'older' }, 409);
    if (compareTags(tag, current.tag) === 0) return json({ ok: true, tag, changed: false });
  }
  const there = await archiveExists(tag);
  if (there === null) return json({ error: 'storage' }, 502);
  if (!there) return json({ error: 'not-uploaded' }, 409);
  await saveLatest(store, { tag, url: '', notes: '', published: now.toISOString() });
  return json({ ok: true, tag, changed: true });
}
