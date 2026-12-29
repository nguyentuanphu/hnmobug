// Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256) using Node's built-in node:crypto.
// Keys come from VAPID_* env vars when set; otherwise the hub creates its own key pair once and
// keeps it in the hub store, so push works on Netlify with no setup by the owner.
import { createCipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';
import { isUnsafeNonLoopbackHost } from './directory.mts';
import { hasProtoPollutionKey, listJson, type Store } from './hub.mts';

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PushSubscriptionRecord {
  id: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  label: string;
  addedAt: string;
  lastSuccessAt?: string;
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

export interface PushSendResult {
  configured: boolean;
  sent: number;
  removed: number;
  failed: number;
}

const b64u = (buf: Buffer): string => buf.toString('base64url');
const unb64u = (str: string): Buffer => Buffer.from(str, 'base64url');

/** Reads VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT from env; returns null if any is missing/invalid. */
export function vapidConfig(env: Record<string, string | undefined> = process.env): VapidConfig | null {
  const publicKey = (env.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = (env.VAPID_PRIVATE_KEY ?? '').trim();
  const subject = (env.VAPID_SUBJECT ?? '').trim();
  if (!publicKey || !privateKey || !subject) return null;
  try {
    const pub = unb64u(publicKey);
    const priv = unb64u(privateKey);
    if (pub.length !== 65 || pub[0] !== 0x04 || priv.length !== 32) return null;
    if (!subject.startsWith('mailto:') && !subject.startsWith('https://')) return null;
    return { publicKey, privateKey, subject };
  } catch {
    return null;
  }
}

const VAPID_STORE_KEY = 'vapid/keys';

function newVapidKeys(subject: string): VapidConfig {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  const pub = Buffer.concat([Buffer.from([0x04]), unb64u(pubJwk.x!), unb64u(pubJwk.y!)]);
  return { publicKey: b64u(pub), privateKey: privJwk.d!, subject };
}

/**
 * The VAPID keys to use: the env vars when all three are valid, else the pair kept in the hub store,
 * created on first use. The stored pair never changes once made, because browser subscriptions are
 * tied to its public key.
 */
export async function resolveVapid(store: Store, env: Record<string, string | undefined> = process.env): Promise<VapidConfig> {
  const fromEnv = vapidConfig(env);
  if (fromEnv) return fromEnv;
  const site = (env.URL ?? '').trim();
  const subject = site.startsWith('https://') ? site : 'https://hnmo.au';
  const stored = (await store.get(VAPID_STORE_KEY, { type: 'json' })) as Partial<VapidConfig> | null;
  const check = (c: Partial<VapidConfig> | null) =>
    c ? vapidConfig({ VAPID_PUBLIC_KEY: c.publicKey, VAPID_PRIVATE_KEY: c.privateKey, VAPID_SUBJECT: subject }) : null;
  const existing = check(stored);
  if (existing) return existing;
  // First pair: only if none exists, so two first calls at the same moment both end up with the
  // one pair that was stored first. A broken stored pair is overwritten.
  if (stored) await store.setJSON(VAPID_STORE_KEY, newVapidKeys(subject));
  else await store.setJSON(VAPID_STORE_KEY, newVapidKeys(subject), { onlyIfNew: true });
  const saved = check((await store.get(VAPID_STORE_KEY, { type: 'json' })) as Partial<VapidConfig> | null);
  if (!saved) throw new Error('VAPID keys could not be stored');
  return saved;
}

export function subscriptionId(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex').slice(0, 24);
}

/** Validates and stores a browser PushSubscription JSON object. */
export async function savePushSubscription(store: Store, raw: unknown, label: string, now: Date): Promise<PushSubscriptionRecord | null> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || hasProtoPollutionKey(raw)) return null;
  const sub = raw as Record<string, unknown>;
  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  if (!endpoint.startsWith('https://') || endpoint.length > 2000 || !URL.canParse(endpoint)) return null;
  const parsedUrl = new URL(endpoint);
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password || isUnsafeNonLoopbackHost(parsedUrl.hostname)) {
    return null;
  }
  const keys = (sub.keys ?? {}) as Record<string, unknown>;
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';
  try {
    const pub = unb64u(p256dh);
    const authBuf = unb64u(auth);
    if (pub.length !== 65 || pub[0] !== 0x04 || authBuf.length !== 16) return null;
  } catch {
    return null;
  }
  const id = subscriptionId(endpoint);
  const existing = (await store.get(`push-subs/${id}`, { type: 'json' })) as PushSubscriptionRecord | null;
  const record: PushSubscriptionRecord = {
    id,
    endpoint,
    keys: { p256dh, auth },
    label: label.trim().slice(0, 120) || 'Browser',
    addedAt: existing?.addedAt ?? now.toISOString(),
    ...(existing?.lastSuccessAt ? { lastSuccessAt: existing.lastSuccessAt } : {}),
  };
  await store.setJSON(`push-subs/${id}`, record);
  return record;
}

