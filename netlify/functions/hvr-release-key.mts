// GET /api/hvr/release-key: returns the public half of the dedicated HVR Ed25519 signing key
// (`HUB_HVR_SIGNING_PRIVATE_KEY_PEM`), its keyId, and purpose; 404 while unconfigured or invalid/reused.
// Never exposes any private key.
import { hub, json } from '../lib/hub.mts';
import { publicHvrReleaseKey, resolveHvrSigningKey } from '../lib/hvr-latest.mts';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

export default async (req: Request) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'GET only' }, 405, NO_STORE_HEADERS);
  const key = await resolveHvrSigningKey(hub());
  if (!key) return json({ error: 'none' }, 404, NO_STORE_HEADERS);
  return json(publicHvrReleaseKey(key), 200, NO_STORE_HEADERS);
};

export const config = { path: '/api/hvr/release-key' };
