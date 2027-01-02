import test from 'node:test';
import assert from 'node:assert/strict';

import referralEntitlementFn from '../netlify/functions/referral-entitlement.mts';
import accountPortalFn from '../netlify/functions/account-portal.mts';
import { ACCOUNT_COOKIE, HOST_ACCOUNT_AUDIENCE, signAccountValue } from '../netlify/lib/accounts.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem } from '../netlify/lib/keys.mts';
import { hashGoogleAccountId } from '../netlify/lib/host-referral-program.mts';
import {
  accumulateReferralUptime,
  defaultReferralTimeGateConfig,
  evaluateReferralTierEntitlements,
  installReferralTimeGate,
  REFERRAL_TIMEGATE_CONFIG_KEY,
  REFERRAL_TIMEGATE_RECORDS_KEY,
  revokeReferralEntitlementInstant,
  signReferralEntitlement,
  toggleReferralProgramSwitch,
  verifyReferralEntitlement,
  type ReferralTimeGateRecord,
} from '../netlify/lib/referral-timegate-entitlement.mts';
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const REF_M = '0123456789abcdef';
const NEW_M1 = '1111222233334444';

test('HUB-110-W5-REFERRAL-TIMEGATE: defaults OFF (fail-closed) in engine and GET /api/referral-entitlement', async () => {
  const cfg = defaultReferralTimeGateConfig();
  assert.equal(cfg.enabled, false);

  const denied = evaluateReferralTierEntitlements({
    config: cfg,
    records: [],
    machineId: REF_M,
  });
  assert.equal(denied.programEnabled, false);
  assert.deepEqual(denied.activeFeatures, []);
  assert.equal(denied.tiers.every((t) => t.enabled === false), true);

  const store = memoryStore();
  useStoreForTests(store);
  const res = await referralEntitlementFn(
    new Request(`https://hnmo.au/api/referral-entitlement?machine=${REF_M}`),
  );
  assert.equal(res.status, 403);
  const body = (await res.json()) as { error: string; enabled: boolean };
  assert.equal(body.error, 'referral_program_disabled');
  assert.equal(body.enabled, false);
  useStoreForTests(null);
});

test('HUB-110-W5-REFERRAL-TIMEGATE: Installed -> Verifying -> Qualified lifecycle, anti-abuse, and Ed25519 sign/verify', () => {
  const cfg = toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true);
  const gRef = hashGoogleAccountId('ref-acc', 'salt');
  const gNew = hashGoogleAccountId('new-acc', 'salt');

  // Self-referral blocked (same google or same machine)
  const selfGoogle = installReferralTimeGate({
    config: cfg,
    existingRecords: [],
    attributionId: 'ref_100000000001',
    referrerGoogleIdHash: gRef,
    referredGoogleIdHash: gRef,
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_M,
    referredMachineId: NEW_M1,
  });
  assert.equal(selfGoogle.ok, false);
  if (!selfGoogle.ok) assert.equal(selfGoogle.error, 'self_referral');

  const d1 = new Date('2026-12-01T01:00:00Z');
  const d2 = new Date('2026-12-02T01:00:00Z');
  const d3 = new Date('2026-12-03T01:00:00Z');

  const installed = installReferralTimeGate({
    config: cfg,
    existingRecords: [],
    attributionId: 'ref_100000000001',
    referrerGoogleIdHash: gRef,
    referredGoogleIdHash: gNew,
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: REF_M,
    referredMachineId: NEW_M1,
    now: d1,
  });
  assert.equal(installed.ok, true);
  if (!installed.ok) return;
  assert.equal(installed.record.stage, 'Installed');

  // Day 1 -> Verifying
  const u1 = accumulateReferralUptime({
    config: cfg,
    records: [installed.record],
    attributionId: installed.record.attributionId,
    uptimeHoursDelta: 3,
    realHumanLoginsDelta: 1,
    now: d1,
  });
  assert.equal(u1.ok, true);
  if (!u1.ok) return;
  assert.equal(u1.record.stage, 'Verifying');

  // Day 2 -> still Verifying
  const u2 = accumulateReferralUptime({
    config: cfg,
    records: [u1.record],
    attributionId: installed.record.attributionId,
    uptimeHoursDelta: 2.5,
    realHumanLoginsDelta: 0,
    now: d2,
  });
  assert.equal(u2.ok, true);
  if (!u2.ok) return;
  assert.equal(u2.record.stage, 'Verifying');

  // Day 3 -> Qualified (3 distinct days, 6.5h >= 6h, >= 1 human)
  const u3 = accumulateReferralUptime({
    config: cfg,
    records: [u2.record],
    attributionId: installed.record.attributionId,
    uptimeHoursDelta: 1,
    realHumanLoginsDelta: 0,
    now: d3,
  });
  assert.equal(u3.ok, true);
  if (!u3.ok) return;
  assert.equal(u3.record.stage, 'Qualified');

  const ent = evaluateReferralTierEntitlements({
    config: cfg,
    records: [u3.record],
    machineId: REF_M,
    now: d3,
  });
  assert.equal(ent.tiers[0].enabled, true);
  assert.equal(ent.tiers[0].expiryPolicy, 'permanent');
  assert.equal(ent.tiers[0].expiresAtUtc, null);
  // Unapproved gifts (including custom-branding) are no longer unlocked by referral tiers.
  assert.equal(ent.activeFeatures.includes('custom-branding'), false);

  // Ed25519 sign & verify + tamper detection
  const key = makeLicenceKey();
  const signed = signReferralEntitlement(ent, privatePem(key));
  assert.equal(verifyReferralEntitlement(signed, [key.publicPem]), true);

  const tampered = structuredClone(signed);
  tampered.payload.tiers[3].enabled = true;
  assert.equal(verifyReferralEntitlement(tampered, [key.publicPem]), false);
});

