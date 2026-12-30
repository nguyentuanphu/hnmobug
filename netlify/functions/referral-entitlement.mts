// HUB-110-W5-REFERRAL-TIMEGATE-API: GET /api/referral-entitlement
// Fail-closed (DEFAULT OFF): returns 403 referral_program_disabled unless referral:host-program is enabled.

import { ensureLicenceKey, hub, json } from '../lib/hub.mts';
import { privatePem } from '../lib/keys.mts';
import {
  evaluateReferralTierEntitlements,
  readReferralTimeGateState,
  signReferralEntitlement,
} from '../lib/referral-timegate-entitlement.mts';

const HEX16_RE = /^[0-9a-f]{16}$/;

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'GET') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET' });
  }

  const url = new URL(req.url);
  const machineId = (url.searchParams.get('machine') ?? '').trim().toLowerCase();
  if (!HEX16_RE.test(machineId)) {
    return json({ error: 'invalid_machine_id' }, 400);
  }

  const store = hub();
  const { config: tgConfig, records } = await readReferralTimeGateState(store);
  const payload = evaluateReferralTierEntitlements({
    config: tgConfig,
    records,
    machineId,
  });

  if (!payload.programEnabled || payload.revoked) {
    return json(
      {
        error: payload.revoked ? 'referral_entitlement_revoked' : 'referral_program_disabled',
        enabled: false,
        tiers: payload.tiers,
      },
      403,
    );
  }

  const key = await ensureLicenceKey(store);
  const envelope = signReferralEntitlement(payload, privatePem(key));
  return json({
    ...envelope,
    publicKeyPem: key.publicPem,
  });
};

export const config = { path: '/api/referral-entitlement' };
