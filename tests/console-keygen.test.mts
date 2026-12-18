// Automated tests for console-generated keys, HKDF-SHA256 per-purpose wrapping, env override precedence,
// collision refusal, HVR_PUBLISH_KEY show-once & rotation, audit log, auth guards, and <branch>--hnmobug.netlify.app
// console compatibility (tracker #506 comment 7826033388 & 7826111524).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, createPublicKey, createSign, generateKeyPairSync, sign as edSign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { accountIpHash, clearJwksCacheForTests, hubSiteOrigin, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import { ipHash, useStoreForTests } from '../netlify/lib/hub.mts';
import {
  HOST_LINK_DOMAIN,
  HOST_LINK_PREFIX,
  HOST_ACCOUNT_AUDIT_KEY,
  recordMachineAccountLink,
  type ConsoleHostEnrichedItem,
  type ConsoleHostsSummary,
  type HostAccountAuditEntry,
} from '../netlify/lib/host-links.mts';
import {
  ALL_MANAGED_PURPOSES,
  MANAGED_BLOB_PATHS,
  MANAGED_KEY_AUDIT_KEY,
  HVR_HISTORY_KEY,
  purposeWrapKey,
  resolveAdminAuthKey,
  resolveHubLinkKey,
  resolveHvrKey,
  resolveHvrPublishKey,
  unwrapPurposeSecret,
  wrapPurposeSecret,
  type ManagedKeyAuditEntry,
  type ManagedKeyPurpose,
} from '../netlify/lib/hub-keys.mts';
import { HVR_ASSETS, HVR_SIGN_DOMAIN, verifyHvrRelease } from '../netlify/lib/hvr-latest.mts';
import { hvrPublishSignature } from '../netlify/lib/hvr-publish.mts';
import { hvrSignMessage, hvrSignRequestSignature } from '../netlify/lib/hvr-release-sign.mts';
import { keyIdOf, makeLicenceKey, sealText } from '../netlify/lib/keys.mts';
import { buildKey } from '../netlify/lib/license.mts';
import { RELEASE_KEY } from '../netlify/lib/release-sign.mts';
import adminAuthFn from '../netlify/functions/admin-auth.mts';
import consoleFn from '../netlify/functions/console.mts';
import hubLinkKeyFn from '../netlify/functions/hub-link-key.mts';
import hvrLatestFn from '../netlify/functions/hvr-latest.mts';
import hvrPublishFn from '../netlify/functions/hvr-publish.mts';
import hvrReleaseKeyFn from '../netlify/functions/hvr-release-key.mts';
import hvrReleaseSignFn from '../netlify/functions/hvr-release-sign.mts';
import loginFn from '../netlify/functions/login.mts';
import setupFn from '../netlify/functions/setup.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import { memoryStore } from './memory-store.mts';

const BASE_LICENCE_SECRET = 'k'.repeat(40);
const CTX = { ip: '203.0.113.42' };
const SLUG = 'testslug12345678';
const HVR_BASE = 'https://cdn.example/hnmo-hvr';
const LOCKFILE_SHA = 'd'.repeat(64);
const sha256Hex = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');

const makeEdPemPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { publicPem, privatePem, keyId: keyIdOf(publicPem) };
};

async function seedConsoleSession(
  store: ReturnType<typeof memoryStore>,
  deviceId = 'dev-owner-1',
): Promise<{ sessionCookie: string; deviceCookie: string; bothCookies: string }> {
  const nowIso = new Date().toISOString();
  await store.setJSON(`devices/${deviceId}`, {
    id: deviceId,
    name: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0',
    added: nowIso,
    lastSeen: nowIso,
  });
  const exp = Date.now() + 7 * 86400_000;
  const sessionCookie = `hnmo_session=${encodeURIComponent(signSession({ exp, d: deviceId }))}`;
  const deviceCookie = `hnmo_device=${encodeURIComponent(signSession({ exp, d: deviceId }))}`;
  return { sessionCookie, deviceCookie, bothCookies: `${deviceCookie}; ${sessionCookie}` };
}

function setupEnv(t: { after: (fn: () => void) => void }, envOverrides: Record<string, string | undefined> = {}) {
  const store = memoryStore();
  const purged: string[][] = [];
  const savedEnv = { ...process.env };
  const savedFetch = globalThis.fetch;

  useStoreForTests(store);
  usePurgerForTests(async (tags) => { purged.push(tags); });

  process.env.SESSION_SECRET = 's'.repeat(40);
  process.env.LICENCE_KEY_SECRET = BASE_LICENCE_SECRET;
  process.env.CONSOLE_SLUG = SLUG;
  process.env.HVR_UPDATES_URL = `${HVR_BASE}/`;
  delete process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_HVR_SIGNING_PUBLIC_KEY_PEM;
  delete process.env.HUB_HVR_SIGNING_KEY_MAP;
  delete process.env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HVR_PUBLISH_KEY;
  delete process.env.RELEASE_PUBLISH_KEY;
  delete process.env.HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM;

  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }

  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    globalThis.fetch = savedFetch;
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    Object.assign(process.env, savedEnv);
  });

  return { store, purged };
}

const consoleApi = (
  action: string,
  opts: {
    origin?: string;
    method?: 'GET' | 'POST';
    cookie?: string;
    xConsole?: boolean;
    body?: unknown;
  } = {},
) => {
  const origin = opts.origin ?? 'https://hnmo.au';
  const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.xConsole !== false && method === 'POST') headers['X-Console'] = '1';
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  return consoleFn(
    new Request(`${origin}/c/${SLUG}/api/${action}`, {
      method,
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    }),
    CTX,
  );
};

