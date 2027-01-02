import test from 'node:test';
import assert from 'node:assert/strict';

import guidesManifestFn from '../netlify/functions/guides-manifest.mts';
import latestFn from '../netlify/functions/latest.mts';
import {
  CROSS_HOST_ARENA_EVENTS,
  defaultCrossHostArenaPolicy,
  isCrossHostEventAllowed,
} from '../netlify/lib/cross-host-arena-policy.mts';
import { issueCustomBrandingEntitlement } from '../netlify/lib/custom-branding-pack-policy.mts';
import {
  getDownloadAnalyticsCard,
  hasAnyOwnerAlertChannel,
  isValidPublicHttpsWebhookUrl,
  notifyOwnerFirstServerOnline,
  recordDownloadAnalytics,
  redactOwnerAlertSecrets,
  resolveOwnerAlertsConfig,
  type AlertFetchFn,
} from '../netlify/lib/download-analytics-and-owner-alerts.mts';
import {
  DEFAULT_OFF_CATALOG_FEATURE_IDS,
  evaluateHostFeatures,
} from '../netlify/lib/features.mts';
import {
  bindReferralAttribution,
  defaultHostReferralProgramConfig,
  hashGoogleAccountId,
  hashMonthlySubnet,
  REFERRAL_PROGRAM_FEATURE_ID,
} from '../netlify/lib/host-referral-program.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { memoryStore } from './memory-store.mts';

const HOST_ID = '0123456789abcdef';

test('HUB-W5-SECURITY-SMOKE: /api/guides-manifest & /api/latest enforce contracts, cache headers, and zero GitHub/secret leaks', async () => {
  const store = memoryStore();
  useStoreForTests(store);

  const guidesRes = await guidesManifestFn(
    new Request('https://hnmo.au/api/guides-manifest', { method: 'GET' }),
  );
  assert.equal(guidesRes.status, 200);
  assert.equal(guidesRes.headers.get('x-content-type-options'), 'nosniff');
  assert.match(guidesRes.headers.get('cache-control') ?? '', /s-maxage=3600/);
  const etag = guidesRes.headers.get('etag');
  assert.ok(etag);
  const guidesText = await guidesRes.text();
  assert.doesNotMatch(guidesText, /github\.com|githubusercontent\.com|gitlab\.com/i);
  assert.doesNotMatch(guidesText, /\bbots?\b/i);
  const guidesJson = JSON.parse(guidesText) as { schemaVersion: number; guides: unknown[] };
  assert.equal(guidesJson.schemaVersion, 2);
  assert.equal(guidesJson.guides.length, 29);

  const guides304 = await guidesManifestFn(
    new Request('https://hnmo.au/api/guides-manifest', {
      method: 'GET',
      headers: { 'if-none-match': etag },
    }),
  );
  assert.equal(guides304.status, 304);

  // /api/latest returns 404 cleanly when no release is stored (no 500, no secret leak)
  const latestRes = await latestFn(
    new Request('https://hnmo.au/api/latest', { method: 'GET' }),
  );
  assert.equal(latestRes.status, 404);
  const latestText = await latestRes.text();
  assert.doesNotMatch(latestText, /HUB_SALT|PRIVATE KEY|sk_live_|whsec_/i);

  useStoreForTests(null);
});

