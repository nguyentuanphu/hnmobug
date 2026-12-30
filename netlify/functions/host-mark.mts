// GET /api/host-mark: when something for the servers last changed (lib/host-mark.mts). Kept on the CDN, purged by the
// console, so a server's look every half hour runs no function.
import { CDN_HEADERS } from '../lib/cdn.mts';
import { readHostMark } from '../lib/host-mark.mts';
import { hub, json, methodNotAllowed } from '../lib/hub.mts';

export default async (req: Request) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed('GET, HEAD', 'GET only');
  return json(await readHostMark(hub()), 200, CDN_HEADERS('host-mark'));
};

export const config = { path: '/api/host-mark' };
