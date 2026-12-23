// The package workflow tells the hub that a release is on the update storage (POST /api/publish-release), so the
// download link and the servers' update check follow by themselves (owner, 2026-11-29). It may only move the newest
// release's version UP, past the highest version ever offered (highWaterTag), and only after every required file of that
// release is on the storage (lib/release-check.mts). macOS assets may ship later for the same tag: a publish without
// macOS updates `tag` for Windows/Linux while preserving `macosTag` from the previous macOS-capable release, and a later
// same-tag publish once macOS lands updates `macosTag = tag`. Going back, unpublishing and resuming stay console actions
// (a manual downgrade or unpublish freezes this endpoint until the owner resumes it). The write is a compare-and-set
// (lib/latest-state.mts). The request is signed with RELEASE_PUBLISH_KEY: HMAC-SHA256 over "publish-release\n<tag>\n<unix seconds>".
// With `test: true` (signed over "publish-test-release\n…") the release only goes to the testers and waits for the owner's
// "Release to everyone" (lib/test-release.mts); until then a public publish of that version is refused with "waiting".
import { createHmac } from 'node:crypto';
import { json, type Store } from './hub.mts';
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
import { authorizeHnmoReleaseRequest, LOCKOUT_SECONDS, MAX_BAD, WINDOW_SECONDS } from './release-sign.mts';
import { heldForTest, isTestedBuild, logRelease, readTestRelease, stageProblem, stageTestRelease, testReleaseWaits } from './test-release.mts';
import type { LatestRelease, MacosHistoryEntry } from './updates.mts';

export { LOCKOUT_SECONDS, MAX_BAD, WINDOW_SECONDS };

export interface PublishOptions {
  macosManifestSha256?: string;
  commitSha?: string;
  /** Store it as the test release instead of offering it to everyone. */
  test?: boolean;
}

export const publishMessage = (tag: string, timestamp: string, options?: PublishOptions): string => {
  const macSha = options?.macosManifestSha256?.toLowerCase();
  const commit = options?.commitSha?.toLowerCase();
  const kind = options?.test ? 'publish-test-release' : 'publish-release';
  if (macSha === undefined && commit === undefined) {
    return `${kind}\n${tag}\n${timestamp}`;
  }
  return `${kind}\n${tag}\n${timestamp}\n${macSha ?? ''}\n${commit ?? ''}`;
};

export const publishSignature = (key: string, tag: string, timestamp: string, options?: PublishOptions): string =>
  createHmac('sha256', key).update(publishMessage(tag, timestamp, options)).digest('hex');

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

  const purgeTags: ('latest' | 'download-policy')[] = ['latest'];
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

/** Parses and validates optional `macosManifestSha256` and `commitSha` publish binding fields. */
const parseOptionalBuildBinding = (body: Record<string, unknown>): {
  ok: true;
  hasReqMacosSha: boolean;
  hasReqCommitSha: boolean;
  reqMacosSha: string;
  reqCommitSha: string;
  isTest: boolean;
} | { ok: false } => {
  const hasReqMacosSha = Object.prototype.hasOwnProperty.call(body, 'macosManifestSha256') && body.macosManifestSha256 !== undefined;
  const hasReqCommitSha = Object.prototype.hasOwnProperty.call(body, 'commitSha') && body.commitSha !== undefined;
  const reqMacosSha = typeof body.macosManifestSha256 === 'string' ? body.macosManifestSha256.toLowerCase() : '';
  const reqCommitSha = typeof body.commitSha === 'string' ? body.commitSha.toLowerCase() : '';
  if (
    (hasReqMacosSha && (typeof body.macosManifestSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(reqMacosSha)))
    || (hasReqCommitSha && (typeof body.commitSha !== 'string' || !COMMIT_SHA.test(reqCommitSha)))
    || (body.test !== undefined && typeof body.test !== 'boolean')
  ) {
    return { ok: false };
  }
  return { ok: true, hasReqMacosSha, hasReqCommitSha, reqMacosSha, reqCommitSha, isTest: body.test === true };
};

