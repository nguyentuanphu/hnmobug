// POST /api/update-check: checks a server's licence before issuing update metadata and a short-lived download token.
// A server without a licence file gets the update as a free host (owner, 2026-11-27: the free 10-player build updates
// itself too; the player limit is the server's own business). A licence that is sent must be valid, bound to this
// machine and not withdrawn. Stores { licenceId, machineId, buildStamp, lastSeen, ip? } — zero player data.
import { activeMachineLicenceFeatures, buildSignedFeaturePolicy, verifiedLegacyMachine } from '../lib/features.mts';
import { readDownloadPolicySafe } from '../lib/download-policy.mts';
import { checkLicence } from '../lib/license.mts';
import { effectiveMacosMetadata, normalizeLatest } from '../lib/latest-state.mts';
import { readLimits } from '../lib/limits.mts';
import { cleanMachine } from '../lib/report.mts';
import { sydneyDay } from '../lib/day.mts';
import { clientIp, countOnce, hub, ipHash, json, licenceKeys, signUpdateToken, type LicenceRecord, type UpdateCheckRecord } from '../lib/hub.mts';
import { pilotReleaseForMachine } from '../lib/canary-rollout.mts';
import { testClientLinks, testReleaseFor } from '../lib/test-release.mts';
import { cleanOsTarget, releaseStorage, resolveManifest } from '../lib/updates.mts';
import type { LatestRelease } from './latest.mts';

/** The licence id of a server without a licence file (the free build). */
export const FREE_HOST = 'free';

const cleanStamp = (value: unknown): string => (typeof value === 'string' ? value.replace(/\u0000/g, '').trim().slice(0, 80) : '');

/** Checks a licence a server sent: signed by the hub, this machine's, not withdrawn. Returns its id or the refusal. */
async function checkSentLicence(
  store: ReturnType<typeof hub>,
  licenceB64: string,
  requestedLicenceId: string,
  machineId: string,
  legacyMachineId: string,
  today: string,
): Promise<{ licenceId: string; features: string[]; authenticatedLegacy: string | null } | Response> {
  let decodedLicence: string;
  try {
    decodedLicence = Buffer.from(licenceB64, 'base64').toString('utf8');
  } catch {
    return json({ error: 'forbidden', reason: 'broken' }, 403);
  }

  const parsed = checkLicence(decodedLicence, today, await licenceKeys(store));
  if (!parsed.valid) {
    return json({ error: 'forbidden', reason: parsed.reason }, 403);
  }

  const id = parsed.id ?? requestedLicenceId;
  if (!id || id === FREE_HOST || (requestedLicenceId && parsed.id && requestedLicenceId !== parsed.id)) {
    return json({ error: 'forbidden', reason: 'licence_id' }, 403);
  }

  if (parsed.machine) {
    const bound = parsed.machine.toLowerCase();
    if (bound !== machineId && bound !== legacyMachineId) {
      return json({ error: 'forbidden', reason: 'machine' }, 403);
    }
  }

  const issued = (await store.get(`licences/${id}`, { type: 'json' })) as LicenceRecord | null;
  if (issued?.revoked || await store.get(`withdrawn/${id}`)) {
    return json({ error: 'forbidden', reason: 'withdrawn' }, 403);
  }
  const authenticatedLegacy = verifiedLegacyMachine(machineId, legacyMachineId, { ...parsed, id }, issued, today);
  const features = await activeMachineLicenceFeatures(store, machineId, today, { ...parsed, id }, issued, authenticatedLegacy);
  return { licenceId: id, features, authenticatedLegacy };
}

// Where the launcher downloads the files from. HNMO 1.0.4/1.0.5 launchers refuse any redirect, and /api/update-file
// always answers 302 to the storage, so an update through it failed before installing. With a valid https storage address set (releaseStorage),
// the launcher GETs <storage>/files/<sha256> straight from Cloudflare (no Netlify function per file); the licence,
// withdrawal and manifest checks stay here in update-check. Without it, the old /api/update-file path is kept.
export const updateDownloadBase = (origin: string): string => {
  const storage = releaseStorage();
  return storage ? `${storage.replace(/\/+$/, '')}/files` : `${origin}/api/update-file`;
};

