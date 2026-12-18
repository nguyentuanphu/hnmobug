// A fake release storage (HEAD and GET over a stubbed fetch), a fake store and a fake CDN purger for the publish tests.
// Nothing here calls the network, and the key is made up for these tests only.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as edSign, type KeyObject } from 'node:crypto';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { keyIdOf } from '../netlify/lib/keys.mts';
import { publishSignature } from '../netlify/lib/publish-release.mts';
import type { MacosHistoryEntry } from '../netlify/lib/updates.mts';
import { memoryStore } from './memory-store.mts';
import publishFn from '../netlify/functions/publish-release.mts';

export const KEY = 'test-only-release-key-0123456789abcdef0123456789';
export const NOW = 1_800_000_000;
export const BASE = 'https://cdn.example/hnmo';
export const ctx = { ip: '203.0.113.7' };

export const sha = (n: number): string => createHash('sha256').update(`file-${n}`).digest('hex');

export interface TestReleaseKey {
  publicPem: string;
  privateKey: KeyObject;
  keyId: string;
  stored: { publicPem: string; iv: string; tag: string; data: string; made: string };
}

export function makeTestReleaseKey(): TestReleaseKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return {
    publicPem,
    privateKey,
    keyId: keyIdOf(publicPem),
    stored: { publicPem, iv: 'aQ==', tag: 'dA==', data: 'ZA==', made: '2026-12-17T00:00:00Z' },
  };
}

export function signManifestBytes(manifestBytes: Buffer | Uint8Array | string, key: Pick<TestReleaseKey, 'privateKey' | 'keyId'>): string {
  const raw = typeof manifestBytes === 'string' ? Buffer.from(manifestBytes, 'utf8') : Buffer.from(manifestBytes);
  const signature = edSign(null, raw, key.privateKey).toString('base64');
  return JSON.stringify({ schemaVersion: 1, algorithm: 'Ed25519', keyId: key.keyId, signature });
}

interface Object_ { status?: number; length?: number; body?: string; headers?: Record<string, string>; throws?: boolean }

export interface Fixture {
  store: ReturnType<typeof memoryStore>;
  purged: string[][];
  calls: { method: string; url: string }[];
  objects: Map<string, Object_>;
  /** Holds a request to this URL until the returned promise settles (a barrier). */
  hold: (url: string) => Promise<void> | undefined;
  failPurge: boolean;
  failPurgeTags: Set<string>;
  release: (tag: string, options?: ReleaseOptions) => void;
  seedReleaseKey: (key?: TestReleaseKey) => Promise<TestReleaseKey>;
  stageSignedPerOs: (tag: string, key: TestReleaseKey, options?: {
    includeMacos?: boolean;
    omit?: string[];
    macFiles?: { path: string; sha256: string; size?: number }[];
    winFiles?: { path: string; sha256: string; size?: number }[];
  }) => void;
}

export interface ReleaseOptions {
  files?: number;
  /** Object names left out (HNMO.zip, HNMO-macos.zip, HNMO-linux.deb, manifest.json) or `files/<n>` for a file object. */
  omit?: string[];
  manifest?: unknown;
  manifestText?: string;
}

export const manifestOf = (tag: string, files = 3): { version: string; files: { path: string; sha256: string; size: number }[] } =>
  ({ version: tag, files: Array.from({ length: files }, (_, i) => ({ path: `server/f${i}.dll`, sha256: sha(i), size: 10 + i })) });

