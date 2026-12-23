// Tests for 1.0.9 C1: POST /api/reachability ("Kiểm tra từ Internet")
// Covers: Ed25519 host-link receipt auth + live revocation/disabled/superseded checks,
// strict requester-IP pinning + CF-Connecting-IP spoofing guard, SSRF private/reserved/third-party DNS rejection,
// Cloudflare IPv4/IPv6 + direct domain acceptance, HTTPS-only + redirect guards, strict HNMO realm port allow-list,
// per-host and per-IP 429 rate limits, zero raw IP / scan result persistence, EN+VI hints, and real TCP socket probing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import {
  HOST_LINK_PREFIX,
  disableHostAccount,
  issueAccountHostLinkReceipt,
  signAdminHostLinkReceipt,
  unlinkHostLink,
  type HostLinkReceiptEnvelope,
} from '../netlify/lib/host-links.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { keyIdOf } from '../netlify/lib/keys.mts';
import {
  MAX_TOTAL_CHECK_MS,
  PROBE_CONCURRENCY,
  TCP_PROBE_TIMEOUT_MS,
  defaultProbeTcp,
  isAllowedHnmoPublicPort,
  isCloudflareIp,
  REFUSAL_TEXTS,
  isPublicReachableIp,
  resolveRequesterIp,
  validateReachabilityDomain,
  type ReachabilityDeps,
  type ReachabilityReport,
} from '../netlify/lib/reachability.mts';
import reachabilityFn, { handleReachability } from '../netlify/functions/reachability.mts';
import { memoryStore } from './memory-store.mts';

const MACHINE_A = '1122334455667788';
const MACHINE_B = '8877665544332211';
const FOLDER_A = '0123456789abcdef';
const PUBLIC_HOST_IP = '93.184.216.34';
const PUBLIC_HOST_IPV6 = '2606:2800:220:1:248:1893:25c8:1946';
const CF_EDGE_IPV4 = '104.21.10.20';
const CF_EDGE_IPV6 = '2606:4700:3030::6815:a14';
const OTHER_PUBLIC_IP = '151.101.1.69';

const makeEdPemPair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { publicPem, privatePem, keyId: keyIdOf(publicPem) };
};

const postJson = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://hnmo.au/api/reachability', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

function setupEnv(t: { after(fn: () => void): void }) {
  const store = memoryStore();
  useStoreForTests(store);
  const linkPair = makeEdPemPair();
  const otherPair = makeEdPemPair();
  const savedEnv = { ...process.env };
  Object.assign(process.env, {
    LICENCE_KEY_SECRET: 'k'.repeat(40),
    ACCOUNT_SESSION_SECRET: 'a'.repeat(40),
    ACCOUNT_PII_SECRET: 'p'.repeat(40),
    ACCOUNT_HASH_SALT: 'h'.repeat(32),
    HUB_LINK_SIGNING_PRIVATE_KEY_PEM: linkPair.privatePem,
    HUB_SALT: 'reach-test-salt',
  });

  t.after(() => {
    useStoreForTests(null);
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
  });

  async function seedLinkedHost(
    machine = MACHINE_A,
    email = 'host-reach@example.com',
  ): Promise<{ accountId: string; receipt: HostLinkReceiptEnvelope }> {
    const account = await upsertVerifiedAccount(
      store,
      { email, method: 'google', googleSub: `sub-${machine}`, ip: PUBLIC_HOST_IP },
      new Date(),
    );
    const issued = await issueAccountHostLinkReceipt(store, {
      account,
      machine,
      folder: FOLDER_A,
      now: new Date(),
    });
    assert.equal(issued.ok, true);
    if (!issued.ok) throw new Error('failed to issue receipt');
    return { accountId: account.id, receipt: issued.hostLink };
  }

  return { store, linkPair, otherPair, seedLinkedHost };
}