test('HUB-W5-SECURITY-SMOKE: download analytics & SSRF-hardened owner alerts redact all secrets', async () => {
  const store = memoryStore();
  const now = new Date('2026-12-30T08:00:00Z');
  await recordDownloadAnalytics(store, {
    artifact: 'server',
    os: 'windows',
    version: '1.0.9',
    at: now,
  });
  await recordDownloadAnalytics(store, {
    artifact: 'client',
    os: 'linux',
    version: '1.1.0',
    at: now,
  });
  const card = await getDownloadAnalyticsCard(store, now);
  assert.equal(card.total.downloads, 2);
  assert.equal(card.today.downloads, 2);

  // SSRF matrix
  for (const badUrl of [
    'http://discord.com/api/webhooks/1/a',
    'https://localhost/hook',
    'https://sub.localhost/hook',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://169.254.169.254/latest/meta-data/',
    'https://[::ffff:127.0.0.1]/hook',
    'https://user:pass@discord.com/api/webhooks/1/a',
  ]) {
    assert.equal(isValidPublicHttpsWebhookUrl(badUrl), false, `Expected SSRF block for ${badUrl}`);
  }

  // Secret redaction & redirect=error on alert dispatch
  const tgToken = '777666555:AAHSmokeSecretToken999';
  const cfg = resolveOwnerAlertsConfig({
    HNMO_OWNER_TELEGRAM_BOT_TOKEN: tgToken,
    HNMO_OWNER_TELEGRAM_CHAT_ID: '-100999',
  });
  let seenRedirect: RequestRedirect | undefined;
  const failFetch: AlertFetchFn = async (_url, init) => {
    seenRedirect = init?.redirect;
    throw new Error(`network failure at https://api.telegram.org/bot${tgToken}/sendMessage`);
  };
  const res = await notifyOwnerFirstServerOnline(
    cfg,
    { serverName: 'SmokeSrv', version: '1.1.0' },
    failFetch,
  );
  assert.equal(res.dispatched, false);
  assert.equal(seenRedirect, 'error');
  const serialized = JSON.stringify(res);
  assert.doesNotMatch(serialized, /AAHSmokeSecretToken999/);

  const scrubbed = redactOwnerAlertSecrets(
    'https://discord.com/api/webhooks/123/DiscordTok sk_live_abc12345 Bearer MyJwtSecret99',
  );
  assert.doesNotMatch(scrubbed, /DiscordTok|sk_live_abc12345|MyJwtSecret99/);
});

test('HUB-W5-SECURITY-SMOKE: referral engine & all new feature gates default false (fail-closed)', () => {
  const arena = defaultCrossHostArenaPolicy();
  assert.equal(arena.enabled, false);
  for (const ev of CROSS_HOST_ARENA_EVENTS) {
    assert.equal(isCrossHostEventAllowed(arena, ev), false);
  }

  const evalRes = evaluateHostFeatures(
    { enforceFeatureGates: false, globalDisable: [], hostOverrides: {} },
    HOST_ID,
    [],
  );
  for (const fid of [
    'engagement:daily-quests-pass',
    'engagement:off-store',
    'engagement:weekly-rankings',
    REFERRAL_PROGRAM_FEATURE_ID,
  ]) {
    assert.ok(DEFAULT_OFF_CATALOG_FEATURE_IDS.includes(fid));
    assert.equal(evalRes.enabledFeatures.includes(fid), false);
  }

  const refCfg = defaultHostReferralProgramConfig();
  assert.equal(refCfg.enabled, false);
  const bindDenied = bindReferralAttribution({
    config: refCfg,
    existingRecords: [],
    referralCode: 'SMOKE1',
    referrerGoogleIdHash: hashGoogleAccountId('ref', 's'),
    referredGoogleIdHash: hashGoogleAccountId('new', 's'),
    referrerGoogleVerified: true,
    referredGoogleVerified: true,
    referrerMachineId: HOST_ID,
    referredMachineId: 'fedcba9876543210',
    subnetHashMonthly: hashMonthlySubnet('203.0.113.10', 'ms'),
  });
  assert.equal(bindDenied.ok, false);
  if (!bindDenied.ok) assert.equal(bindDenied.error, 'referral_program_disabled');

  assert.equal(hasAnyOwnerAlertChannel(resolveOwnerAlertsConfig({})), false);

  const brandDenied = issueCustomBrandingEntitlement({
    pack: {
      machineId: HOST_ID,
      serverDisplayName: 'Smoke MU',
      assets: [
        {
          slot: 'logo',
          url: 'https://cdn.example.com/logo.png',
          sha256: 'a'.repeat(64),
          sizeBytes: 2048,
          width: 128,
          height: 128,
        },
      ],
    },
  });
  assert.equal(brandDenied.ok, false);
});
