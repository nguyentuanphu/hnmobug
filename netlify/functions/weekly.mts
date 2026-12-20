// POST /api/weekly: an HNMO server's weekly report (once in 6 days per server folder; the developer sets the days): its licence, version, players, health,
// features and up to 50 bug reports its owner forwarded. The answer tells the server whether its licence was withdrawn.
// The bug reports wait for the daily GitHub Action (tools/reports-to-issues.mts). A licence seen on 2 or more computers
// lately is withdrawn by itself (owner, 2026-11-21); a server that moved to the real machine id sends its old id too
// (legacyMachine), and its record moves to the new id.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { getExcludedMachines, isMachineInExcludedSet, noteLicenceBoot } from '../lib/concurrency.mts';
import { activeMachineLicenceFeatures, buildSignedFeaturePolicy, verifiedLegacyMachine } from '../lib/features.mts';
import { checkLicence } from '../lib/license.mts';
import { cleanAutoError, cleanMachine, cleanWeekly, type Stored } from '../lib/report.mts';
import { lastSentKey, readReportSettings } from '../lib/report-settings.mts';
import { sydneyDay } from '../lib/day.mts';
import { checkAutoErrorKey } from '../lib/shop.mts';
import { cleanFolder, folderEntitlement, noteFolder, readLimits } from '../lib/limits.mts';
import { HOST_LINK_PREFIX, readHostLinkStatus, type HostLinkRecord } from '../lib/host-links.mts';
import {
  clientIp,
  countOnce,
  hub,
  ipHash,
  json,
  licenceKeys,
  migrateLegacySetup,
  netlifyGeoCountry,
  noteCloneSighting,
  noteLicenceUse,
  toIpHash,
  toNetHash,
  withdrawIfShared,
  type HostRecord,
  type LicenceRecord,
} from '../lib/hub.mts';
import { notifyCrashSpike, notifyIntegrityModified, notifySharedLicence } from '../lib/notify.mts';

const DAY = 24 * 3600 * 1000;

function mayForwardWithSetting(machine: string, supplied: unknown): boolean {
  if (typeof supplied !== 'string' || supplied.length < 32 || supplied.length > 256) return false;
  try {
    const keys = JSON.parse(process.env.AUTO_ERROR_FORWARD_KEYS ?? '{}') as Record<string, unknown>;
    const expected = keys?.[machine];
    if (typeof expected !== 'string' || expected.length < 32) return false;
    const digest = (secret: string) => createHash('sha256').update(secret).digest();
    return timingSafeEqual(digest(expected), digest(supplied));
  } catch { return false; }
}

