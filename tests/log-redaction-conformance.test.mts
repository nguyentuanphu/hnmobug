import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatSafeLog, redactLogString, redactLogValue } from '../netlify/lib/log-redactor.mts';

test('redactLogString scrubs Stripe keys, Bearer/JWT tokens, cookies, OAuth codes, and emails', () => {
  const raw = [
    'stripe=sk_live_abcdefghijklmnop',
    'wh=whsec_1234567890abcdef',
    'auth=Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.signature12345',
    'jwt=eyJhbGciOiJSUzI1NiJ9.eyJlbWFpbCI6ImFAYS5jbyJ9.abcdef123456',
    'cookie: hnmo_session=secret-cookie-val; path=/',
    'callback?code=oauth_code_123&code_verifier=verifier_xyz',
    'user=player.one@example.com',
  ].join(' ');

  const scrubbed = redactLogString(raw);
  assert.equal(scrubbed.includes('sk_live_'), false);
  assert.equal(scrubbed.includes('whsec_'), false);
  assert.equal(scrubbed.includes('eyJ'), false);
  assert.equal(scrubbed.includes('secret-cookie-val'), false);
  assert.equal(scrubbed.includes('oauth_code_123'), false);
  assert.equal(scrubbed.includes('verifier_xyz'), false);
  assert.equal(scrubbed.includes('player.one@example.com'), false);
});

test('redactLogValue and formatSafeLog scrub nested objects, Error messages, and sensitive keys', () => {
  const err = new Error('Failed for alice@example.com with Bearer tok_secret_123');
  const line = formatSafeLog('auth_error', {
    error: err,
    headers: { authorization: 'Bearer abc', 'x-hub-key': 'secret-hub-key' },
    nested: { email: 'bob@example.org', note: 'hnmo_account=cookie123' },
  });

  assert.equal(line.includes('alice@example.com'), false);
  assert.equal(line.includes('bob@example.org'), false);
  assert.equal(line.includes('tok_secret_123'), false);
  assert.equal(line.includes('secret-hub-key'), false);
  assert.equal(line.includes('cookie123'), false);

  const circular: Record<string, unknown> = { ok: true };
  circular.self = circular;
  const safeCircular = redactLogValue(circular) as Record<string, unknown>;
  assert.equal(safeCircular.self, '[CIRCULAR]');
});
