// POST /api/publish-release {tag, timestamp, signature}: the package workflow's last step. Sets the newest release (what
// /api/latest and /download serve) once its files are on the update storage. Separate from the console; see
// lib/publish-release.mts.
import { hub } from '../lib/hub.mts';
import { publishRelease } from '../lib/publish-release.mts';

export default async (req: Request, context: { ip?: string }) => publishRelease(req, context, hub());

export const config = { path: '/api/publish-release' };