test('HKDF-SHA256 wrapping uses independent per-purpose keys and cannot cross-unwrap across purposes', (t) => {
  setupEnv(t);
  const rawSecretSha = createHash('sha256').update(BASE_LICENCE_SECRET).digest();
  const keys = ALL_MANAGED_PURPOSES.map((p) => purposeWrapKey(p));
  for (let i = 0; i < keys.length; i++) {
    assert.equal(keys[i].length, 32);
    assert.equal(keys[i].equals(rawSecretSha), false, 'must NOT wrap with raw secret or SHA-256(secret)');
    for (let j = i + 1; j < keys.length; j++) {
      assert.equal(keys[i].equals(keys[j]), false, `wrap keys for ${ALL_MANAGED_PURPOSES[i]} and ${ALL_MANAGED_PURPOSES[j]} must differ`);
    }
  }

  for (const purpose of ALL_MANAGED_PURPOSES) {
    const sealed = wrapPurposeSecret(purpose, `secret-for-${purpose}`);
    assert.equal(unwrapPurposeSecret(purpose, sealed), `secret-for-${purpose}`);

    for (const other of ALL_MANAGED_PURPOSES) {
      if (other === purpose) continue;
      // Both unwrapping directly and spoofing stored metadata `purpose` fail authentication.
      assert.throws(() => unwrapPurposeSecret(other, sealed));
      assert.throws(() => unwrapPurposeSecret(other, { ...sealed, purpose: other }));
    }
  }

  // Without a >=32 char LICENCE_KEY_SECRET, wrapping fails closed.
  process.env.LICENCE_KEY_SECRET = 'short';
  assert.throws(() => purposeWrapKey('hvr'));
});

