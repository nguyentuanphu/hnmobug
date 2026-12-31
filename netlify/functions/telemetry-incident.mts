// ITL-AF-01: Hub Incident Telemetry Endpoints
// - POST /api/telemetry/incident: Anonymous, redacted, rate-limited (<= 64 KB, 413/422/429, SHA-256 dedupe, 30d prune)
// - GET  /api/telemetry/incidents: Owner-only admin query for the Hub Incident Dashboard
import { clientIp, hub, ipHash, json } from '../lib/hub.mts';
import {
  checkTelemetryRateLimit,
  listTelemetryIncidents,
  recordTelemetryIncident,
  TELEMETRY_MAX_BODY_BYTES,
  validateTelemetryIncidentPayload,
  verifyOwnerConsoleSession,
} from '../lib/telemetry-incident.mts';

export const config = {
  path: ['/api/telemetry/incident', '/api/telemetry/incidents'],
};

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export default async (req: Request, context: { ip?: string } = {}): Promise<Response> => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '');
  const store = hub();

  if (path === '/api/telemetry/incidents') {
    if (req.method !== 'GET') {
      return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET', ...NO_STORE_HEADERS });
    }
    const auth = await verifyOwnerConsoleSession(req, store);
    if (!auth.ok) return auth.response;

    const incidents = await listTelemetryIncidents(store, {
      category: url.searchParams.get('category') || undefined,
      severity: url.searchParams.get('severity') || undefined,
      channel: url.searchParams.get('channel') || undefined,
      version: url.searchParams.get('version') || undefined,
      status: url.searchParams.get('status') || undefined,
    });
    return json({ ok: true, count: incidents.length, incidents }, 200, NO_STORE_HEADERS);
  }

  if (req.method !== 'POST') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'POST', ...NO_STORE_HEADERS });
  }

  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > TELEMETRY_MAX_BODY_BYTES) {
      return json({ error: 'payload_too_large', maxBytes: TELEMETRY_MAX_BODY_BYTES }, 413, NO_STORE_HEADERS);
    }
  }

  const rawText = await req.text().catch(() => null);
  if (rawText === null) {
    return json({ error: 'invalid_body' }, 400, NO_STORE_HEADERS);
  }
  if (Buffer.byteLength(rawText, 'utf8') > TELEMETRY_MAX_BODY_BYTES) {
    return json({ error: 'payload_too_large', maxBytes: TELEMETRY_MAX_BODY_BYTES }, 413, NO_STORE_HEADERS);
  }

  let body: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = null;
  }
  if (!body) {
    return json({ error: 'invalid_json_body' }, 400, NO_STORE_HEADERS);
  }

  const validated = validateTelemetryIncidentPayload(body);
  if (!validated.ok) {
    return json(
      { error: validated.error, ...(validated.detail ? { detail: validated.detail } : {}) },
      validated.status,
      NO_STORE_HEADERS,
    );
  }

  const ipKey = ipHash(clientIp(req, context) || 'unknown');
  const rate = await checkTelemetryRateLimit(store, validated.installId, new Date(), ipKey);
  if (!rate.allowed) {
    return json(
      { error: 'rate_limited', retryAfterMs: rate.retryAfterMs },
      429,
      { 'Retry-After': String(rate.retryAfterSeconds), ...NO_STORE_HEADERS },
    );
  }

  const record = await recordTelemetryIncident(store, validated);
  return json(
    {
      ok: true,
      errorFingerprint: record.errorFingerprint,
      occurrenceCount: record.occurrenceCount,
      retentionExpiresAtUtc: record.retentionExpiresAtUtc,
    },
    202,
    NO_STORE_HEADERS,
  );
};
