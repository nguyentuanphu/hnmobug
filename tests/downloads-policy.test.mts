import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { sign as signConsoleSession } from '../netlify/lib/auth.mts';
import { CDN_HEADERS, usePurgerForTests } from '../netlify/lib/cdn.mts';
import { DOWNLOAD_POLICY_AUDIT_KEY, DOWNLOAD_POLICY_KEY, MACOS_COMING_SOON_MESSAGE, readDownloadPolicyAuditSafe, readDownloadPolicySafe, type DownloadPolicyAuditEntry } from '../netlify/lib/download-policy.mts';
import { verifySignedFeaturePolicy, type SignedFeaturePolicy } from '../netlify/lib/features.mts';
import { licenceKeys, useStoreForTests, verifyUpdateToken } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { resolveManifest } from '../netlify/lib/updates.mts';
import { saveLimits } from '../netlify/lib/limits.mts';
import consoleFn from '../netlify/functions/console.mts';
import latestFn from '../netlify/functions/latest.mts';
import shopFn from '../netlify/functions/licence-packages.mts';
import releaseKeyFn from '../netlify/functions/release-key.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import { handleUpdateFile } from '../netlify/functions/update-file.mts';
import { memoryStore } from './memory-store.mts';
import { BASE as REL_BASE, makeTestReleaseKey, manifestOf, NOW as REL_NOW, send as sendPublish, setup as setupReleaseFixture, signed as signedPublish, signManifestBytes } from './release-fixtures.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.UPDATE_TOKEN_SECRET ??= 'u'.repeat(40);
process.env.ACCOUNT_SESSION_SECRET ??= 'a'.repeat(40);
process.env.ACCOUNT_PII_SECRET ??= 'p'.repeat(40);
process.env.ACCOUNT_HASH_SALT ??= 'h'.repeat(32);

const CTX = { ip: '203.0.113.55' };
const MACHINE = '8e5abdd396d53501';
const BASE = 'https://cdn.example/hnmo';
const SLUG = process.env.CONSOLE_SLUG!;

function setupEnv(t: { after: (fn: () => void) => void }, remoteOk = true) {
  const store = memoryStore();
  const purged: string[][] = [];
  const fetchCalls: string[] = [];
  useStoreForTests(store);
  usePurgerForTests(async (tags) => { purged.push(tags); });

  const prevUpdates = process.env.UPDATES_URL;
  const prevFetch = globalThis.fetch;
  process.env.UPDATES_URL = BASE;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    fetchCalls.push(url);
    if (!remoteOk) return new Response(null, { status: 404 });
    return new Response(null, { status: 200, headers: { 'content-length': '2048' } });
  }) as typeof fetch;

  t.after(() => {
    useStoreForTests(null);
    usePurgerForTests(null);
    globalThis.fetch = prevFetch;
    if (prevUpdates === undefined) delete process.env.UPDATES_URL;
    else process.env.UPDATES_URL = prevUpdates;
  });

  return { store, purged, fetchCalls };
}

async function ownerCookie(store: ReturnType<typeof memoryStore>, deviceId = 'owner-dl'): Promise<string> {
  await store.setJSON(`devices/${deviceId}`, { id: deviceId });
  const tok = signConsoleSession({ d: deviceId, exp: Date.now() + 60_000 });
  return `hnmo_session=${tok}; hnmo_device=${tok}`;
}

async function hostAccountCookie(store: ReturnType<typeof memoryStore>, email = 'dlhost@example.com'): Promise<string> {
  const account = await upsertVerifiedAccount(store, { email, method: 'email' });
  const { cookieValue } = await createSession(store, account.id, 'web', CTX.ip);
  return `hnmo_account=${encodeURIComponent(cookieValue)}`;
}

async function seedRelease(store: ReturnType<typeof memoryStore>) {
  const licKey = makeLicenceKey();
  await store.setJSON('keys/licence', licKey);
  await store.setJSON('keys/release', {
    publicPem: licKey.publicPem,
    iv: 'aQ==',
    tag: 'dA==',
    data: 'ZA==',
    made: '2026-12-17T00:00:00Z',
  });
  await store.setJSON('config/latest', {
    tag: '1.0.8',
    url: `${BASE}/releases/1.0.8/HNMO.zip`,
    notes: 'Test release',
    published: '2026-12-17T00:00:00Z',
  });
  await store.setJSON('releases/1.0.8/manifest', {
    version: '1.0.8',
    files: [{ path: 'server/HNMO.Startup.dll', sha256: 'a'.repeat(64), size: 512 }],
  });
  return licKey;
}

const postConsole = (action: string, body: unknown, headers: Record<string, string> = {}) =>
  consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
    CTX,
  );

const getConsole = (action: string, headers: Record<string, string> = {}) =>
  consoleFn(new Request(`https://hub.example/c/${SLUG}/api/${action}`, { headers }), CTX);

