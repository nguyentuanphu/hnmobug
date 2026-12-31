// HUB-110-06: Player ratings & votes endpoints (Turnstile-protected, 30-day rotating salt, CDN-cached summary).
import { readAuthenticatedAccount } from '../lib/accounts.mts';
import { CDN_HEADERS } from '../lib/cdn.mts';
import { cleanShortCode } from '../lib/directory.mts';
import { isKillSwitchActive, readFeaturePolicy } from '../lib/features.mts';
import { clientIp, hub, ipHash, json } from '../lib/hub.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import { verifyTurnstile } from '../lib/turnstile.mts';
import {
  recomputeRatingSummary,
  submitServerVote,
  VOTE_SUMMARY_PREFIX,
  type ServerRatingSummary,
} from '../lib/votes.mts';

export default async (req: Request, context: { ip?: string } = {}) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  const now = new Date();
  const ip = clientIp(req, context);
  const ipKey = ipHash(ip || 'unknown');

  if (path.startsWith('/api/votes/') && req.method === 'GET') {
    const code = cleanShortCode(path.slice('/api/votes/'.length));
    if (!code) return json({ error: 'not-found' }, 404);
    const cached = (await store.get(`${VOTE_SUMMARY_PREFIX}${code}`, { type: 'json' })) as ServerRatingSummary | null;
    const summary = cached ?? (await recomputeRatingSummary(store, code, now));
    return json(summary, 200, CDN_HEADERS(`votes-${code}`));
  }

  if (path === '/api/votes' && req.method === 'POST') {
    const raw = await req.text();
    if (raw.length > 4096) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }

    const policy = await readFeaturePolicy(store).catch(() => null);
    if (policy && isKillSwitchActive(policy, 'directory')) {
      return json({ error: 'votes_disabled' }, 403);
    }

    const ipLim = await consumeRateLimit(store, `votes-1h/ip-${ipKey}`, 20, 3600_000, now);
    if (!ipLim.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(ipLim.retryAfterSeconds) });

    const auth = await readAuthenticatedAccount(req, store, now).catch(() => null);
    if (auth) {
      const accLim = await consumeRateLimit(store, `votes-1h/acc-${auth.account.id}`, 5, 3600_000, now);
      if (!accLim.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(accLim.retryAfterSeconds) });
    } else if (typeof body.voterSessionId === 'string' && body.voterSessionId.trim()) {
      const vLim = await consumeRateLimit(store, `votes-1h/voter-${ipHash(body.voterSessionId.trim())}`, 5, 3600_000, now);
      if (!vLim.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(vLim.retryAfterSeconds) });
    }

    const turnstile = await verifyTurnstile(store, body.challengeToken, 'server_vote', url.hostname, ip, now);
    if (!turnstile.ok) return json({ error: turnstile.reason ?? 'bot-check-failed' }, 403);

    const voterIdentity = typeof body.voterSessionId === 'string' && body.voterSessionId.trim()
      ? body.voterSessionId.trim()
      : ip || 'unknown';
    const result = await submitServerVote(store, {
      serverCode: body.serverCode,
      stars: body.stars,
      comment: body.comment,
      voterIdentity,
    }, now);

    if (!result.ok) return json({ error: result.error }, result.status);
    return json({
      ok: true,
      edited: result.edited,
      voteId: result.vote.voteId,
      summary: result.summary,
    });
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/api/votes', '/api/votes/*'] };
