import assert from 'node:assert/strict';
import test from 'node:test';
import { ACCOUNT_COOKIE, HOST_ACCOUNT_AUDIENCE, signAccountValue } from '../netlify/lib/accounts.mts';
import { sign, SESSION_DAYS } from '../netlify/lib/auth.mts';
import { ensureLicenceKey, useStoreForTests } from '../netlify/lib/hub.mts';
import { REFERRAL_TIMEGATE_CONFIG_KEY } from '../netlify/lib/referral-timegate-entitlement.mts';
import { defaultOwnerSwitchRegistryState, updateOwnerSwitchRegistryCas } from '../netlify/lib/owner-switch-registry.mts';
import consoleFn from '../netlify/functions/console.mts';
import encyclopediaFn from '../netlify/functions/encyclopedia.mts';
import studioPackFn from '../netlify/functions/studio-signed-pack.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.ACCOUNT_SESSION_SECRET ??= 'a'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
const SLUG = process.env.CONSOLE_SLUG;
const CTX = { ip: '203.0.113.15' };
const DAY = 86400_000;

test('Item 3 (Hub): console signs Map Studio pack and /api/studio-signed-pack serves it', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  await store.setJSON('devices/mine', { id: 'mine', name: 'owner', added: '', lastSeen: '' });
  const cookie =
    'hnmo_device=' + sign({ exp: Date.now() + 365 * DAY, d: 'mine' }) +
    '; hnmo_session=' + sign({ exp: Date.now() + SESSION_DAYS * DAY, d: 'mine' });

  const hostId = '0123456789abcdef';
  await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, {
    featureId: 'referral:host-program',
    enabled: true,
    minDistinctDays: 3,
    minActiveUptimeHours: 6,
    minRealHumanLogins: 1,
    qualificationWindowDays: 14,
    monthlyCap: 10,
    revokedReferrerHashes: [],
    revokedMachineIds: [],
    revision: 1,
    updatedAtUtc: new Date().toISOString(),
  });

  const prevPub = process.env.STUDIO_SIGNER_PUBLIC_KEY_PEM;
  t.after(() => {
    if (prevPub === undefined) delete process.env.STUDIO_SIGNER_PUBLIC_KEY_PEM;
    else process.env.STUDIO_SIGNER_PUBLIC_KEY_PEM = prevPub;
  });

  const signRes = await consoleFn(
    new Request(`https://hub.example/c/${SLUG}/api/studio-signed-pack`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Console': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'map',
        input: {
          hostId,
          realmKey: 'valiant',
          seasonCode: 's6',
          tier: 'tier_2_map_studio',
          mapId: 0,
          presetId: 'lorencia-safe',
          revision: 1,
          expiresAtUtc: new Date(Date.now() + 7 * DAY).toISOString(),
          tileOverrides: [{ x1: 120, y1: 120, x2: 125, y2: 125, flag: 'safezone' }],
          objectOverrides: [],
        },
      }),
    }),
    CTX,
  );
  assert.equal(signRes.status, 200);
  const licKey = await ensureLicenceKey(store);
  process.env.STUDIO_SIGNER_PUBLIC_KEY_PEM = licKey.publicPem;

  const reg = updateOwnerSwitchRegistryCas({
    current: defaultOwnerSwitchRegistryState(),
    expectedRevision: 0,
    updates: { 'map-studio:enabled': true },
  });
  assert.equal(reg.ok, true);
  if (!reg.ok) return;
  await store.setJSON('config/owner-switch-registry-v1', reg.state);
  await store.setJSON('host-links/' + hostId, {
    machine: hostId,
    legacyMachine: null,
    folder: 'valiant',
    accountId: 'acc-host-1',
    rev: 1,
    active: true,
    purpose: 'account',
  });
  await store.setJSON('accounts/acc-host-1', { id: 'acc-host-1', email: 'host@example.com', verified: true, createdAt: '2026-12-30T00:00:00Z' });
  await store.setJSON('account-sessions/sess-host-1', {
    id: 'sess-host-1',
    accountId: 'acc-host-1',
    aud: HOST_ACCOUNT_AUDIENCE,
    expiresAt: new Date(Date.now() + DAY).toISOString(),
    createdAt: new Date().toISOString(),
  });
  const hostCookie = `${ACCOUNT_COOKIE}=${signAccountValue({
    sid: 'sess-host-1',
    aid: 'acc-host-1',
    aud: HOST_ACCOUNT_AUDIENCE,
    exp: Date.now() + DAY,
  })}`;

  const getRes = await studioPackFn(
    new Request(`https://hub.example/api/studio-signed-pack?hostId=${hostId}&kind=map`, {
      headers: { Cookie: hostCookie },
    }),
  );
  assert.equal(getRes.status, 200, await getRes.clone().text());
  const envJson = (await getRes.json()) as { domain: string; signatureBase64Url: string };
  assert.equal(envJson.domain, 'HNMO-MAP-OVERRIDE-V1');
  assert.ok(envJson.signatureBase64Url.length > 20);
});

test('Item 7: per-server Encyclopedia (/api/encyclopedia/:code & /wiki/:code) stores and serves items, monsters, and maps', async (t) => {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const machine = 'abcdef0123456789';
  await store.setJSON('directory-codes/valiant', { code: 'valiant', machine, name: 'Valiant S6' });
  await store.setJSON('accounts/acc-1', { id: 'acc-1', email: 'host@example.com', verified: true, createdAt: '2026-12-30T00:00:00Z' });
  await store.setJSON('account-sessions/sess-1', {
    id: 'sess-1',
    accountId: 'acc-1',
    createdAt: '2026-12-30T00:00:00Z',
    expiresAt: new Date(Date.now() + 7 * DAY).toISOString(),
  });
  await store.setJSON(`host-links/${machine}`, { machine, accountId: 'acc-1', active: true, rev: 1, linkedAt: '2026-12-30T00:00:00Z' });

  const accCookie = `${ACCOUNT_COOKIE}=${signAccountValue({
    aid: 'acc-1',
    sid: 'sess-1',
    exp: Date.now() + 7 * DAY,
    aud: HOST_ACCOUNT_AUDIENCE,
  })}`;

  const postRes = await encyclopediaFn(
    new Request('https://hub.example/api/encyclopedia/valiant', {
      method: 'POST',
      headers: { Cookie: accCookie, Origin: 'https://hub.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverName: 'Valiant S6',
        season: 's6',
        maps: [{ id: 0, nameEn: 'Lorencia', nameVi: 'Lorencia', minLevel: 1, safezone: true }],
        monsters: [{ id: 0, nameEn: 'Bull Fighter', nameVi: 'Ngưu Binh', level: 6, hp: 100, mapId: 0 }],
        items: [{ id: '0-0', nameEn: 'Kris', nameVi: 'Dao Găm Kris', category: 'weapon', levelReq: 1 }],
      }),
    }),
  );
  assert.equal(postRes.status, 200);

  const getRes = await encyclopediaFn(new Request('https://hub.example/api/encyclopedia/valiant?q=Bull'));
  assert.equal(getRes.status, 200);
  const data = (await getRes.json()) as { monsters: Array<{ nameEn: string }>; items: unknown[] };
  assert.equal(data.monsters.length, 1);
  assert.equal(data.monsters[0].nameEn, 'Bull Fighter');
  assert.equal(data.items.length, 0);

  const wikiRes = await encyclopediaFn(new Request('https://hub.example/wiki/valiant'));
  assert.equal(wikiRes.status, 200);
  const html = await wikiRes.text();
  assert.ok(html.includes('Lorencia'));
  assert.ok(html.includes('Ngưu Binh'));
});
