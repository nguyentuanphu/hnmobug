import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { memoryStore } from './memory-store.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { accountHash, upsertVerifiedAccount, verifyGoogleIdToken } from '../netlify/lib/accounts.mts';

test('upsertVerifiedAccount binds Google sub immutably and rejects silent sub-mismatch takeover', async () => {
  const store = memoryStore();
  useStoreForTests(store);
  const env = {
    ACCOUNT_HASH_SALT: '0123456789abcdef0123456789abcdef',
    ACCOUNT_PII_SECRET: 'fedcba9876543210fedcba9876543210',
  } as unknown as NodeJS.ProcessEnv;

  try {
    const first = await upsertVerifiedAccount(
      store,
      { email: 'player@example.com', method: 'google', googleSub: 'google-sub-A', ip: '203.0.113.1' },
      new Date('2026-12-29T10:00:00Z'),
      env,
    );
    assert.ok(first.googleSubHash);

    const sameSub = await upsertVerifiedAccount(
      store,
      { email: 'player@example.com', method: 'google', googleSub: 'google-sub-A', ip: '203.0.113.2' },
      new Date('2026-12-29T10:05:00Z'),
      env,
    );
    assert.equal(sameSub.id, first.id);

    await assert.rejects(
      () =>
        upsertVerifiedAccount(
          store,
          { email: 'player@example.com', method: 'google', googleSub: 'google-sub-B', ip: '203.0.113.3' },
          new Date('2026-12-29T10:10:00Z'),
          env,
        ),
      /google_sub_mismatch/,
    );
  } finally {
    useStoreForTests(null);
  }
});

test('verifyGoogleIdToken rejects unverified email, tampered aud/iss, replayed/wrong nonce, and expired/future tokens', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'kid-1', use: 'sig', alg: 'RS256' };
  const now = new Date('2026-12-29T12:00:00Z');
  const nowSec = Math.floor(now.getTime() / 1000);
  const nonce = 'nonce-abc';
  const env = {
    ACCOUNT_HASH_SALT: '0123456789abcdef0123456789abcdef',
    ACCOUNT_PII_SECRET: 'fedcba9876543210fedcba9876543210',
  } as unknown as NodeJS.ProcessEnv;
  const nonceHash = accountHash('nonce', nonce, env);

  const signToken = (claims: Record<string, unknown>) => {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'kid-1' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const sig = cryptoSign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
    return `${h}.${p}.${sig}`;
  };
  const mockFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  const base = {
    iss: 'https://accounts.google.com',
    aud: 'client-123',
    email_verified: true,
    sub: 'sub-1',
    email: 'player@example.com',
    nonce,
    iat: nowSec,
    exp: nowSec + 300,
  };

  assert.ok(await verifyGoogleIdToken(signToken(base), 'client-123', nonceHash, mockFetch, now, env));
  assert.equal(await verifyGoogleIdToken(signToken({ ...base, email_verified: false }), 'client-123', nonceHash, mockFetch, now, env), null);
  assert.equal(await verifyGoogleIdToken(signToken({ ...base, aud: 'evil-client' }), 'client-123', nonceHash, mockFetch, now, env), null);
  assert.equal(await verifyGoogleIdToken(signToken({ ...base, iss: 'https://evil.example' }), 'client-123', nonceHash, mockFetch, now, env), null);
  assert.equal(await verifyGoogleIdToken(signToken({ ...base, nonce: 'wrong-nonce' }), 'client-123', nonceHash, mockFetch, now, env), null);
  assert.equal(await verifyGoogleIdToken(signToken({ ...base, exp: nowSec - 61 }), 'client-123', nonceHash, mockFetch, now, env), null);
  assert.equal(await verifyGoogleIdToken(signToken({ ...base, iat: nowSec + 61 }), 'client-123', nonceHash, mockFetch, now, env), null);
});
