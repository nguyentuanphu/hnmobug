// Automated tests for auto-generated Console Ed25519 keys, HKDF-SHA256 per-purpose wrapping,
// env override precedence, collision refusal, GitHub OIDC verifier & HNMO HMAC retirement,
// Keys & secrets inventory + audit, X-Console: 1 GET/POST guards, raw IP redaction, branch preview compatibility,
// hub-link receipt signing isolation, link-check proof/rate-limit, anti-takeover/revival, and PII wipe on deletion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, createPublicKey, createSign, generateKeyPairSync, sign as edSign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sign as signSession } from '../netlify/lib/auth.mts';
import { ADMIN_AUTH_SIGN_DOMAIN } from '../netlify/lib/admin-auth.mts';
import {
  ACCOUNT_COOKIE,
  accountHash,
  accountIpHash,
  clearJwksCacheForTests,
  createSession,
  hubSiteOrigin,
  upsertVerifiedAccount,
} from '../netlify/lib/accounts.mts';
import { usePurgerForTests } from '../netlify/lib/cdn.mts';
import {
  clearGithubJwksCacheForTests,
  GITHUB_OIDC_JWKS_URL,
  GITHUB_OIDC_TARGETS,
  readOidcMigrationStateSafe,
  useGithubJwksFetcherForTests,
} from '../netlify/lib/github-oidc.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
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
  unwrapPurposeSecret,
  wrapPurposeSecret,
  type ManagedKeyAuditEntry,
} from '../netlify/lib/hub-keys.mts';
import { HVR_ASSETS, HVR_SIGN_DOMAIN, verifyHvrRelease } from '../netlify/lib/hvr-latest.mts';
import { buildKeysAndSecretsInventory, type KeysAndSecretsPayload } from '../netlify/lib/keys-secrets.mts';
import { keyIdOf, makeLicenceKey } from '../netlify/lib/keys.mts';
import { buildKey } from '../netlify/lib/license.mts';
import { publishSignature } from '../netlify/lib/publish-release.mts';
import { makeReleaseKey, RELEASE_KEY, signRequestSignature } from '../netlify/lib/release-sign.mts';
import { newAutoErrorKey } from '../netlify/lib/shop.mts';
import accountAuthFn from '../netlify/functions/account-auth.mts';
import accountPortalFn from '../netlify/functions/account-portal.mts';
import adminAuthFn from '../netlify/functions/admin-auth.mts';
import consoleFn from '../netlify/functions/console.mts';
import hubLinkKeyFn from '../netlify/functions/hub-link-key.mts';
import hvrAuthFn from '../netlify/functions/hvr-auth.mts';
import hvrLatestFn from '../netlify/functions/hvr-latest.mts';
import hvrPublishFn from '../netlify/functions/hvr-publish.mts';
import hvrReleaseKeyFn from '../netlify/functions/hvr-release-key.mts';
import hvrReleaseSignFn from '../netlify/functions/hvr-release-sign.mts';
import loginFn from '../netlify/functions/login.mts';
import publishReleaseFn from '../netlify/functions/publish-release.mts';
import releaseSignFn from '../netlify/functions/release-sign.mts';
import setupFn from '../netlify/functions/setup.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import { memoryStore } from './memory-store.mts';
// Owner, 20 Dec 2026: self-delete is off in production; these tests exercise the wipe path behind the switch.
process.env.HNMO_ACCOUNT_SELF_DELETE = '1';

const BASE_LICENCE_SECRET = 'k'.repeat(40);
const CTX = { ip: '203.0.113.42' };
const SLUG = 'testslug12345678';
const HVR_BASE = 'https://cdn.example/hnmo-hvr';
const HNMO_BASE = 'https://cdn.example/hnmo';
const HNMO_HMAC = 'legacy-release-publish-key-0123456789abcdef01234567';
const LOCKFILE_SHA = 'd'.repeat(64);
const sha256Hex = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');

const oidcRsa1 = generateKeyPairSync('rsa', { modulusLength: 2048 });
const oidcRsa2 = generateKeyPairSync('rsa', { modulusLength: 2048 });
const oidcJwk1 = {
  ...(oidcRsa1.publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
  kid: 'gh-oidc-1',
  alg: 'RS256',
  use: 'sig',
};
const oidcJwk2 = {
  ...(oidcRsa2.publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
  kid: 'gh-oidc-2',
  alg: 'RS256',
  use: 'sig',
};
let jtiCounter = 0;

function makeOidcJwt(
  target: 'hnmo' | 'dktx',
  overrides: Record<string, unknown> = {},
  keyOpt: { key: typeof oidcRsa1.privateKey; kid: string } = { key: oidcRsa1.privateKey, kid: 'gh-oidc-1' },
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const spec = GITHUB_OIDC_TARGETS[target];
  const ref = typeof overrides.ref === 'string'
    ? overrides.ref
    : target === 'hnmo'
      ? 'refs/heads/main'
      : 'refs/tags/v0.2.0';
  const payload = {
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'https://hnmo.au',
    repository: spec.repository,
    repository_id: spec.repositoryId,
    repository_owner: spec.repositoryOwner,
    repository_owner_id: spec.repositoryOwnerId,
    environment: spec.environment,
    event_name: 'push',
    ref,
    workflow_ref: `${spec.repository}/${spec.workflowFile}@${ref}`,
    job_workflow_ref: `${spec.repository}/${spec.workflowFile}@${ref}`,
    iat: nowSec - 10,
    exp: nowSec + 120,
    jti: `oidc-jti-${target}-${++jtiCounter}-${nowSec}`,
    ...overrides,
  };
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: keyOpt.kid })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const s = createSign('RSA-SHA256').update(`${h}.${p}`, 'utf8').sign(keyOpt.key).toString('base64url');
  return `${h}.${p}.${s}`;
}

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
  let currentJwks = [oidcJwk1];
  useGithubJwksFetcherForTests(async (url) => {
    if (String(url) === GITHUB_OIDC_JWKS_URL) {
      return new Response(JSON.stringify({ keys: currentJwks }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(null, { status: 404 });
  });
  clearGithubJwksCacheForTests();

  process.env.SESSION_SECRET = 's'.repeat(40);
  process.env.LICENCE_KEY_SECRET = BASE_LICENCE_SECRET;
  process.env.CONSOLE_SLUG = SLUG;
  process.env.HVR_UPDATES_URL = `${HVR_BASE}/`;
  process.env.UPDATES_URL = `${HNMO_BASE}/`;
  delete process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_HVR_SIGNING_PUBLIC_KEY_PEM;
  delete process.env.HUB_HVR_SIGNING_KEY_MAP;
  delete process.env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_HVR_AUTH_SIGNING_PUBLIC_KEY_PEM;
  delete process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_LINK_SIGNING_PUBLIC_KEY_PEM;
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
    useGithubJwksFetcherForTests(null);
    clearGithubJwksCacheForTests();
    globalThis.fetch = savedFetch;
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    Object.assign(process.env, savedEnv);
  });

  return {
    store,
    purged,
    setJwks: (keys: typeof currentJwks) => { currentJwks = keys; },
  };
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
  if (opts.xConsole !== false) headers['X-Console'] = '1';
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
      assert.throws(() => unwrapPurposeSecret(other, sealed));
      assert.throws(() => unwrapPurposeSecret(other, { ...sealed, purpose: other }));
    }
  }

  process.env.LICENCE_KEY_SECRET = 'short';
  assert.throws(() => purposeWrapKey('hvr'));
});