test('reachability auth: requires POST, valid machine, configured hub-link key, and active non-revoked Ed25519 host-link receipt', async (t) => {
  const { store, otherPair, seedLinkedHost } = setupEnv(t);
  const { accountId, receipt } = await seedLinkedHost(MACHINE_A);

  // GET -> 405
  const getRes = await reachabilityFn(new Request('https://hnmo.au/api/reachability', { method: 'GET' }), { ip: PUBLIC_HOST_IP });
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get('cache-control'), 'no-store');

  // Oversized body -> 413
  const bigRes = await reachabilityFn(postJson('x'.repeat(9000)), { ip: PUBLIC_HOST_IP });
  assert.equal(bigRes.status, 413);

  // Malformed JSON / missing machine -> 400
  assert.equal((await reachabilityFn(postJson('{bad'), { ip: PUBLIC_HOST_IP })).status, 400);
  assert.equal((await reachabilityFn(postJson({ machine: 'not-hex', receipt }), { ip: PUBLIC_HOST_IP })).status, 400);

  // Missing receipt -> 401
  const noReceipt = await reachabilityFn(postJson({ machine: MACHINE_A }), { ip: PUBLIC_HOST_IP });
  assert.equal(noReceipt.status, 401);
  assert.equal(((await noReceipt.json()) as { error: string }).error, 'proof-required');

  // Tampered receipt -> 401
  const tampered: HostLinkReceiptEnvelope = {
    ...receipt,
    payload: Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(receipt.payload, 'base64').toString('utf8')), machine: MACHINE_B })).toString('base64'),
  };
  assert.equal((await reachabilityFn(postJson({ machine: MACHINE_A, receipt: tampered }), { ip: PUBLIC_HOST_IP })).status, 401);

  // Wrong Ed25519 key -> 401
  const wrongKeyReceipt = signAdminHostLinkReceipt(
    {
      privateKey: (await import('node:crypto')).createPrivateKey(otherPair.privatePem),
      publicPem: otherPair.publicPem,
      spkiDerHex: '',
      keyId: otherPair.keyId,
    },
    {
      v: 1,
      iss: 'hnmo-hub',
      authMethod: 'account',
      purpose: 'account',
      accountId,
      maskedEmail: 'h***@example.com',
      authMethods: ['google'],
      machine: MACHINE_A,
      legacyMachine: null,
      folder: FOLDER_A,
      rev: 1,
      issuedAtUtc: new Date().toISOString(),
      expiresAtUtc: new Date(Date.now() + 86_400_000).toISOString(),
      unlimitedSeasons: true,
    },
  );
  assert.equal((await reachabilityFn(postJson({ machine: MACHINE_A, receipt: wrongKeyReceipt }), { ip: PUBLIC_HOST_IP })).status, 401);

  // Wrong machine claim -> 401
  assert.equal((await reachabilityFn(postJson({ machine: MACHINE_B, receipt }), { ip: PUBLIC_HOST_IP })).status, 401);

  // Superseded receipt (newer rev in store) -> 403
  const { receipt: newerReceipt } = await seedLinkedHost(MACHINE_A);
  assert.notEqual(newerReceipt.payload, receipt.payload);
  const staleRes = await reachabilityFn(postJson({ machine: MACHINE_A, receipt }), { ip: PUBLIC_HOST_IP });
  assert.equal(staleRes.status, 403);
  assert.equal(((await staleRes.json()) as { error: string }).error, 'superseded');

  // Unlinked machine -> 403
  await unlinkHostLink(store, accountId, MACHINE_A);
  const unlinkedRes = await reachabilityFn(postJson({ machine: MACHINE_A, receipt: newerReceipt }), { ip: PUBLIC_HOST_IP });
  assert.equal(unlinkedRes.status, 403);
  assert.equal(((await unlinkedRes.json()) as { error: string }).error, 'unlinked');

  // Disabled account -> 403
  const { accountId: accB, receipt: receiptB } = await seedLinkedHost(MACHINE_B, 'disabled-reach@example.com');
  await disableHostAccount(store, accB, 'console-dev');
  const disabledRes = await reachabilityFn(postJson({ machine: MACHINE_B, receipt: receiptB }), { ip: PUBLIC_HOST_IP });
  assert.equal(disabledRes.status, 403);
  assert.equal(((await disabledRes.json()) as { error: string }).error, 'account-disabled');

  // Unconfigured hub-link key -> fail closed 503
  delete process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM;
  delete process.env.LICENCE_KEY_SECRET;
  await store.delete(`${HOST_LINK_PREFIX}${MACHINE_B}`);
  const missingKeyRes = await reachabilityFn(postJson({ machine: MACHINE_A, receipt: newerReceipt }), { ip: PUBLIC_HOST_IP });
  assert.equal(missingKeyRes.status, 503);
  assert.equal(((await missingKeyRes.json()) as { error: string }).error, 'host-link-unavailable');
});

