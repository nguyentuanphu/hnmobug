// HUB-110-11: CDN-cached seasonal event packs catalog & static JSON bundles.
import { CDN_HEADERS } from '../lib/cdn.mts';
import { hub, json } from '../lib/hub.mts';
import {
  listSeasonalPacks,
  SEASONAL_PACK_PREFIX,
  type SeasonalEventPackManifestV1,
} from '../lib/seasonal-packs.mts';

export default async (req: Request) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();

  if (path === '/api/seasonal-packs' && req.method === 'GET') {
    const packs = await listSeasonalPacks(store);
    return json({ packs }, 200, CDN_HEADERS('seasonal-packs'));
  }

  if (path.startsWith('/api/seasonal-packs/') && req.method === 'GET') {
    const packId = path.slice('/api/seasonal-packs/'.length).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{3,47}$/.test(packId)) return json({ error: 'not-found' }, 404);
    const pack = (await store.get(`${SEASONAL_PACK_PREFIX}${packId}`, { type: 'json' })) as SeasonalEventPackManifestV1 | null;
    if (!pack) return json({ error: 'not-found' }, 404);
    return json(pack, 200, CDN_HEADERS('seasonal-packs'));
  }

  if (path.startsWith('/packs/') && path.endsWith('.json') && req.method === 'GET') {
    const packId = path.slice('/packs/'.length, -'.json'.length).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{3,47}$/.test(packId)) return json({ error: 'not-found' }, 404);
    const pack = (await store.get(`${SEASONAL_PACK_PREFIX}${packId}`, { type: 'json' })) as SeasonalEventPackManifestV1 | null;
    if (!pack) return json({ error: 'not-found' }, 404);
    return json(pack.declarativeOverlay, 200, CDN_HEADERS('seasonal-packs'));
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/api/seasonal-packs', '/api/seasonal-packs/*', '/packs/*'] };