test('Downloads tab API is owner-only (401 unauthenticated & hnmo_account, 403 missing X-Console: 1) and purges latest + download-policy', async (t) => {
  const { store, purged } = setupEnv(t);
  const owner = await ownerCookie(store);

  const account = await upsertVerifiedAccount(store, { email: 'host@example.com', method: 'email' });
  const { cookieValue } = await createSession(store, account.id, 'web', CTX.ip);
  const acctCookie = `hnmo_account=${encodeURIComponent(cookieValue)}`;

  // Unauthenticated -> 401
  assert.equal((await getConsole('download-policy')).status, 401);
  assert.equal((await postConsole('download-policy', { client: false }, { 'X-Console': '1' })).status, 401);

  // hnmo_account customer cookie -> 401
  assert.equal((await getConsole('download-policy', { Cookie: acctCookie })).status, 401);
  assert.equal((await postConsole('download-policy', { client: false }, { Cookie: acctCookie, 'X-Console': '1' })).status, 401);

  // Missing X-Console: 1 header on POST -> 403
  assert.equal((await postConsole('download-policy', { client: false }, { Cookie: owner })).status, 403);

  // Owner GET -> defaults all true
  const initialRes = await getConsole('download-policy', { Cookie: owner });
  assert.equal(initialRes.status, 200);
  const initial = (await initialRes.json()) as Record<string, unknown>;
  assert.equal(initial.client, true);
  assert.equal(initial.server, true);
  assert.equal(initial.windows, true);
  assert.equal(initial.macos, true);
  assert.equal(initial.linux, true);
  assert.equal(initial.autoUpdates, true);

  // Invalid values rejected 400 without purge
  assert.equal((await postConsole('download-policy', {}, { Cookie: owner, 'X-Console': '1' })).status, 400);
  assert.equal((await postConsole('download-policy', { client: 'no' }, { Cookie: owner, 'X-Console': '1' })).status, 400);
  assert.equal(purged.length, 0);

  // Valid toggle POST saves config/download-policy AND calls purgeLatest() + purge('download-policy')
  const toggleRes = await postConsole('download-policy', { client: false, autoUpdates: false }, { Cookie: owner, 'X-Console': '1' });
  assert.equal(toggleRes.status, 200);
  const toggled = (await toggleRes.json()) as Record<string, unknown>;
  assert.equal(toggled.ok, true);
  assert.equal(toggled.client, false);
  assert.equal(toggled.server, true);
  assert.equal(toggled.autoUpdates, false);
  assert.deepEqual(purged, [['latest'], ['download-policy']]);

  // Durable audit record captures timestamp, deviceId, before, after, and changed fields.
  const auditStored = (await store.get(DOWNLOAD_POLICY_AUDIT_KEY, { type: 'json' })) as DownloadPolicyAuditEntry[] | null;
  assert.ok(Array.isArray(auditStored) && auditStored.length === 1);
  assert.equal(auditStored[0].deviceId, 'owner-dl');
  assert.ok(auditStored[0].timestamp.includes('T'));
  assert.equal(auditStored[0].before.client, true);
  assert.equal(auditStored[0].before.autoUpdates, true);
  assert.equal(auditStored[0].after.client, false);
  assert.equal(auditStored[0].after.autoUpdates, false);
  assert.deepEqual(auditStored[0].changed, ['client', 'autoUpdates']);

  // A second owner device makes another change -> audit appends newest-first and surfaces in GET & state.
  const owner2 = await ownerCookie(store, 'owner-dl-2');
  const secondToggle = await postConsole('download-policy', { macos: false }, { Cookie: owner2, 'X-Console': '1' });
  assert.equal(secondToggle.status, 200);
  const secondJson = (await secondToggle.json()) as { audit: DownloadPolicyAuditEntry[] };
  assert.equal(secondJson.audit.length, 2);
  assert.equal(secondJson.audit[0].deviceId, 'owner-dl-2');
  assert.deepEqual(secondJson.audit[0].changed, ['macos']);
  assert.equal(secondJson.audit[0].before.macos, true);
  assert.equal(secondJson.audit[0].after.macos, false);
  assert.equal(secondJson.audit[1].deviceId, 'owner-dl');

  const getAudit = await readDownloadPolicyAuditSafe(store);
  assert.equal(getAudit.length, 2);

  const stateRes = await getConsole('state', { Cookie: owner, 'X-Console': '1' });
  assert.equal(stateRes.status, 200);
  const stateJson = (await stateRes.json()) as {
    downloadPolicy: { client: boolean; autoUpdates: boolean; audit: DownloadPolicyAuditEntry[] };
  };
  assert.equal(stateJson.downloadPolicy.client, false);
  assert.equal(stateJson.downloadPolicy.autoUpdates, false);
  assert.equal(stateJson.downloadPolicy.audit.length, 2);
  assert.equal(stateJson.downloadPolicy.audit[0].deviceId, 'owner-dl-2');
});

