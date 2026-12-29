// HUB-110-HEALTH-DIAGNOSTICS: Lightweight unauthenticated /api/health endpoint (no-store, nosniff, zero internal details).
import { json } from '../lib/hub.mts';

export default async (req: Request) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return json({ error: 'method_not_allowed' }, 405);
  }
  if (req.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  return json({ ok: true, service: 'hnmo-hub' });
};

export const config = { path: '/api/health' };
