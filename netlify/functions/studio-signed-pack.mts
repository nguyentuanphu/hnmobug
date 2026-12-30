// MS-AF-02: GET /api/studio-signed-pack?hostId=<hex16>&kind=map|custom
// Outbound pull API for signed Map Studio / Custom Modules envelopes (fail-closed when OFF/unentitled).

import { hub, json } from '../lib/hub.mts';
import { readReferralTimeGateState } from '../lib/referral-timegate-entitlement.mts';
import { STUDIO_PACK_STORAGE_PREFIX } from '../lib/studio-signer.mts';

const HEX16_RE = /^[0-9a-f]{16}$/;

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'GET') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET' });
  }

  const url = new URL(req.url);
  const hostId = (url.searchParams.get('hostId') ?? '').trim().toLowerCase();
  const kind = (url.searchParams.get('kind') ?? 'map').trim().toLowerCase();
  if (!HEX16_RE.test(hostId) || (kind !== 'map' && kind !== 'custom')) {
    return json({ error: 'invalid_request' }, 400);
  }

  const store = hub();
  const { config: tgCfg } = await readReferralTimeGateState(store);
  if (!tgCfg.enabled || tgCfg.revokedMachineIds.includes(hostId)) {
    return json({ error: 'studio_disabled_or_revoked', enabled: false }, 403);
  }

  const stored = await store.get(`${STUDIO_PACK_STORAGE_PREFIX}${hostId}/${kind}`, { type: 'json' });
  if (!stored) {
    return json({ error: 'not-found' }, 404);
  }

  return json(stored, 200);
};

export const config = { path: '/api/studio-signed-pack' };
