// Dedicated HVR (HNMO VPS Remote) release signing helpers: POST /api/hvr/release-sign.
// Authenticated strictly with HVR_PUBLISH_KEY (HMAC-SHA256 over "hvr-sign\n<tag>\n<kind>\n<sha256>\n<unix seconds>"),
// signing solely `hvr-manifest` payloads with the hub's separate HVR Ed25519 key (`HUB_HVR_SIGNING_PRIVATE_KEY_PEM`).
import { createHash, createHmac, randomBytes, sign as edSign, timingSafeEqual } from 'node:crypto';
import { clientIp, ipHash, json, type Store } from './hub.mts';
import { resolveHvrPublishKey } from './hub-keys.mts';
import { HVR_SIGN_DOMAIN, hvrManifestProblem, readHvrLatest, resolveHvrSigningKey } from './hvr-latest.mts';
import { TAG } from './latest-state.mts';
import { LOCKOUT_SECONDS, MAX_BAD, WINDOW_SECONDS } from './publish-release.mts';
import { isBase64, LOG_KEEP, MAX_PAYLOAD } from './release-sign.mts';

export const HVR_SIGN_LOG = 'hvr-release-sign-log/';
const HVR_SIGN_USED = 'hvr-release-sign-used/';
const MIN_KEY_LENGTH = 32;
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

export interface HvrSignNote {
  at: string;
  tag: string;
  kind: 'hvr-manifest';
  sha256: string;
  ip: string;
}

/**
 * Loads `HVR_PUBLISH_KEY` from env (if set) or HKDF-wrapped Blob `keys/hvr-publish` and fails closed
 * if missing, shorter than 32 characters, or identical to HNMO's `RELEASE_PUBLISH_KEY` / hub secrets.
 */
export async function resolveHvrPublishSecret(
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const resolved = await resolveHvrPublishKey(store, env);
  return resolved?.secret ?? null;
}

/**
 * Synchronous env-only helper retained for explicit env validation.
 */
export function hvrPublishSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const secret = (env.HVR_PUBLISH_KEY || '').trim();
  if (secret.length < MIN_KEY_LENGTH) return null;
  const hnmoSecret = (env.RELEASE_PUBLISH_KEY || '').trim();
  if (
    hnmoSecret &&
    secret.length === hnmoSecret.length &&
    timingSafeEqual(Buffer.from(secret, 'utf8'), Buffer.from(hnmoSecret, 'utf8'))
  ) {
    return null;
  }
  return secret;
}

export const hvrSignMessage = (tag: string, kind: string, payloadSha256: string, timestamp: string): string =>
  `hvr-sign\n${tag}\n${kind}\n${payloadSha256}\n${timestamp}`;

export const hvrSignRequestSignature = (
  key: string,
  tag: string,
  kind: string,
  payloadSha256: string,
  timestamp: string,
): string => createHmac('sha256', key).update(hvrSignMessage(tag, kind, payloadSha256, timestamp)).digest('hex');

export async function hvrSignNotes(store: Store, count = 20): Promise<HvrSignNote[]> {
  const keys = (await store.list({ prefix: HVR_SIGN_LOG })).blobs.map((b) => b.key).sort().reverse().slice(0, count);
  const notes = await Promise.all(keys.map((k) => store.get(k, { type: 'json' }) as Promise<HvrSignNote | null>));
  return notes.filter((n): n is HvrSignNote => n !== null);
}

async function noteHvrSign(store: Store, entry: HvrSignNote): Promise<void> {
  await store.setJSON(`${HVR_SIGN_LOG}${entry.at}-${randomBytes(4).toString('hex')}`, entry);
  const keys = (await store.list({ prefix: HVR_SIGN_LOG })).blobs.map((b) => b.key).sort();
  for (const key of keys.slice(0, Math.max(0, keys.length - LOG_KEEP))) await store.delete(key);
}

function hvrPayloadProblem(bytes: Buffer, tag: string): string | null {
  const domain = Buffer.from(HVR_SIGN_DOMAIN, 'utf8');
  if (!bytes.subarray(0, domain.length).equals(domain)) return 'no-hvr-domain';
  const body = bytes.subarray(domain.length);
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return 'bom';
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    return 'not-json';
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'not-json';
  return hvrManifestProblem(value as Record<string, unknown>, tag);
}

