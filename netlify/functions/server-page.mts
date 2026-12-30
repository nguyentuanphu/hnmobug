// HUB-110-03: Dedicated server page (/s/<slug>), snapshot publish, and self-service ranking opt-out.
import { hubSiteOrigin } from '../lib/accounts.mts';
import { CDN_HEADERS } from '../lib/cdn.mts';
import { notFoundPage } from '../lib/console-page.mts';
import { cleanShortCode } from '../lib/directory.mts';
import { authenticRequest, clientIp, hub, ipHash, json } from '../lib/hub.mts';
import { normalizeSeasons } from '../lib/keys.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import { cleanMachine } from '../lib/report.mts';
import {
  publishServerPageSnapshot,
  renderRankingOptOutHtml,
  renderServerPageHtml,
  resolveServerPageVerification,
  SERVER_PAGE_PREFIX,
  setRankingOptOut,
  type ServerPageSnapshotV1,
} from '../lib/server-page.mts';
import { cleanSlug, SUBDOMAIN_PREFIX, type ServerSubdomainRecord } from '../lib/subdomains.mts';

const html = (body: string, status = 200, extraHeaders?: Record<string, string>) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders,
    },
  });

export default async (req: Request, context: { ip?: string } = {}) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  const now = new Date();
  const origin = hubSiteOrigin(req);
  const ip = clientIp(req, context);
  const ipKey = ipHash(ip || 'unknown');

  if (path.startsWith('/s/') && req.method === 'GET') {
    const rest = path.slice(3).replace(/\/+$/, '');
    if (rest.endsWith('/ranking-opt-out')) {
      const slug = cleanSlug(rest.slice(0, -'/ranking-opt-out'.length));
      if (!slug) return html(notFoundPage(), 404);
      return html(renderRankingOptOutHtml(slug));
    }
    const slug = cleanSlug(rest);
    if (!slug) return html(notFoundPage(), 404);
    const snap = (await store.get(`${SERVER_PAGE_PREFIX}${slug}`, { type: 'json' })) as ServerPageSnapshotV1 | null;
    if (!snap) return html(notFoundPage(), 404);
    const ver = await resolveServerPageVerification(store, snap.code, now);
    return html(renderServerPageHtml(snap, ver), 200, CDN_HEADERS(`server-page-${slug}`));
  }

  if (path === '/api/server-page' && req.method === 'POST') {
    const raw = await req.text();
    if (raw.length > 65_536) return json({ error: 'too-big' }, 413);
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

    const ipLim = await consumeRateLimit(store, `sp-1h/ip-${ipKey}`, 10, 3600_000, now);
    if (!ipLim.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(ipLim.retryAfterSeconds) });

    const saved = await publishServerPageSnapshot(store, machine, body, origin, now);
    if (!saved.ok) return json({ error: saved.error }, saved.status);
    return json({ ok: true, slug: saved.snapshot.slug, publishedAt: saved.snapshot.publishedAt });
  }

  if (path === '/api/server-page/ranking-opt-out' && req.method === 'POST') {
    const ipLim = await consumeRateLimit(store, `sp-optout-1h/ip-${ipKey}`, 20, 3600_000, now);
    if (!ipLim.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(ipLim.retryAfterSeconds) });

    let body: Record<string, unknown> = {};
    const ctype = req.headers.get('content-type') ?? '';
    if (ctype.includes('application/x-www-form-urlencoded')) {
      const form = new URLSearchParams(await req.text());
      body = Object.fromEntries(form.entries());
    } else {
      try {
        body = JSON.parse(await req.text()) as Record<string, unknown>;
      } catch {
        return json({ error: 'invalid-json' }, 400);
      }
    }

    const slug = cleanSlug(body.slug);
    let serverCode = cleanShortCode(body.serverCode);
    if (!serverCode && slug) {
      const sub = (await store.get(`${SUBDOMAIN_PREFIX}${slug}`, { type: 'json' })) as ServerSubdomainRecord | null;
      serverCode = sub?.code ?? null;
    }
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 24) : '';
    const realm = normalizeSeasons([body.realm])[0] ?? 's6';
    const optOut = body.action !== 'opt-in';
    if (!serverCode || !displayName) return json({ error: 'invalid-opt-out' }, 400);

    const res = await setRankingOptOut(store, { serverCode, slug, realm, displayName, optOut });
    return json({ ok: res.ok, optOut, hash: res.hash });
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/s/*', '/api/server-page', '/api/server-page/*'] };
