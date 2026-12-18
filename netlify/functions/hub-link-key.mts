// GET /api/hub-link/key: returns the public half of the dedicated Hub-Link Ed25519 receipt signing key,
// its keyId, and purpose; 404 while unconfigured or invalid/reused. Never exposes any private key.
import { hub, json } from '../lib/hub.mts';
import { publicHubLinkKey, resolveHubLinkKey } from '../lib/hub-keys.mts';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

export default async (req: Request) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'GET only' }, 405, NO_STORE_HEADERS);
  const key = await resolveHubLinkKey(hub());
  if (!key) return json({ error: 'none' }, 404, NO_STORE_HEADERS);
  return json(publicHubLinkKey(key), 200, NO_STORE_HEADERS);
};

export const config = { path: '/api/hub-link/key' };