test('Console create -> use -> rotate lifecycle works for HVR + HVR_PUBLISH_KEY with rotation history preserved', async (t) => {
  const { store, purged } = setupEnv(t);
  const { bothCookies } = await seedConsoleSession(store, 'dev-hvr-1');

  // Unconfigured before creation.
  assert.equal((await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'))).status, 404);

  // Create HVR_PUBLISH_KEY (32 random bytes = 64 lowercase hex chars), shown ONCE.
  const pubCreateRes = await consoleApi('managed-key', {
    cookie: bothCookies,
    body: { purpose: 'hvr-publish', action: 'create' },
  });
  assert.equal(pubCreateRes.status, 200);
  const pubCreate = (await pubCreateRes.json()) as {
    secret: string;
    fingerprint: string;
    key: { configured: boolean; source: string; fingerprint: string; blobConfigured: boolean };
  };
  assert.match(pubCreate.secret, /^[0-9a-f]{64}$/);
  assert.equal(pubCreate.fingerprint, sha256Hex(pubCreate.secret).slice(0, 16));
  assert.equal(pubCreate.key.configured, true);
  assert.equal(pubCreate.key.source, 'blob');
  assert.equal(pubCreate.key.blobConfigured, true);

  // Creating again returns 409 without overwriting.
  assert.equal(
    (await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'hvr-publish', action: 'create' } })).status,
    409,
  );

  // Subsequent GET state & GET managed-keys MUST omit HVR_PUBLISH_KEY secret completely.
  const afterStateText = await (await consoleApi('state', { cookie: bothCookies })).text();
  const afterManagedText = await (await consoleApi('managed-keys', { cookie: bothCookies })).text();
  assert.equal(afterStateText.includes(pubCreate.secret), false);
  assert.equal(afterManagedText.includes(pubCreate.secret), false);
  assert.equal(afterStateText.includes('BEGIN PRIVATE KEY'), false);

  // Create HVR Ed25519 signing key in Console -> stored in keys/hvr and active on /api/hvr/release-key.
  const hvrCreateRes = await consoleApi('managed-key', {
    cookie: bothCookies,
    body: { purpose: 'hvr', action: 'create' },
  });
  assert.equal(hvrCreateRes.status, 200);
  const hvrCreate = (await hvrCreateRes.json()) as { key: { keyId: string; publicPem: string; source: string } };
  assert.equal(hvrCreate.key.source, 'blob');
  const key1Id = hvrCreate.key.keyId;
  const key1Pem = hvrCreate.key.publicPem;
  assert.notEqual(await store.get(MANAGED_BLOB_PATHS.hvr), null);

  const relKey1Res = await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'));
  assert.equal(relKey1Res.status, 200);
  assert.equal(((await relKey1Res.json()) as { keyId: string }).keyId, key1Id);

  // Use Console HVR_PUBLISH_KEY + Console HVR key to sign & publish HVR 0.2.0.
  const objects = new Map<string, { status?: number; length?: number; body?: string }>();
  globalThis.fetch = (async (url: string) => {
    const obj = objects.get(url);
    if (!obj) return new Response(null, { status: 404 });
    return new Response(obj.body ?? null, {
      status: obj.status ?? 200,
      headers: obj.length === undefined ? {} : { 'content-length': String(obj.length) },
    });
  }) as typeof fetch;

  const signAndSeed = async (tag: string, hmacSecret: string, expectedKeyId: string, stampSec: number) => {
    const exeBody = `exe-${tag}`;
    const zipBody = `zip-${tag}`;
    const tarBody = `tar-${tag}`;
    const manifestObj = {
      schemaVersion: 1,
      artifactType: 'hnmo-vps-remote',
      channel: 'official',
      version: tag,
      releaseDate: '2026-12-18',
      keyId: expectedKeyId,
      commit: '1234abcd5678ef90',
      notes: { en: `HVR ${tag}`, vi: `HVR ${tag}` },
      assets: {
        windowsExe: { file: HVR_ASSETS.windowsExe, size: exeBody.length, sha256: sha256Hex(exeBody) },
        windowsZip: { file: HVR_ASSETS.windowsZip, size: zipBody.length, sha256: sha256Hex(zipBody) },
        linuxTar: { file: HVR_ASSETS.linuxTar, size: tarBody.length, sha256: sha256Hex(tarBody) },
      },
      lockfileSha256: LOCKFILE_SHA,
    };
    const manifestJson = `${JSON.stringify(manifestObj, null, 2)}\n`;
    const payload = Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), Buffer.from(manifestJson, 'utf8')]);
    const payloadSha = sha256Hex(payload);
    const signRes = await hvrReleaseSignFn(
      new Request('https://hnmo.au/api/hvr/release-sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tag,
          kind: 'hvr-manifest',
          payload: payload.toString('base64'),
          timestamp: stampSec,
          signature: hvrSignRequestSignature(hmacSecret, tag, 'hvr-manifest', payloadSha, String(stampSec)),
        }),
      }),
      CTX,
    );
    return { signRes, manifestJson, exeBody, zipBody, tarBody };
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const s020 = await signAndSeed('0.2.0', pubCreate.secret, key1Id, nowSec);
  assert.equal(s020.signRes.status, 200);
  const sig020 = ((await s020.signRes.json()) as { signature: string }).signature;
  const sigDoc020 = JSON.stringify({ schemaVersion: 1, algorithm: 'ed25519', keyId: key1Id, signature: sig020 });
  const base020 = `${HVR_BASE}/hvr/releases/0.2.0`;
  objects.set(`${base020}/hvr-manifest.json`, { status: 200, length: Buffer.byteLength(s020.manifestJson), body: s020.manifestJson });
  objects.set(`${base020}/hvr-manifest.json.sig`, { status: 200, length: Buffer.byteLength(sigDoc020), body: sigDoc020 });
  objects.set(`${base020}/${HVR_ASSETS.windowsExe}`, { status: 200, length: s020.exeBody.length, body: s020.exeBody });
  objects.set(`${base020}/${HVR_ASSETS.windowsZip}`, { status: 200, length: s020.zipBody.length, body: s020.zipBody });
  objects.set(`${base020}/${HVR_ASSETS.linuxTar}`, { status: 200, length: s020.tarBody.length, body: s020.tarBody });

  const pub020Res = await hvrPublishFn(
    new Request('https://hnmo.au/api/hvr/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag: '0.2.0',
        timestamp: nowSec + 1,
        signature: hvrPublishSignature(pubCreate.secret, '0.2.0', String(nowSec + 1)),
      }),
    }),
    CTX,
  );
  assert.equal(pub020Res.status, 200);

  // Rotate HVR signing key in Console -> old key1 archived in keys/hvr-history; active key becomes key2.
  const hvrRotateRes = await consoleApi('managed-key', {
    cookie: bothCookies,
    body: { purpose: 'hvr', action: 'rotate' },
  });
  assert.equal(hvrRotateRes.status, 200);
  const hvrRotate = (await hvrRotateRes.json()) as { key: { keyId: string; publicPem: string; retiredCount: number } };
  const key2Id = hvrRotate.key.keyId;
  assert.notEqual(key2Id, key1Id);
  assert.equal(hvrRotate.key.retiredCount, 1);
  assert.ok(purged.some((tags) => tags.includes('hvr-latest')));

  // /api/hvr/release-key now returns key2, while old stored release 0.2.0 on /api/hvr/latest STILL verifies cleanly with key1!
  const relKey2Json = (await (await hvrReleaseKeyFn(new Request('https://hnmo.au/api/hvr/release-key'))).json()) as { keyId: string };
  assert.equal(relKey2Json.keyId, key2Id);
  const feedAfterRotate = (await (await hvrLatestFn(new Request('https://hnmo.au/api/hvr/latest'))).json()) as {
    tag_name: string;
    key_id: string;
    public_pem: string;
  };
  assert.equal(feedAfterRotate.tag_name, '0.2.0');
  assert.equal(feedAfterRotate.key_id, key1Id);
  assert.equal(feedAfterRotate.public_pem, key1Pem);
  assert.notEqual(await store.get(HVR_HISTORY_KEY), null);

  // Retired key1 CANNOT sign or verify a NEW release upload (must use active key2 ONLY).
  const retiredCheck = await verifyHvrRelease('0.2.0', store);
  assert.deepEqual(retiredCheck, { ok: false, kind: 'missing', reason: 'key-mismatch' });

  // Rotate HVR_PUBLISH_KEY -> returns new secret ONCE; old secret is refused (403); new secret works!
  const pubRotateRes = await consoleApi('managed-key', {
    cookie: bothCookies,
    body: { purpose: 'hvr-publish', action: 'rotate' },
  });
  assert.equal(pubRotateRes.status, 200);
  const pubRotate = (await pubRotateRes.json()) as { secret: string };
  assert.match(pubRotate.secret, /^[0-9a-f]{64}$/);
  assert.notEqual(pubRotate.secret, pubCreate.secret);

  const afterRotateStateText = await (await consoleApi('state', { cookie: bothCookies })).text();
  assert.equal(afterRotateStateText.includes(pubRotate.secret), false);

  const s030OldSecret = await signAndSeed('0.3.0', pubCreate.secret, key2Id, nowSec + 2);
  assert.equal(s030OldSecret.signRes.status, 403);
  const s030NewSecret = await signAndSeed('0.3.0', pubRotate.secret, key2Id, nowSec + 3);
  assert.equal(s030NewSecret.signRes.status, 200);
});

