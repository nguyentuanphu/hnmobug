// GET /api/release-key: the public half of the release key, its id and when it was made; 404 while there is none. Never
// the private key. Kept on the CDN (tag `release-key`, purged when the console makes the key).
import { CDN_HEADERS } from '../lib/cdn.mts';
import { hub, json } from '../lib/hub.mts';
import { publicReleaseKey, releaseKey } from '../lib/release-sign.mts';

export default async (req: Request) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'GET only' }, 405);
  const key = await releaseKey(hub());
  if (!key) return json({ error: 'none' }, 404, CDN_HEADERS('release-key'));
  return json(publicReleaseKey(key), 200, CDN_HEADERS('release-key'));
};

export const config = { path: '/api/release-key' };