test('First-use auto-gen + Rotate-only lifecycle works for HVR (with OIDC + history), admin-auth, and hub-link', async (t) => {
  const { store, purged } = setupEnv(t, {
    GOOGLE_CLIENT_ID: 'client-id.example',
    GOOGLE_CLIENT_SECRET: 'client-secret',
  });
  const { bothCookies } = await seedConsoleSession(store, 'dev-hvr-1');

  // Fails closed 404 when LICENCE_KEY_SECRET is unset and no env key exists.
  delete process.env.LICENCE_KEY_SECRET;
  assert.equal((await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'))).status, 404);
  assert.equal((await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/public-key'), CTX)).status, 404);
  assert.equal((await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key'), CTX)).status, 404);
  assert.equal((await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'))).status, 404);

  // Restore LICENCE_KEY_SECRET -> first call to each public key endpoint auto-creates its own HKDF-wrapped Blob key!
  process.env.LICENCE_KEY_SECRET = BASE_LICENCE_SECRET;

  const relKey1Res = await hvrReleaseKeyFn(new Request('https://hub.example/api/hvr/release-key'));
  const admKey1Res = await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/public-key'), CTX);
  const hvrAuthKey1Res = await hvrAuthFn(new Request('https://hnmo.au/api/hvr-auth/public-key'), CTX);
  const hlKey1Res = await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'));
  assert.equal(relKey1Res.status, 200);
  assert.equal(admKey1Res.status, 200);
  assert.equal(hvrAuthKey1Res.status, 200);
  assert.equal(hlKey1Res.status, 200);
  const relKey1 = (await relKey1Res.json()) as { keyId: string; publicPem: string };
  const admKey1 = (await admKey1Res.json()) as { keyId: string; publicPem: string };
  const hvrAuthKey1 = (await hvrAuthKey1Res.json()) as { keyId: string; publicKeyPem: string; purpose: string };
  const hlKey1 = (await hlKey1Res.json()) as { keyId: string; publicPem: string; purpose: string };
  assert.equal(hvrAuthKey1.purpose, 'hvr-google-signin-v1');
  assert.equal(hlKey1.purpose, 'hnmo-host-link');
  assert.equal(new Set([relKey1.keyId, admKey1.keyId, hvrAuthKey1.keyId, hlKey1.keyId]).size, 4);
  for (const purpose of ALL_MANAGED_PURPOSES) {
    assert.notEqual(await store.get(MANAGED_BLOB_PATHS[purpose]), null);
  }

  // Console rejects legacy 'create' action (auto-created + Rotate-only!) and legacy 'hvr-publish' purpose.
  assert.equal((await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'hvr', action: 'create' } })).status, 400);
  assert.equal((await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'hvr-publish', action: 'rotate' } })).status, 400);

  // Sign & publish HVR 0.2.0 using GitHub OIDC (nguyentuanphu/dktx) + auto-created HVR key.
  const objects = new Map<string, { status?: number; length?: number; body?: string }>();
  globalThis.fetch = (async (url: string) => {
    const obj = objects.get(url);
    if (!obj) return new Response(null, { status: 404 });
    return new Response(obj.body ?? null, {
      status: obj.status ?? 200,
      headers: obj.length === undefined ? {} : { 'content-length': String(obj.length) },
    });
  }) as typeof fetch;

  const exeBody = 'exe-0.2.0';
  const zipBody = 'zip-0.2.0';
  const tarBody = 'tar-0.2.0';
  const manifestObj = {
    schemaVersion: 1,
    artifactType: 'hnmo-vps-remote',
    channel: 'official',
    version: '0.2.0',
    releaseDate: '2026-12-18',
    keyId: relKey1.keyId,
    commit: '1234abcd5678ef90',
    notes: { en: 'HVR 0.2.0', vi: 'HVR 0.2.0' },
    assets: {
      windowsExe: { file: HVR_ASSETS.windowsExe, size: exeBody.length, sha256: sha256Hex(exeBody) },
      windowsZip: { file: HVR_ASSETS.windowsZip, size: zipBody.length, sha256: sha256Hex(zipBody) },
      linuxTar: { file: HVR_ASSETS.linuxTar, size: tarBody.length, sha256: sha256Hex(tarBody) },
    },
    lockfileSha256: LOCKFILE_SHA,
  };
  const manifestJson = `${JSON.stringify(manifestObj, null, 2)}\n`;
  const payload = Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), Buffer.from(manifestJson, 'utf8')]);
  const signRes = await hvrReleaseSignFn(
    new Request('https://hnmo.au/api/hvr/release-sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeOidcJwt('dktx')}` },
      body: JSON.stringify({ tag: '0.2.0', kind: 'hvr-manifest', payload: payload.toString('base64') }),
    }),
    CTX,
  );
  assert.equal(signRes.status, 200);
  const sig020 = ((await signRes.json()) as { signature: string }).signature;
  const sigDoc020 = JSON.stringify({ schemaVersion: 1, algorithm: 'ed25519', keyId: relKey1.keyId, signature: sig020 });
  const base020 = `${HVR_BASE}/hvr/releases/0.2.0`;
  objects.set(`${base020}/hvr-manifest.json`, { status: 200, length: Buffer.byteLength(manifestJson), body: manifestJson });
  objects.set(`${base020}/hvr-manifest.json.sig`, { status: 200, length: Buffer.byteLength(sigDoc020), body: sigDoc020 });
  objects.set(`${base020}/${HVR_ASSETS.windowsExe}`, { status: 200, length: exeBody.length, body: exeBody });
  objects.set(`${base020}/${HVR_ASSETS.windowsZip}`, { status: 200, length: zipBody.length, body: zipBody });
  objects.set(`${base020}/${HVR_ASSETS.linuxTar}`, { status: 200, length: tarBody.length, body: tarBody });

  const pub020Res = await hvrPublishFn(
    new Request('https://hnmo.au/api/hvr/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeOidcJwt('dktx')}` },
      body: JSON.stringify({ tag: '0.2.0' }),
    }),
    CTX,
  );
  assert.equal(pub020Res.status, 200);

  // Rotate HVR, admin-auth, and hub-link via Console Rotate -> keys change, history archived for HVR, audit records auto-create + rotate!
  const hvrRotateRes = await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'hvr', action: 'rotate' } });
  const admRotateRes = await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'admin-auth', action: 'rotate' } });
  const hlRotateRes = await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'hub-link', action: 'rotate' } });
  assert.equal(hvrRotateRes.status, 200);
  assert.equal(admRotateRes.status, 200);
  assert.equal(hlRotateRes.status, 200);
  const hvrRotate = (await hvrRotateRes.json()) as { key: { keyId: string; retiredCount: number } };
  const admRotate = (await admRotateRes.json()) as { key: { keyId: string } };
  const hlRotate = (await hlRotateRes.json()) as { key: { keyId: string } };
  assert.notEqual(hvrRotate.key.keyId, relKey1.keyId);
  assert.notEqual(admRotate.key.keyId, admKey1.keyId);
  assert.notEqual(hlRotate.key.keyId, hlKey1.keyId);
  assert.equal(hvrRotate.key.retiredCount, 1);
  assert.ok(purged.some((tags) => tags.includes('hvr-latest')));

  // Old 0.2.0 release on /api/hvr/latest STILL verifies with archived key1 while new upload verification rejects retired key1!
  const feedAfterRotate = (await (await hvrLatestFn(new Request('https://hnmo.au/api/hvr/latest'))).json()) as {
    key_id: string;
    public_pem: string;
  };
  assert.equal(feedAfterRotate.key_id, relKey1.keyId);
  assert.equal(feedAfterRotate.public_pem, relKey1.publicPem);
  assert.notEqual(await store.get(HVR_HISTORY_KEY), null);
  assert.deepEqual(await verifyHvrRelease('0.2.0', store), { ok: false, kind: 'missing', reason: 'key-mismatch' });

  const audit = (await store.get(MANAGED_KEY_AUDIT_KEY, { type: 'json' })) as ManagedKeyAuditEntry[];
  assert.ok(audit.some((e) => e.action === 'auto-create' && e.purpose === 'hvr'));
  assert.ok(audit.some((e) => e.action === 'rotate' && e.purpose === 'hub-link' && e.keyId === hlRotate.key.keyId));
});