export default async (req: Request, context: { ip?: string }) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const raw = await req.text();
  if (raw.length > 32_768) return json({ error: 'too big' }, 413);

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: 'not JSON' }, 400);
  }

  const store = hub();
  const now = new Date(Date.now());
  const today = sydneyDay(now);
  const ip = clientIp(req, context);
  if (!(await countOnce(store, `limits/${today}/update-check/ip-${ipHash(ip || 'unknown')}`, 120))) {
    return json({ error: 'limit' }, 429, { 'Retry-After': '3600' });
  }

  const machineId = cleanMachine(body.machineId);
  const legacyMachineId = cleanMachine(body.legacyMachineId);
  const buildStamp = cleanStamp(body.buildStamp);
  const target = cleanOsTarget(body.target);
  const requestedLicenceId = typeof body.licenceId === 'string' ? body.licenceId.trim().slice(0, 64) : '';
  const licenceB64 = typeof body.licence === 'string' ? body.licence.trim() : '';

  if (!machineId || licenceB64.length > 16_384) {
    return json({ error: 'forbidden', reason: 'invalid_request' }, 403);
  }

  const checked = licenceB64
    ? await checkSentLicence(store, licenceB64, requestedLicenceId, machineId, legacyMachineId ?? '', today)
    : {
        licenceId: FREE_HOST,
        features: await activeMachineLicenceFeatures(store, machineId, today, null),
        authenticatedLegacy: null as string | null,
      };
  if (checked instanceof Response) return checked;
  const licenceId = checked.licenceId;

  const record: UpdateCheckRecord = {
    licenceId,
    machineId,
    buildStamp,
    lastSeen: now.toISOString(),
    ...(ip ? { ip } : {}),
  };
  await store.setJSON(`update-checks/${licenceId}/${machineId}`, record);

  let featurePolicy: Awaited<ReturnType<typeof buildSignedFeaturePolicy>> | undefined;
  try {
    featurePolicy = await buildSignedFeaturePolicy(
      store,
      machineId,
      checked.features,
      now,
      undefined,
      { grant: checked.authenticatedLegacy, restrict: legacyMachineId },
    );
  } catch (err) {
    console.error('update-check: skipping featurePolicy due to read error:', err);
  }
  const [{ policy }, limits] = await Promise.all([
    readDownloadPolicySafe(store),
    readLimits(store),
  ]);
  if (!policy.autoUpdates) {
    return json({ available: false, limits, ...(featurePolicy ? { featurePolicy } : {}) });
  }
  const latest = normalizeLatest(await store.get('config/latest', { type: 'json' }));
  // A tester (lib/test-release.mts) or canary pilot host (lib/canary-rollout.mts) gets the staged release; others stay on public config/latest.
  const { tester, test: waiting } = await testReleaseFor(store, machineId, body.hostLink, body.version, latest, now);
  const test = waiting && (target !== 'macos' || waiting.hasMacos) ? waiting : null;
  const pilot = !test ? await pilotReleaseForMachine(store, machineId, latest) : null;
  if (!latest?.tag && !test && !pilot) {
    return json({ error: 'none', limits, ...(featurePolicy ? { featurePolicy } : {}) }, 404);
  }

  const staged = test ?? pilot;
  let offerTag = staged?.tag ?? latest!.tag;
  let offerNotes = staged ? (pilot?.notes ?? '') : latest!.notes;
  let pinnedManifestSha: string | null | undefined = (staged ?? latest!).manifestSha256;
  let targetPinnedManifestSha: string | null | undefined = target ? (staged ?? latest!).targetManifestSha256?.[target] : undefined;
  if (test) {
    if (target === 'macos') targetPinnedManifestSha = test.macosManifestSha256 ?? targetPinnedManifestSha;
  } else if (!pilot && latest && target === 'macos') {
    const macMeta = effectiveMacosMetadata(latest);
    if (!macMeta.tag) {
      return json({ error: 'none', limits, featurePolicy }, 404);
    }
    offerTag = macMeta.tag;
    targetPinnedManifestSha = macMeta.manifestSha256 ?? (macMeta.tag === latest.tag ? latest.targetManifestSha256?.['macos'] : undefined);
    if (macMeta.tag !== latest.tag) {
      offerNotes = '';
      pinnedManifestSha = null;
    }
  }

  const manifest = await resolveManifest(store, offerTag, pinnedManifestSha, target, targetPinnedManifestSha);
  if (!manifest) {
    return json({ error: target === 'macos' ? 'none' : 'manifest_unavailable', limits, featurePolicy }, 404);
  }

  const origin = URL.canParse(req.url) ? new URL(req.url).origin : '';
  const token = signUpdateToken({
    licenceId,
    machineId,
    legacyMachineId: legacyMachineId ?? null,
    buildStamp,
    ...(target ? { target } : {}),
    version: offerTag,
    ...(test ? { test: true } : {}),
    exp: now.getTime() + 15 * 60_000,
  });

  const testClient = test && policy.client ? testClientLinks(test.tag) : null;
  return json({
    manifestVersion: offerTag,
    // A tester's HNMO looks for a new version more often.
    ...(tester ? { tester: true } : {}),
    // Only for a tester: HNMO shows the words "test version", and its website offers the desktop client of the same version.
    ...(test ? { testVersion: true } : {}),
    ...(pilot ? { pilot: true } : {}),
    ...(testClient ? { testClient } : {}),
    notes: offerNotes,
    files: manifest.files.map((f) => ({
      path: f.path,
      sha256: f.sha256,
      ...(typeof f.size === 'number' ? { size: f.size } : {}),
      ...(f.exec === true ? { exec: true } : {}),
    })),
    downloadBase: updateDownloadBase(origin),
    token,
    limits,
    featurePolicy,
    // Which commit built the offered package, for the launcher to show; omitted when the manifest has none.
    ...(manifest.buildMetadata ? { buildMetadata: manifest.buildMetadata } : {}),
    // A signed release: base64 of the exact stored bytes of manifest.json and manifest.json.sig, for the launcher to
    // verify (files and buildMetadata above come from that same manifest). Omitted for an unsigned release.
    ...(manifest.signedManifest && manifest.manifestSignature
      ? { signedManifest: manifest.signedManifest, manifestSignature: manifest.manifestSignature }
      : {}),
  });
};

export const config = { path: '/api/update-check' };
