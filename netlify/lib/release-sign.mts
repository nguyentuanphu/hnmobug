// The release key: an Ed25519 key only for signing HNMO releases (owner, 2026-12-08: made and kept on the hub, never in
// GitHub). The console makes it once (make-release-key); its private half is sealed in the store with LICENCE_KEY_SECRET,
// like the licence key (lib/keys.mts), and never leaves the hub. The package workflow sends the exact bytes of a release
// file (the integrity list, the update manifest, the client manifest, the client file list or the latest file) to POST /api/release-sign, signed with RELEASE_PUBLISH_KEY like
// /api/publish-release: HMAC-SHA256 over "release-sign\n<tag>\n<kind>\n<sha256 hex of the bytes>\n<unix seconds>".
// The hub checks the bytes, signs them and answers the raw 64-byte signature (base64) and the key id. Every signature
// is noted (time, tag, kind, sha256 of the bytes, address), never the bytes or the key.
// Kinds: the integrity list and the update manifest are signed as they are and must list files (a file-less document
// signed without a prefix would pass the server's integrity check as an empty list); the client's files and the latest
// file are signed with their own prefix (the *_SIGN_DOMAIN constants), so no signature crosses kinds.
// Trade-off the owner chose: whoever takes over the hub (its settings and store) could sign releases too.
import { createHash, randomBytes, sign as edSign, timingSafeEqual } from 'node:crypto';
import { createHmac } from 'node:crypto';
import {
  extractBearerJwt,
  readOidcMigrationStateSafe,
  recordHnmoHmacUse,
  verifyGithubOidcToken,
} from './github-oidc.mts';
import { clientIp, ipHash, json, type Store } from './hub.mts';
import { keyIdOf, makeLicenceKey, privatePem, type StoredKey } from './keys.mts';
import { readLatest, TAG } from './latest-state.mts';

/** A request is good for this long before and after its timestamp; a signature is remembered as long. */
export const WINDOW_SECONDS = 300;
/** Bad requests one address may send in one lockout period before it is refused outright. */
export const MAX_BAD = 5;
export const LOCKOUT_SECONDS = 900;

export const RELEASE_KEY = 'keys/release';
export const SIGN_LOG = 'release-sign-log/';
const USED = 'release-sign-used/';
const MIN_KEY_LENGTH = 32;
/** The largest file the hub signs (decoded bytes). Netlify takes request bodies up to about 6 MB, base64 included. */
export const MAX_PAYLOAD = 5 * 1024 * 1024;
/** Signing notes kept in the store; the console shows the newest 20. */
export const LOG_KEEP = 200;
export const KINDS = ['integrity', 'manifest', 'client-manifest', 'client-integrity', 'latest', 'pak-manifest'] as const;
/**
 * The desktop client's manifest is signed with this prefix (J8; package-signing.py CLIENT_SIGN_DOMAIN), so a client
 * signature can never stand for an update manifest or an integrity list, and the other way round.
 */
export const CLIENT_SIGN_DOMAIN = 'HNMO-CLIENT-MANIFEST-V1\n';
const CLIENT_ARTIFACT = 'hnmo-desktop-client';
/**
 * The desktop client's own file list (Data/hnmo.client.integrity.json) is signed with this prefix (package-signing.py
 * CLIENT_INTEGRITY_SIGN_DOMAIN). It must name the game program and the data pack of one platform (CLIENT_LAYOUTS there).
 */
export const CLIENT_INTEGRITY_SIGN_DOMAIN = 'HNMO-CLIENT-INTEGRITY-V1\n';
const CLIENT_INTEGRITY_ARTIFACT = 'hnmo-desktop-client-integrity';
const CLIENT_INTEGRITY_KEYS = new Set(['schemaVersion', 'artifactType', 'version', 'commit', 'algorithm', 'files']);
const CLIENT_PAK_FILES = ['Data/hnmo.pak', 'Data/hnmo.pak.manifest.json', 'Data/hnmo.pak.manifest.json.sig'];
const CLIENT_LAYOUTS = [
  ['HNMO.exe', 'game/HNMO-game.exe', ...CLIENT_PAK_FILES], // Windows: the HNMO-client folder
  ['HNMO-game.app/Contents/MacOS/Main', ...CLIENT_PAK_FILES], // macOS: HNMO.app/Contents/Resources
];
/**
 * The host update flow's latest file (latest.json at the root of the update storage, HNMO 1.0.6) is signed with this
 * prefix, so its signature can never stand for an integrity list or an update manifest (both are signed without a
 * prefix and carry a non-empty "files"), nor the other way round (write-latest-file.py LATEST_SIGN_DOMAIN).
 */
