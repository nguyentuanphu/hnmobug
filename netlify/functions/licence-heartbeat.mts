// POST /api/licence-heartbeat: paid-only hourly licence lease heartbeat (1.0.9 Task L).
// Hard rules:
//   - No licence = free 10 players + ALL features, offline forever, zero heartbeat.
//   - NEVER reads client IP for licence flags, denials, or rate limits.
//   - NEVER auto-revokes or auto-bans; concurrent boot IDs flag for owner review + plain EN/VI notice.
//   - Pre-switch legacy machine IDs migrate atomically once (retiring legacy binding forever).
import { checkLicence } from '../lib/license.mts';
import { cleanMachine } from '../lib/report.mts';
import { sydneyDay } from '../lib/day.mts';
import { clampFolders, mergeFeatureIds, privatePem, signLicence, type LicenceBody, type Season } from '../lib/keys.mts';
import { mutate } from '../lib/ledger.mts';
import { ensureLicenceKey, hub, json, licenceKeys, listJson, type LicenceRecord, type Store } from '../lib/hub.mts';
import {
  buildHeartbeatProofMessage,
  countAllowedConcurrentBootsFromList,
  ensureLegacyCutoverUtc,
  EXACT_MACHINE_RE,
  filterActiveBoots,
  GRACE_TTL_MS,
  HEARTBEAT_NOTICES,
  isLegacyEligible,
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

  const store = hub();
  const now = new Date();
  const nowIso = now.toISOString();
  const today = sydneyDay(now);
  const graceExpiresUtc = new Date(now.getTime() + GRACE_TTL_MS).toISOString();
  const hourBucket = nowIso.slice(0, 13);

  const keys = await licenceKeys(store);
  const parsed = checkLicence(licenceRaw, today, keys);
  if (!parsed.valid) return json({ error: parsed.reason }, 403);
  if (parsed.id !== licenceId) return json({ error: 'licence-id-mismatch' }, 403);

  const issued = (await store.get(`licences/${licenceId}`, { type: 'json', consistency: 'strong' })) as StoredShopFields | null;
  if (!issued) return json({ error: 'unknown-licence' }, 404);

  // Check pinned per-(licenceId, machine) Ed25519 key BEFORE rate limiting so spoofed keys cannot exhaust quota.
  const existingPin = issued.clientPubKeySpki?.[machine];
  if (existingPin && !pubKeysEqual(existingPin, proofCheck.canonicalPubKeyB64)) {
    return json({ error: 'proof-key-mismatch' }, 403);
  }

  // Rate limit strictly by (licenceId, bootId) and (licenceId, machine) — NEVER by client IP.
  const bootOk = await countHeartbeatLimit(store, `limits/${today}/hb/b-${licenceId}-${bootId}-${hourBucket}`, BOOT_LIMIT_PER_HOUR);
  if (!bootOk) return json({ error: 'rate-limited', retryAfterSeconds: 300 }, 429);
  const machineOk = await countHeartbeatLimit(store, `limits/${today}/hb/m-${licenceId}-${machine}-${hourBucket}`, MACHINE_LIMIT_PER_HOUR);
  if (!machineOk) return json({ error: 'rate-limited', retryAfterSeconds: 300 }, 429);

  let signingKey;
  try {
    signingKey = await ensureLicenceKey(store);
  } catch {
    return json({ error: 'signing-unavailable' }, 503);
  }

  const cutoverUtc = await ensureLegacyCutoverUtc(store, now);
  const allLicences = await listJson<LicenceRecord>(store, 'licences/');
  const allowedConcurrentBoots = countAllowedConcurrentBootsFromList(licenceId, allLicences, today);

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

  // Retired legacy binding: any subsequent request presenting the retired legacy ID returns signed `legacy-rejected`.
  if (issued.legacyRetired === true) {
    const retiredFrom = cleanMachine(issued.migratedFromLegacy);
    const migratedTo = cleanMachine(issued.migratedToMachine);
    const presentedRetired =
      (retiredFrom !== null && (machine === retiredFrom || legacyMachine === retiredFrom))
      || (retiredFrom !== null && parsedBound === retiredFrom && machine !== migratedTo);
    if (presentedRetired) return buildLegacyRejected(issued);
    if (migratedTo && machine !== migratedTo) return json({ error: 'machine-mismatch' }, 403);
  }

  let outcome: PinOrMoveResult;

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
    outcome = await mutate<StoredShopFields, PinOrMoveResult>(store, `licences/${licenceId}`, async (cur) => {
      if (!cur) return { keep: { kind: 'legacy-rejected', record: issued } };
      const curPin = cur.clientPubKeySpki?.[machine];
      if (curPin && !pubKeysEqual(curPin, proofCheck.canonicalPubKeyB64)) {
        return { keep: { kind: 'key-mismatch' } };
      }
      if (cur.legacyRetired === true) return { keep: { kind: 'legacy-rejected', record: cur } };
      if (cur.revoked) {
        if (curPin) return { keep: { kind: 'ok', record: cur, legacyMoved: false } };
        const nextRec: StoredShopFields = {
          ...cur,
          clientPubKeySpki: { ...(cur.clientPubKeySpki ?? {}), [machine]: proofCheck.canonicalPubKeyB64 },
        };
        return { next: nextRec, result: { kind: 'ok', record: nextRec, legacyMoved: false } };
      }
      if (!isLegacyEligible(cur, parsed.issued, cutoverUtc) || cleanMachine(cur.machine) !== legacyMachine) {
        return { keep: { kind: 'legacy-rejected', record: cur } };
      }

      const nextRev = Math.max(cur.revision ?? 0, cur.shopRev ?? 0, parsed.revision ?? 0) + 1;
      const mergedFeatures = mergeFeatureIds(cur.features, cur.bonusFeatures, parsed.features);
      const nextBody: LicenceBody = {
        licensee: cur.licensee,
        maxPlayers: cur.maxPlayers,
        expires: cur.expires,
        machine,
        issued: nowIso,
        id: cur.id,
        revision: nextRev,
        ...(cur.folders !== undefined ? { folders: clampFolders(cur.folders) } : {}),
        ...(mergedFeatures.length > 0 ? { features: mergedFeatures } : {}),
        ...(cur.seasons ? { seasons: cur.seasons } : {}),
      };
      const migratedLicence = signLicence(nextBody, privatePem(signingKey));
      const nextRec: StoredShopFields = {
        ...cur,
        machine,
        issued: nowIso,
        revision: nextRev,
        file: migratedLicence,
        legacyRetired: true,
        legacyAllowed: false,
        migratedToMachine: machine,
        migratedFromLegacy: legacyMachine,
        migratedAt: nowIso,
        clientPubKeySpki: { ...(cur.clientPubKeySpki ?? {}), [machine]: proofCheck.canonicalPubKeyB64 },
      };
      return {
        next: nextRec,
        result: { kind: 'ok', record: nextRec, legacyMoved: true, migratedLicence, prunedMachine: legacyMachine },
      };
    });

    if (outcome.kind === 'ok' && outcome.legacyMoved) {
      await store.set(`machine-licences/${machine}`, licenceId);
      const oldPointer = await store.get(`machine-licences/${legacyMachine}`, { type: 'text' });
      if (oldPointer === licenceId) await store.delete(`machine-licences/${legacyMachine}`);
    }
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

    // TOFU-pin client proof key per (licenceId, machine) atomically.
    outcome = await mutate<StoredShopFields, PinOrMoveResult>(store, `licences/${licenceId}`, async (cur) => {
      if (!cur) return { keep: { kind: 'legacy-rejected', record: issued } };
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

  if (outcome.kind === 'key-mismatch') return json({ error: 'proof-key-mismatch' }, 403);
  if (outcome.kind === 'legacy-rejected') return buildLegacyRejected(outcome.record);

  const latestRecord = outcome.record as StoredShopFields;
  const bootsRec = await recordLicenceBoot(store, {
    licenceId,
    machine,
    bootId,
    allowedConcurrentBoots,
    pruneMachine: outcome.prunedMachine ?? null,
    now,
  });

  const withdrawnExtras = Boolean(latestRecord.revoked);
  const concurrentFlag = bootsRec.observedConcurrentBoots > allowedConcurrentBoots;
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
    allowedConcurrentBoots,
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
};

export const config = { path: '/api/licence-heartbeat' };
