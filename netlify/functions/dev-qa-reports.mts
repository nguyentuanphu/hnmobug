// DQB-AF-01: Authenticated POST /api/dev-qa/reports
// Fail-closed (DEFAULT OFF): requires dev-qa:bot-studio == true AND a valid non-revoked Ed25519 lease.
// Enforces <= 2 MB screenshot, <= 10 redacted packets, <= 30d retention, and optional fire-and-forget P0/P1 alert.

import { dispatchAlertWebhook } from '../lib/alert-webhook.mts';
import {
  DEV_QA_REPORTS_PREFIX,
  readDevQaConfig,
  type SignedDevQaLeaseEnvelope,
  validateAndNormalizeDevQaReport,
  verifyDevQaLease,
} from '../lib/dev-qa-lease.mts';
import { ensureLicenceKey, hub, json } from '../lib/hub.mts';

function parseLeaseHeader(req: Request): SignedDevQaLeaseEnvelope | null {
  const headerRaw = req.headers.get('x-dev-qa-lease')?.trim();
  const auth = req.headers.get('authorization')?.trim();
  const encoded = headerRaw || (auth?.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '');
  if (!encoded) return null;
  try {
    const rawJson = encoded.startsWith('{') ? encoded : Buffer.from(encoded, 'base64url').toString('utf8');
    return JSON.parse(rawJson) as SignedDevQaLeaseEnvelope;
  } catch {
    return null;
  }
}

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'POST' });
  }

  const envelope = parseLeaseHeader(req);
  if (!envelope) {
    return json({ error: 'missing_or_invalid_lease_header' }, 401);
  }

  const store = hub();
  const [config, legacyPolicy, legacyRevoked] = await Promise.all([
    readDevQaConfig(store),
    store.get('dev-qa/policy', { type: 'json' }) as Promise<{ featureSwitchEnabled?: boolean } | null>,
    store.get('dev-qa/revoked', { type: 'json' }) as Promise<{ leaseIds?: string[] } | null>,
  ]);
  const isEnabled = config.enabled || legacyPolicy?.featureSwitchEnabled === true;
  if (!isEnabled) {
    return json({ error: 'dev_qa_bot_studio_disabled', enabled: false }, 403);
  }

  const revokedLeaseIds = Array.from(new Set([
    ...config.revokedLeaseIds,
    ...(Array.isArray(legacyRevoked?.leaseIds) ? legacyRevoked.leaseIds : []),
  ]));

  const key = await ensureLicenceKey(store);
  const verified = verifyDevQaLease({
    envelope,
    publicKeyPem: key.publicPem,
    revokedLeaseIds,
  });
  if (!verified.ok) {
    return json({ error: 'invalid_or_revoked_lease', reason: verified.reason }, 403);
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return json({ error: 'invalid_json_body' }, 400);
  }

  const validated = validateAndNormalizeDevQaReport({
    body,
    leaseId: verified.payload.leaseId,
  });
  if (!validated.ok) {
    return json({ error: validated.error }, 400);
  }

  const baseKey = `${DEV_QA_REPORTS_PREFIX}${verified.payload.leaseId}/${validated.report.reportId}`;
  await store.setJSON(`${baseKey}/report`, validated.report);
  if (validated.screenshot) {
    await store.setJSON(`${baseKey}/screenshot`, {
      mime: validated.screenshot.mime,
      bytes: validated.screenshot.bytes,
      base64: validated.screenshot.base64,
      retentionExpiresAtUtc: validated.report.retentionExpiresAtUtc,
    });
  }

  if (config.alertOnP0P1 && config.alertWebhookUrl && (validated.report.counts.p0 > 0 || validated.report.counts.p1 > 0)) {
    const severity = validated.report.counts.p0 > 0 ? 'critical' : 'warn';
    const summary = `Dev/QA ${validated.report.scenarioId} (${validated.report.clientKind}) P0=${validated.report.counts.p0} P1=${validated.report.counts.p1}`;
    // Fire-and-forget bounded alert (never blocks or fails report ingestion).
    void dispatchAlertWebhook(
      store,
      config.alertWebhookUrl,
      { event: 'dev_qa_p0_p1_finding', summary, severity },
      { timeoutMs: 4_000, maxAttempts: 1 },
    ).catch(() => {});
  }

  return json(
    {
      ok: true,
      reportId: validated.report.reportId,
      leaseId: verified.payload.leaseId,
      retentionExpiresAtUtc: validated.report.retentionExpiresAtUtc,
      screenshotStored: Boolean(validated.screenshot),
      counts: validated.report.counts,
    },
    201,
  );
};

export const config = { path: '/api/dev-qa/reports' };
