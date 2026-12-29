// HUB-110-HOST-BILLING-INVOICE-GUARD: Pure TS Hub Stripe Billing Grace-Dunning &
// Plan-Transition Guard (Active, 7d PastDueGrace, CanceledToFree, DuplicateInvoiceId,
// amount-tamper rejection, preserveHostData: true, EN/VI dashboard banners).
import type { HubPlanTier } from './season-entitlement-matrix.mts';

export const BILLING_GRACE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PROCESSED_INVOICES = 200;

export type BillingLifecycleStatus =
  | 'Active'
  | 'PastDueGrace'
  | 'CanceledToFree'
  | 'DuplicateInvoiceId';

export interface HostBillingState {
  hostId: string;
  subscribedTier: HubPlanTier;
  effectiveTier: HubPlanTier;
  status: Exclude<BillingLifecycleStatus, 'DuplicateInvoiceId'>;
  pastDueStartedAtMs: number | null;
  graceEndsAtMs: number | null;
  preserveHostData: true;
  processedInvoiceIds: string[];
}

export type BillingEvent =
  | { type: 'invoice_paid'; invoiceId: string; amountCents: number; tier: HubPlanTier }
  | { type: 'invoice_payment_failed'; invoiceId: string; amountCents: number }
  | { type: 'subscription_canceled' }
  | { type: 'evaluate_grace' };

export interface BillingTransitionOutcome {
  ok: true;
  lifecycleStatus: BillingLifecycleStatus;
  idempotentDuplicate: boolean;
  state: HostBillingState;
  bannerEn: string;
  bannerVi: string;
}

export interface BillingTransitionError {
  ok: false;
  error: 'invalid_invoice_id' | 'invalid_amount';
}

export type BillingGuardResult = BillingTransitionOutcome | BillingTransitionError;

export function createHostBillingState(
  hostId: string,
  tier: HubPlanTier = 'Pro',
): HostBillingState {
  return {
    hostId: hostId.trim().toLowerCase(),
    subscribedTier: tier,
    effectiveTier: tier,
    status: 'Active',
    pastDueStartedAtMs: null,
    graceEndsAtMs: null,
    preserveHostData: true,
    processedInvoiceIds: [],
  };
}

function recordInvoiceId(existing: readonly string[], invoiceId: string): string[] {
  return [...existing, invoiceId].slice(-MAX_PROCESSED_INVOICES);
}

