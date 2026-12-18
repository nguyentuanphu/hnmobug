// Automatic publish webhook for HVR (HNMO VPS Remote): POST /api/hvr/publish.
// Authenticated strictly with HVR_PUBLISH_KEY with domain message "publish-hvr\n<tag>\n<unix seconds>".
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { clientIp, ipHash, json, type Store } from './hub.mts';
import { HVR_LATEST_KEY, purgeHvrLatest, readHvrLatest, updateHvrLatest, verifyHvrRelease, type HvrLatestRelease } from './hvr-latest.mts';
import { resolveHvrPublishSecret } from './hvr-release-sign.mts';
import { compareTags, TAG } from './latest-state.mts';
import { LOCKOUT_SECONDS, MAX_BAD, WINDOW_SECONDS } from './publish-release.mts';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

export const hvrPublishMessage = (tag: string, timestamp: string): string => `publish-hvr\n${tag}\n${timestamp}`;
export const hvrPublishSignature = (key: string, tag: string, timestamp: string): string =>
  createHmac('sha256', key).update(hvrPublishMessage(tag, timestamp)).digest('hex');

const refused = (): Response => json({ error: 'refused' }, 403, NO_STORE_HEADERS);

type Verdict = 'changed' | 'same' | 'held' | 'superseded';

const decide = (tag: string, current: HvrLatestRelease | null): Verdict => {
  if (current?.tag === tag) return 'same';
  if (current?.frozen) return 'held';
  if (current?.highWaterTag && compareTags(tag, current.highWaterTag) <= 0) return 'superseded';
  return 'changed';
};

const answer = (verdict: Exclude<Verdict, 'changed'>, tag: string): Response =>
  verdict === 'same' ? json({ ok: true, tag, changed: false }, 200, NO_STORE_HEADERS) : json({ error: verdict }, 409, NO_STORE_HEADERS);

export async function publishHvrRelease(
  req: Request,
  context: { ip?: string },
  store: Store,
  now = new Date(Date.now()),
): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405, NO_STORE_HEADERS);
  const secret = await resolveHvrPublishSecret(store);
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const who = ipHash(clientIp(req, context) || 'unknown');
  const lockKey = `limits/hvr-publish/${Math.floor(nowSeconds / LOCKOUT_SECONDS)}/${who}`;
  if (Number((await store.get(lockKey)) ?? 0) >= MAX_BAD) {
    return json({ error: 'refused' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(LOCKOUT_SECONDS) });
  }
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
  if (!secret || !TAG.test(tag) || tag.length > 40 || !/^\d{1,12}$/.test(stamp) || !/^[0-9a-f]{64}$/.test(signature)) {
    return await bad();
  }

  const expected = Buffer.from(hvrPublishSignature(secret, tag, stamp), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return await bad();
  if (Math.abs(nowSeconds - Number(stamp)) > WINDOW_SECONDS) return await bad();

  const used = `hvr-publish-used/${createHash('sha256').update(signature).digest('hex').slice(0, 32)}`;
  const seen = (await store.get(used, { type: 'json' })) as { until: number } | null;
  if (seen && seen.until > nowSeconds) return await bad();
  const claim = { until: nowSeconds + 2 * WINDOW_SECONDS };
  if (seen) await store.setJSON(used, claim);
  else if (!(await store.setJSON(used, claim, { onlyIfNew: true })).modified) return await bad();
  for (const blob of (await store.list({ prefix: 'hvr-publish-used/' })).blobs) {
    if (blob.key === used) continue;
    const old = (await store.get(blob.key, { type: 'json' })) as { until: number } | null;
    if (!old || old.until <= nowSeconds) await store.delete(blob.key);
  }

  const before = decide(tag, await readHvrLatest(store));
  if (before !== 'changed') return answer(before, tag);

  const checked = await verifyHvrRelease(tag, store);
  if (!checked.ok) {
    if (checked.kind === 'storage') return json({ error: 'storage' }, 502, NO_STORE_HEADERS);
    const { ok: _ok, kind: _kind, ...why } = checked;
    return json({ error: 'not-uploaded', ...why }, 409, NO_STORE_HEADERS);
  }

  const outcome = await updateHvrLatest(store, (current) => {
    const verdict = decide(tag, current);
    if (verdict !== 'changed') return { result: verdict };
    return {
      result: verdict,
      next: {
        tag,
        notes: checked.manifest.notes?.en ?? '',
        notesVi: checked.manifest.notes?.vi,
        published: now.toISOString(),
        commit: checked.manifest.commit,
        keyId: checked.manifest.keyId,
        manifestSha256: checked.manifestSha256,
        assets: checked.manifest.assets,
      },
    };
  });

  if (outcome.busy) return json({ error: 'busy' }, 503, { ...NO_STORE_HEADERS, 'Retry-After': '5' });
  if (outcome.result !== 'changed') return answer(outcome.result, tag);

  const purged = await purgeHvrLatest();
  return json({ ok: true, tag, changed: true, key: HVR_LATEST_KEY, ...(purged ? {} : { warnings: ['cdn-purge-failed'] }) }, 200, NO_STORE_HEADERS);
}