export async function listPushSubscriptions(store: Store): Promise<PushSubscriptionRecord[]> {
  const list = await listJson<PushSubscriptionRecord>(store, 'push-subs/');
  return list.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
}

export async function deletePushSubscription(store: Store, id: string): Promise<boolean> {
  if (!/^[a-f0-9]{24}$/.test(id)) return false;
  if (!(await store.get(`push-subs/${id}`))) return false;
  await store.delete(`push-subs/${id}`);
  return true;
}

function vapidJwt(endpoint: string, vapid: VapidConfig, nowSec: number): string {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64u(Buffer.from(JSON.stringify({ aud, exp: nowSec + 12 * 3600, sub: vapid.subject })));
  const unsigned = `${header}.${payload}`;
  const pub = unb64u(vapid.publicKey);
  const priv = unb64u(vapid.privateKey);
  const key = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: b64u(pub.subarray(1, 33)),
      y: b64u(pub.subarray(33, 65)),
      d: b64u(priv),
    },
    format: 'jwk',
  });
  const sig = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${b64u(sig)}`;
}

/** Encrypts a Web Push payload per RFC 8291 (aes128gcm). */
export function encryptWebPush(plaintext: Buffer, subscriberPubB64u: string, authB64u: string): Buffer {
  const uaPub = unb64u(subscriberPubB64u);
  const authSecret = unb64u(authB64u);
  const salt = randomBytes(16);

  const { privateKey: asKeys } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const asPubJwk = createPublicKey(asKeys).export({ format: 'jwk' });
  const asPub = Buffer.concat([Buffer.from([0x04]), unb64u(asPubJwk.x!), unb64u(asPubJwk.y!)]);
  const uaKey = createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: b64u(uaPub.subarray(1, 33)), y: b64u(uaPub.subarray(33, 65)) },
    format: 'jwk',
  });

  const shared = diffieHellman({ privateKey: asKeys, publicKey: uaKey });
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\x00'), uaPub, asPub]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\x00'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\x00'), 12));

  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const idlen = Buffer.from([asPub.length]);
  return Buffer.concat([salt, rs, idlen, asPub, encrypted]);
}

export type FetchLike = (url: string, init: RequestInit) => Promise<{ status: number; ok: boolean }>;

/** Sends a push notification to all stored subscriptions, removing any that return 404 or 410. */
export async function sendPushToAll(
  store: Store,
  payload: PushPayload,
  fetchFn: FetchLike = (u, i) => fetch(u, i),
  env: Record<string, string | undefined> = process.env,
): Promise<PushSendResult> {
  const vapid = await resolveVapid(store, env);
  const subs = await listPushSubscriptions(store);
  if (!subs.length) return { configured: true, sent: 0, removed: 0, failed: 0 };

  const bodyBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const nowSec = Math.floor(Date.now() / 1000);
  let sent = 0;
  let removed = 0;
  let failed = 0;

  for (const sub of subs) {
    try {
      const encrypted = encryptWebPush(bodyBytes, sub.keys.p256dh, sub.keys.auth);
      const jwt = vapidJwt(sub.endpoint, vapid, nowSec);
      const res = await fetchFn(sub.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: '86400',
        },
        body: new Uint8Array(encrypted),
      });
      if (res.status === 404 || res.status === 410) {
        await store.delete(`push-subs/${sub.id}`);
        removed++;
      } else if (res.ok || (res.status >= 200 && res.status < 300)) {
        sent++;
        await store.setJSON(`push-subs/${sub.id}`, { ...sub, lastSuccessAt: new Date().toISOString() });
      } else {
        failed++;
      }
    } catch {
      failed++;
    }
  }
  return { configured: true, sent, removed, failed };
}
