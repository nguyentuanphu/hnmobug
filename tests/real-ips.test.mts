import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountPortalPage, clientAuthPage } from '../netlify/lib/account-pages.mts';
import { hashPassword, sign, totpCode } from '../netlify/lib/auth.mts';
import { consolePage } from '../netlify/lib/console-page.mts';
import {
  clientIp,
  ipHash,
  ipPrefix,
  normalizeIp,
  noteCloneSighting,
  noteLicenceUse,
  useStoreForTests,
  type CloneRecord,
  type HostRecord,
  type LicenceRecord,
  type SetupRecord,
} from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { activeMachineLicenceFeatures } from '../netlify/lib/features.mts';
import {
  addressFlagKey,
  deleteLicence,
  deleteMachine,
  listLimitFlags,
  noteFolder,
  setFlagAside,
  type AddressRecord,
} from '../netlify/lib/limits.mts';
import {
  ACCOUNT_COOKIE,
  createSession,
  upsertVerifiedAccount,
  type AccountRecord,
} from '../netlify/lib/accounts.mts';
import accountPortalFn from '../netlify/functions/account-portal.mts';
import consoleFn from '../netlify/functions/console.mts';
import directoryFn from '../netlify/functions/directory.mts';
import latestFn from '../netlify/functions/latest.mts';
import setupFn from '../netlify/functions/setup.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import weeklyFn from '../netlify/functions/weekly.mts';
import { memoryStore } from './memory-store.mts';
// Owner, 20 Dec 2026: self-delete is off in production; these tests exercise the wipe path behind the switch.
process.env.HNMO_ACCOUNT_SELF_DELETE = '1';

const SLUG = 'a1b2c3d4e5f6a7b8';
const PASS = 'correct horse battery';
const TOTP_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

const setTestEnv = () => {
  process.env.SESSION_SECRET = 's'.repeat(40);
  process.env.LICENCE_KEY_SECRET = 'k'.repeat(40);
  process.env.CONSOLE_SLUG = SLUG;
  process.env.CONSOLE_TOTP_SECRET = TOTP_SECRET;
  process.env.CONSOLE_PASSWORD_HASH = hashPassword(PASS);
  process.env.ACCOUNT_SESSION_SECRET = 'a'.repeat(40);
  process.env.ACCOUNT_PII_SECRET = 'p'.repeat(40);
  process.env.ACCOUNT_HASH_SALT = 'h'.repeat(32);
  delete process.env.HUB_SALT;
};

