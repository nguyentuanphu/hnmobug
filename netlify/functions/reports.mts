// GET /api/reports: the bug reports waiting to be filed.
// POST /api/reports {"done": [keys]}: they were filed; moves entries from pending/ to done/.
// Accepts GitHub Actions OIDC Bearer JWT (target "reports") for keyless filing from the private repo,
// plus transitional X-Hub-Key until legacy callers are retired.
import { timingSafeEqual } from 'node:crypto';
import { extractBearerJwt, verifyGithubOidcToken } from '../lib/github-oidc.mts';
import { hub } from '../lib/hub.mts';

const NO_STORE = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: NO_STORE });

function allowedByKey(req: Request): boolean {
  const expected = process.env.HUB_KEY || '';
  const given = req.headers.get('x-hub-key') || '';
  const expectedBuf = Buffer.from(expected, 'utf8');
  const givenBuf = Buffer.from(given, 'utf8');
  if (expectedBuf.length < 20 || givenBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(givenBuf, expectedBuf);
}

export default async (req: Request) => {
  const store = hub();
  const bearer = extractBearerJwt(req);
  if (bearer.present) {
    if (!bearer.token) return json({ error: 'bearer' }, 401);
    const oidc = await verifyGithubOidcToken(bearer.token, store, 'reports', `reports:${req.method}`);
    if (!oidc.ok) {
      return json({ error: 'oidc', reason: oidc.reason }, oidc.reason === 'jwks-unavailable' ? 503 : 403);
    }
  } else if (!allowedByKey(req)) {
    return json({ error: 'key' }, 401);
  }

  if (req.method === 'GET') {
    const { blobs } = await store.list({ prefix: 'pending/' });
    const keys = blobs.map((b) => b.key).sort();
    const reports = [];
    for (const key of keys.slice(0, 500)) {
      const value = await store.get(key, { type: 'json' });
      if (value) reports.push({ key, ...value });
    }
    return json({ reports, more: keys.length > 500 });
  }
  if (req.method === 'POST') {
    const body = await req.json().catch(() => ({})) as { done?: unknown };
    const done = Array.isArray(body.done) ? body.done.filter((k): k is string => typeof k === 'string' && k.startsWith('pending/')).slice(0, 500) : [];
    for (const key of done) {
      const value = await store.get(key, { type: 'json' });
      if (value) await store.setJSON(key.replace(/^pending\//, 'done/'), value);
      await store.delete(key);
    }
    return json({ ok: true, moved: done.length });
  }
  return json({ error: 'GET or POST' }, 405);
};

export const config = { path: '/api/reports' };
