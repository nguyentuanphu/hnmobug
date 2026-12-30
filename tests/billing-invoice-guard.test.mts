import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BILLING_GRACE_WINDOW_MS,
  applyBillingEvent,
  createHostBillingState,
} from '../netlify/lib/billing-invoice-guard.mts';

test('HUB-110-HOST-BILLING-INVOICE-GUARD: handles PastDueGrace 7d, retry payment recovery, and Free-tier downgrade on expiry', () => {
  const t0 = new Date('2026-12-29T00:00:00.000Z');
  let state = createHostBillingState('0123456789abcdef', 'Pro');

  // Failed renewal enters PastDueGrace (7d) without wiping host data
  const failed = applyBillingEvent(
    state,
    { type: 'invoice_payment_failed', invoiceId: 'in_fail_1', amountCents: 2900 },
    t0,
  );
  assert.equal(failed.ok, true);
  if (!failed.ok) return;
  assert.equal(failed.lifecycleStatus, 'PastDueGrace');
  assert.equal(failed.state.effectiveTier, 'Pro');
  assert.equal(failed.state.preserveHostData, true);
  assert.ok(failed.bannerEn.includes('grace'));
  assert.ok(failed.bannerVi.includes('gia hạn'));
  state = failed.state;

  // Retry payment succeeds within grace -> back to Active
  const retried = applyBillingEvent(
    state,
    { type: 'invoice_paid', invoiceId: 'in_paid_2', amountCents: 2900, tier: 'Pro' },
    new Date(t0.getTime() + 2 * 24 * 60 * 60 * 1000),
  );
  assert.equal(retried.ok, true);
  if (!retried.ok) return;
  assert.equal(retried.lifecycleStatus, 'Active');
  assert.equal(retried.state.effectiveTier, 'Pro');

  // New failure followed by grace expiry (>7d) -> CanceledToFree preserving data
  const failed2 = applyBillingEvent(
    retried.state,
    { type: 'invoice_payment_failed', invoiceId: 'in_fail_3', amountCents: 2900 },
    t0,
  );
  assert.equal(failed2.ok, true);
  if (!failed2.ok) return;

  const expired = applyBillingEvent(
    failed2.state,
    { type: 'evaluate_grace' },
    new Date(t0.getTime() + BILLING_GRACE_WINDOW_MS + 1000),
  );
  assert.equal(expired.ok, true);
  if (!expired.ok) return;
  assert.equal(expired.lifecycleStatus, 'CanceledToFree');
  assert.equal(expired.state.effectiveTier, 'Free');
  assert.equal(expired.state.preserveHostData, true);
  assert.ok(expired.bannerEn.includes('Free-tier'));
  assert.ok(expired.bannerVi.includes('miễn phí'));
});

test('HUB-110-HOST-BILLING-INVOICE-GUARD: deduplicates invoiceId and rejects zero/negative amount tampering', () => {
  const t0 = new Date('2026-12-29T00:00:00.000Z');
  const state = createHostBillingState('0123456789abcdef', 'Pro');

  const paid = applyBillingEvent(
    state,
    { type: 'invoice_paid', invoiceId: 'in_dup_1', amountCents: 2900, tier: 'Pro' },
    t0,
  );
  assert.equal(paid.ok, true);
  if (!paid.ok) return;

  const dup = applyBillingEvent(
    paid.state,
    { type: 'invoice_paid', invoiceId: 'in_dup_1', amountCents: 2900, tier: 'Pro' },
    t0,
  );
  assert.equal(dup.ok, true);
  if (dup.ok) {
    assert.equal(dup.lifecycleStatus, 'DuplicateInvoiceId');
    assert.equal(dup.idempotentDuplicate, true);
  }

  for (const badAmount of [0, -100, 12.5]) {
    const bad = applyBillingEvent(
      paid.state,
      { type: 'invoice_paid', invoiceId: 'in_bad_amt', amountCents: badAmount, tier: 'Pro' },
      t0,
    );
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.error, 'invalid_amount');
  }
});

test('HUB-110-HOST-BILLING-INVOICE-GUARD: delayed invoice_payment_failed on CanceledToFree never reactivates paid tier', () => {
  const t0 = new Date('2026-12-29T00:00:00.000Z');
  const canceled = applyBillingEvent(
    createHostBillingState('0123456789abcdef', 'Pro'),
    { type: 'subscription_canceled' },
    t0,
  );
  assert.equal(canceled.ok, true);
  if (!canceled.ok) return;
  assert.equal(canceled.state.status, 'CanceledToFree');
  assert.equal(canceled.state.effectiveTier, 'Free');

  const delayedFail = applyBillingEvent(
    canceled.state,
    { type: 'invoice_payment_failed', invoiceId: 'in_delayed_fail', amountCents: 2900 },
    new Date(t0.getTime() + 60_000),
  );
  assert.equal(delayedFail.ok, true);
  if (!delayedFail.ok) return;
  assert.equal(delayedFail.lifecycleStatus, 'CanceledToFree');
  assert.equal(delayedFail.state.status, 'CanceledToFree');
  assert.equal(delayedFail.state.effectiveTier, 'Free');
  assert.equal(delayedFail.state.preserveHostData, true);
});
