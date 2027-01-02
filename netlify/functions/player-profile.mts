// HUB-110-12: HNMO Player Showcase Profile (/p/<handle>, /api/player-profile/*, DEFAULT OFF).
import { accountEmail, passesAccountCsrf, readAuthenticatedAccount } from '../lib/accounts.mts';
import { clientIp, hub, ipHash, json } from '../lib/hub.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import {
  erasePlayerProfile,
  normalizeHandle,
  PLAYER_PROFILE_ACCOUNT_PREFIX,
  PLAYER_PROFILE_PREFIX,
  readPlayerProfileConfig,
  renderPlayerProfileHtml,
  toPublicPlayerProfile,
  upsertPlayerProfile,
  type PlayerProfileRecord,
} from '../lib/player-profile.mts';

export default async (req: Request, context: { ip?: string } = {}): Promise<Response> => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  const cfg = await readPlayerProfileConfig(store);

  if (!cfg.enabled) {
    if (path.startsWith('/p/')) {
      return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    return json({ error: 'player_profile_disabled', enabled: false }, 403);
  }

  if (path.startsWith('/p/') && req.method === 'GET') {
    const handle = normalizeHandle(path.slice('/p/'.length));
    if (!handle) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    const record = (await store.get(`${PLAYER_PROFILE_PREFIX}${handle}`, { type: 'json' })) as PlayerProfileRecord | null;
    const pub = toPublicPlayerProfile(record);
    if (!pub) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    return new Response(renderPlayerProfileHtml(pub), {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  if (path === '/api/player-profile/me' || path === '/api/player-profile/me/export') {
    if (req.method === 'GET') {
      const auth = await readAuthenticatedAccount(req, store);
      if (!auth) return json({ error: 'sign-in-required' }, 401);
      const handle = (await store.get(`${PLAYER_PROFILE_ACCOUNT_PREFIX}${auth.account.id}`, { type: 'text' })) as string | null;
      const record = handle ? (await store.get(`${PLAYER_PROFILE_PREFIX}${handle}`, { type: 'json' })) as PlayerProfileRecord | null : null;
      if (!record) return json({ error: 'not-found' }, 404);
      const isExport = path.endsWith('/export');
      return json(record, 200, isExport ? { 'Content-Disposition': 'attachment; filename="hnmo-profile.json"' } : undefined);
    }
    if (path === '/api/player-profile/me' && req.method === 'DELETE') {
      if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
      const auth = await readAuthenticatedAccount(req, store);
      if (!auth) return json({ error: 'sign-in-required' }, 401);
      const erased = await erasePlayerProfile(store, auth.account.id);
      return json({ ok: true, erased });
    }
  }

  if (path === '/api/player-profile' && req.method === 'POST') {
    if (!passesAccountCsrf(req)) return json({ error: 'csrf' }, 403);
    const auth = await readAuthenticatedAccount(req, store);
    if (!auth) return json({ error: 'sign-in-required' }, 401);
    const ip = clientIp(req, context) || '';
    const ipKey = ipHash(ip || 'unknown');
    const [ipLim, acctLim] = await Promise.all([
      consumeRateLimit(store, `player-profile-1h/ip-${ipKey}`, 20, 3600_000),
      consumeRateLimit(store, `player-profile-1h/acc-${auth.account.id}`, 20, 3600_000),
    ]);
    if (!ipLim.allowed) return json({ error: 'rate-limited' }, 429, { 'Retry-After': String(ipLim.retryAfterSeconds) });
    if (!acctLim.allowed) return json({ error: 'rate-limited' }, 429, { 'Retry-After': String(acctLim.retryAfterSeconds) });
    const raw = await req.text();
    if (Buffer.byteLength(raw, 'utf8') > 16384) return json({ error: 'payload-too-large' }, 413);
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }
    if (!body || typeof body !== 'object') return json({ error: 'invalid-json' }, 400);
    const res = await upsertPlayerProfile(store, {
      accountId: auth.account.id,
      email: accountEmail(auth.account) ?? '',
      ip,
      handle: typeof body.handle === 'string' ? body.handle : '',
      visibility: body.visibility,
      serverName: body.serverName,
      serverCode: body.serverCode,
      season: body.season,
      badges: body.badges,
      milestones: body.milestones,
    });
    if (!res.ok) return json({ error: res.error }, res.status);
    return json({ ok: true, profile: toPublicPlayerProfile(res.record) });
  }

  if (path.startsWith('/api/player-profile/') && req.method === 'GET') {
    const handle = normalizeHandle(path.slice('/api/player-profile/'.length));
    if (!handle) return json({ error: 'not-found' }, 404);
    const record = (await store.get(`${PLAYER_PROFILE_PREFIX}${handle}`, { type: 'json' })) as PlayerProfileRecord | null;
    const pub = toPublicPlayerProfile(record);
    if (!pub) return json({ error: 'not-found' }, 404);
    return json(pub);
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/p/*', '/api/player-profile', '/api/player-profile/*'] };
