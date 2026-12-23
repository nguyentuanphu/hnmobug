// Netlify Function: POST /api/reachability (1.0.9 C1 "Kiểm tra từ Internet").
// Runs ONLY on a signed Ed25519 Hub host-link receipt (`HNMO-HOST-LINK-V1\n`), probes ONLY the verified
// requester IP on HNMO public realm ports + optional HTTPS domain, and persists ZERO IPs or results.
import { sydneyDay } from '../lib/day.mts';
import { readHostLinkStatus, verifyHostLinkReceiptProof } from '../lib/host-links.mts';
import { hub, ipHash, json } from '../lib/hub.mts';
import { resolveHubLinkKey } from '../lib/hub-keys.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import {
  parseReachabilityRequest,
  resolveRequesterIp,
  runReachabilityCheck,
  type ReachabilityDeps,
} from '../lib/reachability.mts';
import { cleanMachine } from '../lib/report.mts';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer',
} as const;

const MAX_BODY_BYTES = 8192;
const IP_LIMIT_15M = 12;
const IP_LIMIT_DAY = 40;
const HOST_LIMIT_15M = 10;
const HOST_LIMIT_DAY = 30;
const WINDOW_15M_MS = 15 * 60_000;
const WINDOW_DAY_MS = 24 * 3600_000;

export async function handleReachability(
  req: Request,
  context: { ip?: string } = {},
  deps: ReachabilityDeps = {},
): Promise<Response> {
  if (req.method !== 'POST') {
    return json({ error: 'POST only' }, 405, NO_STORE_HEADERS);
  }

  const requester = resolveRequesterIp(req, context);
  if (!requester.ok) {
    return json({ error: requester.error }, 400, NO_STORE_HEADERS);
  }

  const store = hub();
  const now = deps.now ? deps.now() : new Date();
  const day = sydneyDay(now);
  const ipKey = ipHash(requester.ip);

  const ipShort = await consumeRateLimit(store, `reach-15m/ip-${ipKey}`, IP_LIMIT_15M, WINDOW_15M_MS, now);
  if (!ipShort.allowed) {
    return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(ipShort.retryAfterSeconds) });
  }
  const ipDay = await consumeRateLimit(store, `reach-day-${day}/ip-${ipKey}`, IP_LIMIT_DAY, WINDOW_DAY_MS, now);
  if (!ipDay.allowed) {
    return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(ipDay.retryAfterSeconds) });
  }

  const raw = await req.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
    return json({ error: 'too-big' }, 413, NO_STORE_HEADERS);
  }
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return json({ error: 'invalid-json' }, 400, NO_STORE_HEADERS);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: 'invalid-json' }, 400, NO_STORE_HEADERS);
  }

  const machine = cleanMachine(body.machine);
  if (!machine) {
    return json({ error: 'invalid-machine' }, 400, NO_STORE_HEADERS);
  }

  const hubLinkKey = await resolveHubLinkKey(store);
  if (!hubLinkKey) {
    return json({ error: 'host-link-unavailable' }, 503, NO_STORE_HEADERS);
  }

  const receiptProof = await verifyHostLinkReceiptProof(store, machine, body.receipt ?? body.hostLink, now);
  if (!receiptProof.valid) {
    return json({ error: 'proof-required' }, 401, NO_STORE_HEADERS);
  }

  const status = await readHostLinkStatus(store, machine);
  const missingForReceipt = !status.exists;
  const wrongAccountForReceipt =
    status.exists && Boolean(status.accountId) && receiptProof.claims.accountId !== status.accountId;
  const staleRev = status.rev !== null && receiptProof.claims.rev < status.rev;
  const active = status.active && !staleRev && !wrongAccountForReceipt && !missingForReceipt;
  const revoked = status.revoked || staleRev || wrongAccountForReceipt || missingForReceipt;
  if (!active || revoked) {
    const reason =
      status.reason ??
      (missingForReceipt
        ? 'not-linked'
        : wrongAccountForReceipt
          ? 'account-deleted'
          : staleRev
            ? 'superseded'
            : 'link-revoked');
    return json({ error: reason }, 403, NO_STORE_HEADERS);
  }

  // Enforce per-host rate limits ONLY after verifying Ed25519 receipt so unauthenticated callers cannot exhaust host quota.
  const hostShort = await consumeRateLimit(store, `reach-15m/m-${machine}`, HOST_LIMIT_15M, WINDOW_15M_MS, now);
  if (!hostShort.allowed) {
    return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(hostShort.retryAfterSeconds) });
  }
  const hostDay = await consumeRateLimit(store, `reach-day-${day}/m-${machine}`, HOST_LIMIT_DAY, WINDOW_DAY_MS, now);
  if (!hostDay.allowed) {
    return json({ error: 'limit' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(hostDay.retryAfterSeconds) });
  }

  const parsedInput = parseReachabilityRequest(body);
  if (!parsedInput.ok) {
    return json({ error: parsedInput.error }, 400, NO_STORE_HEADERS);
  }

  const outcome = await runReachabilityCheck(parsedInput.value, machine, requester.ip, deps);
  if (!outcome.ok) {
    return json(
      {
        error: outcome.error,
        ...(outcome.detailEn ? { detailEn: outcome.detailEn } : {}),
        ...(outcome.detailVi ? { detailVi: outcome.detailVi } : {}),
      },
      outcome.status,
      NO_STORE_HEADERS,
    );
  }

  return json(outcome.report, 200, NO_STORE_HEADERS);
}

export default async (req: Request, context: { ip?: string } = {}) => handleReachability(req, context);

export const config = { path: '/api/reachability' };
