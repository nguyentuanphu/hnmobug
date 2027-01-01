// N67 (DRAFT, nothing live): Netlify Function wiring the 5 1.1.0 Hub UI routes behind fail-closed owner switches.
import { ownServers } from '../lib/host-links.mts';
import { hub } from '../lib/hub.mts';
import { handleStudioPagesRequest } from '../lib/n67-studio-pages.mts';
import { readReferralTimeGateState } from '../lib/referral-timegate-entitlement.mts';

function computeReferralTier(qualifiedCount: number): 0 | 1 | 2 | 3 | 4 {
  if (qualifiedCount >= 10) return 4;
  if (qualifiedCount >= 5) return 3;
  if (qualifiedCount >= 3) return 2;
  if (qualifiedCount >= 1) return 1;
  return 0;
}

export default async (req: Request): Promise<Response> =>
  handleStudioPagesRequest(req, hub(), {
    signerPrivateKeyPem: process.env.STUDIO_SIGNER_PRIVATE_KEY_PEM,
    signerKeyId: process.env.STUDIO_SIGNER_KEY_ID,
    getReferralTier: async (store, accountId) => {
      const [servers, state] = await Promise.all([
        ownServers(store as ReturnType<typeof hub>, accountId),
        readReferralTimeGateState(store as ReturnType<typeof hub>),
      ]);
      const ownedMachines = new Set(servers.map((s) => s.machine.toLowerCase()));
      const qualifiedHostsCount = state.records.filter(
        (r) => r.stage === 'Qualified' && ownedMachines.has(r.referrerMachineId.toLowerCase()),
      ).length;
      return {
        referralTier: computeReferralTier(qualifiedHostsCount),
        qualifiedHostsCount,
      };
    },
  });

export const config = {
  path: [
    '/studio/map',
    '/studio/brand',
    '/studio/presets',
    '/studio/custom',
    '/whats-new-110',
  ],
};
