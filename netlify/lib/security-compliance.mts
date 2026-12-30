// Hub 1.1.0 security-posture & launch-readiness verifier (fail-closed in production).
export interface SecurityComplianceConfig {
  mode: 'production' | 'development';
  env: Readonly<Record<string, string | undefined>>;
  guards: {
    oauthSubBinding: boolean;
    ownerHostRbacBoundary: boolean;
    webhookReplayWindowSec: number;
    noStoreAndNosniffHeaders: boolean;
    rateLimitMatrixEnabled: boolean;
    entitlementTokenSigning: boolean;
    i514PollSigningContract: boolean;
    sessionRevocationEnabled: boolean;
  };
}

export interface SecurityInvariantCheck {
  id: string;
  ok: boolean;
  reason?: string;
}

export interface SecurityComplianceReport {
  ready: boolean;
  mode: 'production' | 'development';
  passedCount: number;
  failedCount: number;
  checks: SecurityInvariantCheck[];
}

const REQUIRED_PROD_SECRETS = [
  'HUB_CONSOLE_SECRET',
  'ACCOUNT_SESSION_SECRET',
  'ACCOUNT_HASH_SALT',
  'ACCOUNT_PII_SECRET',
  'LICENCE_KEY_SECRET',
  'UPDATE_TOKEN_SECRET',
] as const;

/**
 * Evaluates all Hub 1.1.0 security invariants and returns a deterministic fail-closed summary.
 * In `production` mode, any missing/short secret or disabled/misconfigured guard fails `ready: false`.
 */
export function evaluateSecurityCompliance(cfg: SecurityComplianceConfig): SecurityComplianceReport {
  const checks: SecurityInvariantCheck[] = [];

  for (const key of REQUIRED_PROD_SECRETS) {
    const val = (cfg.env[key] ?? '').trim();
    const ok = val.length >= 32;
    checks.push({
      id: `secret:${key}`,
      ok,
      ...(ok ? {} : { reason: 'missing_or_short_secret' }),
    });
  }

  const testPaymentsAllowed = cfg.env.HNMO_ALLOW_TEST_PAYMENTS === '1';
  checks.push({
    id: 'env:no_test_payments_in_prod',
    ok: cfg.mode !== 'production' || !testPaymentsAllowed,
    ...(cfg.mode === 'production' && testPaymentsAllowed ? { reason: 'test_payments_enabled_in_prod' } : {}),
  });

  const guardChecks: Array<[string, boolean, string]> = [
    ['guard:oauth_sub_binding', cfg.guards.oauthSubBinding === true, 'oauth_sub_binding_disabled'],
    ['guard:owner_host_rbac', cfg.guards.ownerHostRbacBoundary === true, 'owner_host_rbac_disabled'],
    [
      'guard:webhook_replay_window',
      Number.isFinite(cfg.guards.webhookReplayWindowSec) && cfg.guards.webhookReplayWindowSec > 0 && cfg.guards.webhookReplayWindowSec <= 300,
      'webhook_replay_window_out_of_bounds',
    ],
    ['guard:security_headers', cfg.guards.noStoreAndNosniffHeaders === true, 'security_headers_disabled'],
    ['guard:rate_limit_matrix', cfg.guards.rateLimitMatrixEnabled === true, 'rate_limit_matrix_disabled'],
    ['guard:entitlement_signing', cfg.guards.entitlementTokenSigning === true, 'entitlement_signing_disabled'],
    ['guard:i514_poll_contract', cfg.guards.i514PollSigningContract === true, 'i514_poll_contract_disabled'],
    ['guard:session_revocation', cfg.guards.sessionRevocationEnabled === true, 'session_revocation_disabled'],
  ];

  for (const [id, ok, reason] of guardChecks) {
    checks.push({ id, ok, ...(ok ? {} : { reason }) });
  }

  const failedCount = checks.filter((c) => !c.ok).length;
  return {
    ready: failedCount === 0,
    mode: cfg.mode,
    passedCount: checks.length - failedCount,
    failedCount,
    checks,
  };
}

export const securityComplianceSummary = {
  evaluateSecurityCompliance,
};
