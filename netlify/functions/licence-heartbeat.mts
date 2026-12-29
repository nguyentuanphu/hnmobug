// POST /api/licence-heartbeat: paid-only hourly licence lease heartbeat (1.0.9 Task L).
// Hard rules:
//   - No licence = free 10 players + ALL features, offline forever, zero heartbeat.
//   - NEVER reads client IP for licence flags, denials, or rate limits.
//   - NEVER auto-revokes or auto-bans; concurrent boot IDs flag for owner review + plain EN/VI notice.
//   - Pre-switch legacy machine IDs migrate atomically once (retiring legacy binding forever).
import { checkLicence } from '../lib/license.mts';
import { cleanMachine } from '../lib/report.mts';
import { sydneyDay } from '../lib/day.mts';
import { type Season } from '../lib/keys.mts';
import { mutate, TransientError } from '../lib/ledger.mts';
import { ensureLicenceKey, hub, json, licenceKeys, type LicenceRecord, type Store } from '../lib/hub.mts';
import { migrateLicenceWithLedger, reconcileMigratedMachinePointers, syncParentAllowedBoots } from '../lib/shop.mts';
import { finish, isRetiredComputer, noteWaitingComputer, readComputerConfirm } from '../lib/computer-confirm.mts';
import {
  buildHeartbeatProofMessage,
  claimHeartbeatReplay,
  ensureLegacyCutoverUtc,
  EXACT_MACHINE_RE,
  filterActiveBoots,
  GRACE_TTL_MS,
  HEARTBEAT_NOTICES,
  isLegacyEligible,
  isSentAtFresh,
  parseIsoUtc,
  pubKeysEqual,
  recordLicenceBoot,
  signHeartbeatLease,
  UUID_V4_RE,
  verifyHeartbeatProof,
  type HeartbeatStatus,
  type LicenceBootsRecord,
} from '../lib/licence-concurrency.mts';

const MAX_BODY_BYTES = 32_768;
const LICENCE_ID_RE = /^[A-Za-z0-9_-]{3,80}$/;
const BOOT_LIMIT_PER_HOUR = 12;
const MACHINE_LIMIT_PER_HOUR = 60;
/** Reports with another key than the known one count on their own, so they never use up the computer's own reports. */
const NEW_KEY_LIMIT_PER_HOUR = 12;

async function countHeartbeatLimit(store: Store, key: string, limit: number): Promise<boolean> {
  return mutate<number, boolean>(store, key, async (cur) => {
    const n = typeof cur === 'number' && Number.isFinite(cur) ? cur : 0;
    if (n >= limit) return { keep: false };
    return { next: n + 1, result: true };
  });
}

type PinOrMoveResult =
  | { kind: 'ok'; record: LicenceRecord; legacyMoved: boolean; migratedLicence?: string; prunedMachine?: string }
  | { kind: 'key-mismatch' }
  | { kind: 'machine-mismatch' }
  | { kind: 'legacy-rejected'; record: LicenceRecord };

type StoredShopFields = LicenceRecord & {
  shopRev?: number;
  folders?: number;
  features?: string[];
  bonusFeatures?: string[];
  seasons?: Season[];
};