export const LATEST_SIGN_DOMAIN = 'HNMO-LATEST-V1\n';
const LATEST_ARTIFACT = 'hnmo-latest';
/** The top-level keys a latest file may have. */
const LATEST_KEYS = new Set(['schemaVersion', 'artifactType', 'channel', 'version', 'releaseDate', 'notes']);
/**
 * The desktop client's packed data manifest (hnmo.pak.manifest.json) is signed with this prefix (HnmoPak::SignDomain
 * / package-signing.py PAK_SIGN_DOMAIN), so a pak signature can never stand for any other kind and the reverse.
 */
export const PAK_SIGN_DOMAIN = 'HNMO-PAK-MANIFEST-V1\n';
const PAK_FORMAT = 'HNMOPAK1';
const PAK_KEYS = new Set(['schemaVersion', 'format', 'entryCount', 'indexOffset', 'indexSha256', 'pakSize', 'packs']);
/** The packs of the game's data since 1.1.0, in the order of the packer (client/web/tools/hnmo/pack-client-data.py). */
const DATA_PACKS = ['hnmo.pak', 'hnmo-monster.pak', 'hnmo-character.pak', 'hnmo-map.pak', 'hnmo-sound.pak', 'hnmo-season9.pak'];
const DATA_PACK_KEYS = ['entryCount', 'indexOffset', 'indexSha256', 'name', 'sha256', 'size'];
const SHA256_HEX = /^[0-9a-f]{64}$/i;

/** Why the list of packs may not be signed, or null. Exactly the known packs, and the first is the one the older fields describe. */
function packsProblem(doc: Record<string, unknown>): string | null {
  const packs = doc.packs;
  if (!Array.isArray(packs) || packs.length !== DATA_PACKS.length) return 'bad-packs';
  for (const [i, pack] of (packs as Record<string, unknown>[]).entries()) {
    if (!pack || typeof pack !== 'object' || Array.isArray(pack) || Object.keys(pack).sort().join() !== DATA_PACK_KEYS.join()) return 'bad-packs';
    if (pack.name !== DATA_PACKS[i]) return 'bad-packs';
    if (!Number.isSafeInteger(pack.entryCount) || (pack.entryCount as number) <= 0) return 'bad-packs';
    if (!Number.isSafeInteger(pack.indexOffset) || (pack.indexOffset as number) < 24) return 'bad-packs';
    if (!Number.isSafeInteger(pack.size) || (pack.size as number) <= (pack.indexOffset as number)) return 'bad-packs';
    if (![pack.sha256, pack.indexSha256].every((hash) => typeof hash === 'string' && SHA256_HEX.test(hash))) return 'bad-packs';
  }
  const first = packs[0] as Record<string, unknown>;
  const isSame = first.entryCount === doc.entryCount && first.indexOffset === doc.indexOffset
    && first.indexSha256 === doc.indexSha256 && first.size === doc.pakSize;
  return isSame ? null : 'bad-packs';
}
export type SignKind = (typeof KINDS)[number];

export interface PublicReleaseKey { publicPem: string; keyId: string; made: string }
export interface SignNote { at: string; tag: string; kind: SignKind; sha256: string; ip: string }

export { keyIdOf };

export const releaseKey = async (store: Store): Promise<StoredKey | null> => (await store.get(RELEASE_KEY, { type: 'json' })) as StoredKey | null;

export const publicReleaseKey = (key: StoredKey): PublicReleaseKey => ({ publicPem: key.publicPem, keyId: keyIdOf(key.publicPem), made: key.made });

/** Makes the release key; an existing one is kept unless `replace` is true. */
export async function makeReleaseKey(store: Store, replace: boolean, now = new Date()): Promise<{ made: boolean; key: PublicReleaseKey }> {
  const existing = await releaseKey(store);
  if (existing && !replace) return { made: false, key: publicReleaseKey(existing) };
  // Same kind of key and the same sealing as the licence key, under its own entry.
  const key = makeLicenceKey(now);
  await store.setJSON(RELEASE_KEY, key);
  return { made: true, key: publicReleaseKey(key) };
}

