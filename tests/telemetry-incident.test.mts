import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import telemetryFn from '../netlify/functions/telemetry-incident.mts';
import { OWNER_CONSOLE_AUDIENCE, sign } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import {
  computeErrorFingerprint,
  pruneExpiredTelemetryIncidents,
  TELEMETRY_MAX_BODY_BYTES,
  TELEMETRY_RATE_LIMIT_PER_MIN,
  TELEMETRY_STORE_PREFIX,
} from '../netlify/lib/telemetry-incident.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ||= 'test-session-secret-at-least-32-chars-long-ok';

function makeIncidentPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    installId: 'a1b2c3d4e5f60718',
    category: 'crash',
    severity: 'P0',
    component: 'desktop-client',
    version: '1.1.0-canary.1',
    channel: 'canary',
    season: 's6',
    platform: 'windows-x64',
    code: 'EXIT_0xC0000409',
    occurredAtUtc: '2026-12-30T21:30:00Z',
    summaryRedacted: 'Unhandled stack buffer overrun during scene teardown (paths/ids redacted).',
    contextRedacted: {
      mapId: 0,
      exitCode: '0xc0000409',
      uptimeSeconds: 1842,
    },
    ...overrides,
  };
}

function postIncident(body: unknown, rawOverride?: string, ip = '198.51.100.2'): Promise<Response> {
  const payload = rawOverride ?? JSON.stringify(body);
  return telemetryFn(
    new Request('https://hnmo.au/api/telemetry/incident', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    }),
    { ip },
  );
}

test('ITL-T04: rejects > 64 KB payloads (413) and invalid categories (400)', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const oversized = JSON.stringify(
      makeIncidentPayload({ summaryRedacted: 'x'.repeat(TELEMETRY_MAX_BODY_BYTES + 100) }),
    );
    const res413 = await postIncident(null, oversized);
    assert.equal(res413.status, 413);
    const json413 = (await res413.json()) as { error: string };
    assert.equal(json413.error, 'payload_too_large');

    const res400 = await postIncident(makeIncidentPayload({ category: 'unknown_bucket' }));
    assert.equal(res400.status, 400);
    const json400 = (await res400.json()) as { error: string };
    assert.equal(json400.error, 'invalid_category');
  } finally {
    useStoreForTests(null);
  }
});

test('ITL-T04 & ITL-T05: accepts all 4 categories, deduplicates by SHA-256 errorFingerprint, and rate-limits per installId (429)', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const categories = ['crash', 'network_protocol', 'gameplay_bug', 'security_anomaly'] as const;
    for (const category of categories) {
      const res = await postIncident(
        makeIncidentPayload({
          installId: '1111222233334444',
          category,
          code: category === 'network_protocol' ? 'F3_03_TIMEOUT' : `CODE_${category.toUpperCase()}`,
        }),
      );
      assert.equal(res.status, 202);
    }

    // Deduplicate identical errorFingerprint (3 hits -> occurrenceCount == 3)
    const fp = computeErrorFingerprint({
      category: 'crash',
      component: 'desktop-client',
      code: 'EXIT_0xC0000409',
      topFrameOrRule: 'scene_teardown',
    });
    for (let i = 1; i <= 3; i += 1) {
      const res = await postIncident(
        makeIncidentPayload({
          installId: 'aaaabbbbccccdddd',
          code: 'EXIT_0xC0000409',
          topFrameOrRule: 'scene_teardown',
        }),
      );
      assert.equal(res.status, 202);
      const body = (await res.json()) as { errorFingerprint: string; occurrenceCount: number };
      assert.equal(body.errorFingerprint, fp);
      assert.equal(body.occurrenceCount, i);
    }

    // Per-installId sliding rate limit: 10/min -> 11th returns 429
    for (let i = 0; i < TELEMETRY_RATE_LIMIT_PER_MIN; i += 1) {
      const okRes = await postIncident(makeIncidentPayload({ installId: '9999888877776666' }), undefined, '198.51.100.9');
      assert.equal(okRes.status, 202);
    }
    const limitedRes = await postIncident(makeIncidentPayload({ installId: '9999888877776666' }), undefined, '198.51.100.9');
    assert.equal(limitedRes.status, 429);
    const limitedBody = (await limitedRes.json()) as { error: string; retryAfterMs: number };
    assert.equal(limitedBody.error, 'rate_limited');
    assert.ok(limitedBody.retryAfterMs > 0);
    assert.ok(Number(limitedRes.headers.get('retry-after')) >= 1);
  } finally {
    useStoreForTests(null);
  }
});

