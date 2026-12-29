import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_HOST_QUOTA_POLICY,
  consumeHostQuota,
  evaluateHostQuota,
  hostQuotaExceededResponse,
  type HostQuotaPolicy,
} from '../netlify/lib/host-quota.mts';
import { memoryStore } from './memory-store.mts';

test('HUB-110-HOST-QUOTA: evaluates Blob entries, remote-admin queue depth, and payload totals with 429 + EN/VI notice', async () => {
  const policy: HostQuotaPolicy = {
    maxBlobEntriesPerHost: 3,
    maxRemoteAdminQueueDepth: 2,
    maxReportPayloadBytesPerWindow: 1000,
    maxSinglePayloadBytes: 600,
    windowMs: 60_000,
  };
  const baseUsage = {
    blobEntries: 2,
    remoteAdminQueueDepth: 1,
    reportPayloadBytes: 500,
    windowResetAt: new Date(Date.now() + 30_000).toISOString(),
  };

  const okDecision = evaluateHostQuota(baseUsage, { blobEntries: 1, remoteAdminQueueDepth: 1, payloadBytes: 400 }, policy);
  assert.equal(okDecision.ok, true);
  if (okDecision.ok) {
    assert.deepEqual(okDecision.remaining, {
      blobEntries: 0,
      remoteAdminQueueDepth: 0,
      reportPayloadBytes: 100,
    });
  }

  const blobExceeded = evaluateHostQuota(baseUsage, { blobEntries: 2 }, policy);
  assert.equal(blobExceeded.ok, false);
  if (!blobExceeded.ok) {
    assert.equal(blobExceeded.status, 429);
    assert.equal(blobExceeded.error, 'quota_exceeded');
    assert.equal(blobExceeded.dimension, 'blob_entries');
    assert.ok(blobExceeded.messageEn.length > 0);
    assert.ok(blobExceeded.messageVi.length > 0);

    const res = hostQuotaExceededResponse(blobExceeded);
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.ok(Number(res.headers.get('Retry-After')) >= 1);
    const body = await res.json();
    assert.equal(body.error, 'quota_exceeded');
    assert.equal(body.dimension, 'blob_entries');
  }

  const queueExceeded = evaluateHostQuota(baseUsage, { remoteAdminQueueDepth: 2 }, policy);
  assert.equal(queueExceeded.ok, false);
  if (!queueExceeded.ok) {
    assert.equal(queueExceeded.dimension, 'remote_admin_queue');
  }

  const singlePayloadExceeded = evaluateHostQuota(baseUsage, { payloadBytes: 601 }, policy);
  assert.equal(singlePayloadExceeded.ok, false);
  if (!singlePayloadExceeded.ok) {
    assert.equal(singlePayloadExceeded.dimension, 'report_payload_bytes');
  }

  const windowPayloadExceeded = evaluateHostQuota(baseUsage, { payloadBytes: 501 }, policy);
  assert.equal(windowPayloadExceeded.ok, false);
  if (!windowPayloadExceeded.ok) {
    assert.equal(windowPayloadExceeded.dimension, 'report_payload_bytes');
  }
});

test('HUB-110-HOST-QUOTA: consumeHostQuota isolates per host, resets window bytes, and rejects invalid machineId', async () => {
  const store = memoryStore();
  const policy: HostQuotaPolicy = {
    ...DEFAULT_HOST_QUOTA_POLICY,
    maxReportPayloadBytesPerWindow: 1000,
    maxSinglePayloadBytes: 600,
    windowMs: 10_000,
  };
  const t0 = new Date('2026-12-29T16:00:00.000Z');

  assert.equal(await consumeHostQuota(store, 'not-hex', { payloadBytes: 100 }, policy, t0), null);

  const hostA1 = await consumeHostQuota(store, '0123456789abcdef', { blobEntries: 1, payloadBytes: 600 }, policy, t0);
  assert.equal(hostA1?.ok, true);

  const hostA2 = await consumeHostQuota(store, '0123456789abcdef', { payloadBytes: 500 }, policy, t0);
  assert.equal(hostA2?.ok, false);
  if (hostA2 && !hostA2.ok) {
    assert.equal(hostA2.status, 429);
    assert.equal(hostA2.error, 'quota_exceeded');
  }

  // Different host is unaffected
  const hostB = await consumeHostQuota(store, 'fedcba9876543210', { payloadBytes: 600 }, policy, t0);
  assert.equal(hostB?.ok, true);

  // After window expires, payloadBytes reset while blobEntries remain tracked
  const t1 = new Date('2026-12-29T16:00:11.000Z');
  const hostA3 = await consumeHostQuota(store, '0123456789abcdef', { blobEntries: 1, payloadBytes: 600 }, policy, t1);
  assert.equal(hostA3?.ok, true);
  if (hostA3?.ok) {
    assert.equal(hostA3.usage.blobEntries, 2);
    assert.equal(hostA3.usage.reportPayloadBytes, 600);
  }
});
