import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderDownloadAnalyticsCard,
  renderOwnerAnalyticsAndAlertsPanel,
  renderOwnerInstantAlertsBadge,
  type DownloadAnalyticsCardViewModel,
  type OwnerAlertsConfigPublic,
} from '../netlify/lib/download-analytics-console-ui.mts';

function makeCard(): DownloadAnalyticsCardViewModel {
  return {
    schemaVersion: 1,
    todayDay: '2026-12-30',
    updatedAt: '2026-12-30T04:40:00Z',
    total: {
      downloads: 420,
      byArtifact: { server: 120, client: 300 },
      byOs: { windows: 350, macos: 40, linux: 30 },
      byVersion: { '1.1.0': 300, '1.0.9': 120 },
    },
    today: {
      downloads: 25,
      byArtifact: { server: 10, client: 15 },
      byOs: { windows: 20, macos: 3, linux: 2 },
      byVersion: { '1.1.0': 25 },
    },
    topVersions: [
      { version: '1.1.0', total: 300, today: 25 },
      { version: '1.0.9', total: 120, today: 0 },
    ],
  };
}

describe('1.1.1 Hub Console Download Analytics Card & Owner Instant Alerts Badge', () => {
  it('renders total & today downloads by server/client, OS, and version in EN & VI', () => {
    const card = makeCard();
    const enHtml = renderDownloadAnalyticsCard(card, 'en');
    const viHtml = renderDownloadAnalyticsCard(card, 'vi');

    assert.ok(enHtml.includes('Download Analytics'));
    assert.ok(enHtml.includes('Today (2026-12-30)'));
    assert.ok(enHtml.includes('Server: 120'));
    assert.ok(enHtml.includes('Client: 300'));
    assert.ok(enHtml.includes('Windows: 350 / 20'));
    assert.ok(enHtml.includes('macOS: 40 / 3'));
    assert.ok(enHtml.includes('Linux: 30 / 2'));
    assert.ok(enHtml.includes('<td>1.1.0</td><td>300</td><td>25</td>'));

    assert.ok(viHtml.includes('Thống kê lượt tải xuống'));
    assert.ok(viHtml.includes('Hôm nay (2026-12-30)'));
    assert.ok(viHtml.includes('Máy chủ (Server): 120'));
  });

  it('renders empty state safely and escapes version HTML', () => {
    const emptyEn = renderDownloadAnalyticsCard(null, 'en');
    const emptyVi = renderDownloadAnalyticsCard(null, 'vi');
    assert.ok(emptyEn.includes('No download analytics available yet.'));
    assert.ok(emptyVi.includes('Chưa có dữ liệu lượt tải.'));

    const card = makeCard();
    card.topVersions = [{ version: '<script>x</script>', total: 1, today: 1 }];
    const escaped = renderDownloadAnalyticsCard(card, 'en');
    assert.ok(escaped.includes('&lt;script&gt;x&lt;/script&gt;'));
    assert.equal(escaped.includes('<script>x</script>'), false);
  });

  it('renders Owner Instant Alerts badge (off vs configured) with zero secret exposure', () => {
    const offCfg: OwnerAlertsConfigPublic = {
      defaultOff: true,
      hasAnyChannel: false,
      discordWebhookConfigured: false,
      discordWebhookOriginRedacted: null,
      telegramConfigured: false,
      telegramChatIdMasked: null,
    };
    const offEn = renderOwnerInstantAlertsBadge(offCfg, 'en');
    const offVi = renderOwnerInstantAlertsBadge(offCfg, 'vi');
    assert.ok(offEn.includes('data-alerts-active="false"'));
    assert.ok(offEn.includes('Off (Default Off)'));
    assert.ok(offVi.includes('Đang tắt (Mặc định Tắt)'));

    // Even if a caller mistakenly passes a full Discord webhook URL with secret token, only origin is rendered
    const configuredCfg: OwnerAlertsConfigPublic = {
      defaultOff: true,
      hasAnyChannel: true,
      discordWebhookConfigured: true,
      discordWebhookOriginRedacted: 'https://discord.com/api/webhooks/123456/SECRET_TOKEN_SHOULD_NOT_APPEAR',
      telegramConfigured: true,
      telegramChatIdMasked: '***4321',
    };
    const panel = renderOwnerAnalyticsAndAlertsPanel({
      card: makeCard(),
      alertsConfig: configuredCfg,
      locale: 'en',
    });
    assert.ok(panel.alertsBadgeHtml.includes('data-alerts-active="true"'));
    assert.ok(panel.alertsBadgeHtml.includes('https://discord.com'));
    assert.ok(panel.alertsBadgeHtml.includes('***4321'));
    assert.equal(panel.alertsBadgeHtml.includes('SECRET_TOKEN_SHOULD_NOT_APPEAR'), false);
    assert.equal(panel.alertsBadgeHtml.includes('/api/webhooks/'), false);
  });
});
