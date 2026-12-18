// Automatic publish webhook for HVR (HNMO VPS Remote): POST /api/hvr/publish.
// Authenticated strictly with GitHub Actions OIDC (`nguyentuanphu/dktx`, environment `hvr-release`).
import { json, type Store } from './hub.mts';
import { HVR_LATEST_KEY, purgeHvrLatest, readHvrLatest, updateHvrLatest, verifyHvrRelease, type HvrLatestRelease } from './hvr-latest.mts';
import { authorizeHvrOidcRequest } from './hvr-release-sign.mts';
import { compareTags, TAG } from './latest-state.mts';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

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
  const auth = await authorizeHvrOidcRequest(req, context, store, 'publish', now);
  if (!auth.ok) return auth.response;

  const tag = typeof auth.body.tag === 'string' ? auth.body.tag : '';
  if (!TAG.test(tag) || tag.length > 40) {
    return json({ error: 'invalid-request' }, 400, NO_STORE_HEADERS);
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
