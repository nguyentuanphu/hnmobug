// POST /api/hvr/publish {tag}: advertises a new HVR release once verified on R2, authenticated via GitHub OIDC (`dktx`).
import { hub } from '../lib/hub.mts';
import { publishHvrRelease } from '../lib/hvr-publish.mts';

export default async (req: Request, context: { ip?: string }) => publishHvrRelease(req, context, hub());

export const config = { path: '/api/hvr/publish' };
