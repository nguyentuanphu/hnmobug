import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDailySummaryDigest,
  buildDiscordAlertPayload,
  buildDownloadAnalyticsCardViewModel,
  buildTelegramAlertPayload,
  createOwnerAlertRateLimiter,
  dispatchOwnerAlert,
  formatFirstServerOnlineMessage,
  formatHostDisplayName,
  formatNewHostAlertMessage,
  getDownloadAnalyticsCard,
  hasAnyOwnerAlertChannel,
  isValidPublicHttpsWebhookUrl,
  notifyOwnerFirstServerOnline,
  notifyOwnerNewHost,
  recordDownloadAnalytics,
  redactOwnerAlertSecrets,
  resetOwnerAlertRateLimiterForTests,
  resolveOwnerAlertsConfig,
  sendOwnerDailyDigest,
  type AlertFetchFn,
} from '../netlify/lib/download-analytics-and-owner-alerts.mts';
import { validateAlertWebhookUrl } from '../netlify/lib/alert-webhook.mts';
import { memoryStore } from './memory-store.mts';

test('HUB-110-DOWNLOAD-ANALYTICS: aggregates total & today downloads by artifact, OS, and version', async () => {
  const store = memoryStore();
  const day1Morning = new Date('2026-12-30T01:00:00Z'); // 12:00 Sydney on 2026-12-30
  const day1Evening = new Date('2026-12-30T04:00:00Z'); // 15:00 Sydney on 2026-12-30
  const day2 = new Date('2026-12-31T01:00:00Z'); // 12:00 Sydney on 2026-12-31

  await recordDownloadAnalytics(store, {
    artifact: 'server',
    os: 'windows',
    version: '1.0.9',
    at: day1Morning,
  });
  await recordDownloadAnalytics(store, {
    artifact: 'client',
    os: 'macos',
    version: '1.1.0',
    at: day1Evening,
  });
  await recordDownloadAnalytics(store, {
    artifact: 'server',
    os: 'linux',
    version: '1.1.0',
    at: day2,
  });

  const cardDay2 = await getDownloadAnalyticsCard(store, day2);
  assert.equal(cardDay2.todayDay, '2026-12-31');
  assert.equal(cardDay2.total.downloads, 3);
  assert.deepEqual(cardDay2.total.byArtifact, { server: 2, client: 1 });
  assert.deepEqual(cardDay2.total.byOs, { windows: 1, macos: 1, linux: 1 });
  assert.deepEqual(cardDay2.total.byVersion, { '1.0.9': 1, '1.1.0': 2 });

  assert.equal(cardDay2.today.downloads, 1);
  assert.deepEqual(cardDay2.today.byArtifact, { server: 1, client: 0 });
  assert.deepEqual(cardDay2.today.byOs, { windows: 0, macos: 0, linux: 1 });
  assert.deepEqual(cardDay2.today.byVersion, { '1.1.0': 1 });

  assert.deepEqual(cardDay2.topVersions, [
    { version: '1.1.0', total: 2, today: 1 },
    { version: '1.0.9', total: 1, today: 0 },
  ]);

  const emptyCard = buildDownloadAnalyticsCardViewModel(null, day2);
  assert.equal(emptyCard.total.downloads, 0);
  assert.equal(emptyCard.today.downloads, 0);
});

test('HUB-110-OWNER-ALERTS: default OFF when env/config unset and makes zero network calls', async () => {
  const cfg = resolveOwnerAlertsConfig({});
  assert.equal(hasAnyOwnerAlertChannel(cfg), false);
  assert.equal(cfg.discordWebhookUrl, null);
  assert.equal(cfg.telegramBotToken, null);
  assert.equal(cfg.telegramChatId, null);

  let called = 0;
  const fetchSpy: AlertFetchFn = async () => {
    called += 1;
    return new Response('ok', { status: 200 });
  };

  const res = await notifyOwnerNewHost(
    cfg,
    { hostName: 'Alpha', email: 'host@example.com', region: 'ap-southeast-2' },
    fetchSpy,
  );
  assert.equal(res.dispatched, false);
  assert.equal(res.outcomes.length, 0);
  assert.equal(called, 0);

  // Rejects insecure/private webhook URLs
  const unsafeCfg = resolveOwnerAlertsConfig({
    HNMO_OWNER_DISCORD_WEBHOOK_URL: 'http://127.0.0.1:8080/hook',
    HNMO_OWNER_TELEGRAM_BOT_TOKEN: '12345:secret',
    HNMO_OWNER_TELEGRAM_CHAT_ID: '',
  });
  assert.equal(hasAnyOwnerAlertChannel(unsafeCfg), false);
});

