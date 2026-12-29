// Structured log PII and secret redactor for Hub functions.
const SENSITIVE_KEY_RE = /^(?:authorization|cookie|set-cookie|x-hub-key|password|secret|token|access_token|refresh_token|id_token|client_secret|code|code_verifier|webhookkey|apikey|email)$/i;

const STRIPE_KEY_RE = /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|\bwhsec_[A-Za-z0-9]{10,}/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const SESSION_COOKIE_RE = /\b(hnmo_(?:session|account|console|relay|consent))=[^;\s,]+/gi;
const OAUTH_PARAM_RE = /\b(client_secret|code_verifier|refresh_token|access_token|id_token|code)=([^\s&]+)/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

/** Scrubs secrets, tokens, session cookies, and raw emails from a log string. */
export function redactLogString(input: string): string {
  return input
    .replace(STRIPE_KEY_RE, '[REDACTED_STRIPE_KEY]')
    .replace(BEARER_RE, 'Bearer [REDACTED_TOKEN]')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(SESSION_COOKIE_RE, '$1=[REDACTED_COOKIE]')
    .replace(OAUTH_PARAM_RE, '$1=[REDACTED_SECRET]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]');
}

/** Recursively scrubs secrets and PII from nested objects, arrays, and Error instances. */
export function redactLogValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactLogString(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 8) return '[TRUNCATED]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactLogString(value.message),
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactLogValue(item, depth + 1, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactLogValue(val, depth + 1, seen);
    }
  }
  return out;
}

/** Formats a structured JSON log line with all sensitive fields scrubbed. */
export function formatSafeLog(event: string, meta?: Record<string, unknown>): string {
  const payload = meta ? { event: redactLogString(event), ...(redactLogValue(meta) as Record<string, unknown>) } : { event: redactLogString(event) };
  return JSON.stringify(payload);
}
