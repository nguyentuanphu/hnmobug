// POST /api/setup: an HNMO server's first-setup report (owner's choice, 2026-11-21), sent once about ten minutes after its
// first start: its system (OS, CPU and cores, RAM, free disk, HNMO and .NET versions, machine id), its game (name,
// servers and seasons on, public address, language) and the host's optional name and contact. The hub keeps it with the
// IP it came from and that IP's country; the server's setup page tells the host so. Never player accounts. The first
// answer brings the computer's automatic error key (autoErrorKey).
import { activeMachineLicenceFeatures, buildSignedFeaturePolicy, verifiedLegacyMachine } from '../lib/features.mts';
import { checkLicence } from '../lib/license.mts';
import { cleanMachine, cleanSetup, SETUPS_PER_DAY } from '../lib/report.mts';
import { sydneyDay } from '../lib/day.mts';
import { cleanFolder, folderEntitlement, noteFolder, readLimits } from '../lib/limits.mts';
import { HOST_LINK_PREFIX, readHostLinkStatus, type HostLinkRecord } from '../lib/host-links.mts';
import {
  clientIp,
  countOnce,
  hub,
  ipHash,
  json,
  licenceKeys,
  migrateLegacyHost,
  netlifyGeoCountry,
  noteCloneSighting,
  toIpHash,
  toNetHash,
  type LicenceRecord,
  type SetupRecord,
} from '../lib/hub.mts';
import { firstAutoErrorKey } from '../lib/shop.mts';
import { readReportSettings } from '../lib/report-settings.mts';
import { notifyNewHost } from '../lib/notify.mts';

interface Geo { country?: { code?: string; name?: string } }

export default async (req: Request, context: { ip?: string; geo?: Geo }) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const raw = await req.text();
  if (raw.length > 20_000) return json({ error: 'too big' }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: 'not JSON' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'not a setup report' }, 400);
  const machine = cleanMachine(body.machine);
  const setup = cleanSetup(body);
  if (!machine || !setup) return json({ error: 'not a setup report' }, 400);

  const store = hub();
  const receivedAt = new Date();
  const today = sydneyDay(receivedAt);
  const ip = clientIp(req, context);
  for (const who of [`m-${machine}`, `ip-${ipHash(ip || 'unknown')}`]) {
    if (!(await countOnce(store, `limits/${today}/setup/${who}`, who.startsWith('m-') ? SETUPS_PER_DAY : 20))) return json({ error: 'limit' }, 429);
  }
  const legacy = cleanMachine(body.legacyMachine);
  const keys = await licenceKeys(store);
  const licence = checkLicence(body.licence ?? null, today, keys);
  const issued = licence.valid && licence.id
    ? (await store.get(`licences/${licence.id}`, { type: 'json' })) as LicenceRecord | null : null;
  const authenticatedLegacy = verifiedLegacyMachine(machine, legacy, licence, issued, today);
  const legacyClean = legacy && legacy !== machine ? legacy : null;
  const linkedRec = (await store.get(`${HOST_LINK_PREFIX}${machine}`, { type: 'json' })) as HostLinkRecord | null;
  const existingCurrent = (await store.get(`setups/${machine}`, { type: 'json' })) as SetupRecord | null;
  const existingLegacy = legacyClean ? (await store.get(`setups/${legacyClean}`, { type: 'json' })) as SetupRecord | null : null;
  const directAccountId = linkedRec ? (!linkedRec.deleted ? linkedRec.accountId : null) : (existingCurrent?.accountId ?? null);
  const canMigrateLegacy = Boolean(
    existingLegacy
    && (!existingLegacy.accountId || !directAccountId || existingLegacy.accountId === directAccountId),
  );
  const previous = existingCurrent ?? (canMigrateLegacy ? existingLegacy : null);
  const legacyMachineVerified = Boolean(authenticatedLegacy)
    || (!licence.valid && licence.reason === 'none' && Boolean(legacyClean && previous?.legacyMachineVerified && previous?.legacyMachine === legacyClean));
  const now = receivedAt.toISOString();
  const country = netlifyGeoCountry(req, context) || previous?.country || '';
  const linkedAccountId = directAccountId ?? (canMigrateLegacy ? existingLegacy?.accountId ?? null : null);
  const hashedIp = ip ? ipHash(ip) : toIpHash(previous?.ip);
  const hashedNet = ip ? toNetHash(ip) : (previous?.netHash || toNetHash(previous?.ip));
  const preservedNickname = body.machineNickname === undefined && !setup.machineNickname
    ? (existingCurrent?.machineNickname ?? (canMigrateLegacy ? existingLegacy?.machineNickname : undefined))
    : undefined;
  const record: SetupRecord = {
    machine,
    legacyMachine: legacyClean ?? existingCurrent?.legacyMachine ?? null,
    ...(legacyClean ? { legacyMachineVerified } : {}),
    ...(linkedAccountId ? { accountId: linkedAccountId } : {}),
    at: now,
    firstAt: previous?.firstAt ?? now,
    times: (previous?.times ?? 0) + 1,
    version: typeof body.version === 'string' ? body.version.slice(0, 40) : '',
    licensee: licence.valid ? licence.licensee : null,
    ip: hashedIp,
    ...(hashedNet ? { netHash: hashedNet } : {}),
    country,
    ...setup,
    ...(preservedNickname ? { machineNickname: preservedNickname } : {}),
    heardFrom: setup.heardFrom ?? previous?.heardFrom ?? existingLegacy?.heardFrom ?? null,
  };
  await store.setJSON(`setups/${machine}`, record);
  if (legacyClean && canMigrateLegacy) {
    await store.delete(`setups/${legacyClean}`);
    await migrateLegacyHost(store, machine, legacyClean, linkedAccountId);
  }
  try {
    await notifyNewHost(store, record, !previous);
  } catch {
    // Push failure never blocks setup reporting.
  }
  if (licence.valid && licence.id) {
    await noteCloneSighting(store, licence.id, {
      machine,
      legacyMachine: legacy,
      fingerprint: body.fingerprint,
      os: setup.system.os,
      arch: setup.system.arch,
      cpu: setup.system.cpu,
      cores: setup.system.cores,
      ramGb: setup.system.ramGb,
      ip,
    }, new Date());
  }
  const entitlement = folderEntitlement(licence, issued, machine, legacy, today, keys);
  const folder = cleanFolder(body.folder);
  await noteFolder(store, { machine, folder, legacyFolder: folder ? cleanFolder(body.legacyFolder) : '', ip, ...entitlement }, receivedAt);
  // The computer's automatic error key, the first time only (the server keeps it; it asks /api/licence for a new one).
  const autoErrorKey = await firstAutoErrorKey(store, machine);
  const activeFeatures = await activeMachineLicenceFeatures(store, machine, today, licence, issued, authenticatedLegacy);
  const featurePolicy = await buildSignedFeaturePolicy(
    store,
    machine,
    activeFeatures,
    receivedAt,
    undefined,
    { grant: authenticatedLegacy, restrict: legacyClean },
  );
  const hostLink = await readHostLinkStatus(store, machine);
  return json({
    ok: true,
    limits: await readLimits(store),
    featurePolicy,
    reports: await readReportSettings(store),
    ...(autoErrorKey ? { autoErrorKey } : {}),
    ...(hostLink.exists ? { hostLinkActive: hostLink.active, hostLinkRevoked: hostLink.revoked, hostLinkRev: hostLink.rev } : {}),
  });
};

export const config = { path: '/api/setup' };