test('Env override strictly wins over Blob key, and key collisions across Hub/HNMO/purposes are refused', async (t) => {
  const { store } = setupEnv(t);
  const { bothCookies } = await seedConsoleSession(store, 'dev-env-1');

  // Auto-generate Blob keys on first use for all 3 purposes.
  const blobHvr = await resolveHvrKey(store);
  const blobAdm = await resolveAdminAuthKey(store);
  const blobLink = await resolveHubLinkKey(store);
  assert.ok(blobHvr && blobAdm && blobLink);
  assert.equal(blobHvr.source, 'blob');

  // Env overrides beat Blob keys for every purpose.
  const envHvr = makeEdPemPair();
  const envAdm = makeEdPemPair();
  const envLink = makeEdPemPair();
  process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM = envHvr.privatePem;
  process.env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM = envAdm.privatePem;
  process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM = envLink.privatePem;

  assert.equal((await resolveHvrKey(store))?.keyId, envHvr.keyId);
  assert.equal((await resolveHvrKey(store))?.source, 'env');
  assert.equal((await resolveAdminAuthKey(store))?.keyId, envAdm.keyId);
  assert.equal((await resolveHubLinkKey(store))?.keyId, envLink.keyId);

  // Clear env vars -> Blob keys take back over seamlessly.
  delete process.env.HUB_HVR_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_ADMIN_AUTH_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_HVR_AUTH_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.HUB_HVR_AUTH_SIGNING_PUBLIC_KEY_PEM;
  delete process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM;
  assert.equal((await resolveHvrKey(store))?.keyId, blobHvr.keyId);
  assert.equal((await resolveAdminAuthKey(store))?.keyId, blobAdm.keyId);
  assert.equal((await resolveHubLinkKey(store))?.keyId, blobLink.keyId);

  // Collision checks: env or Blob key reusing keys/release, keys/licence, package key, or another purpose fails closed!
  await store.setJSON('keys/licence', makeLicenceKey());
  const relPair = makeEdPemPair();
  const pkgPair = makeEdPemPair();
  await store.setJSON(RELEASE_KEY, { publicPem: relPair.publicPem, iv: 'aQ==', tag: 'dA==', data: 'ZA==', made: new Date().toISOString() });
  process.env.HUB_PACKAGE_SIGNING_PRIVATE_KEY_PEM = pkgPair.privatePem;

  for (const badEnv of [pkgPair.privatePem, relPair.privatePem]) {
    process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM = badEnv;
    assert.equal(await resolveHubLinkKey(store), null);
    assert.equal((await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'))).status, 404);
  }
  delete process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM;

  const sealedReuse = wrapPurposeSecret('hub-link', pkgPair.privatePem);
  await store.setJSON(MANAGED_BLOB_PATHS['hub-link'], {
    ...sealedReuse,
    purpose: 'hub-link',
    keyId: pkgPair.keyId,
    publicPem: pkgPair.publicPem,
    made: new Date().toISOString(),
  });
  assert.equal(await resolveHubLinkKey(store), null);
  assert.ok(buildKey().includes('BEGIN PUBLIC KEY'));
  // Ensure Rotate restores a non-colliding Blob key cleanly.
  assert.equal((await consoleApi('managed-key', { cookie: bothCookies, body: { purpose: 'hub-link', action: 'rotate' } })).status, 200);
  assert.ok(await resolveHubLinkKey(store));
});

test('GitHub OIDC enforces pinned IDs/workflow/env/aud/time/JWKS rotation/jti replay/cross-repo isolation and HNMO HMAC retire', async (t) => {
  const { store, setJwks } = setupEnv(t, { RELEASE_PUBLISH_KEY: HNMO_HMAC });
  const { bothCookies } = await seedConsoleSession(store, 'dev-oidc-1');
  const { key: hnmoRelKey } = await makeReleaseKey(store, false);

  const manifestDoc = {
    version: '1.0.8',
    channel: 'official',
    files: [
      'server/HNMO.Startup.dll',
      'server/HNMO.GameLogic.dll',
      'server/HNMO.Integrity.dll',
      'server/HNMO.GameServer.dll',
      'server/HNMO.Persistence.dll',
      'web/HNMO.dll',
      'version.json',
    ].map((path, i) => ({ path, sha256: String(i % 10).repeat(64), size: 123 })),
  };
  const manBytes = Buffer.from(JSON.stringify(manifestDoc), 'utf8');
  const manB64 = manBytes.toString('base64');
  const manSha = sha256Hex(manBytes);

  const hvrDoc = {
    schemaVersion: 1,
    artifactType: 'hnmo-vps-remote',
    channel: 'official',
    version: '0.2.0',
    releaseDate: '2026-12-18',
    keyId: (await resolveHvrKey(store))!.keyId,
    commit: '1234abcd5678ef90',
    notes: { en: 'n', vi: 'n' },
    assets: {
      windowsExe: { file: HVR_ASSETS.windowsExe, size: 3, sha256: 'a'.repeat(64) },
      windowsZip: { file: HVR_ASSETS.windowsZip, size: 3, sha256: 'b'.repeat(64) },
      linuxTar: { file: HVR_ASSETS.linuxTar, size: 3, sha256: 'c'.repeat(64) },
    },
    lockfileSha256: LOCKFILE_SHA,
  };
  const hvrPayloadB64 = Buffer.concat([Buffer.from(HVR_SIGN_DOMAIN, 'utf8'), Buffer.from(JSON.stringify(hvrDoc))]).toString('base64');

  const signHnmo = (jwt: string | null, ip = '203.0.113.10') =>
    releaseSignFn(
      new Request('https://hnmo.au/api/release-sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}) },
        body: JSON.stringify({ tag: '1.0.8', kind: 'manifest', payload: manB64 }),
      }),
      { ip },
    );

  const signHvr = (jwt: string, ip = '203.0.113.11') =>
    hvrReleaseSignFn(
      new Request('https://hnmo.au/api/hvr/release-sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
        body: JSON.stringify({ tag: '0.2.0', kind: 'hvr-manifest', payload: hvrPayloadB64 }),
      }),
      { ip },
    );

  // 1. OIDC failure matrix (each using distinct IP so lockout 429 never masks 403 reason).
  const nowSec = Math.floor(Date.now() / 1000);
  const badHnmoCases: Array<[string, Record<string, unknown>]> = [
    ['wrong_repository_id', { repository_id: '9999999999' }],
    ['wrong_owner_id', { repository_owner_id: '88888888' }],
    ['wrong_ref', { ref: 'refs/heads/feature-branch', workflow_ref: 'nguyentuanphu/HNMO/.github/workflows/hnmo-package.yml@refs/heads/feature-branch' }],
    ['wrong_workflow_ref', { workflow_ref: 'nguyentuanphu/HNMO/.github/workflows/evil.yml@refs/heads/main' }],
    ['mismatched_job_workflow_ref', { job_workflow_ref: 'other/repo/.github/workflows/x.yml@refs/heads/main' }],
    ['wrong_environment', { environment: 'preview' }],
    ['wrong_aud', { aud: 'https://evil.example' }],
    ['expired', { exp: nowSec - 120, iat: nowSec - 300 }],
    ['fork_pr', { event_name: 'pull_request', workflow_ref: 'nguyentuanphu/HNMO/.github/workflows/hnmo-package.yml@refs/pull/1/merge', ref: 'refs/pull/1/merge' }],
  ];
  let idx = 1;
  for (const [label, ov] of badHnmoCases) {
    const res = await signHnmo(makeOidcJwt('hnmo', ov), `198.51.100.${idx++}`);
    assert.equal(res.status, 403, `HNMO OIDC case ${label} must return 403`);
  }

  // 2. Cross-repo isolation: HNMO OIDC rejected on HVR route; dktx OIDC rejected on HNMO route!
  assert.equal((await signHvr(makeOidcJwt('hnmo'), '198.51.100.50')).status, 403);
  assert.equal((await signHnmo(makeOidcJwt('dktx'), '198.51.100.51')).status, 403);
  assert.equal(
    (await publishReleaseFn(new Request('https://hnmo.au/api/publish-release', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeOidcJwt('dktx')}` },
      body: JSON.stringify({ tag: '1.0.8' }),
    }), { ip: '198.51.100.52' })).status,
    403,
  );
  assert.equal(
    (await hvrPublishFn(new Request('https://hnmo.au/api/hvr/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeOidcJwt('hnmo')}` },
      body: JSON.stringify({ tag: '0.2.0' }),
    }), { ip: '198.51.100.53' })).status,
    403,
  );

  // 3. dktx allows workflow_dispatch on refs/heads/main, and rejects non-main workflow_dispatch / non-tag push.
  assert.equal(
    (await signHvr(makeOidcJwt('dktx', { event_name: 'workflow_dispatch', ref: 'refs/heads/main', workflow_ref: 'nguyentuanphu/dktx/.github/workflows/ci.yml@refs/heads/main', job_workflow_ref: 'nguyentuanphu/dktx/.github/workflows/ci.yml@refs/heads/main' }), '198.51.100.60')).status,
    200,
  );
  assert.equal(
    (await signHvr(makeOidcJwt('dktx', { event_name: 'workflow_dispatch', ref: 'refs/heads/dev', workflow_ref: 'nguyentuanphu/dktx/.github/workflows/ci.yml@refs/heads/dev', job_workflow_ref: 'nguyentuanphu/dktx/.github/workflows/ci.yml@refs/heads/dev' }), '198.51.100.61')).status,
    403,
  );

  // 4. Unknown JWKS kid fails when not in JWKS, then succeeds automatically after key rotation once refetch finds new kid!
  assert.equal(
    (await signHnmo(makeOidcJwt('hnmo', {}, { key: oidcRsa2.privateKey, kid: 'gh-oidc-2' }), '198.51.100.70')).status,
    403,
  );
  setJwks([oidcJwk2]);

  // 5. Before HNMO OIDC succeeds on main, RELEASE_PUBLISH_KEY HMAC works and retire-release-publish-key returns 409!
  const premRetire = await consoleApi('retire-release-publish-key', { cookie: bothCookies, body: {} });
  assert.equal(premRetire.status, 409);

  const stampHmac = Math.floor(Date.now() / 1000);
  const hmacRes1 = await releaseSignFn(
    new Request('https://hnmo.au/api/release-sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag: '1.0.8',
        kind: 'manifest',
        payload: manB64,
        timestamp: stampHmac,
        signature: signRequestSignature(HNMO_HMAC, '1.0.8', 'manifest', manSha, String(stampHmac)),
      }),
    }),
    { ip: '198.51.100.71' },
  );
  assert.equal(hmacRes1.status, 200);
  assert.ok((await readOidcMigrationStateSafe(store)).hnmoHmacLastUsedAt);

  // 6. Valid HNMO OIDC (refetched rotated JWKS key!) signs + records hnmoOidcSeenAt, and replaying same jti fails 403!
  const validHnmoJwt = makeOidcJwt('hnmo', {}, { key: oidcRsa2.privateKey, kid: 'gh-oidc-2' });
  const oidcRes1 = await signHnmo(validHnmoJwt, '198.51.100.72');
  assert.equal(oidcRes1.status, 200);
  const oidcSigned = (await oidcRes1.json()) as { signature: string; keyId: string };
  assert.equal(oidcSigned.keyId, hnmoRelKey.keyId);
  assert.equal(verify(null, manBytes, hnmoRelKey.publicPem, Buffer.from(oidcSigned.signature, 'base64')), true);
  assert.equal((await signHnmo(validHnmoJwt, '198.51.100.72')).status, 403, 'replayed jti must fail 403');
  assert.ok((await readOidcMigrationStateSafe(store)).hnmoOidcSeenAt);

  // 7. Clicking "Retire old publish key" succeeds 200, writes audit entry, and permanently blocks HMAC even while env stays set!
  const retireRes = await consoleApi('retire-release-publish-key', { cookie: bothCookies, body: {} });
  assert.equal(retireRes.status, 200);
  const stampHmac2 = stampHmac + 5;
  const hmacAfterRetireSign = await releaseSignFn(
    new Request('https://hnmo.au/api/release-sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag: '1.0.8',
        kind: 'manifest',
        payload: manB64,
        timestamp: stampHmac2,
        signature: signRequestSignature(HNMO_HMAC, '1.0.8', 'manifest', manSha, String(stampHmac2)),
      }),
    }),
    { ip: '198.51.100.73' },
  );
  assert.equal(hmacAfterRetireSign.status, 403);
  const hmacAfterRetirePub = await publishReleaseFn(
    new Request('https://hnmo.au/api/publish-release', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag: '1.0.8',
        timestamp: stampHmac2,
        signature: publishSignature(HNMO_HMAC, '1.0.8', String(stampHmac2)),
      }),
    }),
    { ip: '198.51.100.74' },
  );
  assert.equal(hmacAfterRetirePub.status, 403);
});