test('reachability abuse-proofing: requester IP pinning, CF-Connecting-IP spoofing guard, private/SSRF blocking, and DNS verification', async (t) => {
  const { store, seedLinkedHost } = setupEnv(t);
  const { receipt } = await seedLinkedHost(MACHINE_A);

  // Unit check: public vs private/reserved/metadata/ULA IP checks
  assert.equal(isPublicReachableIp(PUBLIC_HOST_IP), true);
  assert.equal(isPublicReachableIp(PUBLIC_HOST_IPV6), true);
  for (const unsafeIp of [
    '127.0.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '::1',
    '::',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '2001:db8::1',
    '2002:7f00:0001::1',
  ]) {
    assert.equal(isPublicReachableIp(unsafeIp), false, `must block ${unsafeIp}`);
  }

  assert.equal(isCloudflareIp(CF_EDGE_IPV4), true);
  assert.equal(isCloudflareIp(CF_EDGE_IPV6), true);
  assert.equal(isCloudflareIp(PUBLIC_HOST_IP), false);

  // Spoofed cf-connecting-ip when immediate peer is NOT Cloudflare is ignored!
  const spoofAttempt = resolveRequesterIp(
    postJson({}, { 'cf-connecting-ip': '127.0.0.1' }),
    { ip: PUBLIC_HOST_IP },
  );
  assert.deepEqual(spoofAttempt, { ok: true, ip: PUBLIC_HOST_IP });

  // Cloudflare's addresses are shared by all its customers, and a Worker sets cf-connecting-ip as it likes: refused.
  for (const edge of [CF_EDGE_IPV4, CF_EDGE_IPV6]) {
    assert.deepEqual(resolveRequesterIp(postJson({}, { 'cf-connecting-ip': OTHER_PUBLIC_IP }), { ip: edge }), { ok: false, error: 'invalid-requester-ip' });
  }

  // Private/loopback/reserved requester socket IP fails closed 400
  for (const badCtxIp of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', '']) {
    const res = await handleReachability(postJson({ machine: MACHINE_A, receipt }), { ip: badCtxIp });
    assert.equal(res.status, 400, `rejects requester IP ${badCtxIp}`);
  }

  // Caller-supplied IP / targetIp / host is explicitly rejected 400
  for (const key of ['ip', 'targetIp', 'host']) {
    const res = await handleReachability(postJson({ machine: MACHINE_A, receipt, [key]: '8.8.8.8' }), { ip: PUBLIC_HOST_IP });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error: string }).error, 'caller-ip-forbidden');
  }

  // Domain validation rejects HTTP, off-443 ports, credentials, IP literals, localhost, .internal
  for (const badDomain of [
    'http://mu.example.com',
    'https://mu.example.com:8080',
    'https://user:pass@mu.example.com',
    'https://127.0.0.1',
    'https://93.184.216.34',
    'https://localhost',
    'https://metadata.internal',
    'https://mu.local',
    'https://mu.example.com/custom-path',
  ]) {
    assert.equal(validateReachabilityDomain(badDomain).ok, false, `rejects domain ${badDomain}`);
  }

  // DNS resolving to private IP or third-party IP (or mixed [requesterIp, thirdParty]) fails closed 403 with zero probes
  let probedAny = false;
  for (const badDnsIps of [
    ['127.0.0.1'],
    ['169.254.169.254'],
    [OTHER_PUBLIC_IP],
    [PUBLIC_HOST_IP, OTHER_PUBLIC_IP],
    [CF_EDGE_IPV4, '10.0.0.5'],
  ]) {
    const res = await handleReachability(
      postJson({ machine: MACHINE_A, receipt, domain: 'https://mu.example.com' }),
      { ip: PUBLIC_HOST_IP },
      {
        resolveDns: async () => badDnsIps,
        probeTcp: async () => {
          probedAny = true;
          return { ok: true, latencyMs: 1 };
        },
        probeHttps: async () => {
          probedAny = true;
          return { ok: true, statusCode: 200, redirected: false, bodyText: '{}', latencyMs: 1 };
        },
      },
    );
    assert.equal(res.status, 403, `rejects DNS ${badDnsIps.join(',')}`);
    assert.equal(((await res.json()) as { error: string }).error, 'domain-target-forbidden');
  }
  assert.equal(probedAny, false);
});

