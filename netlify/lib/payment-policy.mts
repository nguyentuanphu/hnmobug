// STRIPE-HUB-01: Hub Stripe payment-method toggle (config/payment-policy, default false/safe, CAS + audit log).
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';

export const PAYMENT_POLICY_KEY = 'config/payment-policy';
export const PAYMENT_POLICY_AUDIT_KEY = 'audit/payment-policy';
const MAX_AUDIT = 100;

export interface PaymentPolicy {
  stripeEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  explicit: boolean;
}

export interface PaymentPolicyAuditEntry {
  timestamp: string;
  deviceId: string;
  before: boolean;
  after: boolean;
}

export async function readPaymentPolicy(store: Store): Promise<PaymentPolicy> {
  const raw = (await store.get(PAYMENT_POLICY_KEY, { type: 'json' })) as Partial<PaymentPolicy> | null;
  if (!raw || typeof raw.stripeEnabled !== 'boolean') {
    return { stripeEnabled: false, updatedAt: null, updatedBy: null, explicit: false };
  }
  return {
    stripeEnabled: raw.stripeEnabled,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : null,
    explicit: true,
  };
}

export async function isStripeCheckoutEnabled(
  store: Store,
  stripe: { live: boolean } | null,
): Promise<boolean> {
  if (!stripe) return false;
  const policy = await readPaymentPolicy(store);
  if (policy.explicit) return policy.stripeEnabled;
  // Safe default: live Stripe keys stay OFF until explicitly enabled in Hub Console.
  return !stripe.live;
}

export async function readPaymentPolicyAudit(store: Store): Promise<PaymentPolicyAuditEntry[]> {
  const raw = await store.get(PAYMENT_POLICY_AUDIT_KEY, { type: 'json' });
  return Array.isArray(raw) ? (raw as PaymentPolicyAuditEntry[]) : [];
}

export async function savePaymentPolicyWithAudit(
  store: Store,
  stripeEnabled: boolean,
  deviceId: string,
  now = new Date(),
): Promise<{ policy: PaymentPolicy; audit: PaymentPolicyAuditEntry[] }> {
  const nowIso = now.toISOString();
  const { before, policy } = await mutate<Partial<PaymentPolicy>, { before: boolean; policy: PaymentPolicy }>(
    store,
    PAYMENT_POLICY_KEY,
    async (stored) => {
      const prev = typeof stored?.stripeEnabled === 'boolean' ? stored.stripeEnabled : false;
      const next: PaymentPolicy = {
        stripeEnabled,
        updatedAt: nowIso,
        updatedBy: deviceId,
        explicit: true,
      };
      return { next, result: { before: prev, policy: next } };
    },
  );

  const audit = await mutate<PaymentPolicyAuditEntry[], PaymentPolicyAuditEntry[]>(
    store,
    PAYMENT_POLICY_AUDIT_KEY,
    async (stored) => {
      const list = Array.isArray(stored) ? stored.filter((e) => typeof e?.after === 'boolean') : [];
      const next = [{ timestamp: nowIso, deviceId, before, after: stripeEnabled }, ...list].slice(0, MAX_AUDIT);
      return { next, result: next };
    },
  );

  return { policy, audit };
}
