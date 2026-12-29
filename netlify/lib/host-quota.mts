// HUB-110-HOST-QUOTA: Per-host storage, remote-admin queue depth, and report/telemetry payload
// quota evaluator + atomic Blob-backed window enforcer (429 quota_exceeded + EN/VI notice).
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';

export type HostQuotaDimension =
  | 'blob_entries'
  | 'remote_admin_queue'
  | 'report_payload_bytes';

export interface HostQuotaPolicy {
  maxBlobEntriesPerHost: number;
  maxRemoteAdminQueueDepth: number;
  maxReportPayloadBytesPerWindow: number;
  maxSinglePayloadBytes: number;
  windowMs: number;
}

export const DEFAULT_HOST_QUOTA_POLICY: HostQuotaPolicy = {
  maxBlobEntriesPerHost: 256,
  maxRemoteAdminQueueDepth: 32,
  maxReportPayloadBytesPerWindow: 2 * 1024 * 1024,
  maxSinglePayloadBytes: 64 * 1024,
  windowMs: 60 * 60 * 1000,
};

export interface HostQuotaUsage {
  blobEntries: number;
  remoteAdminQueueDepth: number;
  reportPayloadBytes: number;
  windowResetAt: string;
}

export interface HostQuotaDelta {
  blobEntries?: number;
  remoteAdminQueueDepth?: number;
  payloadBytes?: number;
}

export type HostQuotaDecision =
  | {
      ok: true;
      status: 200;
      usage: HostQuotaUsage;
      remaining: {
        blobEntries: number;
        remoteAdminQueueDepth: number;
        reportPayloadBytes: number;
      };
    }
  | {
      ok: false;
      status: 429;
      error: 'quota_exceeded';
      dimension: HostQuotaDimension;
      limit: number;
      current: number;
      requested: number;
      retryAfterSeconds: number;
      messageEn: string;
      messageVi: string;
    };

const MACHINE_ID_RE = /^[0-9a-f]{16}$/i;

const DIMENSION_MESSAGES: Record<HostQuotaDimension, { en: string; vi: string }> = {
  blob_entries: {
    en: 'Host storage entry quota exceeded. Please prune stale records or wait before retrying.',
    vi: 'Đã vượt giới hạn mục lưu trữ của máy chủ. Vui lòng dọn bớt bản ghi cũ hoặc thử lại sau.',
  },
  remote_admin_queue: {
    en: 'Remote-admin command queue is full for this host. Wait for pending commands to drain.',
    vi: 'Hàng đợi lệnh quản trị từ xa của máy chủ đã đầy. Vui lòng chờ xử lý các lệnh hiện có.',
  },
  report_payload_bytes: {
    en: 'Host report and telemetry payload quota exceeded for this window. Please retry later.',
    vi: 'Đã vượt giới hạn dung lượng báo cáo của máy chủ trong khung thời gian hiện tại. Vui lòng thử lại sau.',
  },
};

export function normalizeHostQuotaMachineId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return MACHINE_ID_RE.test(trimmed) ? trimmed : null;
}