test('reachability port constraints: strictly enforces HNMO realm ports and rejects admin/DB/bridge/privileged/arbitrary ports', async (t) => {
  const { store, seedLinkedHost } = setupEnv(t);
  const { receipt } = await seedLinkedHost(MACHINE_A);

  // Direct helper checks
  for (const allowed of [443, 8080, 8443, 44406, 44506, 44606, 44706, 44405, 44705, 45901, 45906, 46001, 46101, 46201, 45980, 46080, 46180, 46280]) {
    assert.equal(isAllowedHnmoPublicPort(allowed), true, `allows ${allowed}`);
  }
  for (const forbidden of [22, 80, 3306, 5432, 8095, 8096, 8097, 8098, 54406, 55432, 55901, 55980, 65535]) {
    assert.equal(isAllowedHnmoPublicPort(forbidden), false, `blocks ${forbidden}`);
  }

  // Arbitrary ports / adminPort / databasePort / bridgePort rejected 400
  const badFields = [
    { ports: [8080, 44406] },
    { adminPort: 8095 },
    { databasePort: 55432 },
    { bridgePort: 55901 },
    { webPort: 8095 },
    { webPort: 22 },
    { webPort: 80 },
    { connectPort: 54406 },
    { connectPort: 8095 },
    { gamePorts: [55901] },
    { chatPort: 55980 },
    { seasons: ['s6', 'invalid-season'] },
  ];
  for (let idx = 0; idx < badFields.length; idx++) {
    if (idx > 0 && idx % 8 === 0) {
      await store.delete(`limits/reach-15m/m-${MACHINE_A}`);
    }
    const res = await handleReachability(
      postJson({ machine: MACHINE_A, receipt, ...badFields[idx] }),
      { ip: `93.184.217.${10 + idx}` },
    );
    assert.equal(res.status, 400, `rejects ${JSON.stringify(badFields[idx])}`);
  }
  await store.delete(`limits/reach-15m/m-${MACHINE_A}`);

  // Enabled realms only (`s9` and `classic`, NOT `s6` or `arena`) + optional external classic connect
  const probedPorts: number[] = [];
  const deps: ReachabilityDeps = {
    probeTcp: async (ip, port) => {
      assert.equal(ip, PUBLIC_HOST_IP);
      probedPorts.push(port);
      return { ok: true, latencyMs: 5 };
    },
  };
  const res = await handleReachability(
    postJson({
      machine: MACHINE_A,
      receipt,
      seasons: ['s9', 'classic'],
      includeClassicConnect: true,
      gameServerCount: 2,
      webPort: 443,
    }),
    { ip: PUBLIC_HOST_IP },
    deps,
  );
  assert.equal(res.status, 200);
  const report = (await res.json()) as ReachabilityReport;
  assert.equal(report.ok, true);
  assert.equal(report.requesterIp, PUBLIC_HOST_IP);
  assert.deepEqual(probedPorts, [
    443,
    44506, 44505, 46001, 46002, 46080, // s9 (+100)
    44706, 44705, 46201, 46202, 46280, // classic (+300)
  ]);
});

