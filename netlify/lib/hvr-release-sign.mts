// Dedicated HVR (HNMO VPS Remote) release signing helpers: POST /api/hvr/release-sign.
// Authenticated strictly with GitHub Actions OIDC (`nguyentuanphu/dktx`, environment `hvr-release`),
// signing solely `hvr-manifest` payloads with the hub's separate HVR Ed25519 key (`keys/hvr` or env override).
import { createHash, randomBytes, sign as edSign } from 'node:crypto';
import { extractBearerJwt, verifyGithubOidcToken } from './github-oidc.mts';
import { clientIp, ipHash, json, type Store } from './hub.mts';
import { HVR_SIGN_DOMAIN, hvrManifestProblem, readHvrLatest, resolveHvrSigningKey } from './hvr-latest.mts';
import { TAG } from './latest-state.mts';
import { LOCKOUT_SECONDS, MAX_BAD } from './publish-release.mts';
import { isBase64, LOG_KEEP, MAX_PAYLOAD } from './release-sign.mts';

export const HVR_SIGN_LOG = 'hvr-release-sign-log/';
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

export interface HvrSignNote {
  at: string;
  tag: string;
  kind: 'hvr-manifest';
  sha256: string;
  ip: string;
}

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

/**
 * Authenticates HVR CI routes (`release-sign` / `publish`) solely via GitHub Actions OIDC (`nguyentuanphu/dktx`),
 * enforcing per-IP bad-request lockouts and JSON size limits. Legacy `HVR_PUBLISH_KEY` HMAC is never accepted.
 */
export async function authorizeHvrOidcRequest(
  req: Request,
  context: { ip?: string },
  store: Store,
  route: 'release-sign' | 'publish',
  now: Date,
): Promise<
  | { ok: true; ip: string; body: Record<string, unknown> }
  | { ok: false; response: Response }
> {
  if (req.method !== 'POST') {
    return { ok: false, response: json({ error: 'POST only' }, 405, NO_STORE_HEADERS) };
  }
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const ip = clientIp(req, context);
  const lockBucket = route === 'release-sign' ? 'hvr-release-sign' : 'hvr-publish';
  const ipScope = route === 'release-sign' ? 'hvr-release-sign' : 'publish-hvr';
  const lockKey = `limits/${lockBucket}/${Math.floor(nowSeconds / LOCKOUT_SECONDS)}/${ipHash(`${ipScope}|${ip}`)}`;
  if (Number((await store.get(lockKey)) ?? 0) >= MAX_BAD) {
    return {
      ok: false,
      response: json({ error: 'refused' }, 429, { ...NO_STORE_HEADERS, 'Retry-After': String(LOCKOUT_SECONDS) }),
    };
  }
  const bad = async (): Promise<{ ok: false; response: Response }> => {
    await store.set(lockKey, String(Number((await store.get(lockKey)) ?? 0) + 1));
    return { ok: false, response: json({ error: 'refused' }, 403, NO_STORE_HEADERS) };
  };

  const bearer = extractBearerJwt(req);
  if (!bearer.present || !bearer.token) return await bad();

  const verified = await verifyGithubOidcToken(bearer.token, store, 'dktx', route, { now });
  if (!verified.ok) return await bad();

  const maxBodyChars = route === 'release-sign' ? Math.ceil(MAX_PAYLOAD / 3) * 4 + 2000 : 2000;
  let body: Record<string, unknown> | null = null;
  try {
    const text = await req.text();
    if (text.length > maxBodyChars) {
      return { ok: false, response: json({ error: 'too-large' }, 413, NO_STORE_HEADERS) };
    }
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = null;
  }
  if (!body) {
    return { ok: false, response: json({ error: 'invalid-request' }, 400, NO_STORE_HEADERS) };
  }
  return { ok: true, ip, body };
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
  const auth = await authorizeHvrOidcRequest(req, context, store, 'release-sign', now);
  if (!auth.ok) return auth.response;

  const { ip, body } = auth;
  const tag = typeof body.tag === 'string' ? body.tag : '';
  const kind = typeof body.kind === 'string' ? body.kind : '';
  const payload = typeof body.payload === 'string' ? body.payload : '';
  if (!TAG.test(tag) || tag.length > 40 || kind !== 'hvr-manifest' || !payload || !isBase64(payload)) {
    return json({ error: 'invalid-request' }, 400, NO_STORE_HEADERS);
  }

  const bytes = Buffer.from(payload, 'base64');
  const payloadSha256 = createHash('sha256').update(bytes).digest('hex');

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