test('Auth guards enforce 401/403, X-Console: 1 on sensitive GETs & Keys/secrets omits secrets + owner GET state exposes setup IP', async (t) => {
  const { store } = setupEnv(t, {
    HUB_KEY: 'super-secret-hub-key-0123456789',
    RELEASE_PUBLISH_KEY: HNMO_HMAC,
    GOOGLE_CLIENT_ID: 'client-id.example',
    GOOGLE_CLIENT_SECRET: 'top-secret-google-oauth-secret',
    EMAIL_API_KEY: 're_top_secret_resend_key_12345',
    ACCOUNT_SESSION_SECRET: 'x'.repeat(40),
    ACCOUNT_PII_SECRET: 'y'.repeat(40),
    ACCOUNT_HASH_SALT: 'z'.repeat(24),
  });
  const { sessionCookie, bothCookies } = await seedConsoleSession(store, 'dev-owner-auth');
  const otherDeviceExp = Date.now() + 86400_000;
  const mismatchedDevice = `hnmo_device=${encodeURIComponent(signSession({ exp: otherDeviceExp, d: 'other-device' }))}`;

  // Seed a setup record carrying a real IP to verify owner-only audited GET state (X-Console + hnmo_device) returns it.
  await store.setJSON('setups/0011223344556677', {
    machine: '0011223344556677',
    ip: '198.51.100.199',
    country: 'AU',
    at: '2026-12-18T00:00:00Z',
    firstAt: '2026-12-18T00:00:00Z',
    times: 1,
    version: '1.0.8',
    system: { os: 'Windows', arch: 'x64', cpu: 'x86_64', cores: 4, ramGb: 16, freeDiskGb: 50, dotnet: '8.0' },
    game: { seasons: ['s6'], servers: ['main'], name: 'G', address: 'g.example', language: 'en' },
    host: { name: 'H', contact: '' },
    test: false,
  });

  // Unauthenticated or hnmo_account-only -> 401.
  for (const act of ['managed-keys', 'keys-secrets', 'hosts', 'host-accounts-audit']) {
    assert.equal((await consoleApi(act)).status, 401);
    assert.equal((await consoleApi(act, { cookie: 'hnmo_account=fake-account-session' })).status, 401);
  }
  assert.equal((await consoleApi('managed-key', { body: { purpose: 'hvr', action: 'rotate' } })).status, 401);

  // Missing X-Console: 1 -> 403 on BOTH POSTs and sensitive GETs!
  for (const act of ['managed-keys', 'keys-secrets', 'hosts', 'host-accounts-audit']) {
    const res = await consoleApi(act, { cookie: bothCookies, xConsole: false });
    assert.equal(res.status, 403, `GET ${act} without X-Console: 1 must return 403`);
  }
  assert.equal((await consoleApi('managed-key', { cookie: bothCookies, xConsole: false, body: { purpose: 'hvr', action: 'rotate' } })).status, 403);
  assert.equal((await consoleApi('retire-release-publish-key', { cookie: bothCookies, xConsole: false, body: {} })).status, 403);

  // Missing/mismatched hnmo_device cookie -> 403.
  assert.equal((await consoleApi('keys-secrets', { cookie: sessionCookie })).status, 403);
  assert.equal((await consoleApi('managed-keys', { cookie: sessionCookie })).status, 403);
  assert.equal((await consoleApi('managed-key', { cookie: `${mismatchedDevice}; ${sessionCookie}`, body: { purpose: 'hvr', action: 'rotate' } })).status, 403);

  // GET keys-secrets returns inventory across all 5 locations, writes view-secrets audit, and NEVER returns secret values!
  const ksRes = await consoleApi('keys-secrets', { cookie: bothCookies });
  assert.equal(ksRes.status, 200);
  const ksText = await ksRes.text();
  for (const leaked of [
    BASE_LICENCE_SECRET,
    process.env.SESSION_SECRET!,
    HNMO_HMAC,
    'super-secret-hub-key-0123456789',
    'top-secret-google-oauth-secret',
    're_top_secret_resend_key_12345',
    'BEGIN PRIVATE KEY',
  ]) {
    assert.equal(ksText.includes(leaked), false, `keys-secrets leaked secret material`);
  }
  const ksJson = JSON.parse(ksText) as KeysAndSecretsPayload;
  const wheres = new Set(ksJson.inventory.map((r) => r.where));
  for (const loc of ['netlify', 'hub-store', 'github-hnmo', 'github-dktx', 'cloudflare'] as const) {
    assert.equal(wheres.has(loc), true, `keys-secrets must include location ${loc}`);
  }
  const accEnvRow = ksJson.inventory.find((r) => r.id === 'env-account-secrets');
  assert.equal(accEnvRow?.status, 'ok');
  assert.equal(accEnvRow?.dateKind, 'presence-only');
  assert.equal(accEnvRow?.statusDetail?.en, 'Env override');
  assert.ok(ksJson.audit.some((a) => a.action === 'view-secrets' && a.purpose === 'keys-secrets'));

  // When HUB_SALT and ACCOUNT_* envs are unset while LICENCE_KEY_SECRET is set, Keys & secrets reports Derived + OK (never missing).
  const derivedInv = await buildKeysAndSecretsInventory(store, {
    LICENCE_KEY_SECRET: BASE_LICENCE_SECRET,
    UPDATE_TOKEN_SECRET: 'u'.repeat(32),
  });
  const hubSaltDerived = derivedInv.inventory.find((r) => r.id === 'env-hub-salt');
  const accDerived = derivedInv.inventory.find((r) => r.id === 'env-account-secrets');
  const updateTokRow = derivedInv.inventory.find((r) => r.id === 'env-update-token-secret');
  assert.equal(hubSaltDerived?.status, 'ok');
  assert.equal(hubSaltDerived?.dateKind, 'derived');
  assert.equal(hubSaltDerived?.statusDetail?.en, 'Derived (HKDF-SHA256 from LICENCE_KEY_SECRET)');
  assert.equal(accDerived?.status, 'ok');
  assert.equal(accDerived?.dateKind, 'derived');
  assert.match(accDerived?.statusDetail?.en ?? '', /^Derived \(HKDF-SHA256 from LICENCE_KEY_SECRET\)/);
  assert.equal(updateTokRow?.status, 'ok');

  const missingInv = await buildKeysAndSecretsInventory(store, {
    UPDATE_TOKEN_SECRET: 'u'.repeat(32),
  });
  assert.equal(missingInv.inventory.find((r) => r.id === 'env-hub-salt')?.status, 'missing');

  // When HUB_SALT env IS set, it honestly reports Env override.
  const overrideInv = await buildKeysAndSecretsInventory(store, {
    LICENCE_KEY_SECRET: BASE_LICENCE_SECRET,
    HUB_SALT: 'custom-hub-salt-value',
    UPDATE_TOKEN_SECRET: 'u'.repeat(32),
  });
  const hubSaltOverride = overrideInv.inventory.find((r) => r.id === 'env-hub-salt');
  assert.equal(hubSaltOverride?.status, 'ok');
  assert.equal(hubSaltOverride?.dateKind, 'presence-only');
  assert.equal(hubSaltOverride?.statusDetail?.en, 'Env override');

  // GET state returns real setup IP ONLY to owner with X-Console: 1 + trusted device and records ip-audit.
  const stRes = await consoleApi('state', { cookie: bothCookies });
  assert.equal(stRes.status, 200);
  const stText = await stRes.text();
  assert.equal(stText.includes('198.51.100.199'), true, 'owner GET state exposes real setup IP');
  assert.equal(stText.includes('"ipAudit"'), true);

  // Deleting device revokes access immediately (401).
  await store.delete('devices/dev-owner-auth');
  assert.equal((await consoleApi('keys-secrets', { cookie: bothCookies })).status, 401);
});

