// The package workflow tells the hub that a release is on the update storage (POST /api/publish-release), so the
// download link and the servers' update check follow by themselves (owner, 2026-11-29). It may only move the newest
// release's version UP, past the highest version ever offered (highWaterTag), and only after every required file of that
// release is on the storage (lib/release-check.mts). macOS assets may ship later for the same tag: a publish without
// macOS updates `tag` for Windows/Linux while preserving `macosTag` from the previous macOS-capable release, and a later
// same-tag publish once macOS lands updates `macosTag = tag`. Going back, unpublishing and resuming stay console actions
// (a manual downgrade or unpublish freezes this endpoint until the owner resumes it). The write is a compare-and-set
// (lib/latest-state.mts). The request is signed with RELEASE_PUBLISH_KEY: HMAC-SHA256 over "publish-release\n<tag>\n<unix seconds>".
import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
import { purgeDownloadPolicy } from './download-policy.mts';
import { clientIp, ipHash, json, type Store } from './hub.mts';
import { compareTags, hasCurrentMacos, purgeLatest, readLatest, TAG, updateLatest } from './latest-state.mts';
import { hasMacosReleaseAssets, verifyRelease } from './release-check.mts';
import type { LatestRelease } from './updates.mts';

/** A request is good for this long before and after its timestamp; a signature is remembered as long. */
export const WINDOW_SECONDS = 300;
/** Bad requests one address may send in one lockout period before it is refused outright. */
export const MAX_BAD = 5;
export const LOCKOUT_SECONDS = 900;
const MIN_KEY_LENGTH = 32;

export const publishMessage = (tag: string, timestamp: string): string => `publish-release\n${tag}\n${timestamp}`;
export const publishSignature = (key: string, tag: string, timestamp: string): string =>
  createHmac('sha256', key).update(publishMessage(tag, timestamp)).digest('hex');

const refused = (): Response => json({ error: 'refused' }, 403);

type Verdict = 'changed' | 'macos-added' | 'same' | 'held' | 'superseded';

/** What to do with a publish of `tag` given the current record: the same decision is made again after a lost race. */
const decide = (tag: string, current: LatestRelease | null): Verdict => {
  if (current?.tag === tag) {
    // Allow re-running publish-release for the same tag when macOS was deferred (`macosTag !== tag`), unless frozen.
    if (current.macosTag !== undefined && current.macosTag !== tag) {
      return current.frozen ? 'held' : 'macos-added';
    }
    return 'same';
  }
  if (current?.frozen) return 'held';
  if (current?.highWaterTag && compareTags(tag, current.highWaterTag) <= 0) return 'superseded';
  return 'changed';
};

const answer = (verdict: 'same' | 'held' | 'superseded', tag: string): Response =>
  verdict === 'same' ? json({ ok: true, tag, changed: false }) : json({ error: verdict }, 409);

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

  // Cheap answers first (no storage calls): already the latest (with macOS), held by the owner, or not above high-water.
  const beforeRecord = await readLatest(store);
  const before = decide(tag, beforeRecord);
  if (before !== 'changed' && before !== 'macos-added') return answer(before, tag);

  const checked = await verifyRelease(tag);
  if (!checked.ok) {
    if (checked.kind === 'storage') return json({ error: 'storage' }, 502);
    const { ok: _ok, kind: _kind, ...why } = checked;
    return json({ error: 'not-uploaded', ...why }, 409);
  }

  if (before === 'macos-added' && !checked.hasMacos) {
    return answer('same', tag);
  }

  let priorMacosTag = '';
  let priorMacosPublished: string | undefined;
  if (!checked.hasMacos) {
    if (beforeRecord?.macosTag !== undefined) {
      priorMacosTag = beforeRecord.macosTag;
      priorMacosPublished = beforeRecord.macosTag
        ? (beforeRecord.macosTag === beforeRecord.tag ? beforeRecord.published : beforeRecord.macosPublished)
        : undefined;
    } else if (beforeRecord?.tag && beforeRecord.tag !== tag) {
      const priorCheck = await hasMacosReleaseAssets(beforeRecord.tag);
      if (priorCheck === 'error') return json({ error: 'storage' }, 502);
      if (priorCheck === 'present') {
        priorMacosTag = beforeRecord.tag;
        priorMacosPublished = beforeRecord.published;
      }
    }
  }

  const prevComingSoon = Boolean(beforeRecord?.tag && !hasCurrentMacos(beforeRecord));

  // The state may have changed while the storage was checked: decide again on what is stored now, and write only if
  // it is still the state that was read (compare-and-set; lib/latest-state.mts).
  const outcome = await updateLatest<'changed' | 'macos-added' | 'same' | 'held' | 'superseded'>(store, (current) => {
    const verdict = decide(tag, current);
    if (verdict !== 'changed' && verdict !== 'macos-added') return { result: verdict };
    if (verdict === 'macos-added' && !checked.hasMacos) return { result: 'same' };

    let macosTag = checked.hasMacos ? tag : '';
    let macosPublished: string | undefined;
    if (!checked.hasMacos) {
      if (current?.macosTag !== undefined) {
        macosTag = current.macosTag;
        macosPublished = current.macosTag
          ? (current.macosTag === current.tag ? current.published : current.macosPublished)
          : undefined;
      } else if (current?.tag && current.tag === beforeRecord?.tag) {
        macosTag = priorMacosTag;
        macosPublished = priorMacosPublished;
      }
    }

    return {
      next: {
        tag,
        url: verdict === 'macos-added' ? (current?.url ?? '') : '',
        notes: verdict === 'macos-added' ? (current?.notes ?? '') : '',
        published: verdict === 'macos-added' && current?.published ? current.published : now.toISOString(),
        manifestSha256: checked.manifestSha256,
        macosTag,
        ...(macosPublished ? { macosPublished } : {}),
      },
      result: verdict,
    };
  });
  if (outcome.busy) return json({ error: 'busy' }, 503, { 'Retry-After': '5' });
  if (outcome.result !== 'changed' && outcome.result !== 'macos-added') return answer(outcome.result, tag);

  const purgedLatest = await purgeLatest();
  const shouldPurgePolicy = !checked.hasMacos || prevComingSoon;
  const purgedPolicy = shouldPurgePolicy ? await purgeDownloadPolicy() : true;
  const purged = purgedLatest && purgedPolicy;
  return json({ ok: true, tag, changed: true, ...(purged ? {} : { warnings: ['cdn-purge-failed'] }) });
}
