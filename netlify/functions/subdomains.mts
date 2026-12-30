// HUB-110-02: Path-first /s/<slug> claim, availability check, and 30-day cooldown release.
import { hubSiteOrigin } from '../lib/accounts.mts';
import { cleanShortCode } from '../lib/directory.mts';
import { authenticRequest, clientIp, hub, ipHash, json } from '../lib/hub.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import { cleanMachine } from '../lib/report.mts';
import {
  claimSubdomain,
  cleanSlug,
  evaluateSlugClaim,
  releaseSubdomainForMachine,
  SUBDOMAIN_PREFIX,
  type ServerSubdomainRecord,
} from '../lib/subdomains.mts';

export default async (req: Request, context: { ip?: string } = {}) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  const now = new Date();
  const origin = hubSiteOrigin(req);
  const ip = clientIp(req, context);
  const ipKey = ipHash(ip || 'unknown');

  if (path === '/api/subdomains/check' && req.method === 'GET') {
    const slug = url.searchParams.get('slug');
    const machine = cleanMachine(url.searchParams.get('machine')) ?? 'anonymous';
    const check = await evaluateSlugClaim(store, slug, machine, now);
    return json(check, check.ok ? 200 : 400);
  }

  if (path.startsWith('/api/subdomains/') && req.method === 'GET') {
    const slug = cleanSlug(path.slice('/api/subdomains/'.length));
    if (!slug) return json({ error: 'not-found' }, 404);
    const rec = (await store.get(`${SUBDOMAIN_PREFIX}${slug}`, { type: 'json' })) as ServerSubdomainRecord | null;
    if (!rec || rec.status === 'released' || rec.status === 'suspended') {
      return json({ error: 'not-found' }, 404);
    }
    return json({
      slug: rec.slug,
      addressForm: rec.addressForm,
      fqdn: rec.fqdn,
      pathUrl: `${origin}/s/${rec.slug}`,
      code: rec.code,
      status: rec.status,
      verifiedAt: rec.verifiedAt,
      updatedAt: rec.updatedAt,
    });
  }

  if (path === '/api/subdomains' && (req.method === 'POST' || req.method === 'DELETE')) {
    const raw = await req.text();
    if (raw.length > 8192) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }

    const machine = cleanMachine(body.machine);
    if (!machine) return json({ error: 'machine' }, 400);
    const legacy = cleanMachine(body.legacyMachine);
    const authReq = await authenticRequest(store, body, machine, legacy);
    if (!authReq) return json({ error: 'unknown-request' }, 404);

    if (req.method === 'DELETE') {
      const rel = await releaseSubdomainForMachine(store, machine, now);
      return json({ ok: true, released: rel.released, slug: rel.slug });
    }

    const hourIp = await consumeRateLimit(store, `sub-1h/ip-${ipKey}`, 10, 3600_000, now);
    if (!hourIp.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(hourIp.retryAfterSeconds) });

    const code = cleanShortCode(body.code);
    const slug = typeof body.slug === 'string' ? body.slug : '';
    const targetConnectUrl = typeof body.targetConnectUrl === 'string' ? body.targetConnectUrl : '';
    if (!code || !slug || !targetConnectUrl) return json({ error: 'invalid-subdomain-request' }, 400);

    const saved = await claimSubdomain(store, { machine, code, slug, targetConnectUrl }, now);
    if (!saved.ok) return json({ error: saved.error }, saved.status);

    return json({
      ok: true,
      slug: saved.record.slug,
      addressForm: saved.record.addressForm,
      fqdn: saved.record.fqdn,
      pathUrl: `${origin}/s/${saved.record.slug}`,
      status: saved.record.status,
      ...(saved.record.lookalikeReasons ? { lookalikeReasons: saved.record.lookalikeReasons } : {}),
    });
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/api/subdomains', '/api/subdomains/*'] };