test('HUB-110-W5-REFERRAL-TIMEGATE: enforces Permanent vs 30/90-day expiry and Hub instant toggle/revoke', async () => {
  const cfg = toggleReferralProgramSwitch(defaultReferralTimeGateConfig(), true);
  const gRef = hashGoogleAccountId('ref-acc', 'salt');
  const baseTime = new Date('2026-10-01T00:00:00Z');

  const records: ReferralTimeGateRecord[] = Array.from({ length: 5 }, (_, idx) => ({
    attributionId: `ref_20000000000${idx}`,
    referrerGoogleIdHash: gRef,
    referredGoogleIdHash: hashGoogleAccountId(`new-${idx}`, 'salt'),
    referrerMachineId: REF_M,
    referredMachineId: `${idx + 1}`.padStart(16, '0'),
    stage: 'Qualified',
    observedSydneyDays: ['2026-09-29', '2026-09-30', '2026-10-01'],
    activeUptimeHours: 8,
    realHumanLogins: 2,
    installedAtUtc: '2026-09-29T00:00:00Z',
    windowEndsAtUtc: '2026-10-13T00:00:00Z',
    qualifiedAtUtc: baseTime.toISOString(),
    revocationReason: null,
  }));

  // At +35 days: Tier 1 (permanent) active, Tier 2 (30d) EXPIRED, Tier 3 (90d) active!
  const day35 = new Date(baseTime.getTime() + 35 * 24 * 60 * 60 * 1000);
  const entDay35 = evaluateReferralTierEntitlements({
    config: cfg,
    records,
    machineId: REF_M,
    now: day35,
  });
  assert.equal(entDay35.tiers[0].enabled, true); // Tier 1 permanent
  assert.equal(entDay35.tiers[1].enabled, false); // Tier 2 30d expired
  assert.equal(entDay35.tiers[2].enabled, true); // Tier 3 90d still active

  // At +95 days: Tier 1 still active (permanent), Tier 2 & Tier 3 expired!
  const day95 = new Date(baseTime.getTime() + 95 * 24 * 60 * 60 * 1000);
  const entDay95 = evaluateReferralTierEntitlements({
    config: cfg,
    records,
    machineId: REF_M,
    now: day95,
  });
  assert.equal(entDay95.tiers[0].enabled, true);
  assert.equal(entDay95.tiers[1].enabled, false);
  // Tier 3 (5 hosts -> Advanced Auto Play) is permanent per owner decision ("vĩnh viễn").
  assert.equal(entDay95.tiers[2].enabled, true);

  // Instant revoke immediately fails closed
  const revoked = revokeReferralEntitlementInstant({
    config: cfg,
    records,
    machineId: REF_M,
    reason: 'abuse_suspended',
    now: day35,
  });
  const entRevoked = evaluateReferralTierEntitlements({
    config: revoked.config,
    records: revoked.records,
    machineId: REF_M,
    now: day35,
  });
  assert.equal(entRevoked.revoked, true);
  assert.deepEqual(entRevoked.activeFeatures, []);

  // API endpoint returns 200 signed envelope when enabled & valid
  const store = memoryStore();
  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, cfg as never);
  await store.setJSON(REFERRAL_TIMEGATE_RECORDS_KEY, records as never);
  useStoreForTests(store);
  const okRes = await referralEntitlementFn(
    new Request(`https://hnmo.au/api/referral-entitlement?machine=${REF_M}`),
  );
  assert.equal(okRes.status, 200);
  const okBody = (await okRes.json()) as {
    payload: { machineId: string };
    signatureBase64: string;
    publicKeyPem: string;
  };
  assert.equal(
    verifyReferralEntitlement(
      { payload: okBody.payload as never, signatureBase64: okBody.signatureBase64 },
      [okBody.publicKeyPem],
    ),
    true,
  );
  useStoreForTests(null);
});