async function signInOwner(store: ReturnType<typeof memoryStore>): Promise<string> {
  const code = totpCode(TOTP_SECRET, Math.floor(Date.now() / 30_000));
  const res = await consoleFn(
    new Request(`https://hnmo.au/c/${SLUG}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Console': '1' },
      body: JSON.stringify({ password: PASS, code }),
    }),
    { ip: '198.51.100.2' },
  );
  assert.equal(res.status, 200);
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

test('normalizeIp and ipPrefix canonicalize IPv6, unwrap IPv4-mapped IPv6, and reject invalid input', () => {
  assert.equal(normalizeIp('192.0.2.5'), '192.0.2.5');
  assert.equal(normalizeIp(' 2001:0db8:0000:0000::1 '), '2001:db8::1');
  assert.equal(normalizeIp('[2001:0db8:0:0:0:0:0:1%eth0]'), '2001:db8::1');
  assert.equal(normalizeIp('::ffff:192.0.2.5'), '192.0.2.5');
  assert.equal(normalizeIp('::ffff:c000:0205'), '192.0.2.5');
  assert.equal(normalizeIp('../etc/passwd'), '');
  assert.equal(normalizeIp('192.0.2.5/../../x'), '');
  assert.equal(normalizeIp('not-an-ip'), '');

  assert.equal(ipPrefix('::ffff:192.0.2.99'), '192.0.2');
  assert.equal(ipPrefix('192.0.2.10'), '192.0.2');
  assert.equal(ipPrefix('2001:db8:0:1::42'), '2001:db8:0:1');
  assert.equal(ipPrefix('2001:0db8:0000:0001:abcd::99'), '2001:db8:0:1');

  const req = new Request('https://hnmo.au/api/setup', {
    headers: { 'x-nf-client-connection-ip': '[2001:0db8:0:0::9%en0]' },
  });
  assert.equal(clientIp(req, {}), '2001:db8::9');
});

test('clones migration: legacy ipHash/netHash records produce zero false flags on matching IPv4 /24 and IPv6 /64', async () => {
  setTestEnv();
  const store = memoryStore();
  useStoreForTests(store);

  try {
    const t0 = new Date('2026-12-01T00:00:00Z');
    const t1 = new Date('2026-12-02T00:00:00Z');

    // Create a genuine clone record with matching hardware fingerprint, then convert it to pre-migration shape (ipHash + netHash only, no raw ip)
    const licV4 = 'LIC-LEGACY-V4';
    await noteCloneSighting(
      store,
      licV4,
      { machine: 'aaaa1111bbbb2222', ip: '198.51.100.10', os: 'win32', arch: 'x64', cpu: 'Ryzen', cores: 8 },
      t0,
    );
    const seededV4 = (await store.get(`clones/${licV4}`, { type: 'json' })) as CloneRecord;
    const legacySightingV4 = {
      fingerprint: seededV4.firstRun.fingerprint,
      machine: seededV4.firstRun.machine,
      legacyMachine: null,
      ipHash: ipHash('198.51.100.10'),
      netHash: ipHash('net|198.51.100'),
      firstSeen: t0.toISOString(),
      lastSeen: t0.toISOString(),
    };
    await store.setJSON(`clones/${licV4}`, {
      ...seededV4,
      firstRun: legacySightingV4,
      sightings: [legacySightingV4],
    });

    // Same /24 via IPv4-mapped IPv6 on same host should NOT trigger a false clone flag, and migrates sighting IP to salted hash
    const okRes = await noteCloneSighting(
      store,
      licV4,
      { machine: 'aaaa1111bbbb2222', ip: '::ffff:198.51.100.88', os: 'win32', arch: 'x64', cpu: 'Ryzen', cores: 8 },
      t1,
    );
    assert.equal(okRes.flagged, false, 'legacy IPv4 /24 should match mapped new IP cleanly');
    assert.equal(okRes.sightings.at(-1)!.ip, ipHash('198.51.100.88'));

    // Legacy IPv6 /64 clone record (old Hub hashed zero-padded 4 hextets, new host arrives compressed)
    const licV6 = 'LIC-LEGACY-V6';
    await noteCloneSighting(
      store,
      licV6,
      { machine: '1111aaaa2222bbbb', ip: '2001:db8:0:1::5', os: 'linux', arch: 'x64', cpu: 'EPYC', cores: 16 },
      t0,
    );
    const seededV6 = (await store.get(`clones/${licV6}`, { type: 'json' })) as CloneRecord;
    const legacySightingV6 = {
      fingerprint: seededV6.firstRun.fingerprint,
      machine: seededV6.firstRun.machine,
      legacyMachine: null,
      ipHash: ipHash('2001:db8:0:1::5'),
      netHash: ipHash('net|2001:0db8:0000:0001'),
      firstSeen: t0.toISOString(),
      lastSeen: t0.toISOString(),
    };
    await store.setJSON(`clones/${licV6}`, {
      ...seededV6,
      firstRun: legacySightingV6,
      sightings: [legacySightingV6],
    });

    const v6Ok = await noteCloneSighting(
      store,
      licV6,
      { machine: '1111aaaa2222bbbb', ip: '2001:db8:0:1::99', os: 'linux', arch: 'x64', cpu: 'EPYC', cores: 16 },
      t1,
    );
    assert.equal(v6Ok.flagged, false, 'legacy IPv6 /64 should match compressed/expanded IPv6');
    assert.equal(v6Ok.sightings.at(-1)!.ip, ipHash('2001:db8:0:1::99'));

    // IP change alone & A -> B -> A over days MUST NOT flag
    const ipMoveOnly = await noteCloneSighting(
      store,
      licV6,
      { machine: '1111aaaa2222bbbb', ip: '203.0.113.55', os: 'linux', arch: 'x64', cpu: 'EPYC', cores: 16 },
      new Date('2026-12-03T00:00:00Z'),
    );
    assert.equal(ipMoveOnly.flagged, false, 'single machine IP change alone must not trigger clone flag');

    const returnDaysLater = await noteCloneSighting(
      store,
      licV6,
      { machine: '1111aaaa2222bbbb', ip: '2001:db8:0:1::99', os: 'linux', arch: 'x64', cpu: 'EPYC', cores: 16 },
      new Date('2026-12-06T00:00:00Z'),
    );
    assert.equal(returnDaysLater.flagged, false, 'A -> B -> A over days must not false-flag');

    // Dual-stack host sending IPv6 then IPv4 within 5 minutes (same machine & fingerprint) MUST NOT flag!
    const dualStackSameHost = await noteCloneSighting(
      store,
      licV6,
      { machine: '1111aaaa2222bbbb', ip: '203.0.113.55', os: 'linux', arch: 'x64', cpu: 'EPYC', cores: 16 },
      new Date('2026-12-06T00:05:00Z'),
    );
    assert.equal(dualStackSameHost.flagged, false, 'dual-stack IPv4 + IPv6 pings within minutes must not false-flag');

    const dualStackFlipAgain = await noteCloneSighting(
      store,
      licV6,
      { machine: '1111aaaa2222bbbb', ip: '2001:db8:0:1::99', os: 'linux', arch: 'x64', cpu: 'EPYC', cores: 16 },
      new Date('2026-12-06T00:10:00Z'),
    );
    assert.equal(dualStackFlipAgain.flagged, false, 'repeated dual-stack IPv4/IPv6 switches on one network pair must not false-flag');

    // Genuine clone #1a: two distinct IPv4 prefixes pinging within minutes (same family real concurrency) DOES flag
    const twoPlacesV4 = await noteCloneSighting(
      store,
      licV6,
      { machine: '1111aaaa2222bbbb', ip: '198.51.100.77', os: 'linux', arch: 'x64', cpu: 'EPYC', cores: 16 },
      new Date('2026-12-06T00:15:00Z'),
    );
    assert.equal(twoPlacesV4.flagged, true, 'two distinct IPv4 prefixes within 15 minutes must flag');
    assert.match(twoPlacesV4.reason ?? '', /two places at once/);

    // Genuine clone #1b: two distinct IPv6 /64 prefixes pinging within minutes DOES flag
    const licTwoV6 = 'LIC-TWO-V6';
    await noteCloneSighting(
      store,
      licTwoV6,
      { machine: '1111aaaa2222bbbb', ip: '2001:db8:0:1::10', os: 'linux', arch: 'x64', cpu: 'EPYC', cores: 16 },
      t0,
    );
    const twoPlacesV6 = await noteCloneSighting(
      store,
      licTwoV6,
      { machine: '1111aaaa2222bbbb', ip: '2001:db8:0:2::10', os: 'linux', arch: 'x64', cpu: 'EPYC', cores: 16 },
      new Date(t0.getTime() + 4 * 60_000),
    );
    assert.equal(twoPlacesV6.flagged, true, 'two distinct IPv6 /64 prefixes within 15 minutes must flag');
    assert.match(twoPlacesV6.reason ?? '', /two places at once/);

    // Genuine clone #2: different machine / unrelated fingerprint on another licence DOES flag and records hashed IP only
    const licDiff = 'LIC-DIFF-MACHINE';
    await noteCloneSighting(
      store,
      licDiff,
      { machine: '1111aaaa2222bbbb', ip: '2001:db8:0:1::5', os: 'linux', arch: 'x64', cpu: 'EPYC', cores: 16 },
      t0,
    );
    const flagged = await noteCloneSighting(
      store,
      licDiff,
      { machine: '9999eeee8888ffff', ip: '203.0.113.55', os: 'darwin', arch: 'arm64', cpu: 'M2', cores: 10 },
      t1,
    );
    assert.equal(flagged.flagged, true);
    assert.match(flagged.reason ?? '', /unrelated host fingerprint/);
    assert.equal(flagged.sightings.at(-1)!.ip, ipHash('203.0.113.55'));
    assert.equal(store.data.get(`clones/${licDiff}`)!.includes('203.0.113.55'), false);
  } finally {
    useStoreForTests(null);
  }
});

test('limit-addresses hashes keys with ipHash, co-counts legacy plaintext & hash records until expiry, and preserves Set Aside', async () => {
  setTestEnv();
  const store = memoryStore();
  const day0 = new Date('2026-12-01T00:00:00Z');
  const day5 = new Date('2026-12-06T00:00:00Z');
  const day15 = new Date('2026-12-16T00:00:00Z');

  // Seed legacy plaintext limit-addresses record for 198.51.100.77 at day0
  const seededLegacyPlain: AddressRecord = {
    address: '198.51.100.77',
    machines: { m000000000000001: { last: day0.toISOString(), licenceId: null } },
  };
  await store.setJSON('limit-addresses/198.51.100.77', seededLegacyPlain);

  // New sighting with normalized IP at day5 writes ONLY to hashed key
  await noteFolder(
    store,
    { machine: 'm000000000000002', folder: 'aaaaaaaaaaaaaaaa', allowed: 1, licenceId: null, ip: '::ffff:198.51.100.77' },
    day5,
  );
  const canonicalKey = `limit-addresses/${ipHash('limits|198.51.100.77')}`;
  assert.ok(store.data.has(canonicalKey), 'must store under hashed limit-addresses key');

  const flags = await listLimitFlags(store, day5);
  assert.equal(flags.length, 1);
  assert.equal(flags[0].key, addressFlagKey('198.51.100.77'));
  assert.equal(flags[0].key.includes('198.51.100.77'), false, 'flag.key must never expose raw IP');
  assert.equal(flags[0].subject, ipHash('limits|198.51.100.77').slice(0, 8));
  assert.equal(flags[0].count, 2);

  // Set aside works with stable hashed key and keeps raw IP out of limit-aside keys
  const dismissed = await setFlagAside(store, flags[0].key, day5, flags[0].fingerprint);
  assert.equal(dismissed, true);
  assert.equal(await setFlagAside(store, 'address-198.51.100.77', day5, flags[0].fingerprint), false, 'raw IP key rejected');
  assert.equal((await listLimitFlags(store, day5)).length, 0);

  // Pre-migration "Set aside" dismissal survives coalescing with legacy plaintext record
  const stableAsideKey = addressFlagKey('203.0.113.88');
  await store.setJSON('limit-addresses/203.0.113.88', {
    address: '203.0.113.88',
    machines: {
      legm111111111111: { last: day0.toISOString(), licenceId: null },
      legm222222222222: { last: day0.toISOString(), licenceId: null },
    },
  });
  const preFlags = await listLimitFlags(store, day0);
  const preFlag = preFlags.find((f) => f.key === stableAsideKey)!;
  assert.equal(await setFlagAside(store, preFlag.key, day0, preFlag.fingerprint), true);
  // New hashed report re-records legm222222222222 without changing the machine set
  await noteFolder(
    store,
    { machine: 'legm222222222222', folder: 'dddddddddddddddd', allowed: 1, licenceId: null, ip: '203.0.113.88' },
    day5,
  );
  assert.equal(
    (await listLimitFlags(store, day5)).some((f) => f.key === stableAsideKey),
    false,
    'existing Set aside dismissal must survive legacy-to-hashed coalescing',
  );

  // Once legacy day0 entries exceed ACTIVE_DAYS (14d) on day15, legacy machines age out leaving <= 1 free machine
  assert.equal((await listLimitFlags(store, day15)).length, 0);

  // IPv6 address records canonicalize and use stable hashed key on setFlagAside
  await noteFolder(
    store,
    { machine: 'v6m1111111111111', folder: 'bbbbbbbbbbbbbbbb', allowed: 1, licenceId: null, ip: '2001:0db8::42' },
    day5,
  );
  await noteFolder(
    store,
    { machine: 'v6m2222222222222', folder: 'cccccccccccccccc', allowed: 1, licenceId: null, ip: '[2001:db8:0:0::42]' },
    day5,
  );
  const v6Flags = await listLimitFlags(store, day5);
  assert.equal(v6Flags.length, 1);
  assert.equal(v6Flags[0].key, addressFlagKey('2001:db8::42'));
  assert.equal(v6Flags[0].key.includes('2001:db8::42'), false, 'IPv6 flag.key must never expose raw IPv6');
  assert.equal(v6Flags[0].subject, ipHash('limits|2001:db8::42').slice(0, 8));
  assert.equal(await setFlagAside(store, v6Flags[0].key, day5, v6Flags[0].fingerprint), true);
  assert.equal((await listLimitFlags(store, day5)).length, 0);

  // Raw IP legacy hash coalescing when old code hashed non-canonical raw "::ffff:192.0.2.99"
  const rawLegacyHash = ipHash('limits|::ffff:192.0.2.99');
  await store.setJSON(`limit-addresses/${rawLegacyHash}`, {
    address: rawLegacyHash,
    machines: { rawm111111111111: { last: day0.toISOString(), licenceId: null } },
  });
  await noteFolder(
    store,
    { machine: 'rawm222222222222', folder: 'eeeeeeeeeeeeeeee', allowed: 1, licenceId: null, ip: '::ffff:192.0.2.99' },
    day5,
  );
  const rawCoalesced = await listLimitFlags(store, day5);
  assert.equal(rawCoalesced.some((f) => f.key === addressFlagKey('192.0.2.99') && f.count === 2), true);
});

test('signInHistory, seen/ computers, and clone sightings keep > 20 entries indefinitely without truncation', async () => {
  setTestEnv();
  const store = memoryStore();
  let last: AccountRecord | null = null;
  for (let i = 1; i <= 25; i++) {
    const at = new Date(Date.UTC(2026, 11, 1, 0, i));
    last = await upsertVerifiedAccount(
      store,
      { email: 'indefinite@example.com', method: i % 2 === 0 ? 'google' : 'email', ip: `198.51.100.${i}` },
      at,
    );
    const mach = i.toString(16).padStart(16, '0');
    await noteLicenceUse(store, 'LIC-UNBOUNDED', mach, null, at);
    await noteCloneSighting(
      store,
      'LIC-UNBOUNDED',
      { machine: '1111222233334444', ip: `198.51.${i}.1`, os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 8 },
      at,
    );
  }
  assert.equal(last!.signInHistory!.length, 25);
  assert.equal(last!.signInHistory![0].ip, ipHash('198.51.100.25'));
  assert.equal(last!.signInHistory![24].ip, ipHash('198.51.100.1'));

  const seen = (await store.get('seen/LIC-UNBOUNDED', { type: 'json' })) as { computers: unknown[] };
  assert.equal(seen.computers.length, 25);
  const clone = (await store.get('clones/LIC-UNBOUNDED', { type: 'json' })) as CloneRecord;
  assert.equal(clone.sightings.length, 25);
});

test('delete-licence, delete-machine, and DELETE /api/account/me erase all IP stores incl. sign-ins; Console IP replies enforce header + trusted device + audit', async () => {
  setTestEnv();
  const store = memoryStore();
  useStoreForTests(store);

  try {
    const key = makeLicenceKey();
    await store.setJSON('keys/licence', key);

    const acct = await upsertVerifiedAccount(
      store,
      { email: 'owner-test@example.com', method: 'email', ip: '2001:0db8::88' },
      new Date(),
    );
    assert.equal(acct.signInHistory![0].ip, ipHash('2001:db8::88'));
    const sess = await createSession(store, acct.id, 'web', '2001:0db8::88');
    assert.equal(sess.session.ip, ipHash('2001:db8::88'));

    const licId = 'L-DELETE-IP-TEST';
    const machine = 'deadbeefcafebabe';
    const signed = signLicence(
      {
        licensee: 'Real IP Host',
        maxPlayers: 50,
        expires: null,
        machine,
        issued: '2026-12-01T00:00:00Z',
        id: licId,
        features: ['payments-vip'],
      },
      privatePem(key),
    );
    const licRec = {
      id: licId,
      licensee: 'Real IP Host',
      maxPlayers: 50,
      expires: null,
      machine,
      issued: '2026-12-01T00:00:00Z',
      requestId: null,
      accountId: acct.id,
      revoked: null,
      features: ['payments-vip'],
      file: signed,
    };
    await store.setJSON('config/features', { enforceFeatureGates: true, globalDisable: [], hostOverrides: {}, revision: 1, updatedAt: '2026-12-01T00:00:00Z' });
    await store.setJSON(`licences/${licId}`, licRec);
    await store.set(`machine-licences/${machine}`, licId);
    await store.setJSON(`account-licences/${acct.id}`, { accountId: acct.id, licenceIds: [licId], updatedAt: '2026-12-01T00:00:00Z' });

    const hostIp = '203.0.113.42';

    // Host sends setup, weekly, and update-check from hostIp
    const setupRes = await setupFn(
      new Request('https://hnmo.au/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          machine,
          folder: '0123456789abcdef',
          system: { os: 'Windows', arch: 'x64', cpu: 'i7', cores: 8, ramGb: 16, dotnet: '.NET 8' },
          licence: signed,
        }),
      }),
      { ip: hostIp, geo: { country: { code: 'AU' } } },
    );
    assert.equal(setupRes.status, 200);

    const weeklyRes = await weeklyFn(
      new Request('https://hnmo.au/api/weekly', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machine, version: '1.0.8', licence: signed, players: { peak: 5, limit: 50 } }),
      }),
      { ip: hostIp },
    );
    assert.equal(weeklyRes.status, 200);

    await updateCheckFn(
      new Request('https://hnmo.au/api/update-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machine, licence: signed, version: '1.0.8' }),
      }),
      { ip: hostIp },
    );

    const setupStored = await store.get(`setups/${machine}`, { type: 'json' }) as SetupRecord;
    const hostStored = await store.get(`hosts/${machine}`, { type: 'json' }) as HostRecord;
    const hostIpHash = ipHash(hostIp);
    const limitAddrKey = `limit-addresses/${ipHash(`limits|${hostIp}`)}`;
    assert.equal(setupStored.ip, hostIpHash);
    assert.equal(hostStored.lastIp, hostIpHash);
    assert.ok(store.data.has(`clones/${licId}`));
    assert.ok(store.data.has(limitAddrKey));
    // Zero raw IP stored anywhere in Blobs for this host!
    assert.equal([...store.data.entries()].some(([k, v]) => k.includes(hostIp) || v.includes(hostIp)), false);

    // Public endpoints never expose real IPs
    const dirRes = await directoryFn(new Request('https://hnmo.au/api/directory'), { ip: '198.51.100.3' });
    const latestRes = await latestFn(new Request('https://hnmo.au/api/latest'));
    assert.equal((await dirRes.text()).includes(hostIp), false);
    assert.equal((await latestRes.text()).includes(hostIp), false);

    // Console endpoints enforce owner-only 401/403 (account cookie cannot view console)
    assert.equal(
      (await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/state`, { headers: { 'X-Console': '1' } }), { ip: '198.51.100.2' })).status,
      401,
    );
    assert.equal(
      (
        await consoleFn(
          new Request(`https://hnmo.au/c/${SLUG}/api/ip-audit`, {
            headers: { cookie: `${ACCOUNT_COOKIE}=${sess.cookieValue}`, 'X-Console': '1' },
          }),
          { ip: '198.51.100.2' },
        )
      ).status,
      401,
    );

    const ownerJar = await signInOwner(store);
    const sessionOnlyCookie = ownerJar.split('; ').find((c) => c.startsWith('hnmo_session='))!;

    // Missing X-Console header OR missing hnmo_device cookie on state, limits, ip-audit & delete-licence/machine gets 403
    for (const path of ['state', 'limits', 'ip-audit']) {
      assert.equal(
        (await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/${path}`, { headers: { cookie: ownerJar } }), { ip: '198.51.100.2' })).status,
        403,
        `${path} without X-Console header must fail 403`,
      );
      assert.equal(
        (await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/${path}`, { headers: { cookie: sessionOnlyCookie, 'X-Console': '1' } }), { ip: '198.51.100.2' })).status,
        403,
        `${path} without trusted hnmo_device cookie must fail 403`,
      );
    }
    assert.equal(
      (
        await consoleFn(
          new Request(`https://hnmo.au/c/${SLUG}/api/delete-licence`, {
            method: 'POST',
            headers: { cookie: ownerJar, 'Content-Type': 'application/json' },
            body: JSON.stringify({ licence: licId }),
          }),
          { ip: '198.51.100.2' },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await consoleFn(
          new Request(`https://hnmo.au/c/${SLUG}/api/delete-machine`, {
            method: 'POST',
            headers: { cookie: sessionOnlyCookie, 'X-Console': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify({ machine }),
          }),
          { ip: '198.51.100.2' },
        )
      ).status,
      403,
    );

    // Untrusted/removed device cookie in store also gets 403 on state & limits
    const badDeviceJar = `${sessionOnlyCookie}; hnmo_device=${sign({ d: 'removed-device', exp: Date.now() + 60_000 })}`;
    assert.equal(
      (await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/state`, { headers: { cookie: badDeviceJar, 'X-Console': '1' } }), { ip: '198.51.100.2' })).status,
      403,
    );

    // Owner Console views /limits and /state with valid header + trusted device, receives IPs and records ip-audit entries
    const limitsRes = await consoleFn(
      new Request(`https://hnmo.au/c/${SLUG}/api/limits`, { headers: { cookie: ownerJar, 'X-Console': '1' } }),
      { ip: '198.51.100.2' },
    );
    assert.equal(limitsRes.status, 200);

    const stateRes = await consoleFn(
      new Request(`https://hnmo.au/c/${SLUG}/api/state`, { headers: { cookie: ownerJar, 'X-Console': '1' } }),
      { ip: '198.51.100.2' },
    );
    assert.equal(stateRes.status, 200);
    const stateJson = (await stateRes.json()) as {
      hosts: HostRecord[];
      ipAudit: { action: string }[];
    };
    assert.equal(stateJson.hosts[0].lastIp, hostIpHash);
    assert.ok(stateJson.ipAudit.some((e) => e.action === 'state'));
    assert.ok(stateJson.ipAudit.some((e) => e.action === 'limits'));

    const auditRes = await consoleFn(
      new Request(`https://hnmo.au/c/${SLUG}/api/ip-audit`, { headers: { cookie: ownerJar, 'X-Console': '1' } }),
      { ip: '198.51.100.2' },
    );
    assert.equal(auditRes.status, 200);
    const auditJson = (await auditRes.json()) as { audit: { action: string }[] };
    assert.ok(auditJson.audit.length >= 2);

    // Console UI includes both "Delete licence" and "Delete machine" buttons and sends X-Console on GET api() calls
    const pageHtml = consolePage(`/c/${SLUG}`);
    assert.match(pageHtml, /Delete licence/);
    assert.match(pageHtml, /Delete machine/);
    assert.match(pageHtml, /delete-machine/);
    assert.match(pageHtml, /const headers = \{\s*'X-Console':'1'\s*\}/);
    assert.match(pageHtml, /credentials:'same-origin',\s*headers/);

    // Console delete-licence erases IPs (clone, update-checks, host.lastIp, setup.ip, limit-addresses, tied signInHistory IP)
    // while keeping licences/<id>, revocation/seen/account-licences, and linked sessions intact!
    await store.setJSON('releases/1.0.8/manifest', { version: '1.0.8', files: [{ path: 'a', sha256: 'a'.repeat(64) }] });
    await store.setJSON('config/latest', { tag: '1.0.8', url: '', notes: '', published: '2026-12-01T00:00:00Z' });
    // Withdraw the licence first to verify erasing IPs does NOT make a withdrawn licence valid again!
    await store.setJSON(`licences/${licId}`, { ...licRec, revoked: '2026-12-02T00:00:00Z', revokedReason: 'owner withdrawn' });

    const delLicRes = await consoleFn(
      new Request(`https://hnmo.au/c/${SLUG}/api/delete-licence`, {
        method: 'POST',
        headers: { cookie: ownerJar, 'X-Console': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ licence: licId }),
      }),
      { ip: '198.51.100.2' },
    );
    assert.equal(delLicRes.status, 200);
    assert.equal(store.data.has(`licences/${licId}`), true, 'licence record MUST remain intact');
    assert.ok(((await store.get(`licences/${licId}`, { type: 'json' })) as LicenceRecord).revoked, 'revoked state MUST stay set');
    assert.equal(store.data.has(`seen/${licId}`), true, 'seen record MUST remain intact');
    assert.equal(store.data.has(`account-licences/${acct.id}`), true, 'account-licences MUST remain intact');
    assert.equal(store.data.has(`clones/${licId}`), false);
    assert.equal([...store.data.keys()].some((k) => k.startsWith(`update-checks/${licId}/`)), false);
    assert.equal(((await store.get(`hosts/${machine}`, { type: 'json' })) as HostRecord).lastIp, undefined);
    assert.equal(((await store.get(`hosts/${machine}`, { type: 'json' })) as HostRecord).licenceId, licId);
    assert.equal(((await store.get(`setups/${machine}`, { type: 'json' })) as SetupRecord).ip, '');
    assert.equal(store.data.has(limitAddrKey), false);
    // Unrelated account session & sign-in history on different IP stay intact
    assert.equal(((await store.get(`accounts/${acct.id}`, { type: 'json' })) as AccountRecord).signInHistory!.length, 1);
    assert.equal([...store.data.keys()].some((k) => k.startsWith('account-sessions/')), true);

    // Withdrawn licence whose IPs were erased MUST still be refused in update-check AND flagged revoked in weekly!
    const ucWithdrawn = await updateCheckFn(
      new Request('https://hnmo.au/api/update-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machineId: machine, licence: Buffer.from(signed, 'utf8').toString('base64'), buildStamp: 'B' }),
      }),
      { ip: '198.51.100.3' },
    );
    assert.equal(ucWithdrawn.status, 403);
    assert.equal(((await ucWithdrawn.json()) as { reason: string }).reason, 'withdrawn');

    const hostRow = (await store.get(`hosts/${machine}`, { type: 'json' })) as HostRecord;
    await store.setJSON(`hosts/${machine}`, { ...hostRow, lastSeen: new Date(Date.now() - 8 * 86400_000).toISOString() });
    const wkWithdrawn = await weeklyFn(
      new Request('https://hnmo.au/api/weekly', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machine, version: '1.0.8', licence: signed, players: { peak: 5, limit: 50 } }),
      }),
      { ip: '198.51.100.3' },
    );
    assert.equal(wkWithdrawn.status, 200);
    const wkWithdrawnJson = (await wkWithdrawn.json()) as { revoked: boolean; featurePolicy: { enabledFeatures: string[] } };
    assert.equal(wkWithdrawnJson.revoked, true);
    assert.deepEqual(wkWithdrawnJson.featurePolicy.enabledFeatures, [], 'features MUST stay refused after delete-licence on withdrawn licence');
    assert.deepEqual(
      await activeMachineLicenceFeatures(store, machine, '2026-12-05', { valid: true, id: licId, machine, features: ['payments-vip'], expires: null }),
      [],
    );
    assert.deepEqual(await activeMachineLicenceFeatures(store, machine, '2026-12-05', null), []);

    // forget kind=machine also requires trustedDevice (403 without hnmo_device cookie)
    assert.equal(
      (
        await consoleFn(
          new Request(`https://hnmo.au/c/${SLUG}/api/forget`, {
            method: 'POST',
            headers: { cookie: sessionOnlyCookie, 'X-Console': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'machine', id: machine }),
          }),
          { ip: '198.51.100.2' },
        )
      ).status,
      403,
    );

    // Console delete-machine erases machine hosts, setups, clones sighting, limit-addresses, update-checks,
    // scrubs ONLY the sign-in IP matching that machine, and NEVER logs out or wipes unrelated history of linked accounts!
    const machineDel = 'faceb00c11223344';
    await upsertVerifiedAccount(store, { email: 'mach-del@example.com', method: 'google', ip: '198.51.100.99' }, new Date('2026-12-01T00:00:00Z'));
    const machAcct = await upsertVerifiedAccount(store, { email: 'mach-del@example.com', method: 'google', ip: '198.51.100.56' }, new Date('2026-12-02T00:00:00Z'));
    const machSess = await createSession(store, machAcct.id, 'web', '198.51.100.99');
    await store.setJSON(`hosts/${machineDel}`, { machine: machineDel, firstSeen: '2026-12-01T00:00:00Z', lastSeen: '2026-12-02T00:00:00Z', lastIp: '198.51.100.56', licensee: null, licenceId: null, licenceExpires: null, licenceProblem: null, latest: { version: '1.0.8', os: 'Windows', uptimeHours: 1, players: { peak: 1, limit: 10, accounts: 1, characters: 1, online: 0, graceStarted: null }, health: { crashes: 0, errors: 0, integrity: 'ok' }, features: { season9: true, arena: false, expRate: 1, dropRate: 1, plugins: [] }, game: { name: 'M' }, host: { name: 'H', contact: 'C' }, test: false }, bugsSent: 0, weeks: [] });
    await store.setJSON(`setups/${machineDel}`, { machine: machineDel, legacyMachine: null, at: '2026-12-01T00:00:00Z', firstAt: '2026-12-01T00:00:00Z', times: 1, version: '1.0.8', licensee: null, ip: '198.51.100.56', country: 'AU', system: { os: 'Windows', arch: 'x64', cpu: 'i7', cores: 4, ramGb: 8, freeDiskGb: 50, dotnet: '.NET 8' }, game: { name: 'M', servers: [0], seasons: ['s6'], publicAddress: '', language: 'en' }, host: { name: 'H', contact: 'C' } });
    await store.setJSON('requests/req-mach-del', { id: 'req-mach-del', at: '2026-12-01T00:00:00Z', machine: machineDel, version: '1.0.8', licensee: null, name: 'M', contact: 'C', players: 10, message: '', tokenHash: 'h', status: 'open', accountId: machAcct.id });
    await store.setJSON('clones/L-UNBOUND-CLONE', { licenceId: 'L-UNBOUND-CLONE', firstRun: { fingerprint: 'fp1', machine: machineDel, legacyMachine: null, ip: '198.51.100.56', firstSeen: '2026-12-01T00:00:00Z', lastSeen: '2026-12-01T00:00:00Z' }, sightings: [{ fingerprint: 'fp1', machine: machineDel, legacyMachine: null, ip: '198.51.100.56', firstSeen: '2026-12-01T00:00:00Z', lastSeen: '2026-12-01T00:00:00Z' }], flagged: false, flaggedAt: null, reason: null });
    await noteFolder(store, { machine: machineDel, folder: '1234567890abcdef', allowed: 1, licenceId: null, ip: '198.51.100.56' }, new Date());
    await store.setJSON(`update-checks/free/${machineDel}`, { licenceId: 'free', machineId: machineDel, buildStamp: 'B', ip: '198.51.100.56', lastSeen: '2026-12-02T00:00:00Z' });

    const delMachRes = await consoleFn(
      new Request(`https://hnmo.au/c/${SLUG}/api/delete-machine`, {
        method: 'POST',
        headers: { cookie: ownerJar, 'X-Console': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ machine: machineDel }),
      }),
      { ip: '198.51.100.2' },
    );
    assert.equal(delMachRes.status, 200);
    assert.equal(store.data.has(`hosts/${machineDel}`), false);
    assert.equal(store.data.has(`setups/${machineDel}`), false);
    assert.equal(store.data.has('clones/L-UNBOUND-CLONE'), false);
    assert.equal(store.data.has('limit-addresses/198.51.100.56'), false);
    assert.equal(store.data.has(`limit-addresses/${ipHash('limits|198.51.100.56')}`), false);
    assert.equal(store.data.has(`update-checks/free/${machineDel}`), false);
    const machAcctAfter = (await store.get(`accounts/${machAcct.id}`, { type: 'json' })) as AccountRecord;
    assert.deepEqual(machAcctAfter.signInHistory!.map((e) => e.ip), [ipHash('198.51.100.99')], 'only machine-tied sign-in IP scrubbed; other history stays');
    const stillSignedIn = await accountPortalFn(
      new Request('https://hnmo.au/api/account/me', { headers: { cookie: `${ACCOUNT_COOKIE}=${machSess.cookieValue}` } }),
      { ip: '198.51.100.99' },
    );
    assert.equal(((await stillSignedIn.json()) as { signedIn: boolean }).signedIn, true, 'machine delete must NOT log out linked account');

    // Account self-delete erases signInHistory, its own sessions, AND linked host IPs (clones/limits/setups/hosts/update-checks)
    // while keeping licences/<id>, revocation status, seen/, machine-licences/, and account-licences/ intact!
    const selfAcct = await upsertVerifiedAccount(store, { email: 'self-del@example.com', method: 'email', ip: '2001:db8::99' }, new Date());
    const selfSess = await createSession(store, selfAcct.id, 'web', '2001:db8::99');
    const selfMachine = 'cafebabe99887766';
    const selfLicId = 'L-SELF-DELETE-WITHDRAWN';
    const selfLicFile = signLicence({ licensee: 'Self', maxPlayers: 20, expires: null, machine: selfMachine, issued: '2026-12-01T00:00:00Z', id: selfLicId, features: ['payments-vip'] }, privatePem(key));
    await store.setJSON(`licences/${selfLicId}`, { id: selfLicId, licensee: 'Self', maxPlayers: 20, expires: null, machine: selfMachine, issued: '2026-12-01T00:00:00Z', requestId: null, accountId: selfAcct.id, revoked: '2026-12-02T00:00:00Z', revokedReason: 'refunded', features: ['payments-vip'], file: selfLicFile });
    await store.setJSON(`seen/${selfLicId}`, { licenceId: selfLicId, computers: [{ machine: selfMachine, legacy: null, first: '2026-12-01T00:00:00Z', last: '2026-12-01T00:00:00Z' }] });
    await store.set(`machine-licences/${selfMachine}`, selfLicId);
    await store.setJSON(`account-licences/${selfAcct.id}`, { accountId: selfAcct.id, licenceIds: [selfLicId], updatedAt: '2026-12-01T00:00:00Z' });
    await store.setJSON(`setups/${selfMachine}`, { machine: selfMachine, legacyMachine: null, at: '2026-12-01T00:00:00Z', firstAt: '2026-12-01T00:00:00Z', times: 1, version: '1.0.8', licensee: 'Self', ip: '198.51.100.70', country: 'AU', system: { os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4, ramGb: 8, freeDiskGb: 40, dotnet: '.NET 8' }, game: { name: 'Self', servers: [0], seasons: ['s6'], publicAddress: '', language: 'en' }, host: { name: 'H', contact: 'C' } });
    await noteCloneSighting(store, selfLicId, { machine: selfMachine, ip: '198.51.100.70', os: 'Linux', arch: 'x64', cpu: 'EPYC', cores: 4 }, new Date());
    await noteFolder(store, { machine: selfMachine, folder: 'fedcba0987654321', allowed: 1, licenceId: selfLicId, ip: '198.51.100.70' }, new Date());

    const delAcctRes = await accountPortalFn(
      new Request('https://hnmo.au/api/account/me', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://hnmo.au',
          cookie: `${ACCOUNT_COOKIE}=${selfSess.cookieValue}`,
        },
        body: JSON.stringify({ confirm: 'DELETE' }),
      }),
      { ip: '2001:db8::99' },
    );
    assert.equal(delAcctRes.status, 200);
    const deletedAcct = (await store.get(`accounts/${selfAcct.id}`, { type: 'json' })) as AccountRecord;
    assert.ok(deletedAcct.deletedAt);
    assert.deepEqual(deletedAcct.signInHistory, []);
    assert.equal(store.data.has(`licences/${selfLicId}`), true, 'account delete must preserve licences/<id>');
    assert.equal(store.data.has(`seen/${selfLicId}`), true, 'account delete must preserve seen/<id>');
    assert.equal(store.data.has(`machine-licences/${selfMachine}`), true, 'account delete must preserve machine-licences');
    assert.equal(store.data.has(`account-licences/${selfAcct.id}`), true, 'account delete must preserve account-licences');
    assert.equal(store.data.has(`clones/${selfLicId}`), false);
    assert.equal(store.data.has('limit-addresses/198.51.100.70'), false);
    assert.equal(store.data.has(`limit-addresses/${ipHash('limits|198.51.100.70')}`), false);
    assert.equal(((await store.get(`setups/${selfMachine}`, { type: 'json' })) as SetupRecord).ip, '');
    assert.equal(store.data.has(`account-sessions/${selfSess.session.id}`), false);

    // Self-deleted account's withdrawn licence STILL returns 403 withdrawn in update-check AND revoked=true in weekly!
    const selfUc = await updateCheckFn(
      new Request('https://hnmo.au/api/update-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machineId: selfMachine, licence: Buffer.from(selfLicFile, 'utf8').toString('base64'), buildStamp: 'B' }),
      }),
      { ip: '198.51.100.71' },
    );
    assert.equal(selfUc.status, 403);
    assert.equal(((await selfUc.json()) as { reason: string }).reason, 'withdrawn');

    const selfWk = await weeklyFn(
      new Request('https://hnmo.au/api/weekly', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machine: selfMachine, version: '1.0.8', licence: selfLicFile, players: { peak: 5, limit: 20 } }),
      }),
      { ip: '198.51.100.71' },
    );
    assert.equal(selfWk.status, 200);
    const selfWkJson = (await selfWk.json()) as { revoked: boolean; featurePolicy: { enabledFeatures: string[] } };
    assert.equal(selfWkJson.revoked, true);
    assert.deepEqual(selfWkJson.featurePolicy.enabledFeatures, [], 'features MUST stay refused after DELETE /api/account/me on withdrawn licence');
    assert.deepEqual(
      await activeMachineLicenceFeatures(store, selfMachine, '2026-12-05', { valid: true, id: selfLicId, machine: selfMachine, features: ['payments-vip'], expires: null }),
      [],
    );
    assert.deepEqual(await activeMachineLicenceFeatures(store, selfMachine, '2026-12-05', null), []);

    // Calling deleteLicence / deleteMachine directly on missing/invalid inputs returns false
    assert.equal(await deleteLicence(store, 'UNKNOWN-ID'), false);
    assert.equal(await deleteMachine(store, '../bad'), false);
  } finally {
    useStoreForTests(null);
  }
});

