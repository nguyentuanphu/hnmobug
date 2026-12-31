// HUB-110-ROW48: Public GET /api/community-links endpoint returning enabled Hub-controlled Discord & Zalo links.
import { handleCommunityLinksRequest } from '../lib/community-links-guard.mts';
import { hub } from '../lib/hub.mts';

export default async (req: Request): Promise<Response> => handleCommunityLinksRequest(req, hub());

export const config = { path: '/api/community-links' };
