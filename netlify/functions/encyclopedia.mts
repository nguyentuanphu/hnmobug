// Per-Server Encyclopedia API & Web Page (/api/encyclopedia/:code, /wiki/:code).
import { readAuthenticatedAccount } from '../lib/accounts.mts';
import { CDN_HEADERS, purge } from '../lib/cdn.mts';
import { cleanShortCode, type DirectoryEntry } from '../lib/directory.mts';
import {
  ENCYCLOPEDIA_PREFIX,
  normalizeEncyclopediaPayload,
  readServerEncyclopedia,
  renderEncyclopediaHtml,
} from '../lib/encyclopedia.mts';
import { isLinkedTo, readHostLink } from '../lib/host-links.mts';
import { authenticRequest, hub, json } from '../lib/hub.mts';
import { cleanMachine } from '../lib/report.mts';

export default async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();

  if (path.startsWith('/wiki/') && req.method === 'GET') {
    const code = cleanShortCode(path.slice('/wiki/'.length));
    if (!code) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    const rec = await readServerEncyclopedia(store, code);
    if (!rec) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    return new Response(renderEncyclopediaHtml(rec), {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', ...CDN_HEADERS(`wiki-${code}`) },
    });
  }

  if (path.startsWith('/api/encyclopedia/')) {
    const code = cleanShortCode(path.slice('/api/encyclopedia/'.length));
    if (!code) return json({ error: 'not-found' }, 404);

    if (req.method === 'GET') {
      const rec = await readServerEncyclopedia(store, code);
      if (!rec) return json({ error: 'not-found' }, 404);
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const filterList = <T extends { nameEn: string; nameVi: string }>(arr: T[]) =>
        q ? arr.filter((x) => x.nameEn.toLowerCase().includes(q) || x.nameVi.toLowerCase().includes(q)) : arr;
      return json({
        ...rec,
        items: filterList(rec.items),
        monsters: filterList(rec.monsters),
        maps: filterList(rec.maps),
      }, 200, CDN_HEADERS(`encyclopedia-${code}`));
    }

    if (req.method === 'POST') {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body !== 'object') return json({ error: 'invalid-json' }, 400);
      const dir = (await store.get(`directory-codes/${code}`, { type: 'json' })) as DirectoryEntry | null;
      if (!dir?.machine) return json({ error: 'unknown-server' }, 404);

      const machine = cleanMachine(body.machine) ?? dir.machine;
      if (machine !== dir.machine) return json({ error: 'machine-mismatch' }, 403);
      const authReq = await authenticRequest(store, body, machine, cleanMachine(body.legacyMachine)).catch(() => null);
      if (!authReq) {
        const acc = await readAuthenticatedAccount(req, store).catch(() => null);
        const link = acc ? await readHostLink(store, dir.machine) : null;
        if (!acc || !isLinkedTo(link, acc.account.id)) {
          return json({ error: 'unauthorized' }, 401);
        }
      }

      const norm = normalizeEncyclopediaPayload(code, body);
      if (!norm.ok) return json({ error: norm.error }, 400);
      await store.setJSON(`${ENCYCLOPEDIA_PREFIX}${code}`, norm.record);
      await Promise.all([purge(`wiki-${code}`), purge(`encyclopedia-${code}`)]);
      return json({ ok: true, encyclopedia: norm.record });
    }
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/wiki/*', '/api/encyclopedia/*'] };
