import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import {
  clientIp,
  ipHash,
  ipPrefix,
  normalizeIp,
  noteCloneSighting,
  useStoreForTests,
  type CloneRecord,
  type HostRecord,
  type LicenceRecord,
  type SetupRecord,
} from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import {
  deleteLicence,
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

    // Same /24 via IPv4-mapped IPv6 on same host should NOT trigger a false clone flag
    const okRes = await noteCloneSighting(
      store,
      licV4,
      { machine: 'aaaa1111bbbb2222', ip: '::ffff:198.51.100.88', os: 'win32', arch: 'x64', cpu: 'Ryzen', cores: 8 },
      t1,
    );
    assert.equal(okRes.flagged, false, 'legacy IPv4 /24 should match mapped new IP cleanly');
    assert.equal(okRes.sightings.at(-1)!.ip, '198.51.100.88');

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
    assert.equal(v6Ok.flagged, false, 'legacy IPv6 /64 should match un-hashed compressed/expanded IPv6');
    assert.equal(v6Ok.sightings.at(-1)!.ip, '2001:db8:0:1::99');

    // Genuine clone: unrelated network + unrelated machine hardware DOES flag and records real IP
    const flagged = await noteCloneSighting(
      store,
      licV6,
      { machine: '9999eeee8888ffff', ip: '203.0.113.55', os: 'darwin', arch: 'arm64', cpu: 'M2', cores: 10 },
      t1,
    );
    assert.equal(flagged.flagged, true);
    assert.match(flagged.reason ?? '', /IP network|network/);
    assert.equal(flagged.sightings.at(-1)!.ip, '203.0.113.55');
  } finally {
    useStoreForTests(null);
  }
});

test('limit-addresses co-counts legacy hash records until expiry and supports IPv4/IPv6 setFlagAside', async () => {
  setTestEnv();
  const store = memoryStore();
  const day0 = new Date('2026-12-01T00:00:00Z');
  const day5 = new Date('2026-12-06T00:00:00Z');
  const day15 = new Date('2026-12-16T00:00:00Z');

  // Seed legacy hash limit-addresses record for 198.51.100.77 at day0
  const legacyHash = ipHash('limits|198.51.100.77');
  const seededLegacy: AddressRecord = {
    address: legacyHash,
    machines: { m000000000000001: { last: day0.toISOString(), licenceId: null } },
  };
  await store.setJSON(`limit-addresses/${legacyHash}`, seededLegacy);

  // New sighting with normalized real IP at day5
  await noteFolder(
    store,
    { machine: 'm000000000000002', folder: 'aaaaaaaaaaaaaaaa', allowed: 1, licenceId: null, ip: '::ffff:198.51.100.77' },
    day5,
  );

  const flags = await listLimitFlags(store, day5);
  assert.equal(flags.length, 1);
  assert.equal(flags[0].key, 'address-198.51.100.77');
  assert.equal(flags[0].subject, '198.51.100.77');
  assert.equal(flags[0].count, 2);

  // Set aside works with real IPv4 key (even with legacy co-counted machines)
  const dismissed = await setFlagAside(store, 'address-198.51.100.77', day5, flags[0].fingerprint);
  assert.equal(dismissed, true);
  assert.equal((await listLimitFlags(store, day5)).length, 0);

  // Once legacy day0 entry exceeds ACTIVE_DAYS (14d) on day15, legacy machine ages out leaving only 1 free machine
  const afterExpiry = await listLimitFlags(store, day15);
  assert.equal(afterExpiry.length, 0);

  // IPv6 address records canonicalize and allow setFlagAside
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
  assert.equal(v6Flags[0].key, 'address-2001:db8::42');
  assert.equal(v6Flags[0].subject, '2001:db8::42');
  assert.equal(await setFlagAside(store, 'address-2001:db8::42', day5, v6Flags[0].fingerprint), true);
  assert.equal((await listLimitFlags(store, day5)).length, 0);
});