export function applyBillingEvent(
  state: HostBillingState,
  event: BillingEvent,
  now = new Date(),
): BillingGuardResult {
  const nowMs = now.getTime();

  if (event.type === 'invoice_paid' || event.type === 'invoice_payment_failed') {
    const invoiceId = typeof event.invoiceId === 'string' ? event.invoiceId.trim() : '';
    if (!invoiceId) {
      return { ok: false, error: 'invalid_invoice_id' };
    }
    if (!Number.isSafeInteger(event.amountCents) || event.amountCents <= 0) {
      return { ok: false, error: 'invalid_amount' };
    }
    if (state.processedInvoiceIds.includes(invoiceId)) {
      return {
        ok: true,
        lifecycleStatus: 'DuplicateInvoiceId',
        idempotentDuplicate: true,
        state,
        bannerEn: 'Duplicate invoice event ignored safely.',
        bannerVi: 'Sự kiện hóa đơn trùng lặp đã được bỏ qua an toàn.',
      };
    }

    if (event.type === 'invoice_paid') {
      const nextState: HostBillingState = {
        ...state,
        subscribedTier: event.tier,
        effectiveTier: event.tier,
        status: 'Active',
        pastDueStartedAtMs: null,
        graceEndsAtMs: null,
        preserveHostData: true,
        processedInvoiceIds: recordInvoiceId(state.processedInvoiceIds, invoiceId),
      };
      return {
        ok: true,
        lifecycleStatus: 'Active',
        idempotentDuplicate: false,
        state: nextState,
        bannerEn: `Subscription active (${event.tier}).`,
        bannerVi: `Gói đăng ký đang hoạt động (${event.tier}).`,
      };
    }

    // Never reactivate paid tier from CanceledToFree on a delayed invoice_payment_failed
    if (state.status === 'CanceledToFree') {
      const stayedFree: HostBillingState = {
        ...state,
        effectiveTier: 'Free',
        status: 'CanceledToFree',
        preserveHostData: true,
        processedInvoiceIds: recordInvoiceId(state.processedInvoiceIds, invoiceId),
      };
      return {
        ok: true,
        lifecycleStatus: 'CanceledToFree',
        idempotentDuplicate: false,
        state: stayedFree,
        bannerEn:
          'Subscription already canceled to Free tier. Host remains on Free-tier limits with data preserved.',
        bannerVi:
          'Gói đăng ký đã chuyển về miễn phí trước đó. Máy chủ tiếp tục dùng giới hạn miễn phí và giữ nguyên dữ liệu.',
      };
    }

    // invoice_payment_failed -> enter or stay in 7d PastDueGrace without wiping host data
    const pastDueStartedAtMs = state.pastDueStartedAtMs ?? nowMs;
    const graceEndsAtMs = state.graceEndsAtMs ?? (pastDueStartedAtMs + BILLING_GRACE_WINDOW_MS);
    const expired = nowMs > graceEndsAtMs;

    if (expired) {
      const downgraded: HostBillingState = {
        ...state,
        effectiveTier: 'Free',
        status: 'CanceledToFree',
        pastDueStartedAtMs,
        graceEndsAtMs,
        preserveHostData: true,
        processedInvoiceIds: recordInvoiceId(state.processedInvoiceIds, invoiceId),
      };
      return {
        ok: true,
        lifecycleStatus: 'CanceledToFree',
        idempotentDuplicate: false,
        state: downgraded,
        bannerEn:
          'Billing grace window (7 days) expired. Downgraded to Free-tier limits without deleting your host data.',
        bannerVi:
          'Đã hết 7 ngày gia hạn thanh toán. Hệ thống chuyển về giới hạn miễn phí và giữ nguyên toàn bộ dữ liệu máy chủ.',
      };
    }

    const daysLeft = Math.max(1, Math.ceil((graceEndsAtMs - nowMs) / (24 * 60 * 60 * 1000)));
    const graceState: HostBillingState = {
      ...state,
      effectiveTier: state.subscribedTier,
      status: 'PastDueGrace',
      pastDueStartedAtMs,
      graceEndsAtMs,
      preserveHostData: true,
      processedInvoiceIds: recordInvoiceId(state.processedInvoiceIds, invoiceId),
    };
    return {
      ok: true,
      lifecycleStatus: 'PastDueGrace',
      idempotentDuplicate: false,
      state: graceState,
      bannerEn: `Payment failed — ${daysLeft} day(s) of grace remaining before Free-tier fallback (host data preserved).`,
      bannerVi: `Thanh toán gia hạn thất bại — còn ${daysLeft} ngày gia hạn trước khi chuyển về gói miễn phí (dữ liệu vẫn được giữ nguyên).`,
    };
  }

  if (event.type === 'subscription_canceled') {
    const nextState: HostBillingState = {
      ...state,
      effectiveTier: 'Free',
      status: 'CanceledToFree',
      preserveHostData: true,
    };
    return {
      ok: true,
      lifecycleStatus: 'CanceledToFree',
      idempotentDuplicate: false,
      state: nextState,
      bannerEn: 'Subscription canceled. Moved to Free-tier limits with all host data preserved.',
      bannerVi: 'Gói đăng ký đã hủy. Đã chuyển về giới hạn miễn phí và giữ nguyên toàn bộ dữ liệu máy chủ.',
    };
  }

  // evaluate_grace
  if (state.status === 'PastDueGrace' && state.graceEndsAtMs !== null && nowMs > state.graceEndsAtMs) {
    const downgraded: HostBillingState = {
      ...state,
      effectiveTier: 'Free',
      status: 'CanceledToFree',
      preserveHostData: true,
    };
    return {
      ok: true,
      lifecycleStatus: 'CanceledToFree',
      idempotentDuplicate: false,
      state: downgraded,
      bannerEn:
        'Billing grace window (7 days) expired. Downgraded to Free-tier limits without deleting your host data.',
      bannerVi:
        'Đã hết 7 ngày gia hạn thanh toán. Hệ thống chuyển về giới hạn miễn phí và giữ nguyên toàn bộ dữ liệu máy chủ.',
    };
  }

  return {
    ok: true,
    lifecycleStatus: state.status,
    idempotentDuplicate: false,
    state,
    bannerEn:
      state.status === 'Active'
        ? `Subscription active (${state.effectiveTier}).`
        : 'Subscription in grace/free state with host data preserved.',
    bannerVi:
      state.status === 'Active'
        ? `Gói đăng ký đang hoạt động (${state.effectiveTier}).`
        : 'Gói đăng ký đang ở trạng thái gia hạn/miễn phí và giữ nguyên dữ liệu máy chủ.',
  };
}