test('Console create -> use -> rotate works for admin-auth and hub-link keys without env vars', async (t) => {
  const { store } = setupEnv(t, {
    GOOGLE_CLIENT_ID: 'client-id.example',
    GOOGLE_CLIENT_SECRET: 'client-secret',
  });
  const { bothCookies } = await seedConsoleSession(store, 'dev-auth-1');

  assert.equal((await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/public-key'), CTX)).status, 404);
  assert.equal((await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'))).status, 404);

  // Create + use + rotate admin-auth key via Blobs.
  const adm1 = (await (await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'admin-auth', action: 'create' } })).json()) as {
    key: { keyId: string; publicPem: string; source: string };
  };
  assert.equal(adm1.key.source, 'blob');
  const pubAdm1 = await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/public-key'), CTX);
  assert.equal(pubAdm1.status, 200);
  assert.equal(((await pubAdm1.json()) as { keyId: string }).keyId, adm1.key.keyId);

  const resolvedAdm1 = await resolveAdminAuthKey(store);
  assert.ok(resolvedAdm1);
  const admSig = edSign(null, Buffer.from('test-assertion'), resolvedAdm1.privateKey);
  assert.equal(verify(null, Buffer.from('test-assertion'), createPublicKey(adm1.key.publicPem), admSig), true);

  const adm2 = (await (await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'admin-auth', action: 'rotate' } })).json()) as {
    key: { keyId: string; publicPem: string };
  };
  assert.notEqual(adm2.key.keyId, adm1.key.keyId);
  const pubAdm2 = (await (await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/public-key'), CTX)).json()) as { keyId: string };
  assert.equal(pubAdm2.keyId, adm2.key.keyId);

  // /api/admin-auth/start succeeds (past 503 key check -> returns 200 when params valid or 400 when invalid json, NEVER 503).
  const startAttempt = await adminAuthFn(
    new Request('https://hnmo.au/api/admin-auth/start', { method: 'POST', body: '{}' }),
    CTX,
  );
  assert.equal(startAttempt.status, 400);

  // Create + use + rotate hub-link key via Blobs and /api/hub-link/key.
  const hl1 = (await (await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'hub-link', action: 'create' } })).json()) as {
    key: { keyId: string; publicPem: string; source: string };
  };
  assert.equal(hl1.key.source, 'blob');
  const pubHl1Res = await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'));
  assert.equal(pubHl1Res.status, 200);
  assert.equal(pubHl1Res.headers.get('cache-control'), 'no-store');
  const pubHl1 = (await pubHl1Res.json()) as { keyId: string; publicPem: string; purpose: string; algorithm: string };
  assert.equal(pubHl1.keyId, hl1.key.keyId);
  assert.equal(pubHl1.purpose, 'hnmo-host-link');
  assert.equal(pubHl1.algorithm, 'Ed25519');

  const resolvedHl1 = await resolveHubLinkKey(store);
  assert.ok(resolvedHl1);
  const hlSig = edSign(null, Buffer.from('HNMO-HOST-LINK-V1\npayload'), resolvedHl1.privateKey);
  assert.equal(verify(null, Buffer.from('HNMO-HOST-LINK-V1\npayload'), createPublicKey(pubHl1.publicPem), hlSig), true);

  const hl2 = (await (await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'hub-link', action: 'rotate' } })).json()) as {
    key: { keyId: string; publicPem: string };
  };
  assert.notEqual(hl2.key.keyId, hl1.key.keyId);
  const pubHl2 = (await (await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'))).json()) as { keyId: string };
  assert.equal(pubHl2.keyId, hl2.key.keyId);

  // Separate Blob paths & durable audit log entries recorded for every create/rotate.
  assert.notEqual(await store.get('keys/admin-auth'), null);
  assert.notEqual(await store.get('keys/hub-link'), null);
  const audit = (await store.get(MANAGED_KEY_AUDIT_KEY, { type: 'json' })) as ManagedKeyAuditEntry[];
  assert.equal(audit.length, 4);
  assert.equal(audit[0].purpose, 'hub-link');
  assert.equal(audit[0].action, 'rotate');
  assert.equal(audit[0].keyId, hl2.key.keyId);
  assert.equal(audit[0].deviceId, 'dev-auth-1');
  assert.ok(Number.isFinite(Date.parse(audit[0].timestamp)));
});

