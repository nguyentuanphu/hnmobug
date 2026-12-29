// POST /api/test-bots: receives 1 report per finished test bot run (never while running).
// Requires the same server proof as /api/statistics (autoErrorKey or hostLink receipt).
import { createHash, timingSafeEqual } from 'node:crypto';
import { isTestBotsEnabledForHost } from '../lib/features.mts';
import { verifyHostLinkReceiptProof } from '../lib/host-links.mts';
import { hub, json } from '../lib/hub.mts';
import { checkAutoErrorKey } from '../lib/shop.mts';
import { parseTestBotRunPayload, recordTestBotRun } from '../lib/test-bots.mts';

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

export default async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const raw = await req.text();
  const parsed = parseTestBotRunPayload(raw);
  if (!parsed.ok) {
    return json(
      parsed.field ? { error: parsed.error, field: parsed.field } : { error: parsed.error },
      parsed.status,
    );
  }

  const store = hub();
  const now = new Date();
  const { run } = parsed;
  const headerKey = req.headers.get('x-hnmo-auto-error-key');
  const suppliedKey = headerKey ?? run.autoErrorKey;

  const receiptProof = await verifyHostLinkReceiptProof(store, run.machine, run.receipt, now);
  const hasAutoKey = receiptProof.valid
    ? false
    : (mayForwardWithSetting(run.machine, suppliedKey) || await checkAutoErrorKey(store, run.machine, suppliedKey));

  if (!receiptProof.valid && !hasAutoKey) {
    return json({ error: 'proof_required' }, 401);
  }

  if (!(await isTestBotsEnabledForHost(store, run.machine))) {
    return json({ error: 'test_bots_disabled' }, 403);
  }

  const result = await recordTestBotRun(store, run);
  return json({ ok: true, ...result });
};

export const config = { path: '/api/test-bots' };
