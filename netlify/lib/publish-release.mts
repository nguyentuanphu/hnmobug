// The package workflow tells the hub that a release is on the update storage (POST /api/publish-release), so the
// download link and the servers' update check follow by themselves (owner, 2026-11-29). It may only move the newest
// release's version UP, past the highest version ever offered (highWaterTag), and only after every required file of that
// release is on the storage (lib/release-check.mts). macOS assets may ship later for the same tag: a publish without
// macOS updates `tag` for Windows/Linux while preserving `macosTag` from the previous macOS-capable release, and a later
// same-tag publish once macOS lands updates `macosTag = tag`. Going back, unpublishing and resuming stay console actions
// (a manual downgrade or unpublish freezes this endpoint until the owner resumes it). The write is a compare-and-set
// (lib/latest-state.mts). The request is signed with RELEASE_PUBLISH_KEY: HMAC-SHA256 over "publish-release\n<tag>\n<unix seconds>".
import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
import { clientIp, ipHash, json, type Store } from './hub.mts';
import {
  compareTags,
  computeNextMacosState,
  effectiveMacosTag,
  executePurgesWithPending,
  isLegacyPreMacosRecord,
  readLatest,
  shouldPurgeDownloadPolicy,
  TAG,
  updateLatest,
} from './latest-state.mts';
import { resolveLegacyPriorMacos, verifyRelease } from './release-check.mts';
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

type Verdict = 'changed' | 'macos-added' | 'same' | 'held' | 'superseded' | 'manifest-mismatch' | 'legacy-race';

/** What to do with a publish of `tag` given the current record: the same decision is made again after a lost race. */
const decide = (tag: string, current: LatestRelease | null): Verdict => {
  if (current?.tag === tag) {
    if (current.frozen) return 'held';
    if (current.highWaterTag && compareTags(tag, current.highWaterTag) < 0) return 'superseded';
    // Allow re-running publish-release for the same tag when macOS is not yet at `tag`, provided it is not held or rolled back.
    if (effectiveMacosTag(current) !== tag) {
      return 'macos-added';
    }
    return 'same';
  }
  if (current?.frozen) return 'held';
  if (current?.highWaterTag && compareTags(tag, current.highWaterTag) <= 0) return 'superseded';
  return 'changed';
};

