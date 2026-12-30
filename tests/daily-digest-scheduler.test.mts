import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildWave3DailyOwnerDigest,
  runDailyOwnerDigestDispatch,
} from '../netlify/lib/daily-digest-scheduler.mts';
import {
  applyDownloadToState,
  createOwnerAlertRateLimiter,
  resolveOwnerAlertsConfig,
  type AlertFetchFn,
} from '../netlify/lib/download-analytics-and-owner-alerts.mts';
import type { ReferralAttributionRecord } from '../netlify/lib/host-referral-program.mts';

test('HUB-W3-DAILY-DIGEST: builds deterministic Sydney-day summary across downloads, hosts, referrals, and servers', () => {
  const at = new Date('2026-12-30T04:00:00Z'); // 15:00 Sydney 2026-12-30
  const yesterday = new Date('2026-12-29T04:00:00Z');

  let state = applyDownloadToState(null, {
    artifact: 'server',
    os: 'windows',
    version: '1.0.9',
    at: yesterday,
  });
  state = applyDownloadToState(state, {
    artifact: 'client',
    os: 'macos',
    version: '1.1.0',
    at,
  });
  state = applyDownloadToState(state, {
    artifact: 'server',
    os: 'linux',
    version: '1.1.0',
    at,
  });

  const referrals: ReferralAttributionRecord[] = [
    {
      attributionId: 'ref_100000000001',
      referralCode: 'ALPHA1',
      referrerGoogleIdHash: 'a'.repeat(64),
      referredGoogleIdHash: 'b'.repeat(64),
      referrerMachineId: '0123456789abcdef',
      referredMachineId: '1111222233334444',
      subnetHashMonthly: 'c'.repeat(64),
      status: 'qualified',
      observedSydneyDays: ['2026-12-28', '2026-12-29', '2026-12-30'],
      distinctDaysCount: 3,
      cumulativeOnlineHours: 6.5,
      realHumanLoginCount: 2,
      createdAtUtc: '2026-12-28T01:00:00Z',
      windowEndsAtUtc: '2027-01-11T01:00:00Z',
      qualifiedAtUtc: '2026-12-30T03:00:00Z',
      revocationReason: null,
    },
    {
      attributionId: 'ref_100000000002',
      referralCode: 'ALPHA1',
      referrerGoogleIdHash: 'a'.repeat(64),
      referredGoogleIdHash: 'd'.repeat(64),
      referrerMachineId: '0123456789abcdef',
      referredMachineId: '2222333344445555',
      subnetHashMonthly: 'e'.repeat(64),
      status: 'qualified',
      observedSydneyDays: ['2026-12-27', '2026-12-28', '2026-12-29'],
      distinctDaysCount: 3,
      cumulativeOnlineHours: 8,
      realHumanLoginCount: 3,
      createdAtUtc: '2026-12-27T01:00:00Z',
      windowEndsAtUtc: '2027-01-10T01:00:00Z',
      qualifiedAtUtc: '2026-12-29T03:00:00Z',
      revocationReason: null,
    },
  ];

  const digest = buildWave3DailyOwnerDigest({
    at,
    analyticsState: state,
    newHostsToday: 4,
    activeServersCount: 11,
    referralRecords: referrals,
  });

  assert.equal(digest.day, '2026-12-30');
  assert.equal(digest.downloadsToday, 2);
  assert.equal(digest.downloadsTotal, 3);
  assert.deepEqual(digest.byArtifactToday, { server: 1, client: 1 });
  assert.deepEqual(digest.byOsToday, { windows: 0, macos: 1, linux: 1 });
  assert.equal(digest.newHostsToday, 4);
  assert.equal(digest.qualifiedReferralsToday, 1);
  assert.equal(digest.qualifiedReferralsTotal, 2);
  assert.equal(digest.activeServersCount, 11);
  assert.equal(digest.message.title, 'HNMO Hub — Daily Owner Digest (2026-12-30)');
});

test('HUB-W3-DAILY-DIGEST: default OFF when unconfigured and fail-open with redacted secrets on failure', async () => {
  const offCfg = resolveOwnerAlertsConfig({});
  let called = 0;
  const offFetch: AlertFetchFn = async () => {
    called += 1;
    return new Response('ok', { status: 200 });
  };
  const offRes = await runDailyOwnerDigestDispatch({
    alertsConfig: offCfg,
    digestInput: { analyticsState: null, newHostsToday: 0, activeServersCount: 0 },
    fetchFn: offFetch,
  });
  assert.equal(offRes.dispatchResult.dispatched, false);
  assert.equal(called, 0);

  const secret = '123456:AAHSecretDailyDigestToken';
  const onCfg = resolveOwnerAlertsConfig({
    HNMO_OWNER_DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/secret',
    HNMO_OWNER_TELEGRAM_BOT_TOKEN: secret,
    HNMO_OWNER_TELEGRAM_CHAT_ID: '999',
  });
  const failingFetch: AlertFetchFn = async (url) => {
    if (String(url).includes('discord.com')) return new Response('ok', { status: 200 });
    throw new Error(`timeout calling https://api.telegram.org/bot${secret}/sendMessage`);
  };
  const limiter = createOwnerAlertRateLimiter();
  const res = await runDailyOwnerDigestDispatch({
    alertsConfig: onCfg,
    digestInput: {
      at: new Date('2026-12-30T04:00:00Z'),
      analyticsState: null,
      newHostsToday: 1,
      activeServersCount: 2,
    },
    fetchFn: failingFetch,
    dispatchOpts: { rateLimiter: limiter },
  });
  assert.equal(res.dispatchResult.dispatched, true);
  const tgOutcome = res.dispatchResult.outcomes.find((o) => o.channel === 'telegram');
  assert.equal(tgOutcome?.sent, false);
  assert.doesNotMatch(tgOutcome?.error ?? '', /AAHSecretDailyDigestToken/);
});