test('Console works seamlessly on Netlify branch URL (<branch>--hnmobug.netlify.app) while relay iss stays https://hnmo.au', async (t) => {
  const { store } = setupEnv(t, {
    GOOGLE_CLIENT_ID: 'branch-google-client.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'branch-google-secret',
  });
  const branchOrigin = 'https://feat-108-hub-console-keygen--hnmobug.netlify.app';

  for (const path of ['/login', '/admin']) {
    const res = await loginFn(new Request(`${branchOrigin}${path}`));
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), `${branchOrigin}/c/${SLUG}/`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }

  const pageRes = await consoleFn(new Request(`${branchOrigin}/c/${SLUG}/`), CTX);
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();
  assert.match(html, new RegExp(`const BASE = "/c/${SLUG}"`));

  const { bothCookies } = await seedConsoleSession(store, 'dev-branch-1');
  assert.equal((await consoleApi('state', { origin: branchOrigin, cookie: bothCookies })).status, 200);
  assert.equal((await consoleApi('managed-key', { origin: branchOrigin, cookie: bothCookies, body: { purpose: 'hub-link', action: 'rotate' } })).status, 200);

  // Relay assertion `iss` must ALWAYS be canonical HUB_ORIGIN (https://hnmo.au), even when started via branch preview URL!
  clearJwksCacheForTests();
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaJwk = { ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'rsa-b1', alg: 'RS256', use: 'sig' };
  let nextNonce = '';
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = String(input);
    if (u === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [rsaJwk] });
    if (u === 'https://oauth2.googleapis.com/token') {
      const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'rsa-b1' })).toString('base64url');
      const p = Buffer.from(JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: process.env.GOOGLE_CLIENT_ID,
        sub: 'branch-sub-1',
        email: 'branch-admin@example.com',
        email_verified: true,
        nonce: nextNonce,
        exp: Math.floor(Date.now() / 1000) + 300,
      })).toString('base64url');
      const s = createSign('RSA-SHA256').update(`${h}.${p}`, 'utf8').sign(rsa.privateKey).toString('base64url');
      return Response.json({ id_token: `${h}.${p}.${s}` });
    }
    throw new Error('unexpected fetch: ' + u);
  }) as typeof fetch;

  const verifier = 'b'.repeat(48);
  const startRes = await adminAuthFn(new Request(`${branchOrigin}/api/admin-auth/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'),
      nonceHash: 'n'.repeat(32),
      state: 'branch_state_123456',
      callbackUrl: 'https://panel.example.test/auth/google/callback',
      machine: '8e5abdd396d53501',
    }),
  }), CTX);
  assert.equal(startRes.status, 200);
  const { relayStartUrl } = (await startRes.json()) as { relayStartUrl: string };
  assert.ok(relayStartUrl.startsWith(branchOrigin));
  const relayRes = await adminAuthFn(new Request(relayStartUrl), CTX);
  const relayCookie = relayRes.headers.get('set-cookie')!.split(';')[0];
  const gUrl = new URL(relayRes.headers.get('location')!);
  nextNonce = gUrl.searchParams.get('nonce')!;
  const cbRes = await adminAuthFn(new Request(`${branchOrigin}/api/admin-auth/callback?code=gb&state=${encodeURIComponent(gUrl.searchParams.get('state')!)}`, {
    headers: { Cookie: relayCookie },
  }), CTX);
  const relayCode = new URL(cbRes.headers.get('location')!).searchParams.get('code')!;
  const exRes = await adminAuthFn(new Request(`${branchOrigin}/api/admin-auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: relayCode, code_verifier: verifier, callbackUrl: 'https://panel.example.test/auth/google/callback' }),
  }), CTX);
  assert.equal(exRes.status, 200);
  const exData = (await exRes.json()) as { payload: string };
  const relayClaims = JSON.parse(Buffer.from(exData.payload, 'base64').toString('utf8')) as { iss: string };
  assert.equal(relayClaims.iss, 'https://hnmo.au', 'relay iss must always be canonical HUB_ORIGIN');

  assert.equal(hubSiteOrigin(new Request(`${branchOrigin}/api/admin-auth/start`)), branchOrigin);
  const toml = readFileSync(join(import.meta.dirname, '..', 'netlify.toml'), 'utf8');
  assert.doesNotMatch(toml, /from\s*=\s*"https:\/\/\*--hnmobug\.netlify\.app/);
  assert.match(toml, /from\s*=\s*"https:\/\/hnmobug\.netlify\.app\/\*"/);
});

