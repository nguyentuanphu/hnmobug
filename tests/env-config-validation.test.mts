import assert from 'node:assert/strict';
import test from 'node:test';
import { MIN_SECRET_LENGTH, validateHubEnv } from '../netlify/lib/env-validator.mts';

test('validateHubEnv passes with valid >=32-char secrets, HTTPS URLs, and safe defaults OFF', () => {
  const res = validateHubEnv({
    LICENCE_KEY_SECRET: 'l'.repeat(MIN_SECRET_LENGTH),
    SESSION_SECRET: 's'.repeat(MIN_SECRET_LENGTH),
    ACCOUNT_SESSION_SECRET: 'a'.repeat(MIN_SECRET_LENGTH),
    HUB_ORIGIN: 'https://hnmo.au',
    RELEASE_STORAGE_URL: 'https://cdn.example.com/releases',
  });
  assert.equal(res.ok, true);
  assert.equal(res.errors.length, 0);
  assert.deepEqual(res.safeDefaults, {
    enforceFeatureGates: false,
    stripePaymentEnabled: false,
    privacyTermsLinePublic: false,
  });
});

test('validateHubEnv rejects missing vars, weak secrets (without echoing values), and HTTP/private URLs', () => {
  const missing = validateHubEnv({});
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((e) => e.code === 'missing_secret' && e.key === 'LICENCE_KEY_SECRET'));
  assert.ok(missing.errors.some((e) => e.code === 'missing_secret' && e.key === 'SESSION_SECRET'));

  const weakVal = 'super-secret-short-value';
  const weak = validateHubEnv({
    LICENCE_KEY_SECRET: weakVal,
    SESSION_SECRET: 'x'.repeat(10),
    ACCOUNT_PII_SECRET: 'y'.repeat(12),
    HUB_ORIGIN: 'http://hnmo.au',
    RELEASE_STORAGE_URL: 'https://127.0.0.1/releases',
    HVR_STORAGE_URL: 'https://localhost/hvr',
  });
  assert.equal(weak.ok, false);
  assert.equal(JSON.stringify(weak).includes(weakVal), false, 'must never echo secret value');
  assert.equal(weak.errors.filter((e) => e.code === 'weak_secret').length, 3);
  assert.equal(weak.errors.filter((e) => e.code === 'invalid_https_url').length, 3);
});

test('validateHubEnv enforces enforceFeatureGates=false, stripePaymentEnabled=false, privacyTermsLinePublic=false', () => {
  const baseEnv = {
    LICENCE_KEY_SECRET: 'l'.repeat(MIN_SECRET_LENGTH),
    SESSION_SECRET: 's'.repeat(MIN_SECRET_LENGTH),
  };

  const gated = validateHubEnv(baseEnv, { enforceFeatureGates: true, privacyTermsLinePublic: true });
  assert.equal(gated.ok, false);
  assert.ok(gated.errors.some((e) => e.code === 'unsafe_default' && e.key === 'enforceFeatureGates'));
  assert.ok(gated.errors.some((e) => e.code === 'unsafe_default' && e.key === 'privacyTermsLinePublic'));

  const withStripe = validateHubEnv({
    ...baseEnv,
    STRIPE_SECRET_KEY: 'sk_live_1234567890',
    STRIPE_WEBHOOK_SECRET: 'whsec_live1234567890',
  });
  assert.equal(withStripe.ok, false);
  assert.ok(withStripe.errors.some((e) => e.code === 'unsafe_default' && e.key === 'stripePaymentEnabled'));
});
