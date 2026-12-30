// STRIPE-HUB-01 + STRIPE-CONFORMANCE-01: Hub Stripe payment-method toggle & policy (fail-closed false in test+live, CAS revision, mode guard, audit log).
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';

export const PAYMENT_POLICY_KEY = 'config/payment-policy';
export const PAYMENT_POLICY_AUDIT_KEY = 'audit/payment-policy';
export const MAX_WEBHOOK_REPLAY_WINDOW_SECONDS = 300;
export const MIN_WEBHOOK_REPLAY_WINDOW_SECONDS = 30;
const MAX_AUDIT = 200;

export type StripeMode = 'test' | 'live';

export interface PaymentPolicy {
  schemaVersion: 1;
  scope: 'hub';
  stripeEnabled: boolean;
  enabled: boolean;
  mode: StripeMode;
  explicit: boolean;
  enforceFeatureGates: false;
  webhookReplayWindowSeconds: number;
  revision: number;
  updatedAt: string | null;
  updatedBy: string | null;
  modeSwitchedAt?: string | null;
  inFlightWebhookHandling: 'verify-and-record';
}

export interface PaymentPolicyAuditEntry {
  timestamp: string;
  deviceId: string;
  action: 'toggle-updated' | 'mode-switched' | 'webhook-in-flight-while-disabled';
  before: boolean;
  after: boolean;
  beforeMode: StripeMode;
  afterMode: StripeMode;
  revision: number;
  eventId?: string;
  receivedWhileDisabled?: boolean;
}

export class PaymentPolicyError extends Error {
  status: number;
  code: string;
  constructor(code: string, status: number) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function clampReplayWindowSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return MAX_WEBHOOK_REPLAY_WINDOW_SECONDS;
  if (value < MIN_WEBHOOK_REPLAY_WINDOW_SECONDS || value > MAX_WEBHOOK_REPLAY_WINDOW_SECONDS) {
    throw new PaymentPolicyError('invalid_replay_window', 400);
  }
  return value;
}

export async function readPaymentPolicy(store: Store): Promise<PaymentPolicy> {
  const raw = (await store.get(PAYMENT_POLICY_KEY, { type: 'json' })) as Partial<PaymentPolicy> | null;
  const enabled = typeof raw?.enabled === 'boolean'
    ? raw.enabled
    : typeof raw?.stripeEnabled === 'boolean'
      ? raw.stripeEnabled
      : false;
  const mode: StripeMode = raw?.mode === 'live' ? 'live' : 'test';
  const explicit = Boolean(raw && (typeof raw.enabled === 'boolean' || typeof raw.stripeEnabled === 'boolean'));
  const replay = typeof raw?.webhookReplayWindowSeconds === 'number'
    && Number.isInteger(raw.webhookReplayWindowSeconds)
    && raw.webhookReplayWindowSeconds >= MIN_WEBHOOK_REPLAY_WINDOW_SECONDS
    && raw.webhookReplayWindowSeconds <= MAX_WEBHOOK_REPLAY_WINDOW_SECONDS
    ? raw.webhookReplayWindowSeconds
    : MAX_WEBHOOK_REPLAY_WINDOW_SECONDS;
  return {
    schemaVersion: 1,
    scope: 'hub',
    stripeEnabled: explicit ? enabled : false,
    enabled: explicit ? enabled : false,
    mode,
    explicit,
    enforceFeatureGates: false,
    webhookReplayWindowSeconds: replay,
    revision: typeof raw?.revision === 'number' && Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
    updatedBy: typeof raw?.updatedBy === 'string' ? raw.updatedBy : null,
    ...(typeof raw?.modeSwitchedAt === 'string' ? { modeSwitchedAt: raw.modeSwitchedAt } : {}),
    inFlightWebhookHandling: 'verify-and-record',
  };
}

/**
 * Fail-closed in BOTH test and live modes until explicitly enabled by an authorized operator.
 */
export async function isStripeCheckoutEnabled(
  store: Store,
  stripe: { live: boolean } | null,
): Promise<boolean> {
  if (!stripe) return false;
  const policy = await readPaymentPolicy(store);
  if (!policy.explicit) return false;
  return policy.enabled;
}

export async function readPaymentPolicyAudit(store: Store): Promise<PaymentPolicyAuditEntry[]> {
  const raw = await store.get(PAYMENT_POLICY_AUDIT_KEY, { type: 'json' });
  return Array.isArray(raw) ? (raw as PaymentPolicyAuditEntry[]) : [];
}

export interface SavePaymentPolicyOptions {
  mode?: StripeMode;
  expectedRevision?: number;
  confirmModeSwitch?: string | null;
  webhookReplayWindowSeconds?: number;
}

