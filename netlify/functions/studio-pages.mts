// N67 (DRAFT, nothing live): Netlify Function wiring the 5 1.1.0 Hub UI routes behind fail-closed owner switches.
import { hub } from '../lib/hub.mts';
import { handleStudioPagesRequest } from '../lib/n67-studio-pages.mts';

export default async (req: Request): Promise<Response> =>
  handleStudioPagesRequest(req, hub(), {
    signerPrivateKeyPem: process.env.STUDIO_SIGNER_PRIVATE_KEY_PEM,
    signerKeyId: process.env.STUDIO_SIGNER_KEY_ID,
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
