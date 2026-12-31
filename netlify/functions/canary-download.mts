// HUB-110-W7-CANARY-LOCK: GET /api/canary-download
// Verifies the 15-minute HMAC-signed canary download URL issued by /api/canary-access,
// confirms authenticated Hub account + active Canary pilot + non-revoked machine, and returns the pilot asset response.
import { readAuthenticatedAccount } from '../lib/accounts.mts';
import {
  hashMachineId,
  readCanaryLeaseConfig,
  verifyCanaryDownloadSignature,
} from '../lib/canary-lease.mts';
import { CANARY_PILOT_KEY, type PilotReleaseRecord } from '../lib/canary-rollout.mts';
import { hub, json } from '../lib/hub.mts';

function canaryHmacSecret(): string {
  return process.env.CANARY_URL_HMAC_SECRET || process.env.LICENCE_KEY_SECRET || '';
}

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'GET') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET' });
  }

  const secret = canaryHmacSecret();
  if (!secret || secret.length < 16) {
    return json({ error: 'canary_signing_unconfigured' }, 503);
  }

  const store = hub();
  const auth = await readAuthenticatedAccount(req, store);
  if (!auth) {
    return json({ error: 'authentication_required' }, 401);
  }

  const verified = verifyCanaryDownloadSignature({
    url: req.url,
    secret,
    expectedAccountId: auth.account.id,
  });
  if (!verified.ok) {
    return json({ error: verified.reason }, 403);
  }

  const pilot = (await store.get(CANARY_PILOT_KEY, { type: 'json' })) as Partial<PilotReleaseRecord> | null;
  if (!pilot || pilot.status !== 'pilot' || pilot.tag !== verified.versionTag) {
    return json({ error: 'pilot_not_active' }, 404);
  }

  const leaseCfg = await readCanaryLeaseConfig(store);
  if (leaseCfg.revokedMachineHashes.includes(verified.machineIdHash)) {
    return json({ error: 'canary_access_revoked' }, 403);
  }

  const urlMap = (pilot as { downloadUrls?: Record<string, string> }).downloadUrls;
  const targetUrl = urlMap?.[verified.artifactName];
  if (typeof targetUrl === 'string' && targetUrl.startsWith('https://')) {
    return new Response(null, {
      status: 302,
      headers: { Location: targetUrl, 'Cache-Control': 'no-store' },
    });
  }

  return json({
    ok: true,
    versionTag: verified.versionTag,
    artifactName: verified.artifactName,
    machineIdHash: verified.machineIdHash,
  }, 200, { 'Cache-Control': 'no-store' });
};

export const config = { path: '/api/canary-download' };