export async function hvrReleaseSign(
  req: Request,
  context: { ip?: string },
  store: Store,
  now = new Date(Date.now()),
): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405, NO_STORE_HEADERS);
  const secret = await resolveHvrPublishSecret(store);
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const ip = clientIp(req, context);
  const lockKey = `limits/hvr-release-sign/${Math.floor(nowSeconds / LOCKOUT_SECONDS)}/${ipHash(ip || 'unknown')}`;
  if (Number((await store.get(lockKey)) ?? 0) >= MAX_BAD) {
    return json({ error: 'refused' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(LOCKOUT_SECONDS) });
  }
  const bad = async (): Promise<Response> => {
    await store.set(lockKey, String(Number((await store.get(lockKey)) ?? 0) + 1));
    return json({ error: 'refused' }, 403, NO_STORE_HEADERS);
  };

  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.length > Math.ceil(MAX_PAYLOAD / 3) * 4 + 2000) return await bad();
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return await bad();
  }
  if (!body || typeof body !== 'object') return await bad();

  const tag = typeof body.tag === 'string' ? body.tag : '';
  const kind = typeof body.kind === 'string' ? body.kind : '';
  const payload = typeof body.payload === 'string' ? body.payload : '';
  const stamp = typeof body.timestamp === 'number' || typeof body.timestamp === 'string' ? String(body.timestamp) : '';
  const signature = typeof body.signature === 'string' ? body.signature.toLowerCase() : '';
  if (
    !secret ||
    !TAG.test(tag) ||
    tag.length > 40 ||
    kind !== 'hvr-manifest' ||
    !payload ||
    !isBase64(payload) ||
    !/^\d{1,12}$/.test(stamp) ||
    !/^[0-9a-f]{64}$/.test(signature)
  ) {
    return await bad();
  }

  const bytes = Buffer.from(payload, 'base64');
  const payloadSha256 = createHash('sha256').update(bytes).digest('hex');
  const expected = Buffer.from(hvrSignRequestSignature(secret, tag, kind, payloadSha256, stamp), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return await bad();

  if (Math.abs(nowSeconds - Number(stamp)) > WINDOW_SECONDS) return await bad();
  const used = `${HVR_SIGN_USED}${createHash('sha256').update(signature).digest('hex').slice(0, 32)}`;
  const seen = (await store.get(used, { type: 'json' })) as { until: number } | null;
  if (seen && seen.until > nowSeconds) return await bad();
  const claim = { until: nowSeconds + 2 * WINDOW_SECONDS };
  if (seen) await store.setJSON(used, claim);
  else if (!(await store.setJSON(used, claim, { onlyIfNew: true })).modified) return await bad();
  for (const blob of (await store.list({ prefix: HVR_SIGN_USED })).blobs) {
    if (blob.key === used) continue;
    const old = (await store.get(blob.key, { type: 'json' })) as { until: number } | null;
    if (!old || old.until <= nowSeconds) await store.delete(blob.key);
  }

  if ((await readHvrLatest(store))?.frozen) return json({ error: 'held' }, 409, NO_STORE_HEADERS);
  if (bytes.length > MAX_PAYLOAD) return json({ error: 'too-large' }, 413, NO_STORE_HEADERS);

  const problem = hvrPayloadProblem(bytes, tag);
  if (problem) return json({ error: 'invalid-payload', reason: problem }, 400, NO_STORE_HEADERS);

  const key = await resolveHvrSigningKey(store);
  if (!key) return json({ error: 'no_hvr_release_key' }, 503, NO_STORE_HEADERS);

  const doc = JSON.parse(bytes.subarray(Buffer.byteLength(HVR_SIGN_DOMAIN, 'utf8')).toString('utf8')) as { keyId: string };
  if (doc.keyId.toLowerCase() !== key.keyId.toLowerCase()) {
    return json({ error: 'invalid-payload', reason: 'key-mismatch' }, 400, NO_STORE_HEADERS);
  }

  const signed = edSign(null, bytes, key.privateKey);
  await noteHvrSign(store, { at: now.toISOString(), tag, kind: 'hvr-manifest', sha256: payloadSha256, ip });
  return json({ signature: signed.toString('base64'), keyId: key.keyId }, 200, NO_STORE_HEADERS);
}
