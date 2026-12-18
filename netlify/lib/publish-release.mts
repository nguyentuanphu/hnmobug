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
  COMMIT_SHA,
  compareTags,
  computeNextMacosState,
  effectiveMacosTag,
  executePurgesWithPending,
  isLegacyPreMacosRecord,
  mergeMacosHistory,
  readLatest,
  shouldPurgeDownloadPolicy,
  TAG,
  updateLatest,
  type NextLatest,
} from './latest-state.mts';
import { resolveLegacyPriorMacos, verifyRelease, type Verification, type VerificationReason } from './release-check.mts';
import type { LatestRelease, MacosHistoryEntry } from './updates.mts';

/** A request is good for this long before and after its timestamp; a signature is remembered as long. */
export const WINDOW_SECONDS = 300;
/** Bad requests one address may send in one lockout period before it is refused outright. */
export const MAX_BAD = 5;
export const LOCKOUT_SECONDS = 900;
const MIN_KEY_LENGTH = 32;

export interface PublishOptions {
  macosManifestSha256?: string;
  commitSha?: string;
}

export const publishMessage = (tag: string, timestamp: string, options?: PublishOptions): string => {
  const macSha = options?.macosManifestSha256?.toLowerCase();
  const commit = options?.commitSha?.toLowerCase();
  if (macSha === undefined && commit === undefined) {
    return `publish-release\n${tag}\n${timestamp}`;
  }
  return `publish-release\n${tag}\n${timestamp}\n${macSha ?? ''}\n${commit ?? ''}`;
};

export const publishSignature = (key: string, tag: string, timestamp: string, options?: PublishOptions): string =>
  createHmac('sha256', key).update(publishMessage(tag, timestamp, options)).digest('hex');

const refused = (): Response => json({ error: 'refused' }, 403);

type Verdict =
  | 'changed'
  | 'macos-added'
  | 'commit-backfilled'
  | 'same'
  | 'held'
  | 'superseded'
  | 'manifest-mismatch'
  | 'legacy-race'
  | 'needs-verify';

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

type VerifiedOk = Extract<Verification, { ok: true }>;

/** Extracts accepted manifest and macOS commit digests for `tag` (omitting prior tags' macOS fields). */
const acceptedDigests = (tag: string, record: LatestRelease | null | undefined) => {
  if (!record || record.tag !== tag) return {};
  const macAccepted = effectiveMacosTag(record) === tag;
  return {
    ...(record.manifestSha256 ? { manifestSha256: record.manifestSha256.toLowerCase() } : {}),
    ...(macAccepted && record.macosManifestSha256 ? { macosManifestSha256: record.macosManifestSha256.toLowerCase() } : {}),
    ...(macAccepted && record.macosCommitSha ? { commitSha: record.macosCommitSha.toLowerCase() } : {}),
  };
};

/** Checks whether an already-committed same-tag macOS release matches any requested manifest/commit identity. */
const matchesSameBuild = (
  record: LatestRelease | null | undefined,
  reqMacosSha: string,
  reqCommitSha: string,
): boolean => {
  if (!record) return false;
  if (reqMacosSha && (!record.macosManifestSha256 || record.macosManifestSha256.toLowerCase() !== reqMacosSha)) {
    return false;
  }
  if (reqCommitSha && record.macosCommitSha && record.macosCommitSha.toLowerCase() !== reqCommitSha) {
    return false;
  }
  return true;
};

/** True when a same-tag record already matches `reqMacosSha` but lacks a pinned `macosCommitSha`. */
const needsCommitBackfill = (
  record: LatestRelease | null | undefined,
  reqMacosSha: string,
  reqCommitSha: string,
): record is LatestRelease =>
  Boolean(
    record
    && reqMacosSha
    && reqCommitSha
    && record.macosManifestSha256
    && record.macosManifestSha256.toLowerCase() === reqMacosSha
    && !record.macosCommitSha,
  );

/** Builds the CAS update that pins `macosCommitSha` on a digest-matching legacy record without dropping existing fields. */
const buildCommitBackfillNext = (tag: string, current: LatestRelease, reqCommitSha: string): NextLatest => {
  const existingHistPub = current.macosHistory?.find((e) => e.tag === tag)?.published;
  const normalizedMacSha = current.macosManifestSha256?.toLowerCase();
  return {
    tag: current.tag,
    url: current.url,
    notes: current.notes,
    published: current.published,
    ...(current.manifestSha256 ? { manifestSha256: current.manifestSha256.toLowerCase() } : {}),
    macosTag: current.macosTag ?? tag,
    ...(current.macosPublished ? { macosPublished: current.macosPublished } : {}),
    ...(normalizedMacSha ? { macosManifestSha256: normalizedMacSha } : {}),
    macosCommitSha: reqCommitSha,
    macosHistory: mergeMacosHistory(current.macosHistory, {
      tag,
      published: current.published || existingHistPub || '',
      ...(normalizedMacSha ? { manifestSha256: normalizedMacSha } : {}),
      commitSha: reqCommitSha,
    }),
    ...(current.targetManifestSha256 ? { targetManifestSha256: current.targetManifestSha256 } : {}),
  };
};