/** The newest signing notes, newest first. */
export async function signNotes(store: Store, count = 20): Promise<SignNote[]> {
  const keys = (await store.list({ prefix: SIGN_LOG })).blobs.map((b) => b.key).sort().reverse().slice(0, count);
  const notes = await Promise.all(keys.map((k) => store.get(k, { type: 'json' }) as Promise<SignNote | null>));
  return notes.filter((n): n is SignNote => n !== null);
}

async function note(store: Store, entry: SignNote): Promise<void> {
  await store.setJSON(`${SIGN_LOG}${entry.at}-${randomBytes(4).toString('hex')}`, entry);
  const keys = (await store.list({ prefix: SIGN_LOG })).blobs.map((b) => b.key).sort();
  for (const key of keys.slice(0, Math.max(0, keys.length - LOG_KEEP))) await store.delete(key);
}

export const signMessage = (tag: string, kind: string, payloadSha256: string, timestamp: string): string =>
  `release-sign\n${tag}\n${kind}\n${payloadSha256}\n${timestamp}`;
export const signRequestSignature = (key: string, tag: string, kind: string, payloadSha256: string, timestamp: string): string =>
  createHmac('sha256', key).update(signMessage(tag, kind, payloadSha256, timestamp)).digest('hex');

/** Standard base64 with padding, nothing else (checked by encoding the decoded bytes again). */
export const isBase64 = (text: string): boolean => text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text) && Buffer.from(text, 'base64').toString('base64') === text;

/** Why the bytes may not be signed as this kind for this tag, or null when they may. */
function payloadProblem(bytes: Buffer, tag: string, kind: SignKind): string | null {
  const domainMap: Partial<Record<SignKind, [string, string]>> = {
    'client-manifest': ['no-client-domain', CLIENT_SIGN_DOMAIN],
    'client-integrity': ['no-client-integrity-domain', CLIENT_INTEGRITY_SIGN_DOMAIN],
    'latest': ['no-latest-domain', LATEST_SIGN_DOMAIN],
    'pak-manifest': ['no-pak-domain', PAK_SIGN_DOMAIN],
  };
  const domainSpec = domainMap[kind];
  const domain = domainSpec ? Buffer.from(domainSpec[1], 'utf-8') : null;
  if (domain && !bytes.subarray(0, domain.length).equals(domain)) return domainSpec![0];
  const body = domain ? bytes.subarray(domain.length) : bytes;
  const isClient = kind === 'client-manifest';
  // The server can't parse a leading BOM; never sign what it can't read.
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return 'bom';
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    return 'not-json';
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'not-json';
  const doc = value as Record<string, unknown>;
  if (isClient) {
    if (doc.schemaVersion !== 1 || doc.artifactType !== CLIENT_ARTIFACT) return 'not-client-manifest';
    if (doc.version !== tag) return 'version-mismatch';
    if (typeof doc.file !== 'string' || !/^[A-Za-z0-9._-]{1,80}\.zip$/.test(doc.file)) return 'bad-file';
    if (!['windows', 'macos', 'linux'].includes(doc.platform as string) || !['x64', 'arm64'].includes(doc.arch as string)) return 'bad-platform';
    if (typeof doc.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(doc.sha256)) return 'bad-sha256';
    if (!Number.isSafeInteger(doc.size) || (doc.size as number) <= 0) return 'bad-size';
    if (typeof doc.commit !== 'string' || !doc.commit || typeof doc.keyId !== 'string') return 'bad-fields';
    return null;
  }
  if (kind === 'client-integrity') {
    if (Object.keys(doc).some((k) => !CLIENT_INTEGRITY_KEYS.has(k))) return 'unexpected-field';
    if (doc.schemaVersion !== 1 || doc.artifactType !== CLIENT_INTEGRITY_ARTIFACT || doc.algorithm !== 'SHA-256') return 'not-client-integrity';
    if (doc.version !== tag) return 'version-mismatch';
    if (typeof doc.commit !== 'string' || !doc.commit) return 'bad-fields';
    const listed = listedPaths(doc.files);
    if (typeof listed === 'string') return listed;
    return CLIENT_LAYOUTS.some((layout) => layout.every((p) => listed.has(p.toLowerCase()))) ? null : 'missing-program-files';
  }
  if (kind === 'latest') {
    if (Object.keys(doc).some((k) => !LATEST_KEYS.has(k))) return 'unexpected-field';
    if (doc.schemaVersion !== 1 || doc.artifactType !== LATEST_ARTIFACT) return 'not-latest';
    if (doc.channel !== 'official') return 'not-official';
    if (doc.version !== tag) return 'version-mismatch';
    if (typeof doc.releaseDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(doc.releaseDate)
      || Number.isNaN(Date.parse(`${doc.releaseDate}T00:00:00Z`))
      || new Date(`${doc.releaseDate}T00:00:00Z`).toISOString().slice(0, 10) !== doc.releaseDate) return 'bad-release-date';
    if (doc.notes !== undefined) {
      const notes = doc.notes as Record<string, unknown>;
      if (!notes || typeof notes !== 'object' || Array.isArray(notes)) return 'bad-notes';
      for (const [lang, text] of Object.entries(notes)) {
        if (!['en', 'vi'].includes(lang) || typeof text !== 'string' || text.length > 2000) return 'bad-notes';
      }
    }
    return null;
  }
  if (kind === 'pak-manifest') {
    if (Object.keys(doc).some((k) => !PAK_KEYS.has(k))) return 'unexpected-field';
    if (doc.schemaVersion !== 1 || doc.format !== PAK_FORMAT) return 'not-pak-manifest';
    if (!Number.isSafeInteger(doc.entryCount) || (doc.entryCount as number) <= 0) return 'no-entries';
    if (!Number.isSafeInteger(doc.indexOffset) || (doc.indexOffset as number) < 24) return 'bad-index';
    if (typeof doc.indexSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(doc.indexSha256)) return 'bad-index';
    if (!Number.isSafeInteger(doc.pakSize) || (doc.pakSize as number) <= (doc.indexOffset as number)) return 'bad-size';
    return doc.packs === undefined ? null : packsProblem(doc);
  }
  if (doc.artifactType === LATEST_ARTIFACT || doc.artifactType === CLIENT_INTEGRITY_ARTIFACT || doc.format === PAK_FORMAT) return 'not-' + kind;
  if (kind === 'manifest') {
    if (doc.version !== tag) return 'version-mismatch';
    if (doc.channel !== 'official') return 'not-official';
  } else if ('version' in doc || 'channel' in doc) {
    // An integrity list has no version or channel; one that had them could stand for an update manifest of any
    // version, since both are signed with the same key and no prefix.
    return 'unexpected-field';
  }
  return filesProblem(doc.files);
}