export default async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const raw = await req.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return json({ error: 'too big' }, 413);

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: 'not JSON' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ error: 'invalid body' }, 400);
  }

  const licenceId = typeof body.licenceId === 'string' ? body.licenceId.trim() : '';
  const licenceRaw = typeof body.licence === 'string' ? body.licence : '';
  const machine = cleanMachine(body.machine);
  const hasLegacyField = body.legacyMachine !== undefined && body.legacyMachine !== null && body.legacyMachine !== '';
  const legacyParsed = hasLegacyField ? cleanMachine(body.legacyMachine) : null;
  const bootId = typeof body.bootId === 'string' ? body.bootId.trim().toLowerCase() : '';
  const sentAtUtc = parseIsoUtc(body.sentAtUtc);
  const hasRealMachineId = body.hasRealMachineId;

  if (!LICENCE_ID_RE.test(licenceId)) return json({ error: 'invalid licenceId' }, 400);
  if (!licenceRaw || licenceRaw.length > 8192) return json({ error: 'invalid licence' }, 400);
  if (!machine) return json({ error: 'invalid machine' }, 400);
  if (hasLegacyField && !legacyParsed) return json({ error: 'invalid legacyMachine' }, 400);
  if (!UUID_V4_RE.test(bootId)) return json({ error: 'invalid bootId' }, 400);
  if (!sentAtUtc) return json({ error: 'invalid sentAtUtc' }, 400);
  if (typeof hasRealMachineId !== 'boolean') return json({ error: 'invalid hasRealMachineId' }, 400);
  if (hasRealMachineId && !EXACT_MACHINE_RE.test(machine)) return json({ error: 'invalid machine' }, 400);

  const legacyMachine = legacyParsed && legacyParsed !== machine ? legacyParsed : null;

  const proofMessage = buildHeartbeatProofMessage({
    licenceId,
    machine,
    legacyMachine,
    bootId,
    sentAtUtc,
    hasRealMachineId,
  });
  const proofCheck = verifyHeartbeatProof(proofMessage, body.proof);
  if (!proofCheck.ok) {
    return json({ error: proofCheck.reason }, proofCheck.reason === 'broken' ? 400 : 403);
  }

  const now = new Date();
  if (!isSentAtFresh(sentAtUtc, now)) {
    return json({ error: 'stale-timestamp' }, 403);
  }

  const store = hub();
  const nowIso = now.toISOString();
  const today = sydneyDay(now);
  const graceExpiresUtc = new Date(now.getTime() + GRACE_TTL_MS).toISOString();
  const hourBucket = nowIso.slice(0, 13);

  try {
    const keys = await licenceKeys(store);
    const parsed = checkLicence(licenceRaw, today, keys);
    if (!parsed.valid) return json({ error: parsed.reason }, 403);
    if (parsed.id !== licenceId) return json({ error: 'licence-id-mismatch' }, 403);

    const readIssued = async () => (await store.get(`licences/${licenceId}`, { type: 'json', consistency: 'strong' })) as StoredShopFields | null;
    let [issued, confirmed] = await Promise.all([readIssued(), readComputerConfirm(store, licenceId)]);
    // A confirmed computer whose change was interrupted (/account?confirm=computer): finished before anything is answered.
    if (issued && confirmed?.done && !confirmed.done.applied) {
      await finish(store, licenceId, now);
      [issued, confirmed] = await Promise.all([readIssued(), readComputerConfirm(store, licenceId)]);
    }
    if (!issued) return json({ error: 'unknown-licence' }, 404);

    // Check pinned per-(licenceId, machine) Ed25519 key BEFORE rate limiting / replay table so spoofed keys cannot exhaust quota.
    const existingPin = issued.clientPubKeySpki?.[machine];
    if (existingPin && !pubKeysEqual(existingPin, proofCheck.canonicalPubKeyB64)) {
      // Perhaps the same computer after a new installation: its host can confirm it (/account?confirm=computer).
      if (hasRealMachineId && !issued.revoked && cleanMachine(issued.machine) === machine
        && await countHeartbeatLimit(store, `limits/${today}/hb/k-${licenceId}-${machine}-${hourBucket}`, NEW_KEY_LIMIT_PER_HOUR)) {
        await noteWaitingComputer(store, licenceId, { machine, pubKey: proofCheck.canonicalPubKeyB64 }, now);
      }
      return json({ error: 'proof-key-mismatch' }, 403);
    }

    // Rate limit strictly by (licenceId, bootId) and (licenceId, machine) — NEVER by client IP.
    const bootOk = await countHeartbeatLimit(store, `limits/${today}/hb/b-${licenceId}-${bootId}-${hourBucket}`, BOOT_LIMIT_PER_HOUR);
    if (!bootOk) return json({ error: 'rate-limited', retryAfterSeconds: 300 }, 429, { 'Retry-After': '300' });
    const machineOk = await countHeartbeatLimit(store, `limits/${today}/hb/m-${licenceId}-${machine}-${hourBucket}`, MACHINE_LIMIT_PER_HOUR);
    if (!machineOk) return json({ error: 'rate-limited', retryAfterSeconds: 300 }, 429, { 'Retry-After': '300' });

    let signingKey;
    try {
      signingKey = await ensureLicenceKey(store);
    } catch {
      return json({ error: 'signing-unavailable' }, 503);
    }

    // Reject exact `(licenceId, machine, bootId, sentAtUtc)` replays within the ±15 min window.
    const freshReplay = await claimHeartbeatReplay(store, { licenceId, machine, bootId, sentAtUtc, now });
    if (!freshReplay) {
      return json({ error: 'replay-detected' }, 403);
    }

    const cutoverUtc = await ensureLegacyCutoverUtc(store, now);
    const allowedConcurrentBoots =
      typeof issued.allowedConcurrentBoots === 'number' && Number.isInteger(issued.allowedConcurrentBoots) && issued.allowedConcurrentBoots >= 1
        ? issued.allowedConcurrentBoots
        // An older licence without the number: counted once and stored; a change of its second computers updates it.
        : await syncParentAllowedBoots(store, licenceId, today);

    const buildLegacyRejected = async (rec: StoredShopFields) => {
      const existingBoots = (await store.get(`licence-boots/${licenceId}`, { type: 'json' })) as LicenceBootsRecord | null;
      const observed = filterActiveBoots(existingBoots?.boots, now).length;
      const lease = signHeartbeatLease({
        version: 1,
        licenceId,
        machine,
        bootId,
        hubUtc: nowIso,
        graceExpiresUtc,
        status: 'legacy-rejected',
        withdrawnExtras: false,
        allowedConcurrentBoots,
        observedConcurrentBoots: observed,
        concurrentFlag: false,
        legacyMoved: false,
        legacyRetired: Boolean(rec.legacyRetired),
        noticeEn: HEARTBEAT_NOTICES.legacyRejected.en,
        noticeVi: HEARTBEAT_NOTICES.legacyRejected.vi,
        revision: Math.max(rec.revision ?? 0, rec.shopRev ?? 0, parsed.revision ?? 1),
      }, signingKey);
      return json(lease, 200);
    };

    const boundMachine = cleanMachine(issued.machine);
    const parsedBound = cleanMachine(parsed.machine);
    const eligibleLegacy = isLegacyEligible(issued, parsed.issued, cutoverUtc);

    let outcome: PinOrMoveResult | null = null;

    // The licence and its file are both for this computer: nothing about an old id is left to decide.
    const isCurrentComputer = boundMachine === machine && parsedBound === machine;

    // Computers confirmed by the host (/account?confirm=computer).
    const done = confirmed?.done;
    const hasFileFromBefore = isCurrentComputer && !!done?.applied && done.machine === machine && (parsed.revision ?? 0) < (done.revision ?? 0);
    if (boundMachine && parsedBound && (!isCurrentComputer || hasFileFromBefore)) {
      if (boundMachine === machine) {
        // The confirmed computer still has the file of the old one, or its own from before it was away: it gets the new file.
        if (existingPin && (hasFileFromBefore || isRetiredComputer(confirmed, parsedBound))) {
          outcome = {
            kind: 'ok',
            record: issued,
            legacyMoved: false,
            ...(issued.revoked ? {} : { migratedLicence: issued.file }),
          };
        }
      } else if (isRetiredComputer(confirmed, machine)) {
        // The old computer. Its host can ask to go back to it; until the owner approves, it stays withdrawn there.
        if (hasRealMachineId && !issued.revoked) await noteWaitingComputer(store, licenceId, { machine, pubKey: proofCheck.canonicalPubKeyB64 }, now);
        // Its revision stays below the new file's, so a server folder copied to the new one isn't held back.
        return json(signHeartbeatLease({
          version: 1,
          licenceId,
          machine,
          bootId,
          hubUtc: nowIso,
          graceExpiresUtc,
          status: 'withdrawn-extras',
          withdrawnExtras: true,
          allowedConcurrentBoots,
          observedConcurrentBoots: 0,
          concurrentFlag: false,
          legacyMoved: false,
          legacyRetired: Boolean(issued.legacyRetired),
          noticeEn: HEARTBEAT_NOTICES.otherComputer.en,
          noticeVi: HEARTBEAT_NOTICES.otherComputer.vi,
          revision: Math.max(1, (issued.revision ?? 1) - 1),
        }, signingKey), 200);
      } else if (hasRealMachineId && !issued.revoked && parsedBound !== machine && parsedBound !== legacyMachine && boundMachine !== legacyMachine
        && (parsedBound === boundMachine || isRetiredComputer(confirmed, parsedBound))) {
        // Another real computer id with the licence's own file: its host can confirm it.
        await noteWaitingComputer(store, licenceId, { machine, pubKey: proofCheck.canonicalPubKeyB64 }, now);
        return json({ error: 'machine-mismatch' }, 403);
      }
    }

    // Retired legacy binding: idempotently re-deliver `migratedLicence` to the verified winning machine retrying
    // with its pre-migration licence; reject all other machines/keys/replays.
    if (outcome === null && !isCurrentComputer && issued.legacyRetired === true) {
      const retiredFrom = cleanMachine(issued.migratedFromLegacy);
      const migratedTo = cleanMachine(issued.migratedToMachine);
      const isRetryOfCompletedMove =
        Boolean(migratedTo && machine === migratedTo)
        && Boolean(existingPin && pubKeysEqual(existingPin, proofCheck.canonicalPubKeyB64))
        && Boolean(retiredFrom && parsedBound === retiredFrom)
        && (parsed.revision ?? 0) < (issued.revision ?? 0)
        && typeof issued.file === 'string'
        && issued.file.length > 0;

      if (isRetryOfCompletedMove) {
        await reconcileMigratedMachinePointers(store, {
          licenceId,
          machine,
          legacyMachine: retiredFrom,
          today,
          nowIso,
        });
        outcome = {
          kind: 'ok',
          record: issued,
          legacyMoved: false,
          migratedLicence: issued.file,
          ...(retiredFrom ? { prunedMachine: retiredFrom } : {}),
        };
      } else {
        const presentedRetired =
          (retiredFrom !== null && (machine === retiredFrom || legacyMachine === retiredFrom || parsedBound === retiredFrom));
        if (presentedRetired) return buildLegacyRejected(issued);
        if (migratedTo && machine !== migratedTo) return json({ error: 'machine-mismatch' }, 403);
      }
    }

    if (outcome === null) {
      // L4 atomic one-time move: pre-switch licence bound to legacyMachine moves once to real machine ID.
      const canAttemptLegacyMove =
        !issued.legacyRetired
        && !issued.revoked
        && legacyMachine !== null
        && hasRealMachineId === true
        && parsedBound === legacyMachine
        && boundMachine === legacyMachine
        && eligibleLegacy;

      if (canAttemptLegacyMove && legacyMachine) {
        outcome = await migrateLicenceWithLedger(store, {
          licenceId,
          machine,
          legacyMachine,
          pubKeyB64: proofCheck.canonicalPubKeyB64,
          parsedIssued: parsed.issued,
          parsedRevision: parsed.revision ?? 0,
          parsedFeatures: parsed.features,
          cutoverUtc,
          signingKey,
          fallbackIssued: issued,
          today,
          nowIso,
        });
      } else {
        // Reject post-cutover / disallowed legacy claims cleanly with signed `legacy-rejected`.
        if (legacyMachine && !eligibleLegacy && (!boundMachine || boundMachine !== machine)) {
          return buildLegacyRejected(issued);
        }
        if (hasRealMachineId === false && !eligibleLegacy) {
          return buildLegacyRejected(issued);
        }
        // Check canonical binding before pinning any new key.
        if (boundMachine && boundMachine !== machine) {
          if (legacyMachine && boundMachine === legacyMachine && !eligibleLegacy) {
            return buildLegacyRejected(issued);
          }
          return json({ error: 'machine-mismatch' }, 403);
        }
        if (parsedBound && parsedBound !== machine && !(eligibleLegacy && legacyMachine && parsedBound === legacyMachine)) {
          return json({ error: 'machine-mismatch' }, 403);
        }

        // TOFU-pin client proof key per (licenceId, machine) atomically (re-verifying binding inside mutate).
        outcome = await mutate<StoredShopFields, PinOrMoveResult>(store, `licences/${licenceId}`, async (cur) => {
          if (!cur) return { keep: { kind: 'legacy-rejected', record: issued } };
          const curBound = cleanMachine(cur.machine);
          if (curBound && curBound !== machine) {
            return { keep: cur.revoked || cur.legacyRetired ? { kind: 'legacy-rejected', record: cur } : { kind: 'machine-mismatch' } };
          }
          const curPin = cur.clientPubKeySpki?.[machine];
          if (curPin) {
            if (!pubKeysEqual(curPin, proofCheck.canonicalPubKeyB64)) return { keep: { kind: 'key-mismatch' } };
            return { keep: { kind: 'ok', record: cur, legacyMoved: false } };
          }
          const nextRec: StoredShopFields = {
            ...cur,
            clientPubKeySpki: { ...(cur.clientPubKeySpki ?? {}), [machine]: proofCheck.canonicalPubKeyB64 },
          };
          return { next: nextRec, result: { kind: 'ok', record: nextRec, legacyMoved: false } };
        });
      }
    }

    if (outcome.kind === 'key-mismatch') return json({ error: 'proof-key-mismatch' }, 403);
    if (outcome.kind === 'machine-mismatch') return json({ error: 'machine-mismatch' }, 403);
    if (outcome.kind === 'legacy-rejected') return buildLegacyRejected(outcome.record);

    const latestRecord = outcome.record as StoredShopFields;
    const effectiveAllowed =
      typeof latestRecord.allowedConcurrentBoots === 'number' && Number.isInteger(latestRecord.allowedConcurrentBoots) && latestRecord.allowedConcurrentBoots >= 1
        ? latestRecord.allowedConcurrentBoots
        : allowedConcurrentBoots;
    const bootsRec = await recordLicenceBoot(store, {
      licenceId,
      machine,
      bootId,
      allowedConcurrentBoots: effectiveAllowed,
      pruneMachine: outcome.prunedMachine ?? null,
      now,
    });

    const withdrawnExtras = Boolean(latestRecord.revoked);
    const concurrentFlag = bootsRec.observedConcurrentBoots > effectiveAllowed;
    let status: HeartbeatStatus = 'active';
    let noticeEn = '';
    let noticeVi = '';
    if (withdrawnExtras) {
      status = 'withdrawn-extras';
      noticeEn = HEARTBEAT_NOTICES.withdrawnExtras.en;
      noticeVi = HEARTBEAT_NOTICES.withdrawnExtras.vi;
    } else if (concurrentFlag) {
      status = 'concurrent-flagged';
      noticeEn = HEARTBEAT_NOTICES.concurrent.en;
      noticeVi = HEARTBEAT_NOTICES.concurrent.vi;
    }

    const lease = signHeartbeatLease({
      version: 1,
      licenceId,
      machine,
      bootId,
      hubUtc: nowIso,
      graceExpiresUtc,
      status,
      withdrawnExtras,
      allowedConcurrentBoots: effectiveAllowed,
      observedConcurrentBoots: bootsRec.observedConcurrentBoots,
      concurrentFlag,
      legacyMoved: outcome.legacyMoved,
      legacyRetired: Boolean(latestRecord.legacyRetired),
      noticeEn,
      noticeVi,
      revision: Math.max(latestRecord.revision ?? 0, latestRecord.shopRev ?? 0, parsed.revision ?? 1),
      ...(outcome.migratedLicence ? { migratedLicence: outcome.migratedLicence } : {}),
    }, signingKey);

    return json(lease, 200);
  } catch (err) {
    if (err instanceof TransientError) {
      return json({ error: 'busy', retryAfterSeconds: 30 }, 503, { 'Retry-After': '30' });
    }
    throw err;
  }
};

export const config = { path: '/api/licence-heartbeat' };
