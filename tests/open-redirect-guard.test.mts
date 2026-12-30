import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeNextPath } from '../netlify/lib/accounts.mts';
import { validateAdminCallbackUrl } from '../netlify/lib/admin-auth.mts';
import { validateHvrCallbackUrl } from '../netlify/lib/hvr-auth.mts';

test('sanitizeNextPath rejects protocol-relative, backslash, external, javascript:, and CR/LF open-redirect payloads', () => {
  const malicious = [
    '//evil.com',
    '/\\evil.com',
    '///evil.com',
    'https://evil.com/download',
    'http://evil.com/account',
    'javascript:alert(1)',
    '/download\r\nLocation: https://evil.com',
    '/download\nSet-Cookie: a=b',
    '/download\u0000',
    '/download\u007f',
    '/../account',
    '/unknown-route',
    '',
    null,
    123,
  ];
  for (const input of malicious) {
    assert.equal(sanitizeNextPath(input), null, `Expected null for ${String(input)}`);
  }

  assert.equal(sanitizeNextPath('/download'), '/download');
  assert.equal(sanitizeNextPath('/downloads/?os=windows'), '/downloads/?os=windows');
  assert.equal(sanitizeNextPath('/account?confirm=1'), '/account?confirm=1');
  assert.equal(sanitizeNextPath('/demo/en/'), '/demo/en/');
});

test('validateAdminCallbackUrl and validateHvrCallbackUrl reject open-redirect, credential, and CR/LF inputs', () => {
  const badCallbacks = [
    'http://evil.com/auth/google/callback',
    'http://127.0.0.1.evil.com/auth/google/callback',
    'https://user:pass@panel.example.com/auth/google/callback',
    'https://panel.example.com/auth/google/callback?next=https://evil.com',
    'https://panel.example.com/auth/google/callback#frag',
    'https://panel.example.com/auth/google/callback\r\nX-Test: 1',
    'javascript:alert(1)',
    'https://169.254.169.254/auth/google/callback',
    'https://10.0.0.1/auth/google/callback',
  ];
  for (const cb of badCallbacks) {
    assert.equal(validateAdminCallbackUrl(cb), null, `Admin callback should reject ${cb}`);
    assert.equal(validateHvrCallbackUrl(cb), null, `HVR callback should reject ${cb}`);
  }

  assert.equal(
    validateAdminCallbackUrl('http://127.0.0.1:5000/auth/google/callback'),
    'http://127.0.0.1:5000/auth/google/callback',
  );
  assert.equal(
    validateAdminCallbackUrl('https://panel.example.com/auth/google/callback'),
    'https://panel.example.com/auth/google/callback',
  );
  assert.equal(
    validateHvrCallbackUrl('http://127.0.0.1:5000/api/auth/google/callback'),
    'http://127.0.0.1:5000/api/auth/google/callback',
  );
  assert.equal(
    validateHvrCallbackUrl('https://hvr.example.com/api/auth/google/callback'),
    'https://hvr.example.com/api/auth/google/callback',
  );
});
