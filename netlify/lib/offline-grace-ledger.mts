// HUB-110-OFFLINE-GRACE-LEDGER: Pure TS Hub License-Heartbeat & Offline-Grace Ledger.
// Evaluates heartbeat freshness (Online < 24h, GraceWarning 24h..72h, GraceExpired > 72h -> Free-tier fallback),
// detects backward clock-rollback tampering via monotonicAnchor, and emits EN/VI host banners.

export const GRACE_WARNING_AFTER_MS = 24 * 60 * 60 * 1000;
export const GRACE_EXPIRE_AFTER_MS = 72 * 60 * 60 * 1000;
export const MAX_CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;

export type OfflineGraceState = 'Online' | 'GraceWarning' | 'GraceExpired' | 'ClockTampered';
export type EntitlementTier = 'paid' | 'free';

export interface HostHeartbeatLedgerEntry {
  hostId: string;
  paidTier: EntitlementTier;
  lastHeartbeatMs: number;
  monotonicAnchorMs: number;
  preserveHostData: true;
}

export interface OfflineGraceEvaluation {
  state: OfflineGraceState;
  effectiveTier: EntitlementTier;
  preserveHostData: true;
  offlineDurationMs: number;
  graceRemainingMs: number;
  bannerEn: string;
  bannerVi: string;
}

export type HeartbeatRefreshResult =
  | {
      ok: true;
      entry: HostHeartbeatLedgerEntry;
      evaluation: OfflineGraceEvaluation;
    }
  | {
      ok: false;
      error: 'clock_rollback_tamper';
      evaluation: OfflineGraceEvaluation;
    };

export function createHeartbeatLedgerEntry(
  hostId: string,
  paidTier: EntitlementTier = 'paid',
  now = new Date(),
): HostHeartbeatLedgerEntry {
  const nowMs = now.getTime();
  return {
    hostId: hostId.trim().toLowerCase(),
    paidTier,
    lastHeartbeatMs: nowMs,
    monotonicAnchorMs: nowMs,
    preserveHostData: true,
  };
}

export function evaluateOfflineGrace(
  entry: HostHeartbeatLedgerEntry,
  now = new Date(),
): OfflineGraceEvaluation {
  const nowMs = now.getTime();

  if (nowMs + MAX_CLOCK_SKEW_TOLERANCE_MS < entry.monotonicAnchorMs) {
    return {
      state: 'ClockTampered',
      effectiveTier: 'free',
      preserveHostData: true,
      offlineDurationMs: 0,
      graceRemainingMs: 0,
      bannerEn:
        'System clock rollback detected. Paid features are paused on Free-tier limits until a verified Hub heartbeat succeeds (your server data is safe).',
      bannerVi:
        'Phát hiện đồng hồ hệ thống bị tua ngược. Các tính năng trả phí tạm chuyển về giới hạn miễn phí cho đến khi xác thực lại với Hub (dữ liệu máy chủ vẫn an toàn).',
    };
  }

  const offlineDurationMs = Math.max(0, nowMs - entry.lastHeartbeatMs);
  const graceRemainingMs = Math.max(0, GRACE_EXPIRE_AFTER_MS - offlineDurationMs);

  if (offlineDurationMs > GRACE_EXPIRE_AFTER_MS) {
    return {
      state: 'GraceExpired',
      effectiveTier: 'free',
      preserveHostData: true,
      offlineDurationMs,
      graceRemainingMs: 0,
      bannerEn:
        'Offline grace window (>72h) expired. Running with Free-tier limits without deleting host data; reconnect to Hub to restore your licence.',
      bannerVi:
        'Đã hết thời gian gia hạn ngoại tuyến (>72 giờ). Máy chủ chuyển sang giới hạn miễn phí và giữ nguyên toàn bộ dữ liệu; hãy kết nối lại Hub để khôi phục giấy phép.',
    };
  }

  if (offlineDurationMs >= GRACE_WARNING_AFTER_MS) {
    const hoursLeft = Math.max(1, Math.ceil(graceRemainingMs / (60 * 60 * 1000)));
    return {
      state: 'GraceWarning',
      effectiveTier: entry.paidTier,
      preserveHostData: true,
      offlineDurationMs,
      graceRemainingMs,
      bannerEn: `Hub unreachable for >=24h (${hoursLeft}h grace remaining). Reconnect soon to keep licensed capacity.`,
      bannerVi: `Không thể kết nối Hub >=24 giờ (còn ${hoursLeft} giờ gia hạn). Vui lòng kết nối lại sớm để duy trì giấy phép.`,
    };
  }

  return {
    state: 'Online',
    effectiveTier: entry.paidTier,
    preserveHostData: true,
    offlineDurationMs,
    graceRemainingMs,
    bannerEn: 'Hub heartbeat healthy.',
    bannerVi: 'Kết nối Hub ổn định.',
  };
}

/** Record a verified Hub heartbeat, rejecting backward clock rollbacks and restoring paid tier on reconnect. */
export function recordHeartbeatRefresh(
  entry: HostHeartbeatLedgerEntry,
  now = new Date(),
): HeartbeatRefreshResult {
  const nowMs = now.getTime();
  if (nowMs + MAX_CLOCK_SKEW_TOLERANCE_MS < entry.monotonicAnchorMs) {
    return {
      ok: false,
      error: 'clock_rollback_tamper',
      evaluation: evaluateOfflineGrace(entry, now),
    };
  }

  const nextEntry: HostHeartbeatLedgerEntry = {
    ...entry,
    lastHeartbeatMs: nowMs,
    monotonicAnchorMs: Math.max(entry.monotonicAnchorMs, nowMs),
    preserveHostData: true,
  };
  return {
    ok: true,
    entry: nextEntry,
    evaluation: evaluateOfflineGrace(nextEntry, now),
  };
}