test('CDN headers: max-age=60 with SWR<=60 ONLY on latest & download-status; no-store on /download & update-check; 86400/604800 preserved on shared tags', async (t) => {
  const { store } = setupEnv(t);
  await seedRelease(store);

  // 1. /api/latest -> 60s TTL on Netlify & Cloudflare CDN headers
  const latestRes = await latestFn(new Request('https://hub.example/api/latest'));
  assert.equal(latestRes.status, 200);
  assert.equal(latestRes.headers.get('netlify-cache-tag'), 'latest');
  assert.equal(latestRes.headers.get('cache-tag'), 'latest');
  assert.equal(latestRes.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
  assert.match(latestRes.headers.get('netlify-cdn-cache-control') ?? '', /max-age=60/);
  assert.match(latestRes.headers.get('netlify-cdn-cache-control') ?? '', /stale-while-revalidate=0/);
  assert.match(latestRes.headers.get('cloudflare-cdn-cache-control') ?? '', /max-age=60/);
  assert.match(latestRes.headers.get('cdn-cache-control') ?? '', /max-age=60/);

  // 2. /api/download-status -> 60s TTL on Netlify & Cloudflare CDN headers
  const statusRes = await latestFn(new Request('https://hub.example/api/download-status'));
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.headers.get('netlify-cache-tag'), 'download-policy');
  assert.equal(statusRes.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
  assert.match(statusRes.headers.get('netlify-cdn-cache-control') ?? '', /max-age=60/);
  assert.match(statusRes.headers.get('netlify-cdn-cache-control') ?? '', /stale-while-revalidate=0/);
  assert.match(statusRes.headers.get('cloudflare-cdn-cache-control') ?? '', /max-age=60/);

  // 3. /download -> no-store (both 302 to R2 when signed in and 302 to /account?next=... when signed out)
  const hostCookie = await hostAccountCookie(store);
  const dlOk = await latestFn(new Request('https://hub.example/download?os=windows', { headers: { Cookie: hostCookie } }));
  assert.equal(dlOk.status, 302);
  assert.equal(dlOk.headers.get('location'), `${BASE}/releases/1.0.8/HNMO-windows-x64.zip`);
  assert.equal(dlOk.headers.get('cache-control'), 'no-store');
  assert.equal(dlOk.headers.get('netlify-cdn-cache-control'), null);

  // 4. /api/update-check -> no-store
  const upRes = await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE, buildStamp: 'HNMO-test' }),
    }),
    CTX,
  );
  assert.equal(upRes.status, 200);
  assert.equal(upRes.headers.get('cache-control'), 'no-store');
  assert.equal(upRes.headers.get('netlify-cdn-cache-control'), null);

  // 5. Non-latest shared CDN assets retain 86400 / 604800
  const pkgRes = await shopFn(new Request('https://hub.example/api/licence-packages'));
  assert.equal(pkgRes.status, 200);
  assert.equal(pkgRes.headers.get('netlify-cdn-cache-control'), 'public, durable, max-age=86400, stale-while-revalidate=604800');
  assert.equal(pkgRes.headers.get('netlify-cache-tag'), 'licence-packages');

  const relKeyRes = await releaseKeyFn(new Request('https://hub.example/api/release-key'));
  assert.equal(relKeyRes.status, 200);
  assert.equal(relKeyRes.headers.get('netlify-cdn-cache-control'), 'public, durable, max-age=86400, stale-while-revalidate=604800');
  assert.equal(relKeyRes.headers.get('netlify-cache-tag'), 'release-key');
  assert.equal(CDN_HEADERS('directory')['Netlify-CDN-Cache-Control'], 'public, durable, max-age=86400, stale-while-revalidate=604800');
});

