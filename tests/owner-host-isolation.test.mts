// HUB-110-OWNER-HOST-ISOLATION: Strict domain/audience separation between Host account sessions (hnmo_account / Bearer)
// and Hub Owner Console sessions (hnmo_session / hnmo_device), even when using the same Gmail or shared SESSION_SECRET.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import accountFn from '../netlify/functions/account-portal.mts';
import consoleFn from '../netlify/functions/console.mts';
import {
  createSession,
  HOST_ACCOUNT_AUDIENCE,
  readAccountToken,
  signAccountValue,
  upsertVerifiedAccount,
} from '../netlify/lib/accounts.mts';
import { hashPassword, OWNER_CONSOLE_AUDIENCE, sign, totpCode, unsign } from '../netlify/lib/auth.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { issueConsoleCanaryStepUpToken } from '../netlify/lib/step-up.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.ACCOUNT_SESSION_SECRET ??= '8f3a9c12e4b701d5a6e92c4f8b1037d2a9c4e6f8';
process.env.ACCOUNT_PII_SECRET ??= '7e2b8d14f5c903a6b7e81d3f9c2048e5b1d3f7a9';
process.env.ACCOUNT_HASH_SALT ??= '6d1c7e25a4b802f9c3d71e4a8f3059b6c2e4a8d0';
process.env.HNMO_ACCOUNTS_SECRET ??= 'x'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');

test('HUB-110-OWNER-HOST-ISOLATION: same-Gmail Host session/bearer never authenticates to Console and Owner session never authenticates as Host', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  const prevAcctSecret = process.env.ACCOUNT_SESSION_SECRET;
  process.env.ACCOUNT_SESSION_SECRET = '8f3a9c12e4b701d5a6e92c4f8b1037d2a9c4e6f8';
  t.after(() => {
    useStoreForTests(null);
    if (prevAcctSecret === undefined) delete process.env.ACCOUNT_SESSION_SECRET;
    else process.env.ACCOUNT_SESSION_SECRET = prevAcctSecret;
  });

  // 1. Owner logs into Console -> gets hnmo_session & hnmo_device with aud: 'hnmo-owner-console'
  const base = `https://hnmo.au/c/${process.env.CONSOLE_SLUG}/api/`;
  const loginRes = await consoleFn(new Request(base + 'login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Console': '1' },
    body: JSON.stringify({
      password: 'correct horse battery',
      code: totpCode(process.env.CONSOLE_TOTP_SECRET!, Math.floor(Date.now() / 30_000)),
    }),
  }), { ip: '198.51.100.5' });
  assert.equal(loginRes.status, 200);
  const ownerCookies = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]);
  const ownerSessionVal = decodeURIComponent(ownerCookies.find((c) => c.startsWith('hnmo_session='))!.split('=')[1]);
  const decodedOwner = unsign<{ aud?: string; d?: string }>(ownerSessionVal);
  assert.equal(decodedOwner?.aud, OWNER_CONSOLE_AUDIENCE);

  // 2. Same owner Gmail creates a Host account + Host session (aud: 'hnmo-host-account')
  const account = await upsertVerifiedAccount(store, {
    email: 'owner.same.gmail@example.com',
    displayName: 'Owner As Host',
    method: 'google',
    googleSub: 'google-sub-owner-123',
    ip: '198.51.100.9',
  });
  const hostSess = await createSession(store, account.id, 'web', '198.51.100.9');
  const hostTokenInfo = readAccountToken(new Request('https://hnmo.au/api/account/me', {
    headers: { cookie: `hnmo_account=${hostSess.cookieValue}` },
  }));
  assert.ok(hostTokenInfo);

  // 3. Host cookie, Host Bearer token, and Host token stuffed into hnmo_session MUST ALL fail 401 on Console!
  const replayHostCookie = await consoleFn(new Request(base + 'state', {
    headers: { 'X-Console': '1', cookie: `hnmo_account=${hostSess.cookieValue}` },
  }), { ip: '198.51.100.9' });
  assert.equal(replayHostCookie.status, 401);

  const replayHostBearer = await consoleFn(new Request(base + 'state', {
    headers: { 'X-Console': '1', Authorization: `Bearer ${hostSess.bearerToken}` },
  }), { ip: '198.51.100.9' });
  assert.equal(replayHostBearer.status, 401);

  const stuffedHostIntoConsoleCookie = await consoleFn(new Request(base + 'state', {
    headers: { 'X-Console': '1', cookie: `hnmo_session=${hostSess.cookieValue}; hnmo_device=${hostSess.cookieValue}` },
  }), { ip: '198.51.100.9' });
  assert.equal(stuffedHostIntoConsoleCookie.status, 401);

  // Even a forged token signed with SESSION_SECRET carrying wrong aud or Host sid/aid must fail 401
  const wrongAudToken = sign({ exp: Date.now() + 60_000, d: decodedOwner!.d, aud: HOST_ACCOUNT_AUDIENCE });
  const wrongAudRes = await consoleFn(new Request(base + 'state', {
    headers: { 'X-Console': '1', cookie: `hnmo_session=${wrongAudToken}; hnmo_device=${wrongAudToken}` },
  }), { ip: '198.51.100.9' });
  assert.equal(wrongAudRes.status, 401);

  // 4. Owner Console cookie stuffed into hnmo_account or Bearer MUST fail Host auth
  const ownerAsHostRes = await accountFn(new Request('https://hnmo.au/api/account/me', {
    headers: { cookie: `hnmo_account=${ownerSessionVal}` },
  }));
  assert.equal(ownerAsHostRes.status, 200);
  assert.equal(((await ownerAsHostRes.json()) as { signedIn: boolean }).signedIn, false);

  const wrongAudAccountToken = signAccountValue({ sid: hostSess.session.id, aid: account.id, aud: OWNER_CONSOLE_AUDIENCE, exp: Date.now() + 60_000 });
  assert.equal(
    readAccountToken(new Request('https://hnmo.au/api/account/me', { headers: { Authorization: `Bearer ${wrongAudAccountToken}` } })),
    null,
  );

  // 5. Cross-role stepUpToken replay fails closed (backup-restore token cannot move host machine; machine-move cannot restore backup)
  const backupStep = await issueConsoleCanaryStepUpToken(store, decodedOwner!.d!, 'backup-restore', 'a'.repeat(64));
  const crossStepRes = await accountFn(new Request('https://hnmo.au/api/account/confirm-computer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', cookie: `hnmo_account=${hostSess.cookieValue}` },
    body: JSON.stringify({ ref: 'b'.repeat(32), stepUpToken: backupStep.stepUpToken }),
  }));
  assert.equal(crossStepRes.status, 403);
  assert.equal(((await crossStepRes.json()) as { error: string }).error, 'step-up-invalid');

  // 6. Revoking/deleting Host session leaves Owner Console session completely unaffected
  await store.delete(`account-sessions/${hostSess.session.id}`);
  const ownerStillValid = await consoleFn(new Request(base + 'state', {
    headers: { 'X-Console': '1', cookie: ownerCookies.join('; ') },
  }), { ip: '198.51.100.5' });
  assert.equal(ownerStillValid.status, 200);
});
