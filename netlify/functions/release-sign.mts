// POST /api/release-sign {tag, kind, payload, timestamp, signature}: the package workflow asks the hub to sign a release
// file (the integrity list or the update manifest) with the release key, which never leaves the hub. See
// lib/release-sign.mts.
import { hub } from '../lib/hub.mts';
import { releaseSign } from '../lib/release-sign.mts';

export default async (req: Request, context: { ip?: string }) => releaseSign(req, context, hub());

export const config = { path: '/api/release-sign' };