test('/download & /api/latest respect Client/Server/Platform toggles while NEVER blocking client-manifest or client-signature', async (t) => {
  const { store, fetchCalls } = setupEnv(t);
  await seedRelease(store);
  const owner = await ownerCookie(store);

  // Turn Client OFF -> blocks ?os=client (503 no-store), clears client_url, keeps client-manifest & client-signature!
  assert.equal((await postConsole('download-policy', { client: false }, { Cookie: owner, 'X-Console': '1' })).status, 200);

  const clientDl = await latestFn(new Request('https://hub.example/download?os=client'));
  assert.equal(clientDl.status, 503);
  assert.equal(clientDl.headers.get('cache-control'), 'no-store');
  assert.equal(clientDl.headers.get('location'), null);
  assert.equal(fetchCalls.some((u) => u.endsWith('/HNMO-client.zip')), false, 'must not probe storage for disabled client binary');

  assert.equal((await latestFn(new Request('https://hub.example/download?os=client', { method: 'HEAD' }))).status, 503);

  const latestClientOff = (await (await latestFn(new Request('https://hub.example/api/latest'))).json()) as {
    html_url: string;
    client_url: string;
    client_manifest_url: string;
    client_signature_url: string;
  };
  assert.equal(latestClientOff.client_url, '');
  assert.equal(latestClientOff.html_url, `${BASE}/releases/1.0.8/HNMO.zip`);
  assert.equal(latestClientOff.client_manifest_url, 'https://hub.example/download?os=client-manifest');
  assert.equal(latestClientOff.client_signature_url, 'https://hub.example/download?os=client-signature');

  // CRITICAL (exact key matching, never client* prefix): client-manifest and client-signature MUST still succeed 302!
  const manDl = await latestFn(new Request('https://hub.example/download?os=client-manifest'));
  assert.equal(manDl.status, 302);
  assert.equal(manDl.headers.get('location'), `${BASE}/releases/1.0.8/HNMO-client.manifest.json`);

  const sigDl = await latestFn(new Request('https://hub.example/download?os=client-signature'));
  assert.equal(sigDl.status, 302);
  assert.equal(sigDl.headers.get('location'), `${BASE}/releases/1.0.8/HNMO-client.manifest.json.sig`);

  // Per-platform toggle: macOS OFF blocks macos/mac (503) while keeping windows/linux/all ON (when signed in)
  const hostCookie = await hostAccountCookie(store);
  assert.equal((await postConsole('download-policy', { client: true, macos: false }, { Cookie: owner, 'X-Console': '1' })).status, 200);
  assert.equal((await latestFn(new Request('https://hub.example/download?os=macos', { headers: { Cookie: hostCookie } }))).status, 503);
  assert.equal((await latestFn(new Request('https://hub.example/download?os=mac', { headers: { Cookie: hostCookie } }))).status, 503);
  assert.equal((await latestFn(new Request('https://hub.example/download?os=windows', { headers: { Cookie: hostCookie } }))).headers.get('location'), `${BASE}/releases/1.0.8/HNMO-windows-x64.zip`);
  assert.equal((await latestFn(new Request('https://hub.example/download?os=linux', { headers: { Cookie: hostCookie } }))).headers.get('location'), `${BASE}/releases/1.0.8/HNMO-linux-x64.deb`);
  assert.equal((await latestFn(new Request('https://hub.example/download?os=all', { headers: { Cookie: hostCookie } }))).headers.get('location'), `${BASE}/releases/1.0.8/HNMO.zip`);

  // Server master OFF -> blocks all server & OS packages (503) and clears html_url on /api/latest,
  // while keeping client + client-manifest + client-signature working!
  assert.equal((await postConsole('download-policy', { server: false, macos: true }, { Cookie: owner, 'X-Console': '1' })).status, 200);
  for (const query of ['', '?os=all', '?os=windows', '?os=macos', '?os=linux', '?os=linux-arm64-tar']) {
    const res = await latestFn(new Request(`https://hub.example/download${query}`));
    assert.equal(res.status, 503, `expected 503 for /download${query}`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
  const latestServerOff = (await (await latestFn(new Request('https://hub.example/api/latest'))).json()) as {
    html_url: string;
    client_url: string;
  };
  assert.equal(latestServerOff.html_url, '');
  assert.equal(latestServerOff.client_url, 'https://hub.example/download?os=client');
  assert.equal((await latestFn(new Request('https://hub.example/download?os=client'))).status, 302);

  // Even with EVERY toggle OFF, client-manifest and client-signature stay allowed!
  assert.equal(
    (await postConsole('download-policy', { client: false, server: false, windows: false, macos: false, linux: false, autoUpdates: false }, { Cookie: owner, 'X-Console': '1' })).status,
    200,
  );
  assert.equal((await latestFn(new Request('https://hub.example/download?os=client-manifest'))).status, 302);
  assert.equal((await latestFn(new Request('https://hub.example/download?os=client-signature'))).status, 302);

  const statusJson = (await (await latestFn(new Request('https://hub.example/api/download-status'))).json()) as Record<string, unknown>;
  assert.equal(statusJson.client, false);
  assert.equal(statusJson.server, false);
  assert.equal(statusJson.autoUpdates, false);
});

test('/download?os=client-macos: open like the Windows client, only for a release that has the file, and the Client switch stops it', async (t) => {
  const { store } = setupEnv(t);
  await seedRelease(store);
  const owner = await ownerCookie(store);
  const status = async () => (await (await latestFn(new Request('https://hub.example/api/download-status'))).json()) as Record<string, unknown>;
  const get = (os: string, method = 'GET') => latestFn(new Request(`https://hub.example/download?os=${os}`, { method }));
  const storage = (answer: () => Response) => {
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { asked.push(`${init?.method} ${String(input)}`); return answer(); }) as typeof fetch;
    return asked;
  };
  const ZIP = `${BASE}/releases/1.0.8/HNMO-client-macos.zip`;

  // In the current release: offered without an account, like the Windows client.
  let asked = storage(() => new Response(null, { status: 200, headers: { 'content-length': '2048' } }));
  for (const [os, file] of [['client-macos', 'HNMO-client-macos.zip'], ['client-macos-manifest', 'HNMO-client-macos.manifest.json'], ['client-macos-signature', 'HNMO-client-macos.manifest.json.sig']]) {
    const res = await get(os);
    assert.equal(res.status, 302, os);
    assert.equal(res.headers.get('location'), `${BASE}/releases/1.0.8/${file}`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
  asked.length = 0;
  let view = await status();
  assert.deepEqual([view.clientMacos, view.clientMacosComingSoon, view.clientMacosTag, view.clientMacosMessage], [true, false, '1.0.8', undefined]);
  assert.deepEqual(asked, [`HEAD ${ZIP}`], 'one storage question for the status');

  // Not in the current release: coming soon in both languages; Windows is not affected.
  storage(() => new Response(null, { status: 404 }));
  const soon = await get('client-macos');
  assert.equal(soon.status, 503);
  assert.equal(soon.headers.get('cache-control'), 'no-store');
  assert.match(await soon.text(), /Mac sẽ sớm ra mắt[^]*Mac is coming soon/);
  view = await status();
  assert.deepEqual([view.client, view.clientMacos, view.clientMacosComingSoon, view.clientMacosTag], [true, false, true, null]);

  // Storage not answering, or a zip without a length: unavailable, never promised and never a broken link.
  for (const answer of [() => { throw new Error('offline'); }, () => new Response(null, { status: 503 }), () => new Response(null, { status: 200 })]) {
    storage(answer);
    const res = await get('client-macos');
    assert.equal(res.status, 503);
    assert.match(await res.text(), /temporarily unavailable/);
    view = await status();
    assert.deepEqual([view.clientMacos, view.clientMacosComingSoon], [false, false]);
  }

  // The Client switch stops it before storage is asked; its manifest and signature stay open.
  assert.equal((await postConsole('download-policy', { client: false }, { Cookie: owner, 'X-Console': '1' })).status, 200);
  asked = storage(() => new Response(null, { status: 200, headers: { 'content-length': '2048' } }));
  assert.equal((await get('client-macos')).status, 503);
  const head = await get('client-macos', 'HEAD');
  assert.equal(head.status, 503);
  assert.equal(await head.text(), '');
  view = await status();
  assert.deepEqual([view.clientMacos, view.clientMacosComingSoon], [false, false]);
  assert.deepEqual(asked, []);
  assert.equal((await get('client-macos-manifest')).status, 302);
  assert.equal((await get('client-macos-signature')).status, 302);

  // The server package switches do not touch it.
  assert.equal((await postConsole('download-policy', { client: true, server: false, windows: false, macos: false }, { Cookie: owner, 'X-Console': '1' })).status, 200);
  assert.equal((await get('client-macos')).status, 302);
});

test('/api/update-check returns HTTP 200 { available: false, limits, featurePolicy } when Auto-Updates OFF, and /api/update-file blocks fallback fetches', async (t) => {
  const { store } = setupEnv(t);
  const licKey = await seedRelease(store);
  await saveLimits(store, true);
  const owner = await ownerCookie(store);

  const licenceId = 'L-2026-12-17-dl01';
  const licFile = signLicence({ licensee: 'Host', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-12-17T00:00:00Z', id: licenceId }, privatePem(licKey));
  await store.setJSON(`licences/${licenceId}`, { id: licenceId, licensee: 'Host', maxPlayers: 40, expires: '2028-01-01', machine: MACHINE, issued: '2026-12-17T00:00:00Z', requestId: null, revoked: null, file: licFile });

  // While ON: get a valid update token first
  const onRes = await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenceId, machineId: MACHINE, buildStamp: 'HNMO-b1', licence: Buffer.from(licFile).toString('base64') }),
    }),
    CTX,
  );
  assert.equal(onRes.status, 200);
  const onBody = (await onRes.json()) as { token: string; manifestVersion: string };
  assert.equal(onBody.manifestVersion, '1.0.8');

  // Toggle Auto-Updates OFF
  assert.equal((await postConsole('download-policy', { autoUpdates: false }, { Cookie: owner, 'X-Console': '1' })).status, 200);

  // /api/update-check returns 200 { available: false, limits, featurePolicy } without offer fields
  const offRes = await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenceId, machineId: MACHINE, buildStamp: 'HNMO-b1', licence: Buffer.from(licFile).toString('base64') }),
    }),
    CTX,
  );
  assert.equal(offRes.status, 200);
  assert.equal(offRes.headers.get('cache-control'), 'no-store');
  const offBody = (await offRes.json()) as {
    available: boolean;
    limits: { enforce: boolean };
    featurePolicy: SignedFeaturePolicy;
    manifestVersion?: unknown;
    downloadBase?: unknown;
    token?: unknown;
    files?: unknown;
  };
  assert.equal(offBody.available, false);
  assert.deepEqual(offBody.limits, { enforce: true });
  assert.equal(verifySignedFeaturePolicy(offBody.featurePolicy, await licenceKeys(store)), true);
  assert.equal(offBody.manifestVersion, undefined);
  assert.equal(offBody.downloadBase, undefined);
  assert.equal(offBody.token, undefined);
  assert.equal(offBody.files, undefined);

  // Free host also receives HTTP 200 { available: false, limits, featurePolicy }
  const freeOffRes = await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE, buildStamp: 'HNMO-free' }),
    }),
    CTX,
  );
  assert.equal(freeOffRes.status, 200);
  const freeOffBody = (await freeOffRes.json()) as { available: boolean; limits: { enforce: boolean }; featurePolicy: SignedFeaturePolicy };
  assert.equal(freeOffBody.available, false);
  assert.deepEqual(freeOffBody.limits, { enforce: true });
  assert.equal(verifySignedFeaturePolicy(freeOffBody.featurePolicy, await licenceKeys(store)), true);

  // /api/update-file blocks fallback token fetch while Auto-Updates are OFF
  const fileBlocked = await handleUpdateFile(
    new Request(`https://hub.example/api/update-file?path=server/HNMO.Startup.dll&token=${encodeURIComponent(onBody.token)}`, {
      headers: { 'x-hnmo-machine': MACHINE },
    }),
    CTX,
  );
  assert.equal(fileBlocked.status, 503);
  assert.equal(fileBlocked.headers.get('cache-control'), 'no-store');
  assert.equal(fileBlocked.headers.get('location'), null);
});

