// HUB-110-COMMUNITY-LINKS: GET /api/community-links
// Public read-only endpoint returning ONLY owner-enabled & allowlisted Discord/Zalo URLs (DEFAULT OFF).
import {
  communityLinksHttpResponse,
  defaultCommunityLinksConfig,
  type CommunityLinksConfig,
} from '../lib/community-links-guard.mts';
import { hub, json } from '../lib/hub.mts';

export const COMMUNITY_LINKS_CONFIG_KEY = 'config/community-links-v1';

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET, HEAD' });
  }
  const store = hub();
  const stored = (await store.get(COMMUNITY_LINKS_CONFIG_KEY, { type: 'json' }).catch(() => null)) as CommunityLinksConfig | null;
  const config = stored ?? defaultCommunityLinksConfig();
  const res = communityLinksHttpResponse(config);
  if (req.method === 'HEAD') {
    return new Response(null, { status: res.status, headers: res.headers });
  }
  return res;
};

export const config = { path: '/api/community-links' };
