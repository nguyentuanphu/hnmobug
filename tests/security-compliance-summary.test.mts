import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSecurityCompliance,
  type SecurityComplianceConfig,
} from '../netlify/lib/security-compliance.mts';

const validProdConfig = (): SecurityComplianceConfig => ({
  mode: 'production',
  env: {
    HUB_CONSOLE_SECRET: 'a'.repeat(32),
    ACCOUNT_SESSION_SECRET: 'b'.repeat(32),
    ACCOUNT_HASH_SALT: 'c'.repeat(32),
    ACCOUNT_PII_SECRET: 'd'.repeat(32),
    LICENCE_KEY_SECRET: 'e'.repeat(32),
    UPDATE_TOKEN_SECRET: 'f'.repeat(32),
  },
  guards: {
    oauthSubBinding: true,
    ownerHostRbacBoundary: true,
    webhookReplayWindowSec: 300,
    noStoreAndNosniffHeaders: true,
    rateLimitMatrixEnabled: true,
    entitlementTokenSigning: true,
    i514PollSigningContract: true,
    sessionRevocationEnabled: true,
  },
});

test('evaluateSecurityCompliance returns ready: true for complete production posture', () => {
  const report = evaluateSecurityCompliance(validProdConfig());
  assert.equal(report.ready, true);
  assert.equal(report.failedCount, 0);
  assert.equal(report.passedCount, report.checks.length);
});

test('evaluateSecurityCompliance fails closed on missing secrets, test payments in prod, or disabled guards', () => {
  const missingSecret = validProdConfig();
  missingSecret.env = { ...missingSecret.env, ACCOUNT_PII_SECRET: 'too-short' };
  const r1 = evaluateSecurityCompliance(missingSecret);
  assert.equal(r1.ready, false);
  assert.ok(r1.checks.some((c) => c.id === 'secret:ACCOUNT_PII_SECRET' && !c.ok));

  const testPayProd = validProdConfig();
  testPayProd.env = { ...testPayProd.env, HNMO_ALLOW_TEST_PAYMENTS: '1' };
  const r2 = evaluateSecurityCompliance(testPayProd);
  assert.equal(r2.ready, false);
  assert.ok(r2.checks.some((c) => c.id === 'env:no_test_payments_in_prod' && !c.ok));

  const disabledGuard = validProdConfig();
  disabledGuard.guards.ownerHostRbacBoundary = false;
  disabledGuard.guards.webhookReplayWindowSec = 900;
  const r3 = evaluateSecurityCompliance(disabledGuard);
  assert.equal(r3.ready, false);
  assert.equal(r3.failedCount, 2);
});
