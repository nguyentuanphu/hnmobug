// Server-side Cloudflare Turnstile verification with single-use token replay guard (design-i122 §1.3).
// Fail-closed: missing TURNSTILE_SECRET_KEY or failed verification rejects with bot-check-failed.
import { createHash } from 'node:crypto';
import type { Store } from './hub.mts';

export type TurnstileAction = 'auth_email' | 'auth_google' | 'trial_claim' | 'server_vote';

/** The action the sign-in widget is rendered with (`data-action`): one widget serves both Google and email sign-in. */
export const SIGN_IN_WIDGET_ACTION = 'hub_auth';

const acceptedActions = (expected: TurnstileAction): readonly string[] =>
  expected === 'auth_email' || expected === 'auth_google' ? [expected, SIGN_IN_WIDGET_ACTION] : [expected];

export interface TurnstileVerification {
  ok: boolean;
  reason?: string;
}

export type TurnstileVerifier = (input: {
  secret: string;
  token: string;
  remoteIp: string;
}) => Promise<{ success?: boolean; action?: string; hostname?: string; challenge_ts?: string }>;

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MAX_AGE_MS = 5 * 60_000;

let testVerifier: TurnstileVerifier | null = null;

export const useTurnstileVerifierForTests = (verifier: TurnstileVerifier | null): void => {
  testVerifier = verifier;
};

export const turnstileSiteKey = (env: NodeJS.ProcessEnv = process.env): string =>
  (env.TURNSTILE_SITE_KEY || '').trim();

const normalizeHostname = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase().replace(/:\d+$/, '');
};

export async function verifyTurnstile(
  store: Store,
  token: unknown,
  expectedAction: TurnstileAction,
  expectedHostname: string,
  remoteIp: string,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<TurnstileVerification> {
  const secret = (env.TURNSTILE_SECRET_KEY || '').trim();
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (secret.length < 10 || cleanToken.length < 10 || cleanToken.length > 4096) {
    return { ok: false, reason: 'bot-check-failed' };
  }

  let verdict: { success?: boolean; action?: string; hostname?: string; challenge_ts?: string } | null = null;
  try {
    if (testVerifier) {
      verdict = await testVerifier({ secret, token: cleanToken, remoteIp });
    } else {
      const form = new URLSearchParams({
        secret,
        response: cleanToken,
        ...(remoteIp ? { remoteip: remoteIp } : {}),
      });
      const res = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return { ok: false, reason: 'bot-check-failed' };
      verdict = (await res.json()) as { success?: boolean; action?: string; hostname?: string; challenge_ts?: string };
    }
  } catch {
    return { ok: false, reason: 'bot-check-failed' };
  }

  if (!verdict || verdict.success !== true) return { ok: false, reason: 'bot-check-failed' };
  if (!acceptedActions(expectedAction).includes(verdict.action ?? '')) return { ok: false, reason: 'bot-check-failed' };

  const expectedHost = normalizeHostname(expectedHostname);
  const actualHost = normalizeHostname(verdict.hostname);
  if (!expectedHost || !actualHost || expectedHost !== actualHost) {
    return { ok: false, reason: 'bot-check-failed' };
  }

  if (verdict.challenge_ts) {
    const solvedMs = Date.parse(verdict.challenge_ts);
    if (Number.isNaN(solvedMs) || Math.abs(now.getTime() - solvedMs) > MAX_AGE_MS) {
      return { ok: false, reason: 'bot-check-failed' };
    }
  }

  const digest = createHash('sha256').update(cleanToken).digest('hex');
  const spent = await store.setJSON(
    `turnstile-used/${digest}`,
    { at: now.toISOString(), action: expectedAction },
    { onlyIfNew: true },
  );
  if (spent.modified === false) return { ok: false, reason: 'bot-check-failed' };
  return { ok: true };
}