test('Fail OPEN: Blobs read error on config/download-policy still allows /download, /api/latest, /api/download-status, /api/update-check, and /api/update-file', async (t) => {
  const { store } = setupEnv(t);
  await seedRelease(store);

  // Wrap store.get so any read of config/download-policy throws.
  const realGet = store.get.bind(store);
  store.get = (async (key: string, options?: Parameters<typeof store.get>[1]) => {
    if (key === DOWNLOAD_POLICY_KEY) throw new Error('Simulated Netlify Blobs outage');
    return realGet(key, options as never);
  }) as typeof store.get;

  const safe = await readDownloadPolicySafe(store);
  assert.equal(safe.degraded, true);
  assert.equal(safe.policy.client, true);
  assert.equal(safe.policy.server, true);
  assert.equal(safe.policy.autoUpdates, true);

  // /download still redirects 302 to R2 (server when signed in, client without account)
  const hostCookie = await hostAccountCookie(store);
  const winFailOpen = await latestFn(new Request('https://hub.example/download?os=windows', { headers: { Cookie: hostCookie } }));
  assert.equal(winFailOpen.status, 302);
  assert.equal(winFailOpen.headers.get('location'), `${BASE}/releases/1.0.8/HNMO-windows-x64.zip`);
  assert.equal((await latestFn(new Request('https://hub.example/download?os=client'))).status, 302);

  // /api/latest still returns 200 with html_url & client_url (no-store during degraded read)
  const latestRes = await latestFn(new Request('https://hub.example/api/latest'));
  assert.equal(latestRes.status, 200);
  assert.equal(latestRes.headers.get('cache-control'), 'no-store');
  const latestBody = (await latestRes.json()) as { html_url: string; client_url: string };
  assert.equal(latestBody.html_url, `${BASE}/releases/1.0.8/HNMO.zip`);
  assert.equal(latestBody.client_url, 'https://hub.example/download?os=client');

  // /api/download-status fails open with all switches true (no-store during degraded read)
  const statusRes = await latestFn(new Request('https://hub.example/api/download-status'));
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.headers.get('cache-control'), 'no-store');
  const statusBody = (await statusRes.json()) as { client: boolean; server: boolean; autoUpdates: boolean };
  assert.deepEqual([statusBody.client, statusBody.server, statusBody.autoUpdates], [true, true, true]);

  // /api/update-check still offers update normally (manifestVersion + token)
  const upRes = await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE, buildStamp: 'HNMO-failopen' }),
    }),
    CTX,
  );
  assert.equal(upRes.status, 200);
  const upBody = (await upRes.json()) as { manifestVersion: string; token: string; files: unknown[] };
  assert.equal(upBody.manifestVersion, '1.0.8');
  assert.ok(upBody.token);
  assert.equal(upBody.files.length, 1);

  // /api/update-file still allows 302
  const fileRes = await handleUpdateFile(
    new Request(`https://hub.example/api/update-file?path=server/HNMO.Startup.dll&token=${encodeURIComponent(upBody.token)}`),
    CTX,
  );
  assert.equal(fileRes.status, 302);
});