/**
 * The update manifest and the integrity list are signed without a prefix and a manifest verifies as an integrity list,
 * so both must carry a real file list. The shipped server checks only the listed files and skips an entry without
 * "path" or "sha256": a missing or empty "files", [{}], a list of one harmless file, or a path that leaves the folder
 * (an absolute path drops the folder in Path.Combine) would verify any folder. So every entry needs a plain relative
 * path inside the folder (UpdatePaths.Problem rules) and a sha256, no path twice, and the program files must be listed
 * (package-signing.py required_files, any target, and version.json), with the server assemblies the licence and the
 * player cap live in (integrity_files lists every server/HNMO.*.dll; the manifest lists every file).
 */
const REQUIRED_FILES = ['version.json', 'server/HNMO.Startup.dll', 'server/HNMO.GameLogic.dll', 'server/HNMO.Integrity.dll',
  'server/HNMO.GameServer.dll', 'server/HNMO.Persistence.dll'];
/**
 * The packages of one system (since 1.0.8): the server is a single program file with those assemblies inside, so the
 * list names that file, the web program and the native library of the same system. Such a package has no other .dll in
 * server/ (package-signing.py refuses one), so a list that names one is neither layout and is refused.
 */
const SINGLE_FILE_LAYOUTS = [
  ['version.json', 'server/HNMO.Startup.exe', 'web/HNMO.exe', 'server/HNMO.Security.Native.dll'],
  ['version.json', 'server/HNMO.Startup', 'web/HNMO', 'server/libHNMO.Security.Native.so'],
];
function filesProblem(files: unknown): string | null {
  const seen = listedPaths(files);
  if (typeof seen === 'string') return seen;
  const has = (p: string) => seen.has(p.toLowerCase());
  if (REQUIRED_FILES.every(has) && ['web/HNMO.dll', 'web/HNMO.exe', 'web/HNMO'].some(has)) return null;
  const single = SINGLE_FILE_LAYOUTS.find((layout) => layout.every(has));
  if (!single) return 'missing-program-files';
  const allowed = new Set(single.map((p) => p.toLowerCase()));
  return [...seen].some((p) => p.startsWith('server/') && p.endsWith('.dll') && !allowed.has(p)) ? 'mixed-layout' : null;
}

