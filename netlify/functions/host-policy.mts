// POST /api/host-policy: the switches of the console for one server (folder limit, functions, seasons), signed for its
// computer. A server asks when its mark moved (/api/host-mark, from the CDN) and else once a day.
// A linked server gets the same with its licence (/api/account/host-licence) and asks here only without that answer.
import { activeMachineLicenceFeatures, buildSignedFeaturePolicy } from '../lib/features.mts';
import { sydneyDay } from '../lib/day.mts';
import { clientIp, countOnce, hub, ipHash, json, methodNotAllowed, requireJsonContentType } from '../lib/hub.mts';
import { cleanMachine } from '../lib/report.mts';

const PER_ADDRESS_AND_DAY = 300;
/** Without a moved mark a server asks once a day: as few function calls as possible. */
export const HOST_POLICY_SECONDS = 86_400;

/** The signed switches of a computer; what its own licence adds comes from the licence the Hub knows for it. */
export async function hostPolicy(store: ReturnType<typeof hub>, machine: string, legacyMachine: string | null, now: Date) {
  const features = await activeMachineLicenceFeatures(store, machine, sydneyDay(now), null);
  return buildSignedFeaturePolicy(store, machine, features, now, undefined, { grant: null, restrict: legacyMachine });
}

export default async (req: Request, context: { ip?: string }) => {
  if (req.method !== 'POST') return methodNotAllowed('POST', 'POST only');
  const ctErr = requireJsonContentType(req);
  if (ctErr) return ctErr;
  const raw = await req.text();
  if (raw.length > 4096) return json({ error: 'too big' }, 413);
  let body: Record<string, unknown> | null;
  try {
    body = JSON.parse(raw) as Record<string, unknown> | null;
  } catch {
    return json({ error: 'not JSON' }, 400);
  }
  const machine = cleanMachine(body?.machine);
  if (!machine) return json({ error: 'machine-required' }, 400);
  const store = hub();
  const now = new Date();
  if (!(await countOnce(store, `limits/${sydneyDay(now)}/host-policy/ip-${ipHash(clientIp(req, context) || 'unknown')}`, PER_ADDRESS_AND_DAY))) {
    return json({ error: 'limit' }, 429, { 'Retry-After': '3600' });
  }
  return json({ ok: true, featurePolicy: await hostPolicy(store, machine, cleanMachine(body?.legacyMachine), now), retryAfterSeconds: HOST_POLICY_SECONDS });
};

export const config = { path: '/api/host-policy' };
