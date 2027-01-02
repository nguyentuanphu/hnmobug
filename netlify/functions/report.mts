// POST /api/request: an HNMO server asks for a licence (Host settings, "Ask the HNMO developer for a licence"). It sends
// a one-time secret only it knows; the licence the developer issues in the console comes back to it through
// /api/licence with that secret. A computer may ask 3 times a Sydney day.
// From 1.0.9 it asks with the account it is linked to (Authorization: Bearer): the request then belongs to that account
// and nobody types a name or an address.
// POST /api/licence {machine, request, token, needAutoErrorKey?}: the answer to a request: waiting, issued (with the licence
// file) or declined, and a new automatic error key when the server asks for one.
import { randomUUID } from 'node:crypto';
import { passesAccountCsrf, readAuthenticatedAccount } from '../lib/accounts.mts';
import { activeMachineLicenceFeatures, buildSignedFeaturePolicy, verifiedLegacyMachine } from '../lib/features.mts';
import { checkLicence } from '../lib/license.mts';
import { cleanMachine, cleanRequest, REQUESTS_PER_DAY } from '../lib/report.mts';
import { sydneyDay } from '../lib/day.mts';
import { cleanFolder } from '../lib/limits.mts';
import { authenticRequest, clientIp, countOnce, hub, ipHash, json, licenceKeys, tokenHash, type LicenceRecord, type RequestRecord } from '../lib/hub.mts';
import { isLinkedTo, readHostLink } from '../lib/host-links.mts';
import { claimMachine } from '../lib/server-sessions.mts';
import { deliverPending, newAutoErrorKey, pollInfo } from '../lib/shop.mts';

export default async (req: Request, context: { ip?: string }) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const raw = await req.text();
  if (raw.length > 20_000) return json({ error: 'too big' }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: 'not JSON' }, 400);
  }
  const machine = cleanMachine(body.machine);
  if (!machine) return json({ error: 'machine' }, 400);
  const store = hub();
  const path = new URL(req.url).pathname;

  if (path.endsWith('/licence')) {
    const legacy = cleanMachine(body.legacyMachine);
    const record = await authenticRequest(store, body, machine, legacy);
    if (!record) return json({ error: 'unknown request' }, 404);
    const today = sydneyDay();
    // The server keeps its automatic error key; it asks for a new one when it has none (the old one stops working).
    const autoErrorKey = body.needAutoErrorKey === true ? await newAutoErrorKey(store, record.machine) : undefined;
    // An open request says when to ask again: every 30 seconds while its order is being paid, else every 6 hours. The order
    // of the request (neutral status, licence id and revision once issued) lets a server tell its own purchase's licence from an old one.
    const info = await pollInfo(store, record);
    const parsedIssued = record.status === 'issued' && record.licence ? checkLicence(record.licence, today, await licenceKeys(store)) : null;
    const issuedRec = parsedIssued?.valid && parsedIssued.id
      ? (await store.get(`licences/${parsedIssued.id}`, { type: 'json' })) as LicenceRecord | null
      : null;
    const distinctLegacy = legacy && legacy !== machine ? legacy : null;
    const reqBound = cleanMachine(record.machine);
    const authenticatedLegacy = distinctLegacy ? verifiedLegacyMachine(machine, distinctLegacy, parsedIssued, issuedRec, today) : null;
    const activeFeatures = await activeMachineLicenceFeatures(store, machine, today, parsedIssued, issuedRec, authenticatedLegacy);
    let featurePolicy: Awaited<ReturnType<typeof buildSignedFeaturePolicy>> | undefined;
    try {
      featurePolicy = await buildSignedFeaturePolicy(
        store,
        machine,
        activeFeatures,
        new Date(),
        undefined,
        { grant: authenticatedLegacy, restrict: distinctLegacy ?? reqBound },
      );
    } catch (err) {
      console.error('report: skipping featurePolicy due to read error:', err);
    }
    return json({ status: record.status, licence: record.status === 'issued' ? record.licence : null, licenceRevision: record.status === 'issued' ? record.licenceRevision ?? null : null, ...(featurePolicy ? { featurePolicy } : {}), ...info, ...(autoErrorKey ? { autoErrorKey } : {}) });
  }

  const request = cleanRequest(body);
  if (!request) return json({ error: 'not a request' }, 400);
  // Asked with an account: it must be signed in and be the one this computer is linked to.
  let accountId: string | null = null;
  if (req.headers.has('authorization')) {
    const auth = passesAccountCsrf(req) ? await readAuthenticatedAccount(req, store) : null;
    if (!auth) return json({ error: 'sign-in-required' }, 401);
    const link = await readHostLink(store, machine);
    const linked = isLinkedTo(link, auth.account.id);
    const claim = await claimMachine(store, auth, machine, cleanFolder(body.folder), linked);
    if (claim === 'other-machine' || claim === 'other-folder') return json({ error: claim }, 403);
    if (claim === 'ended') return json({ error: 'sign-in-required' }, 401);
    if (!linked) return json({ error: 'not-linked' }, 409);
    accountId = auth.account.id;
  }
  const today = sydneyDay();
  for (const who of [`m-${machine}`, `ip-${ipHash(clientIp(req, context) || 'unknown')}`]) {
    if (!(await countOnce(store, `limits/${today}/request/${who}`, REQUESTS_PER_DAY))) {
      return json({ error: 'limit', message: `This computer asked ${REQUESTS_PER_DAY} times today; more tomorrow (Sydney time).` }, 429);
    }
  }
  const licence = checkLicence(body.licence ?? null, today, await licenceKeys(store));
  const record: RequestRecord = {
    id: `${today}-${randomUUID().slice(0, 8)}`,
    at: new Date().toISOString(),
    machine,
    version: typeof body.version === 'string' ? body.version.slice(0, 40) : '',
    licensee: licence.valid ? licence.licensee : null,
    name: request.name,
    contact: request.contact,
    players: request.players,
    message: request.message,
    tokenHash: tokenHash(request.token),
    status: 'open',
    ...(accountId ? { accountId } : {}),
  };
  await store.setJSON(`requests/${record.id}`, record);
  // A licence bought for this computer from another one (a move or a second machine) comes with this request.
  await deliverPending(store, record);
  return json({ ok: true, request: record.id });
};

export const config = { path: ['/api/request', '/api/licence'] };