export default async (req: Request, context: { ip?: string; geo?: { country?: { code?: string; name?: string } } }) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const raw = await req.text();
  if (raw.length > 300_000) return json({ error: 'too big' }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: 'not JSON' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'not a weekly report' }, 400);
  const machine = cleanMachine(body.machine);
  const legacy = cleanMachine(body.legacyMachine);
  const weekly = cleanWeekly(body);
  if (!machine || !weekly) return json({ error: 'not a weekly report' }, 400);
  const automatic = Array.isArray(body.autoErrors) ? body.autoErrors.slice(0, 50) : [];
  const supplied = req.headers.get('x-hnmo-auto-error-key');
  // The key the hub gave the computer (setup answer), or one the developer set in AUTO_ERROR_FORWARD_KEYS.
  if (automatic.length && !(mayForwardWithSetting(machine, supplied) || await checkAutoErrorKey(hub(), machine, supplied))) {
    return json({ error: 'automatic report credential' }, 403);
  }

  const store = hub();
  const now = new Date();
  const today = sydneyDay(now);
  const key = `hosts/${machine}`;
  let previous = (await store.get(key, { type: 'json' })) as HostRecord | null;
  if (!previous && legacy && legacy !== machine) {
    // The same server under its old id: its record moves to the new one.
    previous = (await store.get(`hosts/${legacy}`, { type: 'json' })) as HostRecord | null;
  }
  // The gap counts per server folder (owner, 10 Dec 2026): a new folder on a computer that already reports is welcome.
  // An older server sends no folder; its gap counts per computer as before.
  const reports = await readReportSettings(store);
  const folder = cleanFolder(body.folder);
  // From 1.0.6 the folder id no longer hashes the path; the id the folder had up to 1.0.5 comes as legacyFolder, so its
  // gap goes on under the new id instead of starting again.
  const legacyFolder = folder ? cleanFolder(body.legacyFolder) : '';
  const sentKey = lastSentKey('weekly', machine, folder);
  const legacySentKey = legacyFolder && legacyFolder !== folder ? lastSentKey('weekly', machine, legacyFolder) : '';
  const lastSent = folder
    ? ((await store.get(sentKey, { type: 'text' })) as string | null)
      ?? (legacySentKey ? (await store.get(legacySentKey, { type: 'text' })) as string | null : null)
    : (previous?.lastSeen ?? null);
  if (lastSent && now.getTime() - Date.parse(lastSent) < reports.weeklyMinDays * DAY) {
    const next = new Date(Date.parse(lastSent) + reports.weeklyMinDays * DAY).toISOString();
    return json({ error: 'too soon', next, reports }, 429);
  }
  // Many servers behind one connection are fine; a flood from one is not.
  const ip = clientIp(req, context);
  if (!(await countOnce(store, `limits/${today}/weekly/ip-${ipHash(ip || 'unknown')}`, 50))) return json({ error: 'limit' }, 429);

  const keys = await licenceKeys(store);
  const licence = checkLicence(body.licence ?? null, today, keys);
  const issued = licence.valid && licence.id ? (await store.get(`licences/${licence.id}`, { type: 'json' })) as LicenceRecord | null : null;
  const wasRevoked = Boolean(issued?.revoked);
  const excludedMachines = licence.valid && licence.id
    ? await getExcludedMachines(store, licence.id)
    : new Set<string>();
  const excludedByConcurrency = licence.valid && licence.id
    ? isMachineInExcludedSet(excludedMachines, machine, legacy)
    : false;
  if (licence.valid && licence.id && !excludedByConcurrency) {
    await noteLicenceBoot(store, {
      licenceId: licence.id,
      machine,
      legacyMachine: legacy,
      bootId: body.bootId,
      ip,
      now,
    });
  }
  const rawComputers = issued && !excludedByConcurrency
    ? await noteLicenceUse(store, issued.id, machine, legacy && legacy !== machine ? legacy : null, now)
    : [];
  const computers = excludedMachines.size > 0
    ? rawComputers.filter((c) => !isMachineInExcludedSet(excludedMachines, c.machine, c.legacy))
    : rawComputers;
  const revoked = excludedByConcurrency
    ? true
    : (issued ? await withdrawIfShared(store, issued, computers, now) : false);
  const newlyWithdrawn = Boolean(issued && revoked && !wasRevoked && !excludedByConcurrency);
  if (licence.valid && licence.id) {
    await noteCloneSighting(store, licence.id, {
      machine,
      legacyMachine: legacy,
      fingerprint: body.fingerprint,
      os: weekly.os,
      ip,
    }, now);
  }
  const entitlement = folderEntitlement(licence, issued, machine, legacy, today, keys, revoked);
  await noteFolder(store, { machine, folder, legacyFolder, ip, ...entitlement }, now);
  const { bugs, ...rawLatest } = weekly;
  const latest = body.machineNickname === undefined && previous?.latest?.machineNickname && !rawLatest.machineNickname
    ? { ...rawLatest, machineNickname: previous.latest.machineNickname }
    : rawLatest;
  const prevLatestUptime = previous?.latest.uptimeHours ?? 0;
  const prevTotalUptime = previous ? (previous.totalUptimeHours ?? prevLatestUptime) : 0;
  const uptimeDelta = previous
    ? (latest.uptimeHours >= prevLatestUptime ? latest.uptimeHours - prevLatestUptime : latest.uptimeHours)
    : latest.uptimeHours;
  const linkedRec = (await store.get(`${HOST_LINK_PREFIX}${machine}`, { type: 'json' })) as HostLinkRecord | null;
  const linkedAccountId = linkedRec ? (!linkedRec.deleted ? linkedRec.accountId : null) : (previous?.accountId ?? null);
  const geoCountry = netlifyGeoCountry(req, context);
  const resolvedCountry = geoCountry || previous?.lastCountry || previous?.country || '';
  const hashedIp = ip ? ipHash(ip) : toIpHash(previous?.lastIp);
  const hashedNet = ip ? toNetHash(ip) : (previous?.lastNetHash || toNetHash(previous?.lastIp));
  const record: HostRecord = {
    machine,
    firstSeen: previous?.firstSeen ?? now.toISOString(),
    lastSeen: now.toISOString(),
    ...(hashedIp ? { lastIp: hashedIp } : {}),
    ...(hashedNet ? { lastNetHash: hashedNet } : {}),
    ...(resolvedCountry ? { country: resolvedCountry, lastCountry: resolvedCountry } : {}),
    ...(linkedAccountId ? { accountId: linkedAccountId } : {}),
    licensee: licence.valid ? licence.licensee : null,
    licenceId: licence.valid ? licence.id : null,
    licenceExpires: licence.valid ? licence.expires : null,
    licenceProblem: licence.valid ? (revoked ? 'withdrawn' : null) : (licence.reason === 'none' ? null : licence.reason),
    latest,
    bugsSent: (previous?.bugsSent ?? 0) + bugs.length,
    totalUptimeHours: prevTotalUptime + uptimeDelta,
    weeks: [...(previous?.weeks ?? []), { at: now.toISOString(), peak: latest.players.peak, crashes: latest.health.crashes, errors: latest.health.errors, online: latest.players.online }].slice(-12),
  };
  const previousCrashes = previous?.latest.health.crashes ?? 0;
  if (!record.latest.test) {
    try {
      await notifyIntegrityModified(store, record);
      await notifySharedLicence(store, machine, record.latest.game.name, computers.length, newlyWithdrawn);
      await notifyCrashSpike(store, record, previousCrashes);
    } catch {
      // Push failure never blocks weekly reporting.
    }
  }
  const autoAccepted = new Set<string>();
  for (const entry of automatic) {
    const auto = cleanAutoError(entry);
    if (!auto || autoAccepted.has(auto.approval)) continue;

    // A sender retry can arrive after the daily issue job moved the entry to done.
    const name = `automatic-${machine}-${auto.bug.server}-${auto.approval}`;
    const pending = `pending/${name}`;
    if (!await store.get(`done/${name}`, { type: 'json' }) && !await store.get(pending, { type: 'json' })) {
      const stored: Stored = { kind: 'bug', receivedAt: now.toISOString(), machine, version: latest.version,
        licensee: record.licensee, licenceProblem: record.licenceProblem, bug: auto.bug };
      await store.setJSON(pending, stored);
    }
    autoAccepted.add(auto.approval);
  }

  await store.setJSON(key, record);
  if (folder) await store.set(sentKey, now.toISOString());
  if (legacySentKey) await store.delete(legacySentKey);
  if (legacy && legacy !== machine) {
    if (previous?.machine === legacy) await store.delete(`hosts/${legacy}`);
    await migrateLegacySetup(store, machine, legacy, linkedAccountId);
  }

  for (const bug of bugs) {
    const stored: Stored = { kind: 'bug', receivedAt: now.toISOString(), machine, version: latest.version, licensee: record.licensee, licenceProblem: record.licenceProblem, bug };
    await store.setJSON(`pending/${now.toISOString()}-${randomUUID().slice(0, 8)}`, stored);
  }
  const effectiveIssued = revoked
    ? (issued
      ? { ...issued, revoked: now.toISOString() }
      : (excludedByConcurrency && licence.valid && licence.id ? { id: licence.id, machine: licence.machine, revoked: now.toISOString() } : null))
    : issued;
  const authenticatedLegacy = verifiedLegacyMachine(machine, legacy, licence, effectiveIssued, today);
  const activeFeatures = await activeMachineLicenceFeatures(store, machine, today, licence, effectiveIssued, authenticatedLegacy);
  const featurePolicy = await buildSignedFeaturePolicy(
    store,
    machine,
    activeFeatures,
    now,
    undefined,
    { grant: authenticatedLegacy, restrict: legacy },
  );
  const hostLink = await readHostLinkStatus(store, machine);
  return json({
    ok: true,
    bugs: bugs.length,
    autoAccepted: [...autoAccepted],
    revoked,
    limits: await readLimits(store),
    featurePolicy,
    reports,
    next: new Date(now.getTime() + reports.weeklyMinDays * DAY).toISOString(),
    ...(hostLink.exists ? { hostLinkActive: hostLink.active, hostLinkRevoked: hostLink.revoked, hostLinkRev: hostLink.rev } : {}),
  });
};

export const config = { path: '/api/weekly' };