export async function publishRelease(req: Request, context: { ip?: string }, store: Store, now = new Date(Date.now())): Promise<Response> {
  const auth = await authorizeHnmoReleaseRequest({
    req,
    context,
    store,
    now,
    actionLabel: 'publish',
    lockPrefix: 'limits/publish/',
    ipScope: 'publish',
    usedPrefix: 'publish-used/',
    maxBodyChars: 2000,
    validateHmacBody: (body, secret) => {
      const tag = typeof body.tag === 'string' ? body.tag : '';
      const stamp = typeof body.timestamp === 'number' || typeof body.timestamp === 'string' ? String(body.timestamp) : '';
      const signature = typeof body.signature === 'string' ? body.signature.toLowerCase() : '';
      const binding = parseOptionalBuildBinding(body);
      if (
        !binding.ok
        || !TAG.test(tag)
        || tag.length > 40
        || !/^\d{1,12}$/.test(stamp)
        || !/^[0-9a-f]{64}$/.test(signature)
      ) {
        return { ok: false };
      }
      const sigOptions: PublishOptions | undefined = binding.hasReqMacosSha || binding.hasReqCommitSha || binding.isTest
        ? {
            ...(binding.hasReqMacosSha ? { macosManifestSha256: binding.reqMacosSha } : {}),
            ...(binding.hasReqCommitSha ? { commitSha: binding.reqCommitSha } : {}),
            ...(binding.isTest ? { test: true } : {}),
          }
        : undefined;
      return {
        ok: true,
        signature,
        stamp,
        expectedHex: publishSignature(secret, tag, stamp, sigOptions),
      };
    },
  });
  if (!auth.ok) return auth.response;

  const tag = typeof auth.body.tag === 'string' ? auth.body.tag : '';
  const binding = parseOptionalBuildBinding(auth.body);
  if (!binding.ok || !TAG.test(tag) || tag.length > 40) return json({ error: 'invalid-request' }, 400);
  const { reqMacosSha, reqCommitSha, isTest } = binding;
  if (!isTest && new URL(req.url).pathname.endsWith('/publish-test-release')) return json({ error: 'invalid-request' }, 400);

  // Cheap answers first (no storage calls): already the latest (with macOS), held by the owner, or not above high-water.
  const beforeRecord = await readLatest(store);
  const before = decide(tag, beforeRecord);
  if (before === 'changed') {
    const test = await readTestRelease(store);
    if (isTest) return publishTestRelease(store, tag, stageProblem(test, tag), reqMacosSha, reqCommitSha, now);
    // Stored as a test: only the owner's button offers it to everyone (and a withdrawn one not at all).
    if (heldForTest(test, tag, beforeRecord)) return json({ error: 'waiting' }, 409);
  }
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
  if (!checked.ok) return notUploaded(checked);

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

  return commitPublic(store, tag, checked, beforeRecord, reqMacosSha, reqCommitSha, now);
}

/** Stores a release for the testers only; the public record and the CDN stay as they are. */
async function publishTestRelease(
  store: Store,
  tag: string,
  problem: 'superseded' | 'withdrawn' | null,
  reqMacosSha: string,
  reqCommitSha: string,
  now: Date,
): Promise<Response> {
  if (problem) return json({ error: problem }, 409);
  const checked = await verifyRelease(tag, store);
  if (!checked.ok) return notUploaded(checked);
  if (reqMacosSha && (!checked.hasMacos || checked.macosManifestSha256 !== reqMacosSha)) {
    return answer('manifest-mismatch', tag, null, checked.hasMacos ? 'manifest-mismatch' : checked.macosReason ?? 'archive-missing');
  }
  const outcome = await stageTestRelease(store, tag, checked, reqCommitSha, now);
  if (outcome === 'manifest-mismatch') return answer(outcome, tag);
  if (outcome === 'superseded' || outcome === 'withdrawn') return json({ error: outcome }, 409);
  return json({
    ok: true,
    tag,
    test: true,
    changed: outcome === 'stored',
    manifestSha256: checked.manifestSha256,
    ...(checked.macosManifestSha256 ? { macosManifestSha256: checked.macosManifestSha256 } : {}),
    ...(reqCommitSha ? { commitSha: reqCommitSha } : {}),
  });
}

/** The owner's "Release to everyone": offers the test release `tag` to everyone, only while its files are the tested ones. */
export async function releaseTestToEveryone(store: Store, tag: string, by: string, now = new Date(Date.now())): Promise<Response> {
  const [test, before] = await Promise.all([readTestRelease(store), readLatest(store)]);
  if (!testReleaseWaits(test, before) || test.tag !== tag) return json({ error: 'not-waiting' }, 409);
  const checked = await verifyRelease(tag, store);
  if (!checked.ok) return notUploaded(checked);
  if (!isTestedBuild(test, checked)) return answer('manifest-mismatch', tag);
  // Withdrawn in another window while the files were checked.
  if (!testReleaseWaits(await readTestRelease(store), before)) return json({ error: 'not-waiting' }, 409);
  // macOS files the job has not reported were never offered to a macOS tester: they follow with the job's own request.
  const offered = test.hasMacos ? checked : { ...checked, hasMacos: false, macosManifestSha256: undefined };
  const res = await commitPublic(store, tag, offered, before, test.macosManifestSha256 ?? '', test.macosCommitSha ?? '', now);
  // Pressed twice: the second press changes nothing.
  if (res.ok && (await res.clone().json() as { changed?: boolean }).changed) await logRelease(store, tag, by, now);
  return res;
}

const notUploaded = (checked: Extract<Verification, { ok: false }>): Response => {
  if (checked.kind === 'storage') return json({ error: 'storage' }, 502);
  const { ok: _ok, kind: _kind, ...why } = checked;
  return json({ error: 'not-uploaded', ...why }, 409);
};

/** Offers a checked release to everyone (compare-and-set on config/latest), and purges the CDN. */
async function commitPublic(
  store: Store,
  tag: string,
  checked: VerifiedOk,
  beforeRecord: LatestRelease | null,
  reqMacosSha: string,
  reqCommitSha: string,
  now: Date,
): Promise<Response> {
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