test('macOS release decoupling: 1.0.8 without macOS serves 1.0.7 to macOS, blocks /download?os=macos with "macOS version coming soon", and re-enables once 1.0.8 macOS publishes', async (t) => {
  const s = setupReleaseFixture(t);
  const licKey = makeLicenceKey();
  const relKey = makeTestReleaseKey();
  await s.store.setJSON('keys/licence', licKey);
  await s.store.setJSON('keys/release', relKey.stored);
  const owner = await ownerCookie(s.store);

  // Publish 1.0.7 with complete Windows/Linux/macOS assets and signed per-OS manifests.
  const man7 = manifestOf('1.0.7');
  const man7Body = JSON.stringify(man7);
  s.stageSignedPerOs('1.0.7', relKey);
  assert.equal((await sendPublish(signedPublish('1.0.7', REL_NOW))).status, 200);

  // Prepare 1.0.8 WITHOUT HNMO-macos.zip or manifest-macos.json.
  const man8 = manifestOf('1.0.8');
  const man8Body = JSON.stringify(man8);
  s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
  assert.equal((await sendPublish(signedPublish('1.0.8', REL_NOW + 1))).status, 200);

  // 1. resolveManifest(1.0.8, 'macos') must NEVER fall back to 1.0.8 portable manifest.json.
  await s.store.setJSON('releases/1.0.8/manifest', man8);
  await s.store.setJSON('releases/1.0.8/manifest-win-x64', man8);
  assert.equal(await resolveManifest(s.store, '1.0.8', null, 'macos'), null);
  assert.equal((await resolveManifest(s.store, '1.0.8', null, 'win-x64'))?.files.length, 3);

  // 2. POST /api/update-check offers '1.0.8' to win-x64 and '1.0.7' (with matching token) to macos.
  const winUp = await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE, buildStamp: 'HNMO-win', target: 'win-x64' }),
    }),
    CTX,
  );
  assert.equal(winUp.status, 200);
  const winBody = (await winUp.json()) as { manifestVersion: string; token: string };
  assert.equal(winBody.manifestVersion, '1.0.8');
  assert.equal((verifyUpdateToken(winBody.token) as { version: string } | null)?.version, '1.0.8');

  const macUp = await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE, buildStamp: 'HNMO-mac', target: 'macos' }),
    }),
    CTX,
  );
  assert.equal(macUp.status, 200);
  const macBody = (await macUp.json()) as { manifestVersion: string; token: string };
  assert.equal(macBody.manifestVersion, '1.0.7');
  assert.equal((verifyUpdateToken(macBody.token) as { version: string } | null)?.version, '1.0.7');

  // 3. /api/download-status, console API, and /download?os=macos|mac report OFF + "macOS version coming soon".
  const stRes = await latestFn(new Request('https://hub.example/api/download-status'));
  assert.equal(stRes.status, 200);
  const stJson = (await stRes.json()) as Record<string, unknown>;
  assert.equal(stJson.windows, true);
  assert.equal(stJson.linux, true);
  assert.equal(stJson.macos, false);
  assert.equal(stJson.macosComingSoon, true);
  assert.equal(stJson.macosMessage, MACOS_COMING_SOON_MESSAGE);
  assert.equal(stJson.macosTag, '1.0.7');

  const dpConsole = (await (await getConsole('download-policy', { Cookie: owner })).json()) as Record<string, unknown>;
  assert.equal(dpConsole.macosComingSoon, true);
  assert.equal(dpConsole.macosMessage, MACOS_COMING_SOON_MESSAGE);
  assert.equal(dpConsole.macosTag, '1.0.7');
  assert.equal(dpConsole.latestTag, '1.0.8');

  for (const macOs of ['macos', 'mac']) {
    const dlMac = await latestFn(new Request(`https://hub.example/download?os=${macOs}`));
    assert.equal(dlMac.status, 503);
    assert.equal(dlMac.headers.get('cache-control'), 'no-store');
    assert.match(await dlMac.text(), /macOS version coming soon/);
  }
  const hostCookie = await hostAccountCookie(s.store);
  const winDlReady = await latestFn(new Request('https://hub.example/download?os=windows', { headers: { Cookie: hostCookie } }));
  assert.equal(winDlReady.status, 302);
  assert.equal(winDlReady.headers.get('location'), `${REL_BASE}/releases/1.0.8/HNMO-windows-x64.zip`);

  // 4. GET /api/latest?target=macos and ?os=macos return 1.0.7 (no-store), while default /api/latest returns 1.0.8.
  const defLatest = await latestFn(new Request('https://hub.example/api/latest'));
  assert.equal(defLatest.status, 200);
  const defLatestJson = (await defLatest.json()) as Record<string, unknown>;
  assert.equal(defLatestJson.tag_name, '1.0.8');
  assert.equal(defLatestJson.macos_tag_name, '1.0.7');
  assert.equal(defLatestJson.macos_available, false);
  assert.equal(defLatestJson.macos_coming_soon, true);
  assert.equal(defLatestJson.macos_message, MACOS_COMING_SOON_MESSAGE);

  for (const qp of ['target=macos', 'os=macos']) {
    const macLatest = await latestFn(new Request(`https://hub.example/api/latest?${qp}`));
    assert.equal(macLatest.status, 200);
    assert.equal(macLatest.headers.get('cache-control'), 'no-store');
    const macLatestJson = (await macLatest.json()) as Record<string, unknown>;
    assert.equal(macLatestJson.tag_name, '1.0.7');
    assert.equal(macLatestJson.macos_tag_name, '1.0.7');
    assert.equal(macLatestJson.macos_available, false);
    assert.equal(macLatestJson.macos_coming_soon, true);
    assert.equal(macLatestJson.macos_message, MACOS_COMING_SOON_MESSAGE);
    assert.equal(macLatestJson.html_url, `${REL_BASE}/releases/1.0.7/HNMO-macos.zip`);
  }

  // 5. Upload 1.0.8 macOS assets later (with valid Ed25519 signature) and re-publish 1.0.8 -> flips macosTag=1.0.8 & re-enables macOS everywhere!
  s.objects.set(`${REL_BASE}/releases/1.0.8/HNMO-macos.zip`, { length: 4096 });
  s.objects.set(`${REL_BASE}/releases/1.0.8/manifest-macos.json`, { length: man8Body.length, body: man8Body });
  s.objects.set(`${REL_BASE}/releases/1.0.8/manifest-macos.json.sig`, { length: 128, body: signManifestBytes(man8Body, relKey) });
  assert.equal((await sendPublish(signedPublish('1.0.8', REL_NOW + 2))).status, 200);

  const stReady = (await (await latestFn(new Request('https://hub.example/api/download-status'))).json()) as Record<string, unknown>;
  assert.equal(stReady.macos, true);
  assert.equal(stReady.macosComingSoon, false);
  assert.equal(stReady.macosMessage, undefined);
  assert.equal(stReady.macosTag, '1.0.8');

  const dlReady = await latestFn(new Request('https://hub.example/download?os=macos', { headers: { Cookie: hostCookie } }));
  assert.equal(dlReady.status, 302);
  assert.equal(dlReady.headers.get('location'), `${REL_BASE}/releases/1.0.8/HNMO-macos.zip`);

  const macLatestReady = (await (await latestFn(new Request('https://hub.example/api/latest?target=macos'))).json()) as Record<string, unknown>;
  assert.equal(macLatestReady.tag_name, '1.0.8');
  assert.equal(macLatestReady.macos_available, true);
  assert.equal(macLatestReady.macos_coming_soon, false);

  const macUpReady = (await (await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE, buildStamp: 'HNMO-mac', target: 'macos' }),
    }),
    CTX,
  )).json()) as { manifestVersion: string; token: string };
  assert.equal(macUpReady.manifestVersion, '1.0.8');
  assert.equal((verifyUpdateToken(macUpReady.token) as { version: string } | null)?.version, '1.0.8');

  // 5b. Console manual `latest` update without macOS preserves macosTag='1.0.8' and later accepts signed 1.0.9 macOS.
  const man9Body = JSON.stringify(manifestOf('1.0.9'));
  s.stageSignedPerOs('1.0.9', relKey, { includeMacos: false });
  s.purged.length = 0;
  const conPending = await postConsole('latest', { tag: '1.0.9', url: '', notes: 'win/linux first' }, { Cookie: owner, 'X-Console': '1' });
  assert.equal(conPending.status, 200);
  const conPendingJson = (await conPending.json()) as { latest: { tag: string; macosTag: string } };
  assert.equal(conPendingJson.latest.tag, '1.0.9');
  assert.equal(conPendingJson.latest.macosTag, '1.0.8');
  assert.deepEqual(s.purged, [['latest'], ['download-policy']]);

  s.objects.set(`${REL_BASE}/releases/1.0.9/HNMO-macos.zip`, { length: 4096 });
  s.objects.set(`${REL_BASE}/releases/1.0.9/manifest-macos.json`, { length: man9Body.length, body: man9Body });
  s.objects.set(`${REL_BASE}/releases/1.0.9/manifest-macos.json.sig`, { length: 128, body: signManifestBytes(man9Body, relKey) });
  s.purged.length = 0;
  const conReady = await postConsole('latest', { tag: '1.0.9', url: '', notes: 'with macos' }, { Cookie: owner, 'X-Console': '1' });
  assert.equal(conReady.status, 200);
  const conReadyJson = (await conReady.json()) as { latest: { tag: string; macosTag: string } };
  assert.equal(conReadyJson.latest.macosTag, '1.0.9');
  assert.deepEqual(s.purged, [['latest'], ['download-policy']]);

  // 6. When NO release has ever shipped macOS assets (macosTag === ''), macOS callers get clean 404 (never 1.0.8 portable).
  await s.store.setJSON('config/latest', {
    tag: '1.0.8',
    macosTag: '',
    url: '',
    notes: '',
    published: '2026-12-17T00:00:00Z',
    highWaterTag: '1.0.8',
    revision: 9,
  });
  const macNoTagUp = await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE, buildStamp: 'HNMO-mac', target: 'macos' }),
    }),
    CTX,
  );
  assert.equal(macNoTagUp.status, 404);
  assert.equal(((await macNoTagUp.json()) as { error: string }).error, 'none');

  const macNoTagLatest = await latestFn(new Request('https://hub.example/api/latest?os=macos'));
  assert.equal(macNoTagLatest.status, 404);
  const macNoTagJson = (await macNoTagLatest.json()) as Record<string, unknown>;
  assert.equal(macNoTagJson.macos_available, false);
  assert.equal(macNoTagJson.macos_coming_soon, true);
  assert.equal(macNoTagJson.macos_message, MACOS_COMING_SOON_MESSAGE);
});

