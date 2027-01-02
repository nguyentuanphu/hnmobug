import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_REFERRAL_GIFTS,
  DEFAULT_REFERRAL_STEPS,
  REFERRAL_EARNED_STORE_KEY,
  REFERRAL_STEPS_STORE_KEY,
  addReferralStep,
  awardReachedReferralSteps,
  defaultReferralEarnedStore,
  defaultReferralStepsConfig,
  editReferralStep,
  evaluateEarnedReferralGifts,
  recordEarnedReferralGift,
  removeReferralStep,
} from '../netlify/lib/referral-steps.mts';

test('default referral steps contain only 5 hosts -> Advanced Auto Play (forever)', () => {
  assert.equal(DEFAULT_REFERRAL_STEPS.length, 1);
  assert.equal(DEFAULT_REFERRAL_STEPS[0].requiredHosts, 5);
  assert.equal(DEFAULT_REFERRAL_STEPS[0].gift, 'autoplay_human_loop');
  assert.equal(DEFAULT_REFERRAL_STEPS[0].durationDays, null);
  assert.deepEqual(ALLOWED_REFERRAL_GIFTS.map((g) => g.key), ['autoplay_human_loop']);
  assert.equal(REFERRAL_STEPS_STORE_KEY, 'referral/steps.json');
  assert.equal(REFERRAL_EARNED_STORE_KEY, 'referral/earned.json');
});

test('earned gifts are stored per Google account hash and survive step edits/removals', () => {
  const t0 = new Date('2027-01-02T14:30:00Z');
  const earned = recordEarnedReferralGift(defaultReferralEarnedStore(), 'ghash_abc', DEFAULT_REFERRAL_STEPS[0], t0);
  assert.equal(earned.byGoogleAccount.ghash_abc.length, 1);
  assert.equal(earned.byGoogleAccount.ghash_abc[0].gift, 'autoplay_human_loop');
  assert.equal(earned.byGoogleAccount.ghash_abc[0].expiresAtUtc, null);

  // Removing or tightening the step later never removes the already-earned forever gift
  const base = defaultReferralStepsConfig(t0);
  const removed = removeReferralStep(base, 'step_default_5_autoplay', t0, 'owner-test');
  assert.equal(removed.ok, true);
  if (!removed.ok) return;
  const kept = evaluateEarnedReferralGifts(
    removed.config,
    0,
    earned.byGoogleAccount.ghash_abc.map((r) => r.gift),
  );
  assert.deepEqual(kept, ['autoplay_human_loop']);
});

test('awardReachedReferralSteps awards gift at 5 hosts and changing steps afterwards preserves it forever', () => {
  const t0 = new Date('2027-01-03T01:30:00Z');
  const steps = defaultReferralStepsConfig(t0);

  // At 4 hosts: nothing awarded yet
  const at4 = awardReachedReferralSteps(defaultReferralEarnedStore(), steps, 'ghash_host5', 4, t0);
  assert.equal(at4.byGoogleAccount.ghash_host5, undefined);

  // At 5 hosts: Advanced Auto Play awarded permanently
  const at5 = awardReachedReferralSteps(at4, steps, 'ghash_host5', 5, t0);
  assert.equal(at5.byGoogleAccount.ghash_host5.length, 1);
  assert.equal(at5.byGoogleAccount.ghash_host5[0].gift, 'autoplay_human_loop');
  assert.equal(at5.byGoogleAccount.ghash_host5[0].expiresAtUtc, null);

  // Owner raises requirement to 20 hosts afterwards — host who already earned at 5 still keeps gift!
  const edited = editReferralStep(steps, 'step_default_5_autoplay', { requiredHosts: 20, gift: 'autoplay_human_loop', durationDays: 30 }, t0, 'owner');
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  const stillHeld = evaluateEarnedReferralGifts(
    edited.config,
    5,
    at5.byGoogleAccount.ghash_host5.map((r) => r.gift),
  );
  assert.deepEqual(stillHeld, ['autoplay_human_loop']);
});

test('add, edit, remove record history and validate hosts (1..1000), gift allowlist, and duration', () => {
  const t0 = new Date('2027-01-02T14:00:00Z');
  const base = defaultReferralStepsConfig(t0);

  // Validation rejects out-of-range hosts, unknown gifts, and bad duration
  assert.equal(addReferralStep(base, { requiredHosts: 0, gift: 'autoplay_human_loop', durationDays: 30 }).ok, false);
  assert.equal(addReferralStep(base, { requiredHosts: 1001, gift: 'autoplay_human_loop', durationDays: 30 }).ok, false);
  assert.equal(addReferralStep(base, { requiredHosts: 3, gift: 'custom-branding', durationDays: 30 }).ok, false);
  assert.equal(addReferralStep(base, { requiredHosts: 3, gift: 'autoplay_human_loop', durationDays: -5 }).ok, false);

  // Add forever step
  const added = addReferralStep(base, { requiredHosts: 12, gift: 'autoplay_human_loop', durationDays: null }, t0, 'owner-test');
  assert.equal(added.ok, true);
  if (!added.ok) return;
  assert.equal(added.config.steps.length, 2);
  assert.equal(added.step.durationDays, null);
  assert.equal(added.config.history[0].action, 'add');
  assert.equal(added.config.history[0].by, 'owner-test');

  // Edit step
  const edited = editReferralStep(added.config, added.step.id, { requiredHosts: 10, gift: 'autoplay_human_loop', durationDays: 180 }, t0, 'owner-test');
  assert.equal(edited.ok, true);
  if (!edited.ok) return;
  assert.equal(edited.step.requiredHosts, 10);
  assert.equal(edited.step.durationDays, 180);
  assert.equal(edited.config.history[0].action, 'edit');

  // Remove step
  const removed = removeReferralStep(edited.config, 'step_default_5_autoplay', t0, 'owner-test');
  assert.equal(removed.ok, true);
  if (!removed.ok) return;
  assert.equal(removed.config.steps.length, 1);
  assert.equal(removed.config.history[0].action, 'remove');

  // A change never takes back a gift a host already earned
  const kept = evaluateEarnedReferralGifts(removed.config, 0, ['autoplay_human_loop']);
  assert.deepEqual(kept, ['autoplay_human_loop']);
});