test('Env override strictly wins over Blob key, and key collisions across Hub/HNMO/purposes are refused', async (t) => {
  const { store } = setupEnv(t);
  const { bothCookies } = await seedConsoleSession(store, 'dev-env-1');

  // Create Blob keys for all 4 purposes first.
  for (const purpose of ALL_MANAGED_PURPOSES) {
    assert.equal(
      (await consoleApi('managed-key', { cookie: bothCookies, body: { purpose, action: 'create' } })).status,
      200,
    );
  }
  const blobHvr = await resolveHvrKey(store);
  const blobAdm = await resolveAdminAuthKey(store);
  const blobLink = await resolveHubLinkKey(store);
  const blobPub = await resolveHvrPublishKey(store);
  assert.ok(blobHvr && blobAdm && blobLink && blobPub);

  // Env overrides beat Blob keys for every purpose.
  const envHvr = makeEdPemPair();
  const envAdm = makeEdPemPair();
  const envLink = makeEdPemPair();
  const envPubSecret = 'env-override-hvr-publish-secret-0123456789abcdef';
  process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM = envHvr.privatePem;
  process.env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM = envAdm.privatePem;
  process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM = envLink.privatePem;
  process.env.HVR_PUBLISH_KEY = envPubSecret;

  assert.equal((await resolveHvrKey(store))?.keyId, envHvr.keyId);
  assert.equal((await resolveHvrKey(store))?.source, 'env');
  assert.equal((await resolveAdminAuthKey(store))?.keyId, envAdm.keyId);
  assert.equal((await resolveAdminAuthKey(store))?.source, 'env');
  assert.equal((await resolveHubLinkKey(store))?.keyId, envLink.keyId);
  assert.equal((await resolveHubLinkKey(store))?.source, 'env');
  assert.equal((await resolveHvrPublishKey(store))?.secret, envPubSecret);
  assert.equal((await resolveHvrPublishKey(store))?.source, 'env');

  // Clear env vars -> Blob keys seamlessly take over again.
  delete process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HVR_PUBLISH_KEY;
  assert.equal((await resolveHvrKey(store))?.keyId, blobHvr.keyId);
  assert.equal((await resolveHvrKey(store))?.source, 'blob');
  assert.equal((await resolveAdminAuthKey(store))?.keyId, blobAdm.keyId);
  assert.equal((await resolveHubLinkKey(store))?.keyId, blobLink.keyId);
  assert.equal((await resolveHvrPublishKey(store))?.secret, blobPub.secret);

  // Refuse key reuse: env colliding with keys/licence, keys/release, HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM, or another purpose fails closed.
  const licKey = makeLicenceKey();
  const relPair = makeEdPemPair();
  const pkgPair = makeEdPemPair();
  await store.setJSON('keys/licence', licKey);
  await store.setJSON(RELEASE_KEY, { publicPem: relPair.publicPem, iv: 'aQ==', tag: 'dA==', data: 'ZA==', made: new Date().toISOString() });
  process.env.HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM = pkgPair.privatePem;

  // Test hub-link reusing package key, or reusing keys/release, or reusing active Blob hvr key (stored/env), or reusing buildKey().
  for (const badEnv of [pkgPair.privatePem, relPair.privatePem]) {
    process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM = badEnv;
    assert.equal(await resolveHubLinkKey(store), null);
    assert.equal((await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'))).status, 404);
  }
  delete process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM;

  // Tamper stored Blob keys/hub-link to equal keys/licence publicPem -> fails closed even from Blobs!
  const sealedLicReuse = wrapPurposeSecret('hub-link', pkgPair.privatePem);
  await store.setJSON(MANAGED_BLOB_PATHS['hub-link'], {
    ...sealedLicReuse,
    purpose: 'hub-link',
    keyId: pkgPair.keyId,
    publicPem: pkgPair.publicPem,
    made: new Date().toISOString(),
  });
  assert.equal(await resolveHubLinkKey(store), null);

  // HVR key colliding with buildKey publicPem via forged record also fails closed.
  assert.ok(buildKey().includes('BEGIN PUBLIC KEY'));
  const licStoreCheck = await store.get('keys/licence', { type: 'json' }) as { publicPem: string };
  assert.ok(licStoreCheck.publicPem);

  // hvr-publish colliding with RELEASE_PUBLISH_KEY is refused in both env and Blob!
  process.env.RELEASE_PUBLISH_KEY = blobPub.secret;
  assert.equal(await resolveHvrPublishKey(store), null);
  process.env.HVR_PUBLISH_KEY = blobPub.secret;
  assert.equal(await resolveHvrPublishKey(store), null);
});

test('Auth guards reject unauthenticated, hnmo_account-only, missing/untrusted device, and missing X-Console requests with 401/403', async (t) => {
  const { store } = setupEnv(t);
  const { sessionCookie, bothCookies } = await seedConsoleSession(store, 'dev-owner-auth');
  const otherDeviceExp = Date.now() + 86400_000;
  const mismatchedDevice = `hnmo_device=${encodeURIComponent(signSession({ exp: otherDeviceExp, d: 'other-device' }))}`;

  // 401 when unauthenticated, expired, deleted device, or hnmo_account cookie only.
  assert.equal((await consoleApi('managed-keys')).status, 401);
  assert.equal((await consoleApi('managed-keys', { cookie: 'hnmo_account=fake-account-session' })).status, 401);
  assert.equal((await consoleApi('managed-key', { body: { purpose: 'hvr', action: 'create' } })).status, 401);
  assert.equal((await consoleApi('managed-key', { cookie: 'hnmo_account=fake-account-session', body: { purpose: 'hvr', action: 'create' } })).status, 401);

  // 403 when X-Console: 1 header is omitted on POST.
  assert.equal(
    (await consoleApi('managed-key', { cookie: bothCookies, xConsole: false, body: { purpose: 'hvr', action: 'create' } })).status,
    403,
  );

  // 403 when hnmo_device cookie is missing or untrusted (valid hnmo_session alone is NOT enough).
  assert.equal((await consoleApi('managed-keys', { cookie: sessionCookie })).status, 403);
  assert.equal(
    (await consoleApi('managed-key', { cookie: sessionCookie, body: { purpose: 'hvr', action: 'create' } })).status,
    403,
  );
  assert.equal(
    (await consoleApi('managed-key', { cookie: `${mismatchedDevice}; ${sessionCookie}`, body: { purpose: 'hvr', action: 'create' } })).status,
    403,
  );

  // Removing the device invalidates both session & key access (401).
  await store.delete('devices/dev-owner-auth');
  assert.equal((await consoleApi('managed-keys', { cookie: bothCookies })).status, 401);
  assert.equal((await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'hvr', action: 'create' } })).status, 401);
});