const answer = (verdict: 'same' | 'held' | 'superseded' | 'manifest-mismatch', tag: string): Response =>
  verdict === 'same'
    ? json({ ok: true, tag, changed: false })
    : verdict === 'manifest-mismatch'
      ? json({ error: 'not-uploaded', reason: 'manifest-mismatch' }, 409)
      : json({ error: verdict }, 409);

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
  if (before !== 'changed' && before !== 'macos-added') {
    if (before === 'same') await executePurgesWithPending(store, []);
    return answer(before as 'same' | 'held' | 'superseded', tag);
  }

  const checked = await verifyRelease(tag, store);
  if (!checked.ok) {
    if (checked.kind === 'storage') return json({ error: 'storage' }, 502);
    const { ok: _ok, kind: _kind, ...why } = checked;
    return json({ error: 'not-uploaded', ...why }, 409);
  }

  if (before === 'macos-added') {
    if (beforeRecord?.manifestSha256 && checked.manifestSha256 !== beforeRecord.manifestSha256) {
      return answer('manifest-mismatch', tag);
    }
    if (!checked.hasMacos) {
      await executePurgesWithPending(store, []);
      return answer('same', tag);
    }
  }

  let priorLegacy: { tag: string; published: string; manifestSha256?: string } | null = null;
  if (!checked.hasMacos) {
    const legacyRes = await resolveLegacyPriorMacos(beforeRecord, tag, store);
    if (!legacyRes.ok) return json({ error: 'storage' }, 502);
    priorLegacy = legacyRes.entry;
  }

  // The state may have changed while the storage was checked: decide again on what is stored now, and write only if
  // it is still the state that was read (compare-and-set; lib/latest-state.mts).
  let outcome = await updateLatest<Verdict>(store, (current) => {
    const verdict = decide(tag, current);
    if (verdict !== 'changed' && verdict !== 'macos-added') return { result: verdict };
    if (verdict === 'macos-added') {
      if (current?.manifestSha256 && checked.manifestSha256 !== current.manifestSha256) {
        return { result: 'manifest-mismatch' };
      }
      if (!checked.hasMacos) return { result: 'same' };
    }
    if (!checked.hasMacos && current && isLegacyPreMacosRecord(current) && current.tag !== tag && (!priorLegacy || priorLegacy.tag !== current.tag)) {
      return { result: 'legacy-race' };
    }

    const published = verdict === 'macos-added' && current?.published ? current.published : now.toISOString();
    const macState = computeNextMacosState({
      tag,
      published,
      hasMacos: checked.hasMacos,
      macosManifestSha256: checked.macosManifestSha256,
      current,
      priorVerifiedLegacy: priorLegacy,
      clampToTarget: false,
    });
    const mergedTargetSha = checked.targetManifestSha256 ?? (verdict === 'macos-added' ? current?.targetManifestSha256 : undefined);

    return {
      next: {
        tag,
        url: verdict === 'macos-added' ? (current?.url ?? '') : '',
        notes: verdict === 'macos-added' ? (current?.notes ?? '') : '',
        published,
        manifestSha256: checked.manifestSha256,
        ...(mergedTargetSha ? { targetManifestSha256: mergedTargetSha } : {}),
        ...macState,
      },
      result: verdict,
    };
  });

  if (!outcome.busy && outcome.result === 'legacy-race') {
    const currentAfterRace = await readLatest(store);
    const retryLegacy = await resolveLegacyPriorMacos(currentAfterRace, tag, store);
    if (!retryLegacy.ok) return json({ error: 'storage' }, 502);
    priorLegacy = retryLegacy.entry;
    outcome = await updateLatest<Verdict>(store, (current) => {
      const verdict = decide(tag, current);
      if (verdict !== 'changed' && verdict !== 'macos-added') return { result: verdict };
      if (verdict === 'macos-added') {
        if (current?.manifestSha256 && checked.manifestSha256 !== current.manifestSha256) {
          return { result: 'manifest-mismatch' };
        }
        if (!checked.hasMacos) return { result: 'same' };
      }
      const published = verdict === 'macos-added' && current?.published ? current.published : now.toISOString();
      const macState = computeNextMacosState({
        tag,
        published,
        hasMacos: checked.hasMacos,
        macosManifestSha256: checked.macosManifestSha256,
        current,
        priorVerifiedLegacy: priorLegacy,
        clampToTarget: false,
      });
      const mergedTargetSha = checked.targetManifestSha256 ?? (verdict === 'macos-added' ? current?.targetManifestSha256 : undefined);
      return {
        next: {
          tag,
          url: verdict === 'macos-added' ? (current?.url ?? '') : '',
          notes: verdict === 'macos-added' ? (current?.notes ?? '') : '',
          published,
          manifestSha256: checked.manifestSha256,
          ...(mergedTargetSha ? { targetManifestSha256: mergedTargetSha } : {}),
          ...macState,
        },
        result: verdict,
      };
    });
  }

  if (outcome.busy) return json({ error: 'busy' }, 503, { 'Retry-After': '5' });
  if (outcome.result !== 'changed' && outcome.result !== 'macos-added') {
    if (outcome.result === 'same') await executePurgesWithPending(store, []);
    return answer(outcome.result as 'same' | 'held' | 'superseded' | 'manifest-mismatch', tag);
  }

  const purgeTags: ('latest' | 'download-policy')[] = ['latest'];
  if (shouldPurgeDownloadPolicy(outcome.previous, outcome.committed)) {
    purgeTags.push('download-policy');
  }
  const purged = await executePurgesWithPending(store, purgeTags);
  return json({ ok: true, tag, changed: true, ...(purged ? {} : { warnings: ['cdn-purge-failed'] }) });
}
