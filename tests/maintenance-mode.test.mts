// HUB-110-MAINTENANCE-MODE: Read-only allowance, 503 + Retry-After on mutations, owner console bypass, and stepUpToken toggle tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import consoleFn from '../netlify/functions/console.mts';
import healthFn from '../netlify/functions/health.mts';
import latestFn from '../netlify/functions/latest.mts';
import { hashPassword, totpCode } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { maintenanceGate, readMaintenanceMode } from '../netlify/lib/maintenance-mode.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HNMO_ACCOUNTS_SECRET ??= 'x'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');

test('HUB-110-MAINTENANCE-MODE enforces stepUpToken toggle, allows read-only & Console bypass, and returns 503 + Retry-After on mutations', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  await store.setJSON('config/latest', { tag: '1.1.0', published: '2026-12-29T12:00:00.000Z', notes: 'Release', url: '' });

  const base = `https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/`;
  const loginRes = await consoleFn(new Request(base + 'login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Console': '1' },
    body: JSON.stringify({
      password: 'correct horse battery',
      code: totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000)),
    }),
  }), { ip: '198.51.100.5' });
  const cookies = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

  // 1. Toggle without stepUpToken MUST fail 403
  const noStep = await consoleFn(new Request(base + 'maintenance-mode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Console': '1', cookie: cookies },
    body: JSON.stringify({ enabled: true }),
  }), { ip: '198.51.100.5' });
  assert.equal(noStep.status, 403);

  // 2. Mint single-use stepUpToken and enable maintenance mode
  const stepRes = await consoleFn(new Request(base + 'maintenance-step-up', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Console': '1', cookie: cookies },
    body: JSON.stringify({ enabled: true }),
  }), { ip: '198.51.100.5' });
  const { stepUpToken } = (await stepRes.json()) as { stepUpToken: string };

  const enableRes = await consoleFn(new Request(base + 'maintenance-mode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Console': '1', cookie: cookies },
    body: JSON.stringify({ enabled: true, retryAfterSeconds: 600, stepUpToken }),
  }), { ip: '198.51.100.5' });
  assert.equal(enableRes.status, 200);
  assert.equal((await readMaintenanceMode(store)).enabled, true);

  // Replay of stepUpToken fails 403
  const replay = await consoleFn(new Request(base + 'maintenance-mode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Console': '1', cookie: cookies },
    body: JSON.stringify({ enabled: true, stepUpToken }),
  }), { ip: '198.51.100.5' });
  assert.equal(replay.status, 403);

  // 3. Read-only endpoints & Owner Console bypass remain allowed
  assert.equal(await maintenanceGate(store, new Request('https://hnmo.au/api/health')), null);
  assert.equal((await healthFn(new Request('https://hnmo.au/api/health'))).status, 200);
  assert.equal(await maintenanceGate(store, new Request('https://hnmo.au/api/directory')), null);
  assert.equal(await maintenanceGate(store, new Request('https://hnmo.au/api/latest')), null);
  assert.equal((await latestFn(new Request('https://hnmo.au/api/latest'))).status, 200);
  assert.equal(await maintenanceGate(store, new Request(base + 'state', { method: 'POST' })), null);

  // 4. Non-owner mutating routes fail gracefully with 503 + Retry-After + EN/VI notice
  for (const mutUrl of [
    'https://hnmo.au/api/licence-checkout',
    'https://hnmo.au/api/account/confirm-computer',
    'https://hnmo.au/api/directory',
  ]) {
    const blocked = await maintenanceGate(store, new Request(mutUrl, { method: 'POST' }));
    assert.ok(blocked);
    assert.equal(blocked.status, 503);
    assert.equal(blocked.headers.get('Retry-After'), '600');
    assert.equal(blocked.headers.get('X-Content-Type-Options'), 'nosniff');
    const body = (await blocked.json()) as { error: string; retryAfterSeconds: number; notice: { en: string; vi: string } };
    assert.equal(body.error, 'maintenance_mode');
    assert.equal(body.retryAfterSeconds, 600);
    assert.ok(body.notice.en.length > 0 && body.notice.vi.length > 0);
  }
});