/** The listed paths in lower case, or why the list is refused. */
function listedPaths(files: unknown): Set<string> | string {
  if (!Array.isArray(files) || files.length === 0) return 'no-files';
  const seen = new Set<string>();
  for (const entry of files as unknown[]) {
    const e = entry as Record<string, unknown> | null;
    if (!e || typeof e !== 'object' || Array.isArray(e)) return 'no-files';
    if (typeof e.path !== 'string' || !e.path || typeof e.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(e.sha256)) return 'no-files';
    const path = e.path;
    if (path.length > 400 || /[\\:\u0000-\u001f\u007f]/.test(path) || path.startsWith('/')
      || path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return 'bad-path';
    const key = path.toLowerCase();
    if (seen.has(key)) return 'duplicate-path';
    seen.add(key);
  }
  return seen;
}

export async function authorizeHnmoReleaseRequest(opts: {
  req: Request;
  context: { ip?: string };
  store: Store;
  now: Date;
  actionLabel: string;
  lockPrefix: string;
  ipScope: string;
  usedPrefix: string;
  maxBodyChars: number;
  validateHmacBody: (
    body: Record<string, unknown>,
    secret: string,
  ) => { ok: true; signature: string; stamp: string; expectedHex: string } | { ok: false };
}): Promise<{ ok: true; ip: string; body: Record<string, unknown>; via: 'oidc' | 'hmac' } | { ok: false; response: Response }> {
  const { req, context, store, now, actionLabel, lockPrefix, ipScope, usedPrefix, maxBodyChars, validateHmacBody } = opts;
  if (req.method !== 'POST') return { ok: false, response: json({ error: 'POST only' }, 405) };

  const nowSeconds = Math.floor(now.getTime() / 1000);
  const ip = clientIp(req, context);
  const lockKey = `${lockPrefix}${Math.floor(nowSeconds / LOCKOUT_SECONDS)}/${ipHash(`${ipScope}|${ip}`)}`;
  if (Number((await store.get(lockKey)) ?? 0) >= MAX_BAD) {
    return { ok: false, response: json({ error: 'refused' }, 429, { 'Retry-After': String(LOCKOUT_SECONDS) }) };
  }
  const bad = async (): Promise<{ ok: false; response: Response }> => {
    await store.set(lockKey, String(Number((await store.get(lockKey)) ?? 0) + 1));
    return { ok: false, response: json({ error: 'refused' }, 403) };
  };

  const bearer = extractBearerJwt(req);
  if (bearer.present) {
    if (!bearer.token) return await bad();
    const verified = await verifyGithubOidcToken(bearer.token, store, 'hnmo', actionLabel, { now });
    if (!verified.ok) return await bad();

    let body: Record<string, unknown> | null = null;
    try {
      const text = await req.text();
      if (text.length > maxBodyChars) return { ok: false, response: json({ error: 'too-large' }, 413) };
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      body = null;
    }
    if (!body) return { ok: false, response: json({ error: 'invalid-request' }, 400) };
    return { ok: true, ip, body, via: 'oidc' };
  }

  const migration = await readOidcMigrationStateSafe(store);
  if (migration.hmacRetired) return await bad();

  const secret = (process.env.RELEASE_PUBLISH_KEY || '').trim();
  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.length > maxBodyChars) return await bad();
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return await bad();
    body = parsed as Record<string, unknown>;
  } catch {
    return await bad();
  }

  if (secret.length < MIN_KEY_LENGTH) return await bad();
  const check = validateHmacBody(body, secret);
  if (!check.ok) return await bad();
  if (!timingSafeEqual(Buffer.from(check.expectedHex, 'hex'), Buffer.from(check.signature, 'hex'))) return await bad();

  // Signed correctly from here on: a timestamp outside the window or a signature already used is still refused.
  if (Math.abs(nowSeconds - Number(check.stamp)) > WINDOW_SECONDS) return await bad();
  const used = `${usedPrefix}${createHash('sha256').update(check.signature).digest('hex').slice(0, 32)}`;
  const seen = (await store.get(used, { type: 'json' })) as { until: number } | null;
  if (seen && seen.until > nowSeconds) return await bad();
  const claim = { until: nowSeconds + 2 * WINDOW_SECONDS };
  if (seen) await store.setJSON(used, claim);
  else if (!(await store.setJSON(used, claim, { onlyIfNew: true })).modified) return await bad();
  // Markers older than their window are dropped (one small list, only on a valid request).
  for (const blob of (await store.list({ prefix: usedPrefix })).blobs) {
    if (blob.key === used) continue;
    const old = (await store.get(blob.key, { type: 'json' })) as { until: number } | null;
    if (!old || old.until <= nowSeconds) await store.delete(blob.key);
  }

  await recordHnmoHmacUse(store, now);
  return { ok: true, ip, body, via: 'hmac' };
}

