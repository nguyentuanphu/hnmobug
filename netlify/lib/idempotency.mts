// Mutating API Idempotency-Key guard with SHA-256 payload hashing and bounded TTL caching.
import { createHash, timingSafeEqual } from 'node:crypto';
import { json, type Store } from './hub.mts';

export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const SCOPE_RE = /^[a-z0-9._-]{1,64}$/;

export interface IdempotencyRecord<T = unknown> {
  payloadHash: string;
  status: number;
  body: T;
  expiresAt: number;
}

export type ParsedIdempotencyKey =
  | { ok: true; key: string | null }
  | { ok: false; error: 'invalid_idempotency_key' };

/** Validates an Idempotency-Key header value (`1..128` safe ASCII chars). */
export function parseIdempotencyKey(value: unknown): ParsedIdempotencyKey {
  if (value === null || value === undefined) return { ok: true, key: null };
  if (typeof value !== 'string') return { ok: false, error: 'invalid_idempotency_key' };
  const trimmed = value.trim();
  if (!IDEMPOTENCY_KEY_RE.test(trimmed)) return { ok: false, error: 'invalid_idempotency_key' };
  return { ok: true, key: trimmed };
}

/** Extracts and validates `Idempotency-Key` from an incoming Request. */
export function extractIdempotencyKey(req: Request): { ok: true; key: string | null } | { ok: false; response: Response } {
  const raw = req.headers.get('idempotency-key');
  const parsed = parseIdempotencyKey(raw);
  if (!parsed.ok) return { ok: false, response: json({ error: parsed.error }, 400) };
  return parsed;
}

/** Returns the lowercase SHA-256 hex digest of the canonical request payload. */
export function hashIdempotencyPayload(payload: string | Uint8Array): string {
  return createHash('sha256').update(payload).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  return bufA.length === 32 && bufB.length === 32 && timingSafeEqual(bufA, bufB);
}

/**
 * Runs a mutating operation under `(scope, rawKey)` idempotency protection.
 * - Identical retry within TTL returns the cached response with `X-Idempotent-Replay: 1`.
 * - Reused key with a different payload returns `409 { error: 'idempotency_payload_mismatch' }`.
 * - Expired entries are evicted and re-executed cleanly.
 */
export async function runWithIdempotency<T>(
  store: Store,
  scope: string,
  rawKey: string,
  payload: string | Uint8Array,
  handler: () => Promise<{ status: number; body: T }>,
  options?: { ttlMs?: number; now?: Date },
): Promise<Response> {
  if (!SCOPE_RE.test(scope)) return json({ error: 'invalid_idempotency_scope' }, 400);
  const parsed = parseIdempotencyKey(rawKey);
  if (!parsed.ok || !parsed.key) return json({ error: 'invalid_idempotency_key' }, 400);

  const nowMs = (options?.now ?? new Date()).getTime();
  const ttlMs = options?.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
  const keyDigest = createHash('sha256').update(`${scope}\n${parsed.key}`, 'utf8').digest('hex').slice(0, 32);
  const storageKey = `idempotency/${scope}/${keyDigest}`;
  const payloadHash = hashIdempotencyPayload(payload);

  const existing = (await store.get(storageKey, { type: 'json' })) as IdempotencyRecord<T> | null;
  if (existing && typeof existing.expiresAt === 'number' && existing.expiresAt > nowMs) {
    if (typeof existing.payloadHash !== 'string' || !safeEqualHex(existing.payloadHash, payloadHash)) {
      return json({ error: 'idempotency_payload_mismatch' }, 409);
    }
    const res = json(existing.body, existing.status);
    res.headers.set('X-Idempotent-Replay', '1');
    return res;
  }

  const outcome = await handler();
  if (outcome.status < 500) {
    const record: IdempotencyRecord<T> = {
      payloadHash,
      status: outcome.status,
      body: outcome.body,
      expiresAt: nowMs + ttlMs,
    };
    await store.setJSON(storageKey, record);
  }
  return json(outcome.body, outcome.status);
}