test('Google relay signs hostLink with hub-link key, protects link-check with proof+429, blocks takeover/revive, and wipes PII/links on delete', async (t) => {
  const { store } = setupEnv(t, {
    GOOGLE_CLIENT_ID: 'host-admin-client.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'host-admin-secret',
    ACCOUNT_SESSION_SECRET: 'a'.repeat(40),
    ACCOUNT_PII_SECRET: 'p'.repeat(40),
    ACCOUNT_HASH_SALT: 's'.repeat(24),
  });
  clearJwksCacheForTests();
  const { bothCookies } = await seedConsoleSession(store, 'dev-host-audit-1');

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaJwk = { ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'rsa-host-1', alg: 'RS256', use: 'sig' };
  const makeJwt = (payload: Record<string, unknown>) => {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'rsa-host-1' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const s = createSign('RSA-SHA256').update(`${h}.${p}`, 'utf8').sign(rsa.privateKey).toString('base64url');
    return `${h}.${p}.${s}`;
  };

  let googleSub = 'sub-host-admin-01';
  let googleEmail = 'admin-host-owner@example.com';
  let nextNonce = '';
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = String(input);
    if (u === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [rsaJwk] });
    if (u === 'https://oauth2.googleapis.com/token') {
      return Response.json({
        id_token: makeJwt({
          iss: 'https://accounts.google.com',
          aud: process.env.GOOGLE_CLIENT_ID,
          sub: googleSub,
          email: googleEmail,
          name: 'Host Owner Alice',
          email_verified: true,
          nonce: nextNonce,
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      });
    }
    throw new Error('unexpected fetch: ' + u);
  }) as typeof fetch;

  const MACHINE = 'a1b2c3d4e5f60708';
  const runAdminRelay = async (machineArg: string) => {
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
        machine: machineArg,
        folder: '0123456789abcdef',
      }),
    }), CTX);
    const { relayStartUrl } = (await startRes.json()) as { relayStartUrl: string };
    const relayRes = await adminAuthFn(new Request(relayStartUrl), CTX);
    const relayCookie = relayRes.headers.get('set-cookie')!.split(';')[0];
    const gUrl = new URL(relayRes.headers.get('location')!);
    nextNonce = gUrl.searchParams.get('nonce')!;
    const cbRes = await adminAuthFn(new Request(`https://hnmo.au/api/admin-auth/callback?code=g-1&state=${encodeURIComponent(gUrl.searchParams.get('state')!)}`, {
      headers: { Cookie: relayCookie },
    }), CTX);
    const relayCode = new URL(cbRes.headers.get('location')!).searchParams.get('code')!;
    return adminAuthFn(new Request('https://hnmo.au/api/admin-auth/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: relayCode, code_verifier: verifier, callbackUrl: 'https://panel.example.test/auth/google/callback' }),
    }), CTX);
  };

  const exRes = await runAdminRelay(MACHINE);
  assert.equal(exRes.status, 200);
  const exJson = (await exRes.json()) as {
    payload: string;
    signature: string;
    keyId: string;
    purpose: string;
    hostLink: { payload: string; signature: string; keyId: string };
  };

  // Assertion is signed by admin-auth key with `HNMO-ADMIN-AUTH-V1\n` (`purpose: 'admin'`), while hostLink is signed by SEPARATE hub-link key (`/api/hub-link/key`)!
  const admPub = (await (await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/public-key'), CTX)).json()) as { keyId: string; publicPem: string };
  const hlPub = (await (await hubLinkKeyFn(new Request('https://hnmo.au/api/hub-link/key'))).json()) as { keyId: string; publicPem: string };
  assert.notEqual(admPub.keyId, hlPub.keyId);
  assert.equal(exJson.keyId, admPub.keyId);
  assert.equal(exJson.purpose, 'admin');
  const admPayloadBytes = Buffer.from(exJson.payload, 'base64');
  assert.equal(verify(null, Buffer.concat([Buffer.from(ADMIN_AUTH_SIGN_DOMAIN, 'utf8'), admPayloadBytes]), createPublicKey(admPub.publicPem), Buffer.from(exJson.signature, 'base64')), true);
  assert.equal(verify(null, admPayloadBytes, createPublicKey(admPub.publicPem), Buffer.from(exJson.signature, 'base64')), false);

  assert.equal(exJson.hostLink.keyId, hlPub.keyId);
  const hlPayloadBytes = Buffer.from(exJson.hostLink.payload, 'base64');
  assert.equal(
    verify(null, Buffer.concat([Buffer.from(HOST_LINK_DOMAIN, 'utf8'), hlPayloadBytes]), createPublicKey(hlPub.publicPem), Buffer.from(exJson.hostLink.signature, 'base64')),
    true,
  );
  assert.equal(
    verify(null, Buffer.concat([Buffer.from(HOST_LINK_DOMAIN, 'utf8'), hlPayloadBytes]), createPublicKey(admPub.publicPem), Buffer.from(exJson.hostLink.signature, 'base64')),
    false,
    'admin-auth public key must NOT verify hub-link receipts',
  );
  const hlClaims = JSON.parse(hlPayloadBytes.toString('utf8')) as { accountId: string; machine: string; rev: number; issuedAtUtc: string; expiresAtUtc: string };
  assert.equal(Date.parse(hlClaims.expiresAtUtc) - Date.parse(hlClaims.issuedAtUtc), 30 * 86_400_000);

  // /api/admin-auth/link-check requires proof (signed receipt OR valid autoErrorKey), and rejects unauthenticated probes 401!
  const probeRes = await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE }),
  }), CTX);
  assert.equal(probeRes.status, 401);

  const checkWithReceipt = (await (await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE, receipt: exJson.hostLink }),
  }), CTX)).json()) as { active: boolean; revoked: boolean; rev: number };
  assert.equal(checkWithReceipt.active, true);
  assert.equal(checkWithReceipt.revoked, false);

  const autoErrSecret = await newAutoErrorKey(store, MACHINE);
  const checkWithAutoKey = await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE, autoErrorKey: autoErrSecret }),
  }), CTX);
  assert.equal(checkWithAutoKey.status, 200);

  // Account hijack blocked: Account B cannot take over MACHINE owned by Alice via relay OR account-auth!
  googleSub = 'sub-attacker-99';
  googleEmail = 'attacker@example.com';
  const hijackRelay = await runAdminRelay(MACHINE);
  assert.equal(hijackRelay.status, 403);
  const hijackJson = (await hijackRelay.json()) as { error?: string; hostLink?: unknown };
  assert.equal(hijackJson.hostLink, undefined, 'relay must never allow another account to hijack MACHINE');
  assert.equal(hijackJson.error, 'machine-owned');
  const afterAttemptLink = (await store.get(`${HOST_LINK_PREFIX}${MACHINE}`, { type: 'json' })) as { accountId: string };
  assert.equal(afterAttemptLink.accountId, hlClaims.accountId);

  // Account-auth PKCE exchange refuses 403 machine-owned when attacker attempts to claim MACHINE owned by Alice!
  const attackerAcct = await upsertVerifiedAccount(store, { email: 'attacker@example.com', method: 'email', ip: '198.51.100.88' });
  const clientCode = 'client_auth_code_12345678';
  const clientVerifier = 'c'.repeat(48);
  await store.setJSON('client-auth/poll-x', {
    pollId: 'poll-x',
    pollSecretHash: accountHash('poll-secret', 'poll_sec'),
    status: 'ready',
    accountId: attackerAcct.id,
    clientType: 'desktop',
    codeChallenge: createHash('sha256').update(clientVerifier, 'ascii').digest('base64url'),
    clientState: 'st_1234567890abcdef',
    redirectKind: 'loopback',
    authCodeHash: accountHash('auth-code', clientCode),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const accEx = await accountAuthFn(new Request('https://hnmo.au/api/auth/client/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ authCode: clientCode, code_verifier: clientVerifier, pollId: 'poll-x', machine: MACHINE }),
  }), CTX);
  assert.equal(accEx.status, 403);
  const accExJson = (await accEx.json()) as { error?: string; hostLink?: unknown };
  assert.equal(accExJson.error, 'machine-owned');
  assert.equal(accExJson.hostLink, undefined);
  assert.equal(((await store.get(`${HOST_LINK_PREFIX}${MACHINE}`, { type: 'json' })) as { accountId: string }).accountId, hlClaims.accountId);
  assert.equal(((await store.get('client-auth/poll-x', { type: 'json' })) as { status: string }).status, 'ready');

  // Check link-check rate-limiting (429) on a separate machine so MACHINE stays un-throttled for disable assertions below.
  const rateMachine = 'deadbeefcafe0001';
  const rateErrKey = await newAutoErrorKey(store, rateMachine);
  let hit429 = false;
  for (let i = 0; i < 35; i++) {
    const r = await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine: rateMachine, autoErrorKey: rateErrKey }),
    }), { ip: '198.51.100.201' });
    if (r.status === 429) { hit429 = true; break; }
  }
  assert.equal(hit429, true);

  // Seed weekly report & Email host + Offline box to verify Hosts view + Disable/Revival lock + both Delete paths!
  await weeklyFn(new Request('https://hnmo.au/api/weekly', {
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

  const MACHINE_EMAIL = 'b2c3d4e5f6070809';
  const emailAcct = await upsertVerifiedAccount(store, {
    email: 'email-code-host@example.com',
    displayName: 'Email Host Bob',
    method: 'email',
    ip: '198.51.100.77',
  });
  await recordMachineAccountLink(store, {
    machine: MACHINE_EMAIL,
    folder: '1111222233334444',
    accountId: emailAcct.id,
    method: 'email',
    purpose: 'admin',
  });

  // Owner Disable -> blocks relink & attacker hijack until owner explicitly re-enables; Re-enable -> fresh relay re-links!
  assert.equal((await consoleApi('host-account-action', { cookie: bothCookies, body: { accountId: hlClaims.accountId, action: 'disable' } })).status, 200);
  const hostsData = (await (await consoleApi('hosts', { cookie: bothCookies })).json()) as {
    summary: ConsoleHostsSummary;
    byMachine: Record<string, ConsoleHostEnrichedItem>;
  };
  assert.equal(hostsData.byMachine[MACHINE].plan.kind, 'free-1-season');

  googleSub = 'sub-host-admin-01';
  googleEmail = 'admin-host-owner@example.com';
  const disabledRelinkRes = await runAdminRelay(MACHINE);
  assert.equal(disabledRelinkRes.status, 403);
  const disabledRelink = (await disabledRelinkRes.json()) as { error?: string; hostLink?: unknown };
  assert.equal(disabledRelink.hostLink, undefined, 'disabled account must never receive active hostLink on relay retry');
  assert.equal(disabledRelink.error, 'account-disabled');

  const checkDisabled = (await (await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE, receipt: exJson.hostLink }),
  }), CTX)).json()) as { active: boolean; revoked: boolean; reason: string };
  assert.equal(checkDisabled.active, false);
  assert.equal(checkDisabled.revoked, true);
  assert.equal(checkDisabled.reason, 'account-disabled');

  const setupAfterDis = (await (await setupFn(new Request('https://hnmo.au/api/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      machine: MACHINE,
      version: '1.0.8',
      system: { os: 'Windows', cpu: 'x64', cores: 4, ramGb: 16, freeDiskGb: 100, dotnet: '8.0' },
      game: { name: 'Server Galaxy', address: 'galaxy.example', servers: 1, seasons: ['s6'], language: 'en' },
    }),
  }), CTX)).json()) as { hostLinkActive?: boolean; hostLinkRevoked?: boolean };
  assert.equal(setupAfterDis.hostLinkActive, false);
  assert.equal(setupAfterDis.hostLinkRevoked, true);

  // Explicit owner re-enable lifts lock so Alice (and ONLY Alice) can re-link via fresh relay sign-in!
  assert.equal((await consoleApi('host-account-action', { cookie: bothCookies, body: { accountId: hlClaims.accountId, action: 'enable' } })).status, 200);
  // Attacker STILL cannot take over Alice's re-enabled machine.
  googleSub = 'sub-attacker-99';
  googleEmail = 'attacker@example.com';
  assert.equal((await runAdminRelay(MACHINE)).status, 403);
  // Stale pre-disable receipt stays revoked until Alice completes a fresh relay sign-in.
  const staleBeforeReRelay = (await (await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE, receipt: exJson.hostLink }),
  }), CTX)).json()) as { active: boolean; revoked: boolean };
  assert.equal(staleBeforeReRelay.active, false);
  assert.equal(staleBeforeReRelay.revoked, true);

  googleSub = 'sub-host-admin-01';
  googleEmail = 'admin-host-owner@example.com';
  const reEnabledRelayRes = await runAdminRelay(MACHINE);
  assert.equal(reEnabledRelayRes.status, 200);
  const reEnabledJson = (await reEnabledRelayRes.json()) as { hostLink: { payload: string; signature: string; keyId: string } };
  const checkAfterReRelay = (await (await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE, receipt: reEnabledJson.hostLink }),
  }), CTX)).json()) as { active: boolean; revoked: boolean };
  assert.equal(checkAfterReRelay.active, true);
  assert.equal(checkAfterReRelay.revoked, false);

  // Path 1: Console Delete wipes PII/signInHistory, REMOVES host-links/<m>, clears hosts/<m>.accountId & host-link-folders/ accountId so a fresh relay CAN re-link!
  assert.equal((await consoleApi('host-account-action', { cookie: bothCookies, body: { accountId: hlClaims.accountId, action: 'delete' } })).status, 200);
  const storedAcc = (await store.get(`accounts/${hlClaims.accountId}`, { type: 'json' })) as { emailSealed: unknown; displayName: unknown; signInHistory: unknown[]; deletedAt: string };
  assert.equal(storedAcc.emailSealed, null);
  assert.equal(storedAcc.displayName, null);
  assert.deepEqual(storedAcc.signInHistory, []);
  assert.ok(storedAcc.deletedAt);
  assert.equal(await store.get(`${HOST_LINK_PREFIX}${MACHINE}`, { type: 'json' }), null, 'deleted account must remove host-links/<m>');
  const hostAfterDel = (await store.get(`hosts/${MACHINE}`, { type: 'json' })) as { accountId?: unknown } | null;
  assert.equal(hostAfterDel?.accountId, undefined, 'deleted account must unown hosts/<m>');
  const folderAfterDel = (await store.get(`host-link-folders/${MACHINE}/0123456789abcdef`, { type: 'json' })) as { accountId: unknown } | null;
  assert.equal(folderAfterDel?.accountId, null, 'deleted account must clear accountId in host-link-folders/');

  // Deleted account's old receipt still reads revoked on link-check.
  const checkDeletedOldReceipt = (await (await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE, receipt: reEnabledJson.hostLink }),
  }), CTX)).json()) as { active: boolean; revoked: boolean; reason?: string };
  assert.equal(checkDeletedOldReceipt.active, false);
  assert.equal(checkDeletedOldReceipt.revoked, true);
  assert.equal(checkDeletedOldReceipt.reason, 'account-deleted');

  // Fresh relay sign-in (new account after delete) CAN re-link MACHINE cleanly!
  googleSub = 'sub-new-owner-after-delete';
  googleEmail = 'new-owner-after-delete@example.com';
  const relinkAfterDeleteRes = await runAdminRelay(MACHINE);
  assert.equal(relinkAfterDeleteRes.status, 200);
  const relinkAfterDelete = (await relinkAfterDeleteRes.json()) as { hostLink: { payload: string; signature: string; keyId: string } };
  const newLinkClaims = JSON.parse(Buffer.from(relinkAfterDelete.hostLink.payload, 'base64').toString('utf8')) as { accountId: string };
  assert.notEqual(newLinkClaims.accountId, hlClaims.accountId);
  const folderRelinked = (await store.get(`host-link-folders/${MACHINE}/0123456789abcdef`, { type: 'json' })) as { accountId: string };
  assert.equal(folderRelinked.accountId, newLinkClaims.accountId);
  // Old deleted account's receipt stays rejected even now that a new owner linked MACHINE at rev=1!
  const staleDeletedAgainstNewOwner = (await (await adminAuthFn(new Request('https://hnmo.au/api/admin-auth/link-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine: MACHINE, receipt: reEnabledJson.hostLink }),
  }), CTX)).json()) as { active: boolean; revoked: boolean; reason?: string };
  assert.equal(staleDeletedAgainstNewOwner.active, false);
  assert.equal(staleDeletedAgainstNewOwner.revoked, true);

  // Path 2: Self-service DELETE /api/account/me also wipes signInHistory, deletes host-links/<m>, clears host-link-folders/ accountId, and allows fresh re-link!
  await store.setJSON(`host-link-folders/${MACHINE_EMAIL}/1111222233334444`, {
    machine: MACHINE_EMAIL,
    folder: '1111222233334444',
    accountId: emailAcct.id,
    updatedAt: new Date().toISOString(),
  });
  const { cookieValue: selfCookie } = await createSession(store, emailAcct.id, 'web', '203.0.113.42');
  const selfDelRes = await accountPortalFn(new Request('https://hnmo.au/api/account/me', {
    method: 'DELETE',
    headers: { Cookie: `${ACCOUNT_COOKIE}=${encodeURIComponent(selfCookie)}`, Origin: 'https://hnmo.au', 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: 'DELETE' }),
  }), CTX);
  assert.equal(selfDelRes.status, 200);
  const storedEmailAcct = (await store.get(`accounts/${emailAcct.id}`, { type: 'json' })) as { emailSealed: unknown; signInHistory: unknown[]; deletedAt: string };
  assert.equal(storedEmailAcct.emailSealed, null);
  assert.deepEqual(storedEmailAcct.signInHistory, []);
  assert.equal(await store.get(`${HOST_LINK_PREFIX}${MACHINE_EMAIL}`, { type: 'json' }), null, 'self-delete must remove host-links/<m>');
  const emailFolderAfterDel = (await store.get(`host-link-folders/${MACHINE_EMAIL}/1111222233334444`, { type: 'json' })) as { accountId: unknown };
  assert.equal(emailFolderAfterDel.accountId, null, 'self-delete must clear accountId in host-link-folders/');

  googleSub = 'sub-relink-after-self-delete';
  googleEmail = 'relink-after-self@example.com';
  assert.equal((await runAdminRelay(MACHINE_EMAIL)).status, 200);

  const rawAudit = (await store.get(HOST_ACCOUNT_AUDIT_KEY, { type: 'json' })) as HostAccountAuditEntry[];
  assert.ok(rawAudit.some((e) => e.action === 'disable'));
  assert.ok(rawAudit.some((e) => e.action === 'enable'));
  assert.ok(rawAudit.some((e) => e.action === 'delete'));
});