test('HUB-110-OWNER-ALERTS: formats Discord & Telegram payloads for host, server, and daily digest', async () => {
  const cfg = resolveOwnerAlertsConfig({
    HNMO_OWNER_DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/111222333/supersecrettoken',
    HNMO_OWNER_TELEGRAM_BOT_TOKEN: '987654321:AAFakeTelegramBotTokenValue',
    HNMO_OWNER_TELEGRAM_CHAT_ID: '-1001234567890',
  });
  assert.equal(hasAnyOwnerAlertChannel(cfg), true);

  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchMock: AlertFetchFn = async (input, init) => {
    requests.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const hostRes = await notifyOwnerNewHost(
    cfg,
    {
      hostName: 'SydneyHost',
      email: 'admin@sydney-mu.example',
      region: 'AU-NSW',
      at: '2026-12-30T03:00:00Z',
    },
    fetchMock,
  );
  assert.equal(hostRes.dispatched, true);
  assert.equal(hostRes.outcomes.length, 2);
  assert.equal(requests.length, 2);

  const discordReq = requests.find((r) => r.url.includes('discord.com'));
  const tgReq = requests.find((r) => r.url.includes('api.telegram.org'));
  assert.ok(discordReq);
  assert.ok(tgReq);
  const discordEmbeds = discordReq.body.embeds as Array<{ title: string; description: string }>;
  assert.equal(discordEmbeds[0].title, 'HNMO Hub — New Host Registered');
  assert.match(discordEmbeds[0].description, /Email domain: sydney-mu\.example/);
  assert.doesNotMatch(discordEmbeds[0].description, /admin@/);
  assert.equal(tgReq.body.chat_id, '-1001234567890');
  assert.equal(tgReq.body.disable_web_page_preview, true);
  assert.match(String(tgReq.body.text), /SydneyHost/);

  const srvRes = await notifyOwnerFirstServerOnline(
    cfg,
    { serverName: 'MU-Realms', version: '1.1.0', region: 'SG' },
    fetchMock,
  );
  assert.equal(srvRes.dispatched, true);

  const digest = buildDailySummaryDigest({
    day: '2026-12-30',
    downloadsToday: 42,
    newHosts: 3,
    onlineServers: 7,
    byArtifact: { server: 12, client: 30 },
    byOs: { windows: 35, macos: 5, linux: 2 },
  });
  const discordPayload = buildDiscordAlertPayload(digest);
  const tgPayload = buildTelegramAlertPayload('-1001234567890', digest);
  assert.match(discordPayload.embeds[0].description, /Downloads today: 42/);
  assert.match(tgPayload.text, /Online servers: 7/);

  const digestRes = await sendOwnerDailyDigest(
    cfg,
    { day: '2026-12-30', downloadsToday: 42, newHosts: 3, onlineServers: 7 },
    fetchMock,
  );
  assert.equal(digestRes.dispatched, true);
});

test('HUB-110-OWNER-ALERTS: fail-open non-blocking on network/HTTP errors and redacts secrets', async () => {
  const secretToken = '999888777:AAHSecretBotToken12345';
  const discordUrl = 'https://discord.com/api/webhooks/444555666/DiscordSecretTokenXYZ';

  const cfg = resolveOwnerAlertsConfig({
    HNMO_OWNER_DISCORD_WEBHOOK_URL: discordUrl,
    HNMO_OWNER_TELEGRAM_BOT_TOKEN: secretToken,
    HNMO_OWNER_TELEGRAM_CHAT_ID: '123456',
  });

  const failingFetch: AlertFetchFn = async (input) => {
    const url = String(input);
    if (url.includes('discord.com')) {
      return new Response('rate limited', { status: 429 });
    }
    throw new Error(`connect failed to https://api.telegram.org/bot${secretToken}/sendMessage`);
  };

  const res = await notifyOwnerFirstServerOnline(
    cfg,
    { serverName: 'FailOpenTest', version: '1.1.0' },
    failingFetch,
  );
  assert.equal(res.dispatched, false);
  assert.equal(res.outcomes.length, 2);

  const discordOut = res.outcomes.find((o) => o.channel === 'discord');
  const tgOut = res.outcomes.find((o) => o.channel === 'telegram');
  assert.equal(discordOut?.sent, false);
  assert.equal(discordOut?.error, 'http_429');
  assert.equal(tgOut?.sent, false);
  assert.ok(tgOut?.error);
  assert.doesNotMatch(tgOut.error, /AAHSecretBotToken12345/);
  assert.match(tgOut.error, /bot\[REDACTED\]/);

  const redacted = redactOwnerAlertSecrets(
    `err at ${discordUrl} and bot${secretToken} and Bearer my_secret_token_99`,
  );
  assert.doesNotMatch(redacted, /DiscordSecretTokenXYZ/);
  assert.doesNotMatch(redacted, /AAHSecretBotToken12345/);
  assert.doesNotMatch(redacted, /my_secret_token_99/);
});

test('HUB-110-OWNER-ALERTS: SSRF parity (.localhost, metadata.google.internal, IPv4-mapped IPv6, redirect=error) and dedup/rate-limiting', async () => {
  resetOwnerAlertRateLimiterForTests();

  // SSRF parity with alert-webhook.mts
  assert.equal(isValidPublicHttpsWebhookUrl('https://sub.localhost/hook'), false);
  assert.equal(isValidPublicHttpsWebhookUrl('https://metadata.google.internal/computeMetadata/v1/'), false);
  assert.equal(isValidPublicHttpsWebhookUrl('https://[::ffff:127.0.0.1]/hook'), false);
  assert.equal(isValidPublicHttpsWebhookUrl('https://[::ffff:169.254.169.254]/hook'), false);
  assert.equal(isValidPublicHttpsWebhookUrl('https://discord.com/api/webhooks/1/abc'), true);

  const cfg = resolveOwnerAlertsConfig({
    HNMO_OWNER_DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/111/token',
  });

  let redirectMode: RequestRedirect | undefined;
  let fetchCount = 0;
  const fetchSpy: AlertFetchFn = async (_url, init) => {
    fetchCount += 1;
    redirectMode = init?.redirect;
    return new Response('ok', { status: 200 });
  };

  const limiter = createOwnerAlertRateLimiter({
    dedupWindowMs: 60_000,
    rateLimitWindowMs: 60_000,
    maxPerWindow: 2,
  });

  const t0 = 1_000_000;
  const first = await notifyOwnerNewHost(
    cfg,
    { hostName: 'BurstHost', email: 'a@burst.example', region: 'AU' },
    fetchSpy,
    { rateLimiter: limiter, nowMs: t0 },
  );
  assert.equal(first.dispatched, true);
  assert.equal(redirectMode, 'error');
  assert.equal(fetchCount, 1);

  // Same host within dedup window is suppressed
  const dup = await notifyOwnerNewHost(
    cfg,
    { hostName: 'BurstHost', email: 'a@burst.example', region: 'AU' },
    fetchSpy,
    { rateLimiter: limiter, nowMs: t0 + 5_000 },
  );
  assert.equal(dup.dispatched, false);
  assert.equal(dup.suppressed, 'dedup');
  assert.equal(fetchCount, 1);

  // Second distinct event succeeds, third hits rate limit
  const second = await notifyOwnerFirstServerOnline(
    cfg,
    { serverName: 'BurstSrv-1', version: '1.1.0' },
    fetchSpy,
    { rateLimiter: limiter, nowMs: t0 + 6_000 },
  );
  assert.equal(second.dispatched, true);
  assert.equal(fetchCount, 2);

  const third = await notifyOwnerFirstServerOnline(
    cfg,
    { serverName: 'BurstSrv-2', version: '1.1.0' },
    fetchSpy,
    { rateLimiter: limiter, nowMs: t0 + 7_000 },
  );
  assert.equal(third.dispatched, false);
  assert.equal(third.suppressed, 'rate_limited');
  assert.equal(fetchCount, 2);

  // After window expires, sending works again
  const afterWindow = await notifyOwnerFirstServerOnline(
    cfg,
    { serverName: 'BurstSrv-2', version: '1.1.0' },
    fetchSpy,
    { rateLimiter: limiter, nowMs: t0 + 65_000 },
  );
  assert.equal(afterWindow.dispatched, true);
  assert.equal(fetchCount, 3);
});

test('HUB-110-OWNER-ALERTS: disambiguates legacy default "HenryN Mu Online" server name with Google display name/handle or short host ID', () => {
  assert.equal(
    formatHostDisplayName({
      serverName: 'HenryN Mu Online',
      googleDisplayName: 'Minh Nguyen',
      hostId: '0123456789abcdef',
    }),
    'HenryN Mu Online (by Minh Nguyen)',
  );
  assert.equal(
    formatHostDisplayName({
      serverName: 'HenryN Mu Online',
      googleHandle: '@minh.mu',
    }),
    'HenryN Mu Online (by @minh.mu)',
  );
  assert.equal(
    formatHostDisplayName({
      serverName: 'HenryN Mu Online',
      hostId: '0123456789abcdef',
    }),
    'HenryN Mu Online (host 01234567)',
  );
  assert.equal(
    formatHostDisplayName({
      serverName: 'CustomRealm MU',
      googleDisplayName: 'Minh Nguyen',
    }),
    'CustomRealm MU',
  );

  const hostMsg = formatNewHostAlertMessage({
    hostName: 'HenryN Mu Online',
    emailDomain: 'gmail.com',
    region: 'AU',
    googleDisplayName: 'Minh Nguyen',
  });
  assert.equal(hostMsg.lines[0], 'Host: HenryN Mu Online (by Minh Nguyen)');

  const srvMsg = formatFirstServerOnlineMessage({
    serverName: 'HenryN Mu Online',
    version: '1.0.9',
    hostId: 'abcdef0123456789',
  });
  assert.equal(srvMsg.lines[0], 'Server: HenryN Mu Online (host abcdef01)');
});

test('shared validateAlertWebhookUrl blocks hex IPv4-mapped IPv6, private hosts, and enforces redirect:error in dispatchOwnerAlert', async () => {
  const blocked = [
    'http://discord.com/api/webhooks/1/abc',
    'https://user:pass@discord.com/api/webhooks/1/abc',
    'https://localhost/hook',
    'https://127.0.0.1/hook',
    'https://[::ffff:7f00:1]/hook',
    'https://[::ffff:a9fe:a9fe]/latest/meta-data',
    'https://[::ffff:127.0.0.1]/hook',
    'https://metadata.google.internal/hook',
  ];
  for (const url of blocked) {
    assert.equal(validateAlertWebhookUrl(url).ok, false, `validateAlertWebhookUrl should block ${url}`);
    assert.equal(isValidPublicHttpsWebhookUrl(url), false, `isValidPublicHttpsWebhookUrl should block ${url}`);
  }

  let fetchCalls = 0;
  const blockedRes = await dispatchOwnerAlert(
    {
      discordWebhookUrl: 'https://[::ffff:7f00:1]/hook',
      telegramBotToken: '123:ABCDEFGHJKLMNP',
      telegramChatId: '42',
      telegramApiBaseUrl: 'http://127.0.0.1:8080',
      timeoutMs: 1000,
    },
    { title: 't', lines: ['l'] },
    async () => {
      fetchCalls += 1;
      return new Response('ok', { status: 200 });
    },
    { rateLimiter: null },
  );
  assert.equal(fetchCalls, 0);
  assert.equal(blockedRes.dispatched, false);
  assert.deepEqual(blockedRes.outcomes, [
    { channel: 'discord', enabled: true, sent: false, error: 'blocked_url' },
    { channel: 'telegram', enabled: true, sent: false, error: 'blocked_url' },
  ]);

  const seenRedirects: Array<RequestRedirect | undefined> = [];
  const okRes = await dispatchOwnerAlert(
    {
      discordWebhookUrl: 'https://discord.com/api/webhooks/1/abc',
      telegramBotToken: '123:ABCDEFGHJKLMNP',
      telegramChatId: '42',
      telegramApiBaseUrl: 'https://api.telegram.org',
      timeoutMs: 1000,
    },
    { title: 't', lines: ['l'] },
    async (_input, init) => {
      seenRedirects.push(init?.redirect);
      return new Response('ok', { status: 200 });
    },
    { rateLimiter: null },
  );
  assert.equal(okRes.dispatched, true);
  assert.deepEqual(seenRedirects, ['error', 'error']);
});