/** Computes the CAS transition for `publishRelease` from the live record and verified storage state. */
function buildCasDecision(params: {
  tag: string;
  now: Date;
  checked?: VerifiedOk;
  current: LatestRelease | null;
  priorLegacy: MacosHistoryEntry | null;
  allowLegacyRaceCheck: boolean;
  reqMacosSha: string;
  reqCommitSha: string;
}): { next?: NextLatest; result: Verdict } {
  const { tag, now, checked, current, priorLegacy, allowLegacyRaceCheck, reqMacosSha, reqCommitSha } = params;
  const verdict = decide(tag, current);
  if (verdict === 'same') {
    if (!matchesSameBuild(current, reqMacosSha, reqCommitSha)) {
      return { result: 'manifest-mismatch' };
    }
    if (needsCommitBackfill(current, reqMacosSha, reqCommitSha)) {
      return {
        next: buildCommitBackfillNext(tag, current, reqCommitSha),
        result: 'commit-backfilled',
      };
    }
    return { result: 'same' };
  }
  if (verdict !== 'changed' && verdict !== 'macos-added') return { result: verdict };
  if (!checked) return { result: 'needs-verify' };
  if (verdict === 'macos-added' && current?.manifestSha256 && checked.manifestSha256 !== current.manifestSha256) {
    return { result: 'manifest-mismatch' };
  }
  if (reqMacosSha && (!checked.hasMacos || checked.macosManifestSha256 !== reqMacosSha)) {
    return { result: 'manifest-mismatch' };
  }
  if (verdict === 'macos-added' && !checked.hasMacos) return { result: 'same' };
  if (
    allowLegacyRaceCheck
    && !checked.hasMacos
    && current
    && isLegacyPreMacosRecord(current)
    && current.tag !== tag
    && (!priorLegacy || priorLegacy.tag !== current.tag)
  ) {
    return { result: 'legacy-race' };
  }

  const published = verdict === 'macos-added' && current?.published ? current.published : now.toISOString();
  const macState = computeNextMacosState({
    tag,
    published,
    hasMacos: checked.hasMacos,
    macosManifestSha256: checked.macosManifestSha256,
    ...(reqCommitSha && checked.hasMacos ? { macosCommitSha: reqCommitSha } : {}),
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
}

const answer = (
  verdict: 'same' | 'held' | 'superseded' | 'manifest-mismatch',
  tag: string,
  record?: LatestRelease | null,
  mismatchReason: VerificationReason = 'manifest-mismatch',
): Response =>
  verdict === 'same'
    ? json({ ok: true, tag, changed: false, ...acceptedDigests(tag, record) })
    : verdict === 'manifest-mismatch'
      ? json({ error: 'not-uploaded', reason: mismatchReason }, 409)
      : json({ error: verdict }, 409);

const respondFromCasOutcome = async (
  store: Store,
  tag: string,
  outcome: Awaited<ReturnType<typeof updateLatest<Verdict>>>,
): Promise<Response> => {
  if (outcome.busy) return json({ error: 'busy' }, 503, { 'Retry-After': '5' });
  if (outcome.result !== 'changed' && outcome.result !== 'macos-added' && outcome.result !== 'commit-backfilled') {
    if (outcome.result === 'same') await executePurgesWithPending(store, []);
    return answer(outcome.result as 'same' | 'held' | 'superseded' | 'manifest-mismatch', tag, outcome.previous);
  }

  const purgeTags: ('latest' | 'download-policy')[] = outcome.result === 'commit-backfilled' ? [] : ['latest'];
  if (shouldPurgeDownloadPolicy(outcome.previous, outcome.committed)) {
    purgeTags.push('download-policy');
  }
  const purged = await executePurgesWithPending(store, purgeTags);
  return json({
    ok: true,
    tag,
    changed: true,
    ...acceptedDigests(tag, outcome.committed),
    ...(purged ? {} : { warnings: ['cdn-purge-failed'] }),
  });
};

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
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return await bad();
    body = parsed as Record<string, unknown>;
  } catch {
    return await bad();
  }
  const tag = typeof body.tag === 'string' ? body.tag : '';
  const stamp = typeof body.timestamp === 'number' || typeof body.timestamp === 'string' ? String(body.timestamp) : '';
  const signature = typeof body.signature === 'string' ? body.signature.toLowerCase() : '';
  const hasReqMacosSha = Object.prototype.hasOwnProperty.call(body, 'macosManifestSha256') && body.macosManifestSha256 !== undefined;
  const hasReqCommitSha = Object.prototype.hasOwnProperty.call(body, 'commitSha') && body.commitSha !== undefined;
  const reqMacosSha = typeof body.macosManifestSha256 === 'string' ? body.macosManifestSha256.toLowerCase() : '';
  const reqCommitSha = typeof body.commitSha === 'string' ? body.commitSha.toLowerCase() : '';
  if (
    secret.length < MIN_KEY_LENGTH
    || !TAG.test(tag)
    || tag.length > 40
    || !/^\d{1,12}$/.test(stamp)
    || !/^[0-9a-f]{64}$/.test(signature)
    || (hasReqMacosSha && (typeof body.macosManifestSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(reqMacosSha)))
    || (hasReqCommitSha && (typeof body.commitSha !== 'string' || !COMMIT_SHA.test(reqCommitSha)))
  ) {
    return await bad();
  }

  const sigOptions: PublishOptions | undefined = hasReqMacosSha || hasReqCommitSha
    ? {
        ...(hasReqMacosSha ? { macosManifestSha256: reqMacosSha } : {}),
        ...(hasReqCommitSha ? { commitSha: reqCommitSha } : {}),
      }
    : undefined;
  const expected = Buffer.from(publishSignature(secret, tag, stamp, sigOptions), 'hex');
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
    if (before === 'same') {
      if (!matchesSameBuild(beforeRecord, reqMacosSha, reqCommitSha)) {
        return answer('manifest-mismatch', tag);
      }
      if (!needsCommitBackfill(beforeRecord, reqMacosSha, reqCommitSha)) {
        await executePurgesWithPending(store, []);
        return answer('same', tag, beforeRecord);
      }
      const backfillOutcome = await updateLatest<Verdict>(store, (current) =>
        buildCasDecision({
          tag,
          now,
          current,
          priorLegacy: null,
          allowLegacyRaceCheck: false,
          reqMacosSha,
          reqCommitSha,
        }),
      );
      if (backfillOutcome.busy || backfillOutcome.result !== 'needs-verify') {
        return respondFromCasOutcome(store, tag, backfillOutcome);
      }
    } else {
      return answer(before as 'held' | 'superseded', tag);
    }
  }

  const checked = await verifyRelease(tag, store);
  if (!checked.ok) {
    if (checked.kind === 'storage') return json({ error: 'storage' }, 502);
    const { ok: _ok, kind: _kind, ...why } = checked;
    return json({ error: 'not-uploaded', ...why }, 409);
  }

  if (before === 'macos-added' && beforeRecord?.manifestSha256 && checked.manifestSha256 !== beforeRecord.manifestSha256) {
    return answer('manifest-mismatch', tag);
  }
  if (reqMacosSha) {
    if (!checked.hasMacos) {
      return answer('manifest-mismatch', tag, null, checked.macosReason ?? 'archive-missing');
    }
    if (checked.macosManifestSha256 !== reqMacosSha) {
      return answer('manifest-mismatch', tag);
    }
  }
  if (before === 'macos-added' && !checked.hasMacos) {
    await executePurgesWithPending(store, []);
    return answer('same', tag, beforeRecord);
  }

  let priorLegacy: MacosHistoryEntry | null = null;
  if (!checked.hasMacos) {
    const legacyRes = await resolveLegacyPriorMacos(beforeRecord, tag, store);
    if (!legacyRes.ok) return json({ error: 'storage' }, 502);
    priorLegacy = legacyRes.entry;
  }

  // The state may have changed while the storage was checked: decide again on what is stored now, and write only if
  // it is still the state that was read (compare-and-set; lib/latest-state.mts).
  let outcome = await updateLatest<Verdict>(store, (current) =>
    buildCasDecision({ tag, now, checked, current, priorLegacy, allowLegacyRaceCheck: true, reqMacosSha, reqCommitSha }),
  );

  if (!outcome.busy && outcome.result === 'legacy-race') {
    const currentAfterRace = await readLatest(store);
    const retryLegacy = await resolveLegacyPriorMacos(currentAfterRace, tag, store);
    if (!retryLegacy.ok) return json({ error: 'storage' }, 502);
    priorLegacy = retryLegacy.entry;
    outcome = await updateLatest<Verdict>(store, (current) =>
      buildCasDecision({ tag, now, checked, current, priorLegacy, allowLegacyRaceCheck: false, reqMacosSha, reqCommitSha }),
    );
  }

  return respondFromCasOutcome(store, tag, outcome);
}
