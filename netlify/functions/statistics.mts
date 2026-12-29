// POST /api/statistics: receives 48-hour totals-only server statistics reports.
// Requires caller proof matching `machine`: host autoErrorKey (header X-HNMO-Auto-Error-Key or body.autoErrorKey)
// OR a validly signed hostLink receipt matching `machine`.
// No player names or player IPs are accepted or stored. Rejects unknown fields (400) and >64KB payloads (413).
import { createHash, timingSafeEqual } from 'node:crypto';
import { verifyHostLinkReceiptProof } from '../lib/host-links.mts';
import { clientIp, hub, ipHash, json, methodNotAllowed, requireJsonContentType } from '../lib/hub.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import { checkAutoErrorKey } from '../lib/shop.mts';
import { parseStatisticsPayload, recordStatisticsReport } from '../lib/statistics.mts';

function mayForwardWithSetting(machine: string, supplied: unknown): boolean {
  if (typeof supplied !== 'string' || supplied.length < 32 || supplied.length > 256) return false;
  try {
    const keys = JSON.parse(process.env.AUTO_ERROR_FORWARD_KEYS ?? '{}') as Record<string, unknown>;
    const expected = keys?.[machine];
    if (typeof expected !== 'string' || expected.length < 32) return false;
    const digest = (secret: string) => createHash('sha256').update(secret).digest();
    return timingSafeEqual(digest(expected), digest(supplied));
  } catch { return false; }
}

export default async (req: Request, context: { ip?: string } = {}) => {
  if (req.method !== 'POST') return methodNotAllowed('POST', 'POST only');
  const ctErr = requireJsonContentType(req);
  if (ctErr) return ctErr;
  const store = hub();
  const now = new Date();
  const ip = clientIp(req, context);
  const rate = await consumeRateLimit(store, `statistics/ip-${ipHash(ip || 'unknown')}`, 60, 15 * 60_000, now);
  if (!rate.allowed) {
    return json({ error: 'rate_limited' }, 429, { 'Retry-After': String(rate.retryAfterSeconds) });
  }
  const raw = await req.text();
  const parsed = parseStatisticsPayload(raw, now);
  if (!parsed.ok) {
    return json(
      parsed.field ? { error: parsed.error, field: parsed.field } : { error: parsed.error },
      parsed.status,
    );
  }

  const { report } = parsed;
  const headerKey = req.headers.get('x-hnmo-auto-error-key');
  const suppliedKey = headerKey ?? report.autoErrorKey;

  const receiptProof = await verifyHostLinkReceiptProof(store, report.machine, report.receipt, now);
  const hasAutoKey = receiptProof.valid
    ? false
    : (mayForwardWithSetting(report.machine, suppliedKey) || await checkAutoErrorKey(store, report.machine, suppliedKey));

  if (!receiptProof.valid && !hasAutoKey) {
    return json({ error: 'proof_required' }, 401);
  }

  const result = await recordStatisticsReport(store, report, now);
  return json({ ok: true, ...result });
};

export const config = { path: '/api/statistics' };
