// VG-AF-01: GET /api/guides-manifest
// Serves the schemaVersion: 2 30-clip Admin Embedded Video Guides manifest with CDN caching & ETag.

import {
  computeGuidesManifestEtag,
  readGuidesManifest,
  stripAdminOnlyGuidesForPublic,
} from '../lib/guides-manifest.mts';
import { hub, json } from '../lib/hub.mts';

export const GUIDES_MANIFEST_CACHE_CONTROL =
  'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET, HEAD' });
  }

  const manifest = stripAdminOnlyGuidesForPublic(await readGuidesManifest(hub()));
  const etag = computeGuidesManifestEtag(manifest);
  const ifNoneMatch = req.headers.get('if-none-match')?.trim();

  const headers: Record<string, string> = {
    'Cache-Control': GUIDES_MANIFEST_CACHE_CONTROL,
    'Netlify-Cache-Tag': 'guides-manifest',
    'Cache-Tag': 'guides-manifest',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
  };

  if (ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === '*')) {
    return new Response(null, { status: 304, headers });
  }

  if (req.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  return json(manifest, 200, headers);
};

export const config = { path: '/api/guides-manifest' };