test('upgrade from live config/latest lacking macosTag: 1.0.8 without macOS preserves 1.0.7 and serves 1.0.7 portable fallback cleanly (or 404 none when manifest absent)', async (t) => {
  const s = setupReleaseFixture(t);
  const licKey = makeLicenceKey();
  const relKey = makeTestReleaseKey();
  await s.store.setJSON('keys/licence', licKey);
  await s.store.setJSON('keys/release', relKey.stored);

  // Live pre-feature 1.0.7 config/latest record WITHOUT macosTag field, where R2 1.0.7 has HNMO-macos.zip + portable manifest.json (no manifest-macos.json).
  const man7 = manifestOf('1.0.7');
  s.release('1.0.7');
  await s.store.setJSON('config/latest', {
    tag: '1.0.7',
    url: '',
    notes: 'Live 1.0.7',
    published: '2026-12-16T00:00:00Z',
    highWaterTag: '1.0.7',
    revision: 12,
  });

  // Publish 1.0.8 without macOS assets (and with signed per-OS manifests for win/linux only).
  s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
  assert.equal((await sendPublish(signedPublish('1.0.8', REL_NOW))).status, 200);

  const upgraded = (await s.store.get('config/latest', { type: 'json' })) as { tag: string; macosTag?: string; macosPublished?: string };
  assert.equal(upgraded.tag, '1.0.8');
  assert.equal(upgraded.macosTag, '1.0.7');
  assert.equal(upgraded.macosPublished, '2026-12-16T00:00:00Z');

  // Mac host querying /api/update-check receives 1.0.7 via legacy <= 1.0.7 portable manifest.json fallback (NEVER 404 manifest_unavailable)!
  const macOfferRes = await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE, buildStamp: 'HNMO-mac', target: 'macos' }),
    }),
    CTX,
  );
  assert.equal(macOfferRes.status, 200);
  const macOffer = (await macOfferRes.json()) as { manifestVersion: string; files: unknown[] };
  assert.equal(macOffer.manifestVersion, '1.0.7');
  assert.equal(macOffer.files.length, man7.files.length);

  // Negative check: if offered macosTag has NO manifest in R2 or Blobs cache, macOS receives clean `none` instead of `manifest_unavailable` (`refused`).
  s.objects.delete(`${REL_BASE}/releases/1.0.7/manifest.json`);
  await s.store.delete('releases/1.0.7/manifest');
  const missingMacRes = await updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE, buildStamp: 'HNMO-mac', target: 'macos' }),
    }),
    CTX,
  );
  assert.equal(missingMacRes.status, 404);
  assert.equal(((await missingMacRes.json()) as { error: string }).error, 'none');
});