test('account-portal linkedHosts reads machine/active/disabled/deleted beyond 200, checks real Google link, and referral store uses CAS', async (t) => {
  process.env.ACCOUNT_HASH_SALT ||= 'h'.repeat(32);
  process.env.ACCOUNT_PII_SECRET ||= 'p'.repeat(40);
  process.env.ACCOUNT_SESSION_SECRET ||= 'a'.repeat(40);

  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const { upsertReferralLinkRecord, recordReferralHeartbeatUptime } = await import(
    '../netlify/lib/referral-timegate-entitlement.mts'
  );

  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, {
    ...defaultReferralTimeGateConfig(),
    enabled: true,
  } as never);

  // Fault 2: >200 host-links/ entries, plus active vs disabled/deleted HostLinkRecord fields
  for (let i = 0; i < 205; i++) {
    const m = i.toString(16).padStart(16, '0');
    await store.setJSON(`host-links/${m}`, {
      machine: m,
      accountId: 'other-acct',
      active: true,
      rev: 1,
    });
  }
  const activeM = 'aaaa000000000001';
  const disabledM = 'aaaa000000000002';
  const deletedM = 'aaaa000000000003';
  await store.setJSON(`host-links/${activeM}`, { machine: activeM, accountId: 'acct-me', active: true, rev: 1 });
  await store.setJSON(`host-links/${disabledM}`, { machine: disabledM, accountId: 'acct-me', active: true, disabled: true, rev: 1 });
  await store.setJSON(`host-links/${deletedM}`, { machine: deletedM, accountId: 'acct-me', active: true, deleted: true, rev: 1 });
  await store.setJSON('hosts/' + activeM, { machine: activeM, lastSeenAt: new Date().toISOString(), latest: { game: { name: 'My S9', players: 3, seasons: ['s9'] } } });
  await store.setJSON('accounts/acct-me', {
    id: 'acct-me',
    email: 'me@example.com',
    verifiedMethods: ['email'],
    createdAt: '2026-12-28T00:00:00Z',
  });
  await store.setJSON('account-sessions/sess-me', {
    id: 'sess-me',
    accountId: 'acct-me',
    createdAt: '2026-12-28T00:00:00Z',
    expiresAt: new Date(Date.now() + 86400_000).toISOString(),
  });
  const meCookie = `${ACCOUNT_COOKIE}=${signAccountValue({
    aid: 'acct-me',
    sid: 'sess-me',
    exp: Date.now() + 86400_000,
    aud: HOST_ACCOUNT_AUDIENCE,
  })}`;

  const meRes = await accountPortalFn(new Request('https://hub.example/api/account/me', { headers: { Cookie: meCookie } }));
  assert.equal(meRes.status, 200);
  const meBody = (await meRes.json()) as { linkedHosts: Array<{ hostId: string; serverName: string }> };
  assert.deepEqual(meBody.linkedHosts.map((h) => h.hostId), [activeM]);

  // Fault 3: referral-claim must NOT hardcode referrerGoogleVerified=true when referrer has no Google account
  const refM = 'bbbb000000000001';
  await store.setJSON(`host-links/${refM}`, { machine: refM, accountId: 'acct-nogoogle', active: true, rev: 1 });
  await store.setJSON('accounts/acct-nogoogle', { id: 'acct-nogoogle', email: 'ng@example.com', verifiedMethods: ['email'] });
  const claimNoGoogle = await accountPortalFn(
    new Request('https://hub.example/api/account/referral-claim', {
      method: 'POST',
      headers: { Cookie: meCookie, Origin: 'https://hub.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ machine: activeM, referrerMachineId: refM }),
    }),
  );
  assert.equal(claimNoGoogle.status, 400);

  // Fault 4: concurrent upsertReferralLinkRecord + recordReferralHeartbeatUptime via CAS do not lose updates
  const [r1, r2] = await Promise.all([
    upsertReferralLinkRecord(store, {
      referrerMachineId: 'cccc000000000001',
      referredMachineId: 'dddd000000000001',
      referrerGoogleIdHash: '1111111111111111',
      referredGoogleIdHash: '2222222222222222',
      referrerGoogleVerified: true,
      referredGoogleVerified: true,
    }),
    upsertReferralLinkRecord(store, {
      referrerMachineId: 'cccc000000000001',
      referredMachineId: 'dddd000000000002',
      referrerGoogleIdHash: '1111111111111111',
      referredGoogleIdHash: '3333333333333333',
      referrerGoogleVerified: true,
      referredGoogleVerified: true,
    }),
  ]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);

  const storedRecs = (await store.get(REFERRAL_TIMEGATE_RECORDS_KEY, { type: 'json' })) as ReferralTimeGateRecord[];
  assert.equal(storedRecs.length, 2, 'CAS must preserve both concurrent referral records');

  const [u1, u2] = await Promise.all([
    recordReferralHeartbeatUptime(store, { machineId: 'dddd000000000001', uptimeHoursDelta: 1, realHumanLoginsDelta: 1 }),
    recordReferralHeartbeatUptime(store, { machineId: 'dddd000000000002', uptimeHoursDelta: 2, realHumanLoginsDelta: 1 }),
  ]);
  assert.equal(u1.updated, true);
  assert.equal(u2.updated, true);
  const afterUptime = (await store.get(REFERRAL_TIMEGATE_RECORDS_KEY, { type: 'json' })) as ReferralTimeGateRecord[];
  assert.equal(afterUptime.find((r) => r.referredMachineId === 'dddd000000000001')?.activeUptimeHours, 1);
  assert.equal(afterUptime.find((r) => r.referredMachineId === 'dddd000000000002')?.activeUptimeHours, 2);
});