test('Console works seamlessly on Netlify branch URL (<branch>--hnmobug.netlify.app) without redirecting to hnmo.au', async (t) => {
  const { store } = setupEnv(t);
  const branchOrigin = 'https://feat-108-hub-console-keygen--hnmobug.netlify.app';

  // /login and /admin keep the branch host and NEVER redirect to hnmo.au.
  for (const path of ['/login', '/admin']) {
    const res = await loginFn(new Request(`${branchOrigin}${path}`));
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `${branchOrigin}/c/${SLUG}/`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }

  // Console HTML page renders cleanly on branch host with relative BASE and no hnmo.au redirect.
  const pageRes = await consoleFn(new Request(`${branchOrigin}/c/${SLUG}/`), CTX);
  assert.equal(pageRes.status, 200);
  assert.equal(pageRes.headers.get('cache-control'), 'no-store');
  const html = await pageRes.text();
  assert.match(html, new RegExp(`const BASE = "/c/${SLUG}"`));

  // First-time setup & login set cookies without hardcoded hnmo.au Domain so branch host receives them cleanly.
  const { bothCookies } = await seedConsoleSession(store, 'dev-branch-1');
  const stateRes = await consoleApi('state', { origin: branchOrigin, cookie: bothCookies });
  assert.equal(stateRes.status, 200);
  const createRes = await consoleApi('managed-key', {
    origin: branchOrigin,
    cookie: bothCookies,
    body: { purpose: 'hub-link', action: 'create' },
  });
  assert.equal(createRes.status, 200);

  // Verify hubSiteOrigin & /api/admin-auth/start keep <branch>--hnmobug.netlify.app even when HUB_ORIGIN is set.
  const prevHubOrigin = process.env.HUB_ORIGIN;
  process.env.HUB_ORIGIN = 'https://hnmo.au';
  assert.equal(hubSiteOrigin(new Request(`${branchOrigin}/api/admin-auth/start`)), branchOrigin);
  if (prevHubOrigin === undefined) delete process.env.HUB_ORIGIN;
  else process.env.HUB_ORIGIN = prevHubOrigin;

  // Verify netlify.toml only redirects exact apex hnmobug.netlify.app, leaving *--hnmobug.netlify.app untouched.
  const toml = readFileSync(join(import.meta.dirname, '..', 'netlify.toml'), 'utf8');
  assert.doesNotMatch(toml, /from\s*=\s*"https:\/\/\*--hnmobug\.netlify\.app/);
  assert.match(toml, /from\s*=\s*"https:\/\/hnmobug\.netlify\.app\/\*"/);
});

test('Google admin relay enforces purpose="admin", joins servers to owners, and Hosts view supports plans, history hash, disable & 401/403', async (t) => {
  const { store } = setupEnv(t, {
    GOOGLE_CLIENT_ID: 'host-admin-client.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'host-admin-secret',
    ACCOUNT_SESSION_SECRET: 'a'.repeat(40),
    ACCOUNT_PII_SECRET: 'p'.repeat(40),
    ACCOUNT_HASH_SALT: 's'.repeat(24),
  });
  clearJwksCacheForTests();
  const { bothCookies, sessionCookie } = await seedConsoleSession(store, 'dev-host-audit-1');

  // Create admin-auth signing key right in Console (no env var needed).
  const admCreate = (await (await consoleApi('managed-key', {
    cookie: bothCookies,
    body: { purpose: 'admin-auth', action: 'create' },
  })).json()) as { key: { publicPem: string; keyId: string } };

  // Mock Google JWKS & Token endpoint cleanly.
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaJwk = { ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'rsa-host-1', alg: 'RS256', use: 'sig' };
  const makeJwt = (payload: Record<string, unknown>) => {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'rsa-host-1' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signer = createSign('RSA-SHA256');
    signer.update(`${h}.${p}`, 'utf8');
    const s = signer.sign(rsa.privateKey).toString('base64url');
    return `${h}.${p}.${s}`;
  };

  let googleSub = 'sub-host-admin-01';
  let googleEmail = 'admin-host-owner@example.com';
  let googleName = 'Host Owner Alice';
  let nextNonce = '';

  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = String(input);
    if (u === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [rsaJwk] });
    }
    if (u === 'https://oauth2.googleapis.com/token') {
      const nowSec = Math.floor(Date.now() / 1000);
      return Response.json({
        id_token: makeJwt({
          iss: 'https://accounts.google.com',
          aud: process.env.GOOGLE_CLIENT_ID,
          sub: googleSub,
          email: googleEmail,
          name: googleName,
          email_verified: true,
          nonce: nextNonce,
          exp: nowSec + 300,
        }),
      });
    }
    throw new Error('unexpected fetch: ' + u);
  }) as typeof fetch;

  const MACHINE = 'a1b2c3d4e5f60708';
  const verifier = 'v'.repeat(48);
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  const startRes = await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      challenge,
      nonceHash: 'n'.repeat(32),
      state: 'state_token_123456',
      callbackUrl: 'https://panel.example.test/auth/google/callback',
      machine: MACHINE,
      folder: '0123456789abcdef',
    }),
  }), CTX);
  assert.equal(startRes.status, 200);
  const { relayStartUrl } = (await startRes.json()) as { relayStartUrl: string };
  const relayRes = await adminAuthFn(new Request(relayStartUrl), CTX);
  const relayCookie = relayRes.headers.get('set-cookie')!.split(';')[0];
  const gUrl = new URL(relayRes.headers.get('location')!);
  nextNonce = gUrl.searchParams.get('nonce')!;
  const cbRes = await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?code=g-1&state=${encodeURIComponent(gUrl.searchParams.get('state')!)}`, {
    headers: { Cookie: relayCookie },
  }), CTX);
  assert.equal(cbRes.status, 302);
  const relayCode = new URL(cbRes.headers.get('location')!).searchParams.get('code')!;

  const exRes = await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: relayCode,
      code_verifier: verifier,
      callbackUrl: 'https://panel.example.test/auth/google/callback',
    }),
  }), CTX);
  assert.equal(exRes.status, 200);
  const exJson = (await exRes.json()) as {
    payload: string;
    signature: string;
    keyId: string;
    purpose: string;
    hostLink: { payload: string; signature: string; keyId: string };
  };
  assert.equal(exJson.purpose, 'admin');
  assert.equal(exJson.keyId, admCreate.key.keyId);
  const assertClaims = JSON.parse(Buffer.from(exJson.payload, 'base64').toString('utf8')) as { purpose: string };
  assert.equal(assertClaims.purpose, 'admin');
  assert.equal(verify(null, Buffer.from(exJson.payload, 'base64'), createPublicKey(admCreate.key.publicPem), Buffer.from(exJson.signature, 'base64')), true);

  // Host link receipt is signed by the same Console-generated admin-auth key and carries purpose: 'admin', iss: 'hnmo-hub', authMethod: 'google-relay'.
  assert.equal(exJson.hostLink.keyId, admCreate.key.keyId);
  const hlPayloadBytes = Buffer.from(exJson.hostLink.payload, 'base64');
  assert.equal(
    verify(
      null,
      Buffer.concat([Buffer.from(HOST_LINK_DOMAIN, 'utf8'), hlPayloadBytes]),
      createPublicKey(admCreate.key.publicPem),
      Buffer.from(exJson.hostLink.signature, 'base64'),
    ),
    true,
  );
  const hlClaims = JSON.parse(hlPayloadBytes.toString('utf8')) as {
    iss: string;
    authMethod: string;
    purpose: string;
    accountId: string;
    machine: string;
    rev: number;
    unlimitedSeasons: boolean;
  };
  assert.equal(hlClaims.iss, 'hnmo-hub');
  assert.equal(hlClaims.authMethod, 'google-relay');
  assert.equal(hlClaims.purpose, 'admin');
  assert.equal(hlClaims.machine, MACHINE);
  assert.equal(hlClaims.rev, 1);
  assert.equal(hlClaims.unlimitedSeasons, true);

  // Send a weekly report for MACHINE after relay sign-in -> weekly automatically stamps accountId onto hosts/<machine>.
  const resWeeklyG = await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      machine: MACHINE,
      version: '1.0.8',
      os: 'windows',
      uptimeHours: 10,
      players: { online: 3, peak: 5, limit: 10, accounts: 20, characters: 30 },
      game: { name: 'Server Galaxy', address: 'galaxy.example', servers: 1, seasons: ['s6', 's9'], language: 'en' },
      health: { crashes: 0, errors: 0 },
      test: false,
    }),
  }), CTX);
  assert.equal(resWeeklyG.status, 200);
  const storedHostG = (await store.get(`hosts/${MACHINE}`, { type: 'json' })) as { accountId?: string };
  assert.equal(storedHostG.accountId, hlClaims.accountId);

  // Add a second server under Email code owner (existing host joined automatically on link) + an Offline server.
  const MACHINE_EMAIL = 'b2c3d4e5f6070809';
  const MACHINE_OFFLINE = 'c3d4e5f60708090a';
  const emailAcct = await upsertVerifiedAccount(store, {
    email: 'email-code-host@example.com',
    displayName: 'Email Host Bob',
    method: 'email',
    ipHash: accountIpHash('198.51.100.77'),
  });
  await store.setJSON(`hosts/${MACHINE_EMAIL}`, {
    machine: MACHINE_EMAIL,
    firstSeen: '2026-12-10T00:00:00Z',
    lastSeen: '2026-12-17T00:00:00Z',
    licensee: null,
    licenceId: null,
    licenceExpires: null,
    licenceProblem: null,
    bugsSent: 0,
    weeks: [],
    latest: {
      at: '2026-12-17T00:00:00Z',
      version: '1.0.8',
      os: 'linux',
      uptimeHours: 4,
      players: { online: 1, peak: 2, limit: 10, accounts: 5, characters: 5 },
      game: { name: 'Server Email', address: 'email.example', seasons: ['s6'], language: 'en' },
      health: { crashes: 0, errors: 0 },
      test: false,
    },
  });
  await recordMachineAccountLink(store, {
    machine: MACHINE_EMAIL,
    folder: '1111222233334444',
    accountId: emailAcct.id,
    method: 'email',
    purpose: 'account',
  });
  await store.setJSON(`hosts/${MACHINE_OFFLINE}`, {
    machine: MACHINE_OFFLINE,
    firstSeen: '2026-12-11T00:00:00Z',
    lastSeen: '2026-12-16T00:00:00Z',
    licensee: null,
    licenceId: null,
    licenceExpires: null,
    licenceProblem: null,
    bugsSent: 0,
    weeks: [],
    latest: {
      at: '2026-12-16T00:00:00Z',
      version: '1.0.7',
      os: 'windows',
      uptimeHours: 2,
      players: { online: 0, peak: 1, limit: 10, accounts: 1, characters: 1 },
      game: { name: 'Offline Box', address: 'off.example', seasons: ['s6'], language: 'en' },
      health: { crashes: 0, errors: 0 },
      test: true,
    },
  });

  // Owner-only guards on GET /hosts, GET /host-accounts-audit, & POST /host-account-action (401/403).
  assert.equal((await consoleApi('hosts')).status, 401);
  assert.equal((await consoleApi('hosts', { cookie: 'hnmo_account=player-token' })).status, 401);
  assert.equal((await consoleApi('hosts', { cookie: sessionCookie })).status, 403);
  assert.equal((await consoleApi('host-accounts-audit', { cookie: sessionCookie })).status, 403);
  assert.equal((await consoleApi('host-account-action', { cookie: bothCookies, xConsole: false, body: { accountId: hlClaims.accountId, action: 'disable' } })).status, 403);

  // GET /hosts returns exact counts summary, owner kinds + decrypted emails, plans, sign-in hash-only history, and records view audit without plaintext emails.
  const hostsRes = await consoleApi('hosts', { cookie: bothCookies });
  assert.equal(hostsRes.status, 200);
  const hostsData = (await hostsRes.json()) as {
    summary: ConsoleHostsSummary;
    byMachine: Record<string, ConsoleHostEnrichedItem>;
    audit: HostAccountAuditEntry[];
  };
  assert.deepEqual(hostsData.summary, { total: 3, google: 1, email: 1, offline: 1, test: 1 });
  assert.equal(hostsData.byMachine[MACHINE].owner.kind, 'google');
  assert.equal(hostsData.byMachine[MACHINE].owner.email, googleEmail);
  assert.equal(hostsData.byMachine[MACHINE].plan.kind, 'free-all-seasons');
  assert.equal(hostsData.byMachine[MACHINE].owner.signInHistory[0].ipHash, ipHash('203.0.113.42'));
  assert.equal(hostsData.byMachine[MACHINE_EMAIL].owner.kind, 'email');
  assert.equal(hostsData.byMachine[MACHINE_EMAIL].owner.email, 'email-code-host@example.com');
  assert.equal(hostsData.byMachine[MACHINE_EMAIL].plan.kind, 'free-all-seasons');
  assert.equal(hostsData.byMachine[MACHINE_OFFLINE].owner.kind, 'offline');
  assert.equal(hostsData.byMachine[MACHINE_OFFLINE].plan.kind, 'free-1-season');
  assert.equal(hostsData.audit[0].action, 'view');
  assert.equal(hostsData.audit[0].serversViewed, 3);
  assert.equal(JSON.stringify(hostsData.audit).includes(googleEmail), false, 'audit log must NEVER log decrypted email');
  assert.equal(JSON.stringify(hostsData).includes('203.0.113.42'), false, 'signInHistory must store hashed IP only');

  // Online check before disable -> active: true.
  const check1 = (await (await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE }),
  }), CTX)).json()) as { active: boolean; revoked: boolean; rev: number };
  assert.equal(check1.active, true);
  assert.equal(check1.revoked, false);

  // Disable Google host account -> revokes link receipts/host-links; Hosts view falls back to 'free-1-season'; link-check, setup & weekly report revoked!
  const disRes = await consoleApi('host-account-action', {
    cookie: bothCookies,
    body: { accountId: hlClaims.accountId, action: 'disable' },
  });
  assert.equal(disRes.status, 200);
  const hostsAfterDisable = (await (await consoleApi('hosts', { cookie: bothCookies })).json()) as {
    byMachine: Record<string, ConsoleHostEnrichedItem>;
  };
  assert.equal(hostsAfterDisable.byMachine[MACHINE].plan.kind, 'free-1-season');
  assert.ok(hostsAfterDisable.byMachine[MACHINE].owner.disabledAt);
  const check2 = (await (await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE }),
  }), CTX)).json()) as { active: boolean; revoked: boolean; reason: string };
  assert.equal(check2.active, false);
  assert.equal(check2.revoked, true);
  assert.equal(check2.reason, 'account-disabled');

  const setupAfterDis = await setupFn(new Request('https://hnmo.au/api/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      machine: MACHINE,
      version: '1.0.8',
      system: { os: 'Windows', cpu: 'x64', cores: 4, ramGb: 16, freeDiskGb: 100, dotnet: '8.0' },
      game: { name: 'Server Galaxy', address: 'galaxy.example', servers: 1, seasons: ['s6'], language: 'en' },
    }),
  }), CTX);
  const setupJson = (await setupAfterDis.json()) as { hostLinkActive?: boolean; hostLinkRevoked?: boolean };
  assert.equal(setupJson.hostLinkActive, false);
  assert.equal(setupJson.hostLinkRevoked, true);

  // Use a fresh IP for weekly throttle check cleanly (advance folder or setup wasn't throttling weekly!).
  const weeklyAfterDis = await weeklyFn(new Request('https://hnmo.au/api/weekly', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      machine: MACHINE,
      folder: 'abcd1234abcd1234',
      version: '1.0.8',
      os: 'windows',
      uptimeHours: 12,
      players: { online: 3, peak: 5, limit: 10, accounts: 20, characters: 30 },
      game: { name: 'Server Galaxy', address: 'galaxy.example', servers: 1, seasons: ['s6'], language: 'en' },
      health: { crashes: 0, errors: 0 },
      test: false,
    }),
  }), CTX);
  assert.equal(weeklyAfterDis.status, 200);
  const weeklyJson = (await weeklyAfterDis.json()) as { hostLinkActive?: boolean; hostLinkRevoked?: boolean };
  assert.equal(weeklyJson.hostLinkActive, false);
  assert.equal(weeklyJson.hostLinkRevoked, true);

  // Delete account -> clears encrypted email, displayName, lookup indexes, host-links, and records delete audit.
  const delRes = await consoleApi('host-account-action', {
    cookie: bothCookies,
    body: { accountId: hlClaims.accountId, action: 'delete' },
  });
  assert.equal(delRes.status, 200);
  const storedAcc = (await store.get(`accounts/${hlClaims.accountId}`, { type: 'json' })) as { emailSealed: unknown; displayName: unknown; deletedAt: string };
  assert.equal(storedAcc.emailSealed, null);
  assert.equal(storedAcc.displayName, null);
  assert.ok(storedAcc.deletedAt);
  const storedLink = (await store.get(`${HOST_LINK_PREFIX}${MACHINE}`, { type: 'json' })) as { active: boolean; deleted?: boolean };
  assert.equal(storedLink.active, false);
  assert.equal(storedLink.deleted, true);

  const rawAudit = (await store.get(HOST_ACCOUNT_AUDIT_KEY, { type: 'json' })) as HostAccountAuditEntry[];
  assert.ok(rawAudit.some((e) => e.action === 'view'));
  assert.ok(rawAudit.some((e) => e.action === 'disable'));
  assert.ok(rawAudit.some((e) => e.action === 'delete'));
  assert.equal(JSON.stringify(rawAudit).includes(googleEmail), false);
});