test('reachability HTTPS probes, mixed pass/fail EN+VI remediation hints, and Cloudflare Tunnel mode', async (t) => {
  const { store, seedLinkedHost } = setupEnv(t);
  const { receipt } = await seedLinkedHost(MACHINE_A);

  // 1. Direct IP + Domain with mixed TCP outcomes & HTTPS redirect/JSON checks
  const res = await handleReachability(
    postJson({
      machine: MACHINE_A,
      receipt,
      seasons: ['s6'],
      domain: 'https://play.my-mu.example',
    }),
    { ip: PUBLIC_HOST_IP },
    {
      resolveDns: async () => [PUBLIC_HOST_IP],
      probeTcp: async (_ip, port) => {
        if (port === 44406) return { ok: false, latencyMs: 2500, errorCode: 'timeout' };
        if (port === 45980) return { ok: false, latencyMs: 12, errorCode: 'refused' };
        return { ok: true, latencyMs: 14 };
      },
      probeHttps: async ({ path }) => {
        if (path === '/') {
          return { ok: true, statusCode: 200, redirected: true, bodyText: '<html>ok</html>', latencyMs: 30 };
        }
        return { ok: false, statusCode: 302, redirected: true, latencyMs: 22, errorCode: 'redirect-3xx' };
      },
    },
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as ReachabilityReport;
  assert.equal(body.ok, false);
  assert.deepEqual(body.summary, { total: 6, passed: 3, failed: 3, untested: 0 });

  const connectItem = body.items.find((i) => i.key === 's6:connect:44406')!;
  assert.equal(connectItem.status, 'fail');
  assert.match(connectItem.remediationEn!, /44406/);
  assert.match(connectItem.remediationVi!, /44406/);

  const rootItem = body.items.find((i) => i.key === 'https:root')!;
  assert.equal(rootItem.status, 'pass');
  assert.equal(rootItem.redirected, true);

  const seasonsItem = body.items.find((i) => i.key === 'https:seasonsJson')!;
  assert.equal(seasonsItem.status, 'fail');
  assert.match(seasonsItem.detailEn, /302/);
  assert.match(seasonsItem.detailVi, /302/);
  assert.match(seasonsItem.remediationEn!, /Cloudflare/);
  assert.match(seasonsItem.remediationVi!, /Cloudflare/);

  // 2. A domain behind Cloudflare doesn't show whose it is: nothing is sent to it, the ports are still tested
  let fetched = 0;
  const cfRes = await handleReachability(
    postJson({ machine: MACHINE_A, receipt, webPort: null, chatPort: null, domain: 'https://somebody-elses.example' }),
    { ip: PUBLIC_HOST_IP },
    {
      resolveDns: async () => [CF_EDGE_IPV4, CF_EDGE_IPV6],
      probeTcp: async () => ({ ok: true, latencyMs: 1 }),
      probeHttps: async () => {
        fetched++;
        return { ok: true, statusCode: 200, redirected: false, bodyText: '{}', latencyMs: 1 };
      },
    },
  );
  assert.equal(cfRes.status, 200);
  const cfBody = (await cfRes.json()) as ReachabilityReport;
  assert.equal(fetched, 0);
  assert.equal(cfBody.ok, false);
  assert.deepEqual(cfBody.summary, { total: 3, passed: 2, failed: 0, untested: 1 });
  const cfItem = cfBody.items[2];
  assert.equal(cfItem.status, 'untested');
  assert.equal(cfItem.errorCode, 'behind-cloudflare');
  assert.match(cfItem.detailEn, /Cloudflare/);
  assert.match(cfItem.detailVi, /Cloudflare/);

  // 3. DNS unresolved -> 200 with red fail items and EN+VI hints
  const dnsMissingRes = await handleReachability(
    postJson({ machine: MACHINE_A, receipt, probePorts: false, domain: 'https://missing-dns.example' }),
    { ip: PUBLIC_HOST_IP },
    { resolveDns: async () => [] },
  );
  assert.equal(dnsMissingRes.status, 200);
  const dnsMissingBody = (await dnsMissingRes.json()) as ReachabilityReport;
  assert.equal(dnsMissingBody.ok, false);
  assert.equal(dnsMissingBody.summary.failed, 2);
  assert.ok(dnsMissingBody.items.every((i) => i.remediationEn && i.remediationVi));

  // 4. Invalid/non-object JSON on /data/seasons.json & HTTP downgrade / off-domain redirect on / -> fail with EN+VI hints
  const badHtmlRes = await handleReachability(
    postJson({ machine: MACHINE_A, receipt, probePorts: false, domain: 'https://waf.example' }),
    { ip: PUBLIC_HOST_IP },
    {
      resolveDns: async () => [PUBLIC_HOST_IP],
      probeHttps: async ({ path }) => {
        if (path === '/') {
          return { ok: false, statusCode: 301, redirected: true, latencyMs: 10, errorCode: 'redirect-http' };
        }
        return { ok: true, statusCode: 200, redirected: false, bodyText: '<html>Challenge</html>', latencyMs: 12 };
      },
    },
  );
  assert.equal(badHtmlRes.status, 200);
  const badHtmlBody = (await badHtmlRes.json()) as ReachabilityReport;
  assert.equal(badHtmlBody.ok, false);
  assert.equal(badHtmlBody.items[0].errorCode, 'redirect-http');
  assert.equal(badHtmlBody.items[1].errorCode, 'invalid-json');
  assert.ok(badHtmlBody.items.every((i) => i.remediationEn && i.remediationVi));

  // 5. probePorts: false without domain -> 400 nothing-to-check
  const emptyRes = await handleReachability(
    postJson({ machine: MACHINE_A, receipt, probePorts: false }),
    { ip: PUBLIC_HOST_IP },
  );
  assert.equal(emptyRes.status, 400);
  assert.equal(((await emptyRes.json()) as { error: string }).error, 'nothing-to-check');
});

test('reachability rate limits per-host and per-IP (429 Retry-After) and stores zero raw IPs or scan results', async (t) => {
  const { store, seedLinkedHost } = setupEnv(t);
  const { receipt: receiptA } = await seedLinkedHost(MACHINE_A, 'rate-a@example.com');
  const { receipt: receiptB } = await seedLinkedHost(MACHINE_B, 'rate-b@example.com');
  const fastDeps: ReachabilityDeps = {
    probeTcp: async () => ({ ok: true, latencyMs: 1 }),
  };

  // Unauthenticated request from OTHER_PUBLIC_IP must NOT consume MACHINE_A's host quota
  const badAuth = await handleReachability(postJson({ machine: MACHINE_A }), { ip: OTHER_PUBLIC_IP }, fastDeps);
  assert.equal(badAuth.status, 401);

  // Host A uses 10 allowed requests across two different public IPs -> 11th on Host A hits per-host limit (429)
  for (let i = 0; i < 10; i++) {
    const ip = i < 5 ? PUBLIC_HOST_IP : `93.184.216.${40 + i}`;
    const r = await handleReachability(postJson({ machine: MACHINE_A, receipt: receiptA }, {}), { ip }, fastDeps);
    assert.equal(r.status, 200, `host request ${i + 1} passes`);
  }
  const hostThrottled = await handleReachability(
    postJson({ machine: MACHINE_A, receipt: receiptA }),
    { ip: '93.184.216.99' },
    fastDeps,
  );
  assert.equal(hostThrottled.status, 429);
  assert.ok(Number(hostThrottled.headers.get('retry-after')) >= 1);

  // Per-IP limit: 12 allowed requests from ONE IP across two hosts -> 13th hits per-IP limit (429)
  const sharedIp = '1.1.1.2';
  for (let i = 0; i < 12; i++) {
    // Seed fresh machine/receipt after 10 or split 6 + 6
    const useA = i < 6;
    if (i === 0) await store.delete(`limits/reach-15m/m-${MACHINE_A}`);
    const r = await handleReachability(
      postJson({ machine: useA ? MACHINE_A : MACHINE_B, receipt: useA ? receiptA : receiptB }),
      { ip: sharedIp },
      fastDeps,
    );
    assert.equal(r.status, 200, `shared IP request ${i + 1} passes`);
  }
  const ipThrottled = await handleReachability(
    postJson({ machine: MACHINE_B, receipt: receiptB }),
    { ip: sharedIp },
    fastDeps,
  );
  assert.equal(ipThrottled.status, 429);
  assert.ok(Number(ipThrottled.headers.get('retry-after')) >= 1);

  // Zero raw IPs (sharedIp / 93.184.216.*) and zero scan results persisted in store!
  for (const [key, val] of store.data.entries()) {
    if (key.startsWith('limits/reach-')) {
      assert.equal(key.includes(sharedIp), false, 'limit key must hash IP');
      assert.equal(val.includes(sharedIp), false, 'limit value must not contain raw IP');
      assert.equal(val.includes('44406'), false, 'no probe results stored');
    }
    assert.equal(key.startsWith('reachability'), false, 'no reachability results stored in Blobs');
  }
});

test('defaultProbeTcp performs real TCP connect with zero payload written and detects connection refused', async (t) => {
  let receivedBytes = 0;
  let connectedCount = 0;
  const server = net.createServer((socket) => {
    connectedCount++;
    socket.on('data', (chunk) => {
      receivedBytes += chunk.length;
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as net.AddressInfo;
  t.after(() => server.close());

  const openOutcome = await defaultProbeTcp('127.0.0.1', addr.port, 1000);
  assert.equal(openOutcome.ok, true);
  assert.equal(connectedCount, 1);
  assert.equal(receivedBytes, 0, 'must send zero game/payload bytes');

  await new Promise<void>((resolve) => server.close(() => resolve()));
  const closedOutcome = await defaultProbeTcp('127.0.0.1', addr.port, 1000);
  assert.equal(closedOutcome.ok, false);
  assert.equal(closedOutcome.errorCode, 'refused');
});

test('reachability audit fixes: UTF-8 body limit, signature/rotation, not-linked, connectPort 44405, dual-stack detail, and 4-realm concurrency', async (t) => {
  const { store, otherPair, seedLinkedHost } = setupEnv(t);
  const { receipt } = await seedLinkedHost(MACHINE_A);

  // 0. Multi-byte UTF-8 body (length <= 8192 but byteLength > 8192) -> 413 too-big
  const bigUtf8 = 'é'.repeat(5000);
  assert.ok(bigUtf8.length < 8192 && Buffer.byteLength(bigUtf8, 'utf8') > 8192);
  const bigUtf8Res = await reachabilityFn(postJson(bigUtf8), { ip: PUBLIC_HOST_IP });
  assert.equal(bigUtf8Res.status, 413);
  assert.equal(((await bigUtf8Res.json()) as { error: string }).error, 'too-big');

  // 0b. The signature decides, not the key number next to it: host sign-in accepts receipts without one, too.
  const withoutKeyId = await handleReachability(
    postJson({ machine: MACHINE_A, receipt: { payload: receipt.payload, signature: receipt.signature } }),
    { ip: PUBLIC_HOST_IP },
    { probeTcp: async () => ({ ok: true, latencyMs: 1 }) },
  );
  assert.equal(withoutKeyId.status, 200);
  const forged = Buffer.from(receipt.signature, 'base64');
  forged[0] ^= 1;
  const forgedRes = await reachabilityFn(
    postJson({ machine: MACHINE_A, receipt: { ...receipt, signature: forged.toString('base64') } }),
    { ip: PUBLIC_HOST_IP },
  );
  assert.equal(forgedRes.status, 401);
  assert.equal(((await forgedRes.json()) as { error: string }).error, 'proof-required');

  // 0c. Valid receipt when host-links/<machine> record is absent -> 403 not-linked (distinct from account-deleted)
  const { receipt: orphanReceipt } = await seedLinkedHost(MACHINE_B, 'orphan-reach@example.com');
  await store.delete(`${HOST_LINK_PREFIX}${MACHINE_B}`);
  const notLinkedRes = await reachabilityFn(postJson({ machine: MACHINE_B, receipt: orphanReceipt }), { ip: PUBLIC_HOST_IP });
  assert.equal(notLinkedRes.status, 403);
  assert.equal(((await notLinkedRes.json()) as { error: string }).error, 'not-linked');

  // 0d. Rotated hub-link key invalidates receipts signed by prior key -> 401 proof-required
  const savedKeyPem = process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM;
  process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM = otherPair.privatePem;
  const rotatedRes = await reachabilityFn(postJson({ machine: MACHINE_A, receipt }), { ip: PUBLIC_HOST_IP });
  assert.equal(rotatedRes.status, 401);
  assert.equal(((await rotatedRes.json()) as { error: string }).error, 'proof-required');
  process.env.HUB_LINK_SIGNING_PRIVATE_KEY_PEM = savedKeyPem;

  // 1. connectPort 44405 is accepted and deduplicated with includeClassicConnect: true; 44404 and 44500 rejected 400
  assert.equal(isAllowedHnmoPublicPort(44405, 'connect'), true);
  assert.equal(isAllowedHnmoPublicPort(44505, 'connect'), true);
  assert.equal(
    (await handleReachability(postJson({ machine: MACHINE_A, receipt, connectPort: 44404 }), { ip: PUBLIC_HOST_IP })).status,
    400,
  );
  assert.equal(
    (await handleReachability(postJson({ machine: MACHINE_A, receipt, connectPort: 44500 }), { ip: PUBLIC_HOST_IP })).status,
    400,
  );
  const legacyPorts: number[] = [];
  const legacyRes = await handleReachability(
    postJson({
      machine: MACHINE_A,
      receipt,
      seasons: ['s6', 'classic'],
      connectPort: 44405,
      includeClassicConnect: true,
      webPort: null,
      chatPort: null,
    }),
    { ip: PUBLIC_HOST_IP },
    {
      probeTcp: async (_ip, port) => {
        legacyPorts.push(port);
        return { ok: true, latencyMs: 3 };
      },
    },
  );
  assert.equal(legacyRes.status, 200);
  assert.deepEqual(legacyPorts, [44405, 45901, 44705, 46201]);

  // 2. Dual-stack mismatch (IPv6 caller + IPv4-only A record) stays fail-closed 403 with EN+VI explanation and zero probes
  let dualStackProbed = false;
  const v6ToV4Res = await handleReachability(
    postJson({ machine: MACHINE_A, receipt, domain: 'https://v4only.my-mu.example' }),
    { ip: PUBLIC_HOST_IPV6 },
    {
      resolveDns: async () => [PUBLIC_HOST_IP],
      probeTcp: async () => {
        dualStackProbed = true;
        return { ok: true, latencyMs: 1 };
      },
      probeHttps: async () => {
        dualStackProbed = true;
        return { ok: true, statusCode: 200, redirected: false, bodyText: '{}', latencyMs: 1 };
      },
    },
  );
  assert.equal(v6ToV4Res.status, 403);
  const v6ToV4Body = (await v6ToV4Res.json()) as { error: string; detailEn?: string; detailVi?: string };
  assert.equal(v6ToV4Body.error, 'domain-target-forbidden');
  assert.match(v6ToV4Body.detailEn ?? '', /IPv6.*IPv4/);
  assert.match(v6ToV4Body.detailVi ?? '', /IPv6.*IPv4/);
  assert.equal(dualStackProbed, false);

  // 3. Budget sanity + 4 full realms (37 TCP probes) run concurrently with HTTPS so closed TCP ports never starve `/` or `/data/seasons.json`
  assert.ok(TCP_PROBE_TIMEOUT_MS <= 2000);
  assert.ok(PROBE_CONCURRENCY >= 12 && PROBE_CONCURRENCY <= 16);
  assert.ok(Math.ceil(37 / PROBE_CONCURRENCY) * TCP_PROBE_TIMEOUT_MS < MAX_TOTAL_CHECK_MS);

  let activeTcp = 0;
  let maxActiveTcp = 0;
  let firstHttpsStartAt = 0;
  let lastTcpEndAt = 0;
  const allRes = await handleReachability(
    postJson({
      machine: MACHINE_A,
      receipt,
      seasons: ['s6', 's9', 'arena', 'classic'],
      includeClassicConnect: true,
      gameServerCount: 6,
      webPort: 8080,
      domain: 'https://full.my-mu.example',
    }),
    { ip: PUBLIC_HOST_IP },
    {
      resolveDns: async () => [PUBLIC_HOST_IP],
      probeTcp: async () => {
        activeTcp++;
        if (activeTcp > maxActiveTcp) maxActiveTcp = activeTcp;
        await new Promise((resolve) => setTimeout(resolve, 25));
        activeTcp--;
        lastTcpEndAt = Date.now();
        return { ok: false, latencyMs: 25, errorCode: 'timeout' };
      },
      probeHttps: async ({ path }) => {
        if (!firstHttpsStartAt) firstHttpsStartAt = Date.now();
        return {
          ok: true,
          statusCode: 200,
          redirected: false,
          bodyText: path === '/data/seasons.json' ? '{"seasons":[]}' : '<html>ok</html>',
          latencyMs: 5,
        };
      },
    },
  );
  assert.equal(allRes.status, 200);
  const allReport = (await allRes.json()) as ReachabilityReport;
  assert.equal(allReport.summary.total, 39);
  assert.equal(allReport.summary.passed, 2);
  assert.equal(allReport.summary.failed, 37);
  assert.ok(maxActiveTcp >= 12, `expected high bounded TCP concurrency, got ${maxActiveTcp}`);
  assert.ok(firstHttpsStartAt > 0 && firstHttpsStartAt < lastTcpEndAt, 'HTTPS probes must start without waiting for all TCP probes');
  assert.equal(allReport.items[37].key, 'https:root');
  assert.equal(allReport.items[37].ok, true);
  assert.equal(allReport.items[38].key, 'https:seasonsJson');
  assert.equal(allReport.items[38].ok, true);
});

test('reachability stays within its time when the name server or the website never finishes', async (t) => {
  const { seedLinkedHost } = setupEnv(t);
  const { receipt } = await seedLinkedHost(MACHINE_A);
  const never = <T,>(): Promise<T> => new Promise<T>(() => {});
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const run = async (deps: ReachabilityDeps) => {
    const start = Date.now();
    const res = await handleReachability(
      postJson({ machine: MACHINE_A, receipt, webPort: null, chatPort: null, domain: 'https://slow.my-mu.example' }),
      { ip: PUBLIC_HOST_IP },
      { probeTcp: async () => ({ ok: true, latencyMs: 1 }), ...deps },
    );
    assert.equal(res.status, 200);
    return { ms: Date.now() - start, report: (await res.json()) as ReachabilityReport };
  };
  const [slowDns, slowSite] = await Promise.all([
    run({ resolveDns: () => never() }),
    run({ resolveDns: async () => [PUBLIC_HOST_IP], probeHttps: () => never() }),
  ]);
  assert.ok(slowDns.ms < 4000 && slowSite.ms < 4000, `${slowDns.ms} ms, ${slowSite.ms} ms`);
  assert.equal(slowDns.report.summary.passed, 2, 'the ports are still tested');
  assert.deepEqual(slowSite.report.items.slice(2).map((i) => i.errorCode), ['timeout', 'timeout']);
});

test('reachability says "not tested" instead of blaming the firewall when it could not test', async (t) => {
  const { seedLinkedHost } = setupEnv(t);
  const { receipt } = await seedLinkedHost(MACHINE_A);
  const check = async (ip: string, errorCode: 'unreachable' | 'error') => {
    const res = await handleReachability(postJson({ machine: MACHINE_A, receipt, webPort: null, chatPort: null }), { ip }, {
      probeTcp: async () => ({ ok: false, latencyMs: 1, errorCode }),
    });
    return (await res.json()) as ReachabilityReport;
  };
  const v6 = await check(PUBLIC_HOST_IPV6, 'unreachable'); // the hub itself may have no IPv6
  assert.deepEqual(v6.summary, { total: 2, passed: 0, failed: 0, untested: 2 });
  assert.match(v6.items[0].detailEn, /IPv6/);
  assert.match(v6.items[0].detailVi, /IPv6/);
  const v4 = await check(PUBLIC_HOST_IP, 'error');
  assert.equal(v4.summary.untested, 2);
  assert.doesNotMatch(v4.items[0].detailEn, /timed out|firewall/i);
});

test('every refusal of the port check is explained in English and Vietnamese', async (t) => {
  const { seedLinkedHost } = setupEnv(t);
  await seedLinkedHost(MACHINE_A);
  const res = await reachabilityFn(postJson({ machine: MACHINE_A }), { ip: PUBLIC_HOST_IP });
  assert.deepEqual(await res.json(), { error: 'proof-required', ...REFUSAL_TEXTS['proof-required'] });

  const sources = ['../netlify/lib/reachability.mts', '../netlify/functions/reachability.mts']
    .map((file) => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n');
  const codes = new Set([...sources.matchAll(/(?:error: |refuse\()'([a-z0-9-]+)'/g)].map((m) => m[1]));
  for (const code of ['account-deleted', 'account-disabled', 'unlinked', 'superseded', 'link-revoked', 'not-linked']) codes.add(code);
  assert.ok(codes.size > 20, `${codes.size} codes`);
  for (const code of codes) {
    assert.ok(REFUSAL_TEXTS[code]?.detailEn && REFUSAL_TEXTS[code]?.detailVi, `text for ${code}`);
  }
});