test('ITL-T06: defense-in-depth rejects leaked secrets, PII, local paths, IPs, GitHub URLs, and excluded giftcode/cashshop/revenue fields (422)', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const leakyCases: Record<string, unknown>[] = [
      makeIncidentPayload({ summaryRedacted: 'Contact player@example.com for help' }),
      makeIncidentPayload({ summaryRedacted: 'Stripe key sk_live_1234567890abcdef leaked' }),
      makeIncidentPayload({ summaryRedacted: 'Token ghp_1234567890abcdef123456 leaked' }),
      makeIncidentPayload({ summaryRedacted: 'Crash at C:\\Users\\player\\HNMO\\Main.exe' }),
      makeIncidentPayload({ summaryRedacted: 'Connect failed to 192.168.1.50:44405' }),
      makeIncidentPayload({ summaryRedacted: 'See https://github.com/nguyentuanphu/HNMO' }),
      makeIncidentPayload({ contextRedacted: { giftCode: 'VIP-2026' } }),
      makeIncidentPayload({ contextRedacted: { cashShopRevenue: 999 } }),
      makeIncidentPayload({ contextRedacted: { referralCode: 'REF123' } }),
      makeIncidentPayload({ contextRedacted: { connectionString: 'postgresql://user:pass@host/db' } }),
    ];

    for (const badPayload of leakyCases) {
      const res = await postIncident(badPayload);
      assert.equal(res.status, 422);
      const body = (await res.json()) as { error: string };
      assert.equal(body.error, 'unredacted_payload_rejected');
    }
  } finally {
    useStoreForTests(null);
  }
});

test('ITL-T04 & ITL-T08: 30-day retention auto-prune and owner-only GET /api/telemetry/incidents', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  try {
    const expiredFp = '0'.repeat(64);
    await store.setJSON(`${TELEMETRY_STORE_PREFIX}${expiredFp}`, {
      errorFingerprint: expiredFp,
      schemaVersion: 1,
      category: 'crash',
      severity: 'P1',
      component: 'server',
      version: '1.0.9',
      channel: 'ga',
      season: null,
      platform: 'win-x64',
      code: 'OLD_CRASH',
      summaryRedacted: 'Old incident past 30 days',
      contextRedacted: {},
      occurrenceCount: 2,
      firstSeenUtc: '2026-11-01T00:00:00Z',
      lastSeenUtc: '2026-11-01T00:00:00Z',
      retentionExpiresAtUtc: '2026-12-01T00:00:00Z',
      status: 'open',
    });

    const freshRes = await postIncident(makeIncidentPayload({ category: 'gameplay_bug', code: 'ALIVE_HP_ZERO' }));
    assert.equal(freshRes.status, 202);

    // recordTelemetryIncident does NOT full-scan/prune on every POST (H2); explicit prune removes expired records
    const prunedAfter = await pruneExpiredTelemetryIncidents(store, new Date('2026-12-31T00:00:00Z'));
    assert.equal(prunedAfter, 1);

    // Unauthenticated GET -> 401
    const unauthRes = await telemetryFn(new Request('https://hnmo.au/api/telemetry/incidents', { method: 'GET' }));
    assert.equal(unauthRes.status, 401);

    // Valid owner session without trusted device -> 403
    const now = Date.now();
    await store.setJSON('devices/dev-owner-1', {
      id: 'dev-owner-1',
      name: 'test-browser',
      added: now,
      lastSeen: now,
      sessionVersion: 1,
    });
    const sessionToken = sign({
      exp: now + 60_000,
      d: 'dev-owner-1',
      aud: OWNER_CONSOLE_AUDIENCE,
      sv: 1,
      iat: now,
      absExp: now + 120_000,
    });
    const untrustedRes = await telemetryFn(
      new Request('https://hnmo.au/api/telemetry/incidents', {
        method: 'GET',
        headers: { cookie: `hnmo_session=${sessionToken}` },
      }),
    );
    assert.equal(untrustedRes.status, 403);

    // Trusted owner session -> 200 with filtered incidents
    const trustToken = sign({ exp: now + 60_000, d: 'dev-owner-1' });
    const okRes = await telemetryFn(
      new Request('https://hnmo.au/api/telemetry/incidents?category=gameplay_bug', {
        method: 'GET',
        headers: { cookie: `hnmo_session=${sessionToken}; hnmo_device=${trustToken}` },
      }),
    );
    assert.equal(okRes.status, 200);
    const listBody = (await okRes.json()) as { ok: boolean; count: number; incidents: { code: string }[] };
    assert.equal(listBody.ok, true);
    assert.equal(listBody.count, 1);
    assert.equal(listBody.incidents[0]?.code, 'ALIVE_HP_ZERO');
  } finally {
    useStoreForTests(null);
  }
});

test('ITL-T01: netlify.toml and robots.txt enforce anti-scrape X-Robots-Tag, X-HNMO-Rights, and AI crawler Disallow', () => {
  const netlifyToml = readFileSync(join(process.cwd(), 'netlify.toml'), 'utf8');
  assert.match(netlifyToml, /X-Robots-Tag\s*=\s*"noai, noimageai"/);
  assert.match(netlifyToml, /X-HNMO-Rights\s*=\s*"All rights reserved\. Proprietary software of HNMO\."/);

  const robotsTxt = readFileSync(join(process.cwd(), 'public', 'robots.txt'), 'utf8');
  assert.match(robotsTxt, /Disallow:\s*\/api\//);
  assert.match(robotsTxt, /User-agent:\s*GPTBot/);
  assert.match(robotsTxt, /User-agent:\s*ClaudeBot/);
});
