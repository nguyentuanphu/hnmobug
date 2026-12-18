// POST /api/hvr/release-sign {tag, kind, payload}: signs an HVR release manifest
// (`hvr-manifest`) using the hub's dedicated HVR Ed25519 key, authenticated via GitHub OIDC (`dktx`).
import { hub } from '../lib/hub.mts';
import { hvrReleaseSign } from '../lib/hvr-release-sign.mts';

export default async (req: Request, context: { ip?: string }) => hvrReleaseSign(req, context, hub());

export const config = { path: '/api/hvr/release-sign' };