export function setup(t: { after: (fn: () => void) => void }, key: string | undefined = KEY): Fixture {
  const store = memoryStore();
  const fixture: Fixture = {
    store, purged: [], calls: [], objects: new Map(), hold: () => undefined, failPurge: false, failPurgeTags: new Set(),
    release(tag, options = {}) {
      const omit = new Set(options.omit ?? []);
      const dir = `${BASE}/releases/${tag}`;
      for (const name of [
        'HNMO.zip',
        'HNMO-windows-x64.zip',
        'HNMO-macos.zip',
        'HNMO-linux.deb',
        'HNMO-linux-x64.deb',
        'HNMO-linux-x64.tar.gz',
        'HNMO-linux-arm64.deb',
        'HNMO-linux-arm64.tar.gz',
      ]) if (!omit.has(name)) fixture.objects.set(`${dir}/${name}`, { length: 1000 });
      const body = options.manifestText ?? JSON.stringify(options.manifest ?? manifestOf(tag, options.files ?? 3));
      if (!omit.has('manifest.json')) fixture.objects.set(`${dir}/manifest.json`, { length: body.length, body });
      for (let i = 0; i < (options.files ?? 3); i++) if (!omit.has(`files/${i}`)) fixture.objects.set(`${BASE}/files/${sha(i)}`, { length: 10 + i });
    },
    async seedReleaseKey(relKey = makeTestReleaseKey()) {
      await store.setJSON('keys/release', relKey.stored);
      return relKey;
    },
    stageSignedPerOs(tag, relKey, options = {}) {
      const includeMacos = options.includeMacos !== false;
      const omit = new Set(options.omit ?? []);
      if (!includeMacos) omit.add('HNMO-macos.zip');
      const portable = manifestOf(tag);
      const portableBody = JSON.stringify(portable);
      fixture.release(tag, { omit: [...omit], manifestText: portableBody });
      const dir = `${BASE}/releases/${tag}`;
      fixture.objects.set(`${dir}/manifest.json.sig`, {
        length: 128,
        body: signManifestBytes(portableBody, relKey),
      });
      for (const target of ['win-x64', 'linux-x64', 'linux-arm64']) {
        const files = target === 'win-x64' && options.winFiles ? options.winFiles : portable.files;
        const body = JSON.stringify({ version: tag, files });
        for (const f of files) {
          if (!fixture.objects.has(`${BASE}/files/${f.sha256}`)) {
            fixture.objects.set(`${BASE}/files/${f.sha256}`, { length: f.size ?? 10 });
          }
        }
        fixture.objects.set(`${dir}/manifest-${target}.json`, { length: body.length, body });
        fixture.objects.set(`${dir}/manifest-${target}.json.sig`, { length: 128, body: signManifestBytes(body, relKey) });
      }
      if (includeMacos) {
        const macFiles = options.macFiles ?? portable.files;
        const macBody = JSON.stringify({ version: tag, files: macFiles });
        for (const f of macFiles) {
          if (!fixture.objects.has(`${BASE}/files/${f.sha256}`)) {
            fixture.objects.set(`${BASE}/files/${f.sha256}`, { length: f.size ?? 10 });
          }
        }
        fixture.objects.set(`${dir}/manifest-macos.json`, { length: macBody.length, body: macBody });
        fixture.objects.set(`${dir}/manifest-macos.json.sig`, { length: 128, body: signManifestBytes(macBody, relKey) });
      }
    },
  };
  useStoreForTests(store);
  usePurgerForTests(async (tags) => {
    if (fixture.failPurge || tags.some((tag) => fixture.failPurgeTags.has(tag))) throw new Error('purge down');
    fixture.purged.push(tags);
  });
  const saved = {
    key: process.env.RELEASE_PUBLISH_KEY,
    licenceSecret: process.env.LICENCE_KEY_SECRET,
    updates: process.env.UPDATES_URL,
    fetch: globalThis.fetch,
    now: Date.now,
  };
  if (key === undefined) delete process.env.RELEASE_PUBLISH_KEY; else process.env.RELEASE_PUBLISH_KEY = key;
  process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
  process.env.UPDATES_URL = `${BASE}/`;
  Date.now = () => NOW * 1000;
  globalThis.fetch = (async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? 'GET';
    assert.ok(method === 'HEAD' || method === 'GET');
    fixture.calls.push({ method, url });
    await fixture.hold(url);
    const object = fixture.objects.get(url);
    if (object?.throws) throw new Error('down');
    if (!object) return new Response(null, { status: 404 });
    const headers: Record<string, string> = {
      ...(object.length === undefined ? {} : { 'content-length': String(object.length) }),
      ...(object.headers ?? {}),
    };
    if (object.status && object.status !== 200) return new Response(null, { status: object.status, headers });
    return method === 'HEAD' ? new Response(null, { status: 200, headers }) : new Response(object.body ?? '', { status: 200, headers });
  }) as typeof fetch;
  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    if (saved.key === undefined) delete process.env.RELEASE_PUBLISH_KEY; else process.env.RELEASE_PUBLISH_KEY = saved.key;
    if (saved.licenceSecret === undefined) delete process.env.LICENCE_KEY_SECRET; else process.env.LICENCE_KEY_SECRET = saved.licenceSecret;
    if (saved.updates === undefined) delete process.env.UPDATES_URL; else process.env.UPDATES_URL = saved.updates;
    globalThis.fetch = saved.fetch;
    Date.now = saved.now;
  });
  return fixture;
}

export const send = (body: unknown, ip = ctx.ip): Promise<Response> =>
  publishFn(new Request('https://hub.example/api/publish-release', { method: 'POST', body: JSON.stringify(body) }), { ip });
export const signed = (
  tag: string,
  stamp = NOW,
  key = KEY,
  options?: { macosManifestSha256?: string; commitSha?: string },
) => ({
  tag,
  timestamp: stamp,
  ...(options?.macosManifestSha256 !== undefined ? { macosManifestSha256: options.macosManifestSha256 } : {}),
  ...(options?.commitSha !== undefined ? { commitSha: options.commitSha } : {}),
  signature: publishSignature(key, tag, String(stamp), options),
});
export type LatestState = {
  tag: string;
  url: string;
  notes: string;
  published: string;
  highWaterTag?: string;
  revision?: number;
  frozen?: boolean;
  manifestSha256?: string;
  macosTag?: string;
  macosPublished?: string;
  macosManifestSha256?: string;
  macosCommitSha?: string;
  macosHistory?: MacosHistoryEntry[];
  targetManifestSha256?: Record<string, string>;
};
export const latest = async (s: Fixture): Promise<LatestState | null> => (await s.store.get('config/latest', { type: 'json' })) as LatestState | null;
/** Publishes a release in full: every object on the storage, then the signed request. */
export const publish = async (s: Fixture, tag: string, options?: ReleaseOptions, stamp = NOW): Promise<Response> => {
  s.release(tag, options);
  return send(signed(tag, stamp));
};