export async function releaseSign(req: Request, context: { ip?: string }, store: Store, now = new Date(Date.now())): Promise<Response> {
  const auth = await authorizeHnmoReleaseRequest({
    req,
    context,
    store,
    now,
    actionLabel: 'release-sign',
    lockPrefix: 'limits/release-sign/',
    ipScope: 'release-sign',
    usedPrefix: USED,
    maxBodyChars: Math.ceil(MAX_PAYLOAD / 3) * 4 + 2000,
    validateHmacBody: (body, secret) => {
      const tag = typeof body.tag === 'string' ? body.tag : '';
      const kind = typeof body.kind === 'string' ? body.kind : '';
      const payload = typeof body.payload === 'string' ? body.payload : '';
      const stamp = typeof body.timestamp === 'number' || typeof body.timestamp === 'string' ? String(body.timestamp) : '';
      const signature = typeof body.signature === 'string' ? body.signature.toLowerCase() : '';
      if (
        !TAG.test(tag) ||
        tag.length > 40 ||
        !(KINDS as readonly string[]).includes(kind) ||
        !payload ||
        !isBase64(payload) ||
        !/^\d{1,12}$/.test(stamp) ||
        !/^[0-9a-f]{64}$/.test(signature)
      ) {
        return { ok: false };
      }
      const bytes = Buffer.from(payload, 'base64');
      const payloadSha256 = createHash('sha256').update(bytes).digest('hex');
      return {
        ok: true,
        signature,
        stamp,
        expectedHex: signRequestSignature(secret, tag, kind, payloadSha256, stamp),
      };
    },
  });
  if (!auth.ok) return auth.response;

  const { ip, body } = auth;
  const tag = typeof body.tag === 'string' ? body.tag : '';
  const kind = typeof body.kind === 'string' ? body.kind : '';
  const payload = typeof body.payload === 'string' ? body.payload : '';
  if (!TAG.test(tag) || tag.length > 40 || !(KINDS as readonly string[]).includes(kind) || !payload || !isBase64(payload)) {
    return json({ error: 'invalid-request' }, 400);
  }

  const bytes = Buffer.from(payload, 'base64');
  const payloadSha256 = createHash('sha256').update(bytes).digest('hex');

  if ((await readLatest(store))?.frozen) return json({ error: 'held' }, 409);
  if (bytes.length > MAX_PAYLOAD) return json({ error: 'too-large' }, 413);
  const problem = payloadProblem(bytes, tag, kind as SignKind);
  if (problem) return json({ error: 'invalid-payload', reason: problem }, 400);

  const key = await releaseKey(store);
  if (!key) return json({ error: 'no_release_key' }, 503);
  if (kind === 'client-manifest') {
    const doc = JSON.parse(bytes.subarray(Buffer.byteLength(CLIENT_SIGN_DOMAIN)).toString('utf-8')) as { keyId: string };
    if (doc.keyId.toLowerCase() !== keyIdOf(key.publicPem)) return json({ error: 'invalid-payload', reason: 'key-mismatch' }, 400);
  }
  const signed = edSign(null, bytes, privatePem(key));
  await note(store, { at: now.toISOString(), tag, kind: kind as SignKind, sha256: payloadSha256, ip });
  return json({ signature: signed.toString('base64'), keyId: keyIdOf(key.publicPem) });
}
