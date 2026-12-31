// LMD-AF-01: GET /api/directory/servers
// Public read-only, CDN-cached (s-maxage=60, stale-while-revalidate=120), double fail-closed
// behind hub-brain:public-directory owner switch & feature policy. Zero PII/tokens/private IPs.

import { DIRECTORY_SERVERS_CACHE_HEADER, listDirectoryServers, matchesDirectoryServerId } from '../lib/directory-servers.mts';
import { hub, json } from '../lib/hub.mts';

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET, HEAD' });
  }

  const url = new URL(req.url);
  const store = hub();
  const payload = await listDirectoryServers(store);
  const idQuery = (url.searchParams.get('id') ?? '').trim();
  const filtered = idQuery
    ? { ...payload, servers: payload.servers.filter((s) => matchesDirectoryServerId(s.id, idQuery)) }
    : payload;
  return new Response(req.method === 'HEAD' ? null : JSON.stringify(filtered), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': DIRECTORY_SERVERS_CACHE_HEADER,
      'X-Content-Type-Options': 'nosniff',
    },
  });
};

export const config = { path: '/api/directory/servers' };
