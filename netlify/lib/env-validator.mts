// HUB-110: Deterministic Hub startup env & safe-default validator.
// Never logs or echoes secret values in error messages.
import { isUnsafeNonLoopbackHost } from './directory.mts';
import { PRIVACY_TERMS_LINE_PUBLIC } from './i514-allowlist.mts';
import { stripeSettings } from './shop.mts';

export const MIN_SECRET_LENGTH = 32;

export const REQUIRED_SECRET_ENVS = ['LICENCE_KEY_SECRET', 'SESSION_SECRET'] as const;
export const OPTIONAL_SECRET_ENVS = [
  'ACCOUNT_SESSION_SECRET',
  'ACCOUNT_PII_SECRET',
  'UPDATE_TOKEN_SECRET',
] as const;
export const HTTPS_URL_ENVS = ['HUB_ORIGIN', 'RELEASE_STORAGE_URL', 'HVR_STORAGE_URL'] as const;

export type EnvValidationCode =
  | 'missing_secret'
  | 'weak_secret'
  | 'invalid_https_url'
  | 'unsafe_default';

export interface EnvValidationError {
  code: EnvValidationCode;
  key: string;
  message: string;
}

export interface EnvValidationResult {
  ok: boolean;
  errors: EnvValidationError[];
  safeDefaults: {
    enforceFeatureGates: boolean;
    stripePaymentEnabled: boolean;
    privacyTermsLinePublic: boolean;
  };
}

export interface ValidateHubEnvOptions {
  enforceFeatureGates?: boolean;
  privacyTermsLinePublic?: boolean;
}

function isValidHttpsBaseUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || !URL.canParse(trimmed)) return false;
  const u = new URL(trimmed);
  if (u.protocol !== 'https:' || u.username || u.password || u.hash) return false;
  return !isUnsafeNonLoopbackHost(u.hostname);
}

export function validateHubEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: ValidateHubEnvOptions = {},
): EnvValidationResult {
  const errors: EnvValidationError[] = [];

  for (const key of REQUIRED_SECRET_ENVS) {
    const val = (env[key] ?? '').trim();
    if (!val) {
      errors.push({ code: 'missing_secret', key, message: `${key} is required` });
    } else if (val.length < MIN_SECRET_LENGTH) {
      errors.push({ code: 'weak_secret', key, message: `${key} must be at least ${MIN_SECRET_LENGTH} characters` });
    }
  }

  for (const key of OPTIONAL_SECRET_ENVS) {
    const val = (env[key] ?? '').trim();
    if (val.length > 0 && val.length < MIN_SECRET_LENGTH) {
      errors.push({ code: 'weak_secret', key, message: `${key} must be at least ${MIN_SECRET_LENGTH} characters` });
    }
  }

  for (const key of HTTPS_URL_ENVS) {
    const val = (env[key] ?? '').trim();
    if (val.length > 0 && !isValidHttpsBaseUrl(val)) {
      errors.push({ code: 'invalid_https_url', key, message: `${key} must be a valid public https:// URL` });
    }
  }

  const enforceFeatureGates = options.enforceFeatureGates ?? false;
  const stripePaymentEnabled = stripeSettings(env) !== null;
  const privacyTermsLinePublic = options.privacyTermsLinePublic ?? PRIVACY_TERMS_LINE_PUBLIC;

  if (enforceFeatureGates !== false) {
    errors.push({
      code: 'unsafe_default',
      key: 'enforceFeatureGates',
      message: 'enforceFeatureGates must default to false',
    });
  }
  if (stripePaymentEnabled !== false) {
    errors.push({
      code: 'unsafe_default',
      key: 'stripePaymentEnabled',
      message: 'stripePaymentEnabled must remain false by default',
    });
  }
  if (privacyTermsLinePublic !== false) {
    errors.push({
      code: 'unsafe_default',
      key: 'privacyTermsLinePublic',
      message: 'privacyTermsLinePublic must remain false until owner approval',
    });
  }

  return {
    ok: errors.length === 0,
    errors,
    safeDefaults: {
      enforceFeatureGates,
      stripePaymentEnabled,
      privacyTermsLinePublic,
    },
  };
}