test('privacy page, support page, and account auth notices truthfully disclose salted IP hashing in EN and VI without raw-IP claims or forbidden licence wording', () => {
  const html = readFileSync(join(process.cwd(), 'public', 'privacy', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /real IP address|địa chỉ IP thật|Full IP addresses/i);
  assert.doesNotMatch(html, /\blicen[cs]e\b|Giấy phép/i);
  assert.match(html, /salted one-way hash|one-way salted hashes/i);
  assert.match(html, /mã băm một chiều có muối/i);
  assert.match(html, /kept until that account is deleted/i);
  assert.match(html, /lưu cho đến khi tài khoản đó bị xóa/i);
  assert.match(html, /Stored host records and hashed IP entries are kept until that machine is erased in the console/i);
  assert.match(html, /Hồ sơ máy chủ và mã băm IP đã lưu của máy chủ được giữ cho đến khi máy đó bị xóa khỏi bảng điều khiển/i);
  assert.match(html, /\/account/);
  assert.match(html, /\/support\//);

  const supportHtml = readFileSync(join(process.cwd(), 'public', 'support', 'index.html'), 'utf8');
  assert.match(supportHtml, /salted one-way hash of the source IP/i);
  assert.match(supportHtml, /mã băm một chiều có muối của IP nguồn/i);

  for (const ssr of [
    accountPortalPage({ turnstileSiteKey: '1x', googleEnabled: true }),
    clientAuthPage({ turnstileSiteKey: '1x', googleEnabled: true, pollId: 'p1', clientState: 's1', challenge: 'c1' }),
  ]) {
    assert.doesNotMatch(ssr, /real IP address|địa chỉ IP thật/i);
    // Owner, 20 Dec 2026: the short sign-in note only points to the Privacy Policy, which states hashed IP storage.
    assert.match(ssr, /href="\/privacy\/"/);
  }
});
