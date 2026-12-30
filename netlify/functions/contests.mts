// HUB-110-09: Inter-server contests & rankings (display-only, CDN-cached, host-attested submissions).
import { CDN_HEADERS } from '../lib/cdn.mts';
import { CONTEST_PREFIX, listContests, submitContestStanding, type CrossServerContestSummary } from '../lib/contests.mts';
import { authenticRequest, clientIp, hub, ipHash, json } from '../lib/hub.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import { cleanMachine } from '../lib/report.mts';

export default async (req: Request, context: { ip?: string } = {}) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  const now = new Date();
  const ip = clientIp(req, context);
  const ipKey = ipHash(ip || 'unknown');

  if (path === '/api/contests' && req.method === 'GET') {
    const contests = await listContests(store, now);
    return json({ contests }, 200, CDN_HEADERS('contests'));
  }

  if (path.startsWith('/api/contests/') && req.method === 'GET') {
    const contestId = path.slice('/api/contests/'.length).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{3,47}$/.test(contestId)) return json({ error: 'not-found' }, 404);
    const contest = (await store.get(`${CONTEST_PREFIX}${contestId}`, { type: 'json' })) as CrossServerContestSummary | null;
    if (!contest) return json({ error: 'not-found' }, 404);
    return json(contest, 200, CDN_HEADERS('contests'));
  }

  if (path === '/api/contests/submit' && req.method === 'POST') {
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

    const ipLim = await consumeRateLimit(store, `contests-1h/ip-${ipKey}`, 12, 3600_000, now);
    if (!ipLim.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(ipLim.retryAfterSeconds) });

    const res = await submitContestStanding(store, {
      contestId: typeof body.contestId === 'string' ? body.contestId : '',
      machine,
      serverCode: body.serverCode,
      metricLabel: (body.metricLabel as { en: string; vi: string }) ?? { en: 'Points', vi: 'Điểm' },
      displayScore: body.displayScore,
      badgeId: body.badgeId,
    }, now);

    if (!res.ok) return json({ error: res.error }, res.status);
    return json({ ok: true, contest: res.contest });
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/api/contests', '/api/contests/*'] };