test('account deletion and delete-licence erase stored IPs; Console views audit-logged and 401/403 enforced', async () => {
  setTestEnv();
  const store = memoryStore();
  useStoreForTests(store);

  try {
    const key = makeLicenceKey();
    await store.setJSON('keys/licence', key);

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
      },
      privatePem(key),
    );
    const licRec: LicenceRecord = {
      id: licId,
      licensee: 'Real IP Host',
      maxPlayers: 50,
      expires: null,
      machine,
      issued: '2026-12-01T00:00:00Z',
      requestId: null,
      revoked: null,
      file: signed,
    };
    await store.setJSON(`licences/${licId}`, licRec);

    const hostIp = '203.0.113.42';
    const acctIp = '2001:0db8::88';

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
    assert.equal(setupStored.ip, hostIp);
    assert.equal(hostStored.lastIp, hostIp);
    assert.ok(store.data.has(`clones/${licId}`));
    assert.ok(store.data.has(`limit-addresses/${hostIp}`));

    // Account sign-in stores normalized real IP in signInHistory and session, and DELETE /api/account/me erases both
    const acct = await upsertVerifiedAccount(
      store,
      { email: 'owner-test@example.com', method: 'email', ip: acctIp },
      new Date(),
    );
    assert.equal(acct.signInHistory![0].ip, '2001:db8::88');
    const sess = await createSession(store, acct.id, 'web', acctIp);
    assert.equal(sess.session.ip, '2001:db8::88');

    // Public endpoints never expose real IPs
    const dirRes = await directoryFn(new Request('https://hnmo.au/api/directory'), { ip: '198.51.100.3' });
    const latestRes = await latestFn(new Request('https://hnmo.au/api/latest'));
    assert.equal((await dirRes.text()).includes(hostIp), false);
    assert.equal((await latestRes.text()).includes(hostIp), false);

    // Console endpoints enforce owner-only 401/403 (account cookie cannot view console)
    assert.equal(
      (await consoleFn(new Request(`https://hnmo.au/c/${SLUG}/api/state`), { ip: '198.51.100.2' })).status,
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
    // Missing X-Console header on ip-audit & delete-licence gets 403
    assert.equal(
      (
        await consoleFn(
          new Request(`https://hnmo.au/c/${SLUG}/api/ip-audit`, { headers: { cookie: ownerJar } }),
          { ip: '198.51.100.2' },
        )
      ).status,
      403,
    );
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

    // Owner Console views /limits and /state, receives IPs and records ip-audit entries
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
    assert.equal(stateJson.hosts[0].lastIp, hostIp);
    assert.ok(stateJson.ipAudit.some((e) => e.action === 'state'));
    assert.ok(stateJson.ipAudit.some((e) => e.action === 'limits'));

    const auditRes = await consoleFn(
      new Request(`https://hnmo.au/c/${SLUG}/api/ip-audit`, { headers: { cookie: ownerJar, 'X-Console': '1' } }),
      { ip: '198.51.100.2' },
    );
    assert.equal(auditRes.status, 200);
    const auditJson = (await auditRes.json()) as { audit: { action: string }[] };
    assert.ok(auditJson.audit.length >= 2);

    // Account self-delete erases signInHistory & all session IPs
    const delAcctRes = await accountPortalFn(
      new Request('https://hnmo.au/api/account/me', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://hnmo.au',
          cookie: `${ACCOUNT_COOKIE}=${sess.cookieValue}`,
        },
        body: JSON.stringify({ confirm: 'DELETE' }),
      }),
      { ip: acctIp },
    );
    assert.equal(delAcctRes.status, 200);
    const deletedAcct = (await store.get(`accounts/${acct.id}`, { type: 'json' })) as AccountRecord;
    assert.ok(deletedAcct.deletedAt);
    assert.deepEqual(deletedAcct.signInHistory, []);
    const remainingSessions = [...store.data.keys()].filter((k) => k.startsWith('account-sessions/'));
    assert.equal(remainingSessions.length, 0);

    // Console delete-licence erases licence, clone IPs, update-check IPs, host.lastIp, setup.ip, limit-addresses sightings
    const delLicRes = await consoleFn(
      new Request(`https://hnmo.au/c/${SLUG}/api/delete-licence`, {
        method: 'POST',
        headers: { cookie: ownerJar, 'X-Console': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ licence: licId }),
      }),
      { ip: '198.51.100.2' },
    );
    assert.equal(delLicRes.status, 200);
    assert.equal(store.data.has(`licences/${licId}`), false);
    assert.equal(store.data.has(`clones/${licId}`), false);
    assert.equal(store.data.has(`seen/${licId}`), false);
    assert.equal([...store.data.keys()].some((k) => k.startsWith(`update-checks/${licId}/`)), false);
    assert.equal(((await store.get(`hosts/${machine}`, { type: 'json' })) as HostRecord).lastIp, undefined);
    assert.equal(((await store.get(`setups/${machine}`, { type: 'json' })) as SetupRecord).ip, '');
    assert.equal(store.data.has(`limit-addresses/${hostIp}`), false);

    // Calling deleteLicence directly on missing id returns false
    assert.equal(await deleteLicence(store, 'UNKNOWN-ID'), false);
  } finally {
    useStoreForTests(null);
  }
});

test('privacy page states real IP storage, retention until deletion, and removal instructions in EN and VI without hashed-IP or forbidden licence wording', () => {
  const html = readFileSync(join(process.cwd(), 'public', 'privacy', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /salted IP|hashed IP|mã băm IP|băm IP/i);
  assert.doesNotMatch(html, /\blicen[cs]e\b|Giấy phép/i);
  assert.match(html, /real IP address/i);
  assert.match(html, /địa chỉ IP thật/i);
  assert.match(html, /kept until that account or Server plan is deleted/i);
  assert.match(html, /lưu cho đến khi tài khoản hoặc Gói máy chủ đó bị xóa/i);
  assert.match(html, /\/account/);
  assert.match(html, /\/support\//);
});
