// HUB-110-HEALTH-DIAGNOSTICS: /api/health and Owner Console diagnostics tests (auth guard + zero secret leakage).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import consoleFn from '../netlify/functions/console.mts';
import healthFn from '../netlify/functions/health.mts';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import { stagePilotRelease, startPilotRelease } from '../netlify/lib/canary-rollout.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey } from '../netlify/lib/keys.mts';
import { savePaymentPolicyWithAudit } from '../netlify/lib/payment-policy.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HNMO_ACCOUNTS_SECRET ??= 'x'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');

test('HUB-110-HEALTH-DIAGNOSTICS /api/health returns minimal ok payload with no-store & nosniff', async () => {
  const res = await healthFn(new Request('https://hnmo.au/api/health'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(await res.json(), { ok: true, service: 'hnmo-hub' });

  const postRes = await healthFn(new Request('https://hnmo.au/api/health', { method: 'POST' }));
  assert.equal(postRes.status, 405);
});

test('HUB-110-HEALTH-DIAGNOSTICS Console diagnostics requires owner auth and leaks zero secrets/keys/PII', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevSec = process.env.STRIPE_SECRET_KEY;
  const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
  const prevPub = process.env.STRIPE_PUBLISHABLE_KEY;
  process.env.STRIPE_SECRET_KEY = 'sk_live_secretdiag999';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_secretdiag888';
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_live_pubdiag777';
  t.after(() => {
    useStoreForTests(null);
    if (prevSec === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = prevSec;
    if (prevWh === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = prevWh;
    if (prevPub === undefined) delete process.env.STRIPE_PUBLISHABLE_KEY; else process.env.STRIPE_PUBLISHABLE_KEY = prevPub;
  });

  const base = `https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/`;

  // 1. Unauthenticated request MUST fail 401
  const unauthRes = await consoleFn(new Request(base + 'diagnostics', {
    headers: { 'X-Console': '1' },
  }), { ip: '198.51.100.5' });
  assert.equal(unauthRes.status, 401);

  // 2. Owner logs in
  const loginRes = await consoleFn(new Request(base + 'login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Console': '1' },
    body: JSON.stringify({
      password: 'correct horse battery',
      code: totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000)),
    }),
  }), { ip: '198.51.100.5' });
  assert.equal(loginRes.status, 200);
  const cookies = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

  // Seed signing key, enable Stripe policy, and start canary pilot
  await store.setJSON('keys/licence', makeLicenceKey());
  await savePaymentPolicyWithAudit(store, true, 'device-1');
  await stagePilotRelease(store, {
    tag: '1.1.0',
    manifestSha256: 'a'.repeat(64),
    signatureVerified: true,
    signatureKeyId: 'abcdef0123456789',
    testMachineIds: ['1111222233334444'],
    by: 'device-1',
  });
  await startPilotRelease(store, '1.1.0', 'device-1', new Date(), 1);

  const diagRes = await consoleFn(new Request(base + 'diagnostics', {
    headers: { 'X-Console': '1', cookie: cookies },
  }), { ip: '198.51.100.5' });
  assert.equal(diagRes.status, 200);
  const rawBody = await diagRes.text();
  assert.equal(rawBody.includes('secretdiag999'), false);
  assert.equal(rawBody.includes('secretdiag888'), false);
  assert.equal(rawBody.includes('pubdiag777'), false);
  assert.equal(rawBody.includes('BEGIN PRIVATE KEY'), false);

  const parsed = JSON.parse(rawBody) as {
    ok: boolean;
    diagnostics: {
      blobsReachable: boolean;
      signingKeyConfigured: boolean;
      stripeConfigured: boolean;
      stripePaymentEnabled: boolean;
      enforceFeatureGates: boolean;
      canaryActive: boolean;
    };
  };
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.diagnostics, {
    blobsReachable: true,
    signingKeyConfigured: true,
    stripeConfigured: true,
    stripePaymentEnabled: true,
    enforceFeatureGates: false,
    canaryActive: true,
  });
});
