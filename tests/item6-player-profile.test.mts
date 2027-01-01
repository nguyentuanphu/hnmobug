import assert from 'node:assert/strict';
import test from 'node:test';
import { ACCOUNT_COOKIE, HOST_ACCOUNT_AUDIENCE, signAccountValue } from '../netlify/lib/accounts.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { PLAYER_PROFILE_CONFIG_KEY } from '../netlify/lib/player-profile.mts';
import playerProfileFn from '../netlify/functions/player-profile.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.ACCOUNT_SESSION_SECRET ??= 'a'.repeat(40);
const DAY = 86400_000;
const CTX = { ip: '198.51.100.77' };

test('Item 6: HNMO player profile defaults OFF, hides email/IP in public responses, and deletes all data on erasure', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  // Default OFF -> fails closed
  const offRes = await playerProfileFn(new Request('https://hub.example/api/player-profile/hero_one'), CTX);
  assert.equal(offRes.status, 403);

  // Enable config
  await store.setJSON(PLAYER_PROFILE_CONFIG_KEY, { enabled: true, updatedAtUtc: new Date().toISOString() });

  // Seed verified account + session
  await store.setJSON('accounts/acc-1', { id: 'acc-1', email: 'secret@example.com', verified: true, createdAt: '2026-12-30T00:00:00Z' });
  await store.setJSON('account-sessions/sess-1', {
    id: 'sess-1',
    accountId: 'acc-1',
    createdAt: '2026-12-30T00:00:00Z',
    expiresAt: new Date(Date.now() + 7 * DAY).toISOString(),
  });
  const accCookie = `${ACCOUNT_COOKIE}=${signAccountValue({
    aid: 'acc-1',
    sid: 'sess-1',
    exp: Date.now() + 7 * DAY,
    aud: HOST_ACCOUNT_AUDIENCE,
  })}`;

  const createRes = await playerProfileFn(
    new Request('https://hub.example/api/player-profile', {
      method: 'POST',
      headers: { Cookie: accCookie, Origin: 'https://hub.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: 'hero_one',
        visibility: 'public',
        serverName: 'Valiant S6',
        serverCode: 'valiant',
        season: 's6',
        badges: ['first_reset'],
      }),
    }),
    CTX,
  );
  assert.equal(createRes.status, 200);

  // Public JSON & HTML must NEVER leak email or IP
  const pubRes = await playerProfileFn(new Request('https://hub.example/api/player-profile/hero_one'), CTX);
  assert.equal(pubRes.status, 200);
  const pubText = await pubRes.text();
  assert.equal(pubText.includes('secret@example.com'), false);
  assert.equal(pubText.includes('198.51.100.77'), false);

  const htmlRes = await playerProfileFn(new Request('https://hub.example/p/hero_one'), CTX);
  assert.equal(htmlRes.status, 200);
  const htmlText = await htmlRes.text();
  assert.equal(htmlText.includes('secret@example.com'), false);
  assert.equal(htmlText.includes('198.51.100.77'), false);
  assert.ok(htmlText.includes('Cosmetic showcase only'));
  assert.ok(htmlText.includes('Your email and IP address are kept privately until you delete this profile.'));
  assert.ok(htmlText.includes('Email và địa chỉ IP của bạn được giữ riêng tư cho đến khi bạn xóa hồ sơ này.'));

  // Self-service erasure deletes profile, email, and IP permanently
  const delRes = await playerProfileFn(
    new Request('https://hub.example/api/player-profile/me', {
      method: 'DELETE',
      headers: { Cookie: accCookie, Origin: 'https://hub.example' },
    }),
    CTX,
  );
  assert.equal(delRes.status, 200);
  const afterDel = await playerProfileFn(new Request('https://hub.example/api/player-profile/hero_one'), CTX);
  assert.equal(afterDel.status, 404);
  const afterDelMe = await playerProfileFn(
    new Request('https://hub.example/api/player-profile/me', {
      headers: { Cookie: accCookie },
    }),
    CTX,
  );
  assert.equal(afterDelMe.status, 404);
  assert.equal(await store.get('player-profiles/hero_one', { type: 'json' }), null);
  assert.equal(await store.get('player-profile-accounts/acc-1', { type: 'text' }), null);
});