function clampNonNegativeInt(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

export function evaluateHostQuota(
  usage: HostQuotaUsage,
  delta: HostQuotaDelta = {},
  policy: HostQuotaPolicy = DEFAULT_HOST_QUOTA_POLICY,
  now = new Date(),
): HostQuotaDecision {
  const addBlobs = clampNonNegativeInt(delta.blobEntries);
  const addQueue = clampNonNegativeInt(delta.remoteAdminQueueDepth);
  const addBytes = clampNonNegativeInt(delta.payloadBytes);

  const resetMs = Date.parse(usage.windowResetAt);
  const retryAfterSeconds = Number.isFinite(resetMs) && resetMs > now.getTime()
    ? Math.max(1, Math.ceil((resetMs - now.getTime()) / 1000))
    : Math.max(1, Math.ceil(policy.windowMs / 1000));

  if (usage.blobEntries + addBlobs > policy.maxBlobEntriesPerHost) {
    return {
      ok: false,
      status: 429,
      error: 'quota_exceeded',
      dimension: 'blob_entries',
      limit: policy.maxBlobEntriesPerHost,
      current: usage.blobEntries,
      requested: addBlobs,
      retryAfterSeconds,
      messageEn: DIMENSION_MESSAGES.blob_entries.en,
      messageVi: DIMENSION_MESSAGES.blob_entries.vi,
    };
  }

  if (usage.remoteAdminQueueDepth + addQueue > policy.maxRemoteAdminQueueDepth) {
    return {
      ok: false,
      status: 429,
      error: 'quota_exceeded',
      dimension: 'remote_admin_queue',
      limit: policy.maxRemoteAdminQueueDepth,
      current: usage.remoteAdminQueueDepth,
      requested: addQueue,
      retryAfterSeconds,
      messageEn: DIMENSION_MESSAGES.remote_admin_queue.en,
      messageVi: DIMENSION_MESSAGES.remote_admin_queue.vi,
    };
  }

  if (addBytes > policy.maxSinglePayloadBytes) {
    return {
      ok: false,
      status: 429,
      error: 'quota_exceeded',
      dimension: 'report_payload_bytes',
      limit: policy.maxSinglePayloadBytes,
      current: usage.reportPayloadBytes,
      requested: addBytes,
      retryAfterSeconds,
      messageEn: DIMENSION_MESSAGES.report_payload_bytes.en,
      messageVi: DIMENSION_MESSAGES.report_payload_bytes.vi,
    };
  }

  if (usage.reportPayloadBytes + addBytes > policy.maxReportPayloadBytesPerWindow) {
    return {
      ok: false,
      status: 429,
      error: 'quota_exceeded',
      dimension: 'report_payload_bytes',
      limit: policy.maxReportPayloadBytesPerWindow,
      current: usage.reportPayloadBytes,
      requested: addBytes,
      retryAfterSeconds,
      messageEn: DIMENSION_MESSAGES.report_payload_bytes.en,
      messageVi: DIMENSION_MESSAGES.report_payload_bytes.vi,
    };
  }

  const nextUsage: HostQuotaUsage = {
    blobEntries: usage.blobEntries + addBlobs,
    remoteAdminQueueDepth: usage.remoteAdminQueueDepth + addQueue,
    reportPayloadBytes: usage.reportPayloadBytes + addBytes,
    windowResetAt: usage.windowResetAt,
  };

  return {
    ok: true,
    status: 200,
    usage: nextUsage,
    remaining: {
      blobEntries: Math.max(0, policy.maxBlobEntriesPerHost - nextUsage.blobEntries),
      remoteAdminQueueDepth: Math.max(0, policy.maxRemoteAdminQueueDepth - nextUsage.remoteAdminQueueDepth),
      reportPayloadBytes: Math.max(0, policy.maxReportPayloadBytesPerWindow - nextUsage.reportPayloadBytes),
    },
  };
}

/**
 * Atomically check and consume host quota in `host-quota/<machineId>`.
 * Payload bytes reset when the window expires; current Blob count and queue depth
 * are preserved unless explicitly decremented.
 */
export async function consumeHostQuota(
  store: Store,
  rawMachineId: string,
  delta: HostQuotaDelta,
  policy: HostQuotaPolicy = DEFAULT_HOST_QUOTA_POLICY,
  now = new Date(),
): Promise<HostQuotaDecision | null> {
  const machineId = normalizeHostQuotaMachineId(rawMachineId);
  if (!machineId) return null;

  const nowMs = now.getTime();
  return mutate<HostQuotaUsage, HostQuotaDecision>(store, `host-quota/${machineId}`, async current => {
    const resetMs = current ? Date.parse(current.windowResetAt) : 0;
    const expired = !current || Number.isNaN(resetMs) || nowMs >= resetMs;
    const baseline: HostQuotaUsage = {
      blobEntries: current?.blobEntries ?? 0,
      remoteAdminQueueDepth: current?.remoteAdminQueueDepth ?? 0,
      reportPayloadBytes: expired ? 0 : (current?.reportPayloadBytes ?? 0),
      windowResetAt: expired ? new Date(nowMs + policy.windowMs).toISOString() : current.windowResetAt,
    };

    const decision = evaluateHostQuota(baseline, delta, policy, now);
    if (!decision.ok) {
      return { keep: decision };
    }
    return { next: decision.usage, result: decision };
  });
}

export function hostQuotaExceededResponse(decision: Extract<HostQuotaDecision, { ok: false }>): Response {
  return new Response(
    JSON.stringify({
      error: decision.error,
      dimension: decision.dimension,
      limit: decision.limit,
      current: decision.current,
      requested: decision.requested,
      retryAfterSeconds: decision.retryAfterSeconds,
      messageEn: decision.messageEn,
      messageVi: decision.messageVi,
    }),
    {
      status: 429,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': String(decision.retryAfterSeconds),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  );
}