export async function savePaymentPolicyWithAudit(
  store: Store,
  stripeEnabled: boolean,
  deviceId: string,
  now = new Date(),
  options: SavePaymentPolicyOptions = {},
): Promise<{ policy: PaymentPolicy; audit: PaymentPolicyAuditEntry[] }> {
  const nowIso = now.toISOString();
  const nextReplay = options.webhookReplayWindowSeconds !== undefined
    ? clampReplayWindowSeconds(options.webhookReplayWindowSeconds)
    : undefined;

  type MutateOutcome =
    | { ok: true; before: boolean; beforeMode: StripeMode; policy: PaymentPolicy; modeSwitched: boolean }
    | { ok: false; code: string; status: number };

  const outcome = await mutate<Partial<PaymentPolicy>, MutateOutcome>(
    store,
    PAYMENT_POLICY_KEY,
    async (stored) => {
      const curRevision = typeof stored?.revision === 'number' && Number.isInteger(stored.revision) && stored.revision >= 0
        ? stored.revision
        : 0;
      if (options.expectedRevision !== undefined && options.expectedRevision !== curRevision) {
        return { keep: { ok: false, code: 'revision_conflict', status: 409 } };
      }

      const prevEnabled = typeof stored?.enabled === 'boolean'
        ? stored.enabled
        : typeof stored?.stripeEnabled === 'boolean'
          ? stored.stripeEnabled
          : false;
      const prevMode: StripeMode = stored?.mode === 'live' ? 'live' : 'test';
      const nextMode: StripeMode = options.mode ?? prevMode;
      const modeSwitched = nextMode !== prevMode;

      if (modeSwitched && stripeEnabled) {
        const expectedConfirm = nextMode === 'live' ? 'SWITCH TO LIVE' : 'SWITCH TO TEST';
        if (options.confirmModeSwitch !== expectedConfirm) {
          return { keep: { ok: false, code: 'confirm_mode_switch_required', status: 400 } };
        }
      }

      const replayWindow = nextReplay
        ?? (typeof stored?.webhookReplayWindowSeconds === 'number'
          && stored.webhookReplayWindowSeconds >= MIN_WEBHOOK_REPLAY_WINDOW_SECONDS
          && stored.webhookReplayWindowSeconds <= MAX_WEBHOOK_REPLAY_WINDOW_SECONDS
          ? stored.webhookReplayWindowSeconds
          : MAX_WEBHOOK_REPLAY_WINDOW_SECONDS);

      const next: PaymentPolicy = {
        schemaVersion: 1,
        scope: 'hub',
        stripeEnabled,
        enabled: stripeEnabled,
        mode: nextMode,
        explicit: true,
        enforceFeatureGates: false,
        webhookReplayWindowSeconds: replayWindow,
        revision: curRevision + 1,
        updatedAt: nowIso,
        updatedBy: deviceId,
        modeSwitchedAt: modeSwitched ? nowIso : (typeof stored?.modeSwitchedAt === 'string' ? stored.modeSwitchedAt : null),
        inFlightWebhookHandling: 'verify-and-record',
      };
      return { next, result: { ok: true, before: prevEnabled, beforeMode: prevMode, policy: next, modeSwitched } };
    },
  );

  if (!outcome.ok) {
    throw new PaymentPolicyError(outcome.code, outcome.status);
  }

  const entry: PaymentPolicyAuditEntry = {
    timestamp: nowIso,
    deviceId,
    action: outcome.modeSwitched ? 'mode-switched' : 'toggle-updated',
    before: outcome.before,
    after: stripeEnabled,
    beforeMode: outcome.beforeMode,
    afterMode: outcome.policy.mode,
    revision: outcome.policy.revision,
  };

  const audit = await mutate<PaymentPolicyAuditEntry[], PaymentPolicyAuditEntry[]>(
    store,
    PAYMENT_POLICY_AUDIT_KEY,
    async (stored) => {
      const list = Array.isArray(stored) ? stored.filter((e) => typeof e?.after === 'boolean') : [];
      const next = [entry, ...list].slice(0, MAX_AUDIT);
      return { next, result: next };
    },
  );

  return { policy: outcome.policy, audit };
}

export async function appendInFlightWebhookAudit(
  store: Store,
  eventId: string,
  policy: PaymentPolicy,
  now = new Date(),
): Promise<void> {
  const entry: PaymentPolicyAuditEntry = {
    timestamp: now.toISOString(),
    deviceId: 'stripe-webhook',
    action: 'webhook-in-flight-while-disabled',
    before: policy.enabled,
    after: policy.enabled,
    beforeMode: policy.mode,
    afterMode: policy.mode,
    revision: policy.revision,
    eventId,
    receivedWhileDisabled: true,
  };
  await mutate<PaymentPolicyAuditEntry[], void>(store, PAYMENT_POLICY_AUDIT_KEY, async (stored) => {
    const list = Array.isArray(stored) ? stored.filter((e) => typeof e?.after === 'boolean') : [];
    return { next: [entry, ...list].slice(0, MAX_AUDIT), result: undefined };
  });
}
