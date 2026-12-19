import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sign as signConsoleSession } from '../netlify/lib/auth.mts';
import { createSession, upsertVerifiedAccount } from '../netlify/lib/accounts.mts';
import { MACOS_COMING_SOON_MESSAGE } from '../netlify/lib/download-policy.mts';
import { verifyUpdateToken } from '../netlify/lib/hub.mts';
import { effectiveMacosTag, hasCurrentMacos, normalizeLatest, PURGE_PENDING_KEY } from '../netlify/lib/latest-state.mts';
import { verifyRelease } from '../netlify/lib/release-check.mts';
import { resolveManifest } from '../netlify/lib/updates.mts';
import consoleFn from '../netlify/functions/console.mts';
import latestFn from '../netlify/functions/latest.mts';
import updateCheckFn from '../netlify/functions/update-check.mts';
import { handleUpdateFile } from '../netlify/functions/update-file.mts';
import {
  BASE,
  KEY,
  NOW,
  latest,
  makeTestReleaseKey,
  manifestOf,
  send,
  setup,
  sha,
  signed,
  signManifestBytes,
  type Fixture,
} from './release-fixtures.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.UPDATE_TOKEN_SECRET ??= 'u'.repeat(40);

const SLUG = process.env.CONSOLE_SLUG!;
const CTX = { ip: '203.0.113.88' };
const MACHINE = '8e5abdd396d53501';

async function ownerPost(s: Fixture) {
  await s.store.setJSON('devices/owner-gate', { id: 'owner-gate' });
  const cookie = 'hnmo_session=' + signConsoleSession({ d: 'owner-gate', exp: Date.now() + 60_000 });
  return (action: string, body: unknown) =>
    consoleFn(
      new Request(`https://hub.example/c/${SLUG}/api/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Console': '1' },
        body: JSON.stringify(body),
      }),
      CTX,
    );
}

async function hostAccountCookie(s: Fixture): Promise<string> {
  const account = await upsertVerifiedAccount(s.store, { email: 'macgate@example.com', method: 'email' });
  const { cookieValue } = await createSession(s.store, account.id, 'web', CTX.ip);
  return `hnmo_account=${encodeURIComponent(cookieValue)}`;
}

const checkUpdate = (target?: string) =>
  updateCheckFn(
    new Request('https://hub.example/api/update-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE, buildStamp: 'HNMO-gate', ...(target ? { target } : {}) }),
    }),
    CTX,
  );

// ---------------------------------------------------------------------------
// F1: Never infer that macOS is ready
// ---------------------------------------------------------------------------

test('F1: effectiveMacosTag and endpoints distinguish legacy, missing field, malformed, never published, and missing/storage-error artifacts', async (t) => {
  // 1. Legacy <= 1.0.7 record lacking macosTag falls back ONLY when uncorrupted and <= 1.0.7.
  assert.equal(effectiveMacosTag({ tag: '1.0.7' }), '1.0.7');
  assert.equal(hasCurrentMacos({ tag: '1.0.7' }), true);
  assert.equal(effectiveMacosTag({ tag: '1.0.6' }), '1.0.6');

  // 2. Missing macosTag on > 1.0.7 NEVER infers latest.tag; uses previous verified history if present, else null.
  assert.equal(effectiveMacosTag({ tag: '1.0.8' }), null);
  assert.equal(hasCurrentMacos({ tag: '1.0.8' }), false);
  assert.equal(
    effectiveMacosTag({ tag: '1.0.8', macosHistory: [{ tag: '1.0.7', published: '2026-12-16T00:00:00Z' }] }),
    '1.0.7',
  );
  assert.equal(
    hasCurrentMacos({ tag: '1.0.8', macosHistory: [{ tag: '1.0.7', published: '2026-12-16T00:00:00Z' }] }),
    false,
  );

  // 3. Malformed macosTag NEVER infers latest.tag (even on <= 1.0.7!) and never exceeds tag.
  for (const raw of [
    { tag: '1.0.7', macosTag: 'bad-tag' },
    { tag: '1.0.7', macosTag: 123 },
    { tag: '1.0.7', macosTag: null },
    { tag: '1.0.8', macosTag: 'v1.0.8' },
    { tag: '1.0.8', macosTag: '1.0.9' },
  ]) {
    const normalized = normalizeLatest(raw);
    assert.equal(effectiveMacosTag(normalized), null, `normalized malformed: ${JSON.stringify(raw)}`);
    assert.equal(hasCurrentMacos(normalized), false);
    // Also guard direct unnormalized calls.
    assert.equal(effectiveMacosTag(raw as never), null, `raw malformed: ${JSON.stringify(raw)}`);
  }
  const malformedWithPrior = normalizeLatest({
    tag: '1.0.8',
    macosTag: 'bad-tag',
    macosHistory: [{ tag: '1.0.7', published: '2026-12-16T00:00:00Z' }],
  });
  assert.equal(effectiveMacosTag(malformedWithPrior), '1.0.7');
  assert.equal(hasCurrentMacos(malformedWithPrior), false);

  // 4. Never published (macosTag === '') -> null everywhere.
  assert.equal(effectiveMacosTag({ tag: '1.0.7', macosTag: '' }), null);
  assert.equal(effectiveMacosTag({ tag: '1.0.8', macosTag: '', macosHistory: [{ tag: '1.0.7', published: 'p' }] }), null);
  assert.equal(hasCurrentMacos({ tag: '1.0.8', macosTag: '' }), false);

  // 5. Endpoint checks across missing field, malformed, never published, and legacy states.
  const s = setup(t);
  const relKey = await s.seedReleaseKey();
  s.stageSignedPerOs('1.0.7', relKey);
  s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });

  // 5a. Missing macosTag on 1.0.8 without history -> macOS blocked & 404 none (never 1.0.8).
  await s.store.setJSON('config/latest', { tag: '1.0.8', url: '', notes: '', published: '2026-12-18T00:00:00Z' });
  const dlMissing = await latestFn(new Request('https://hub.example/download?os=macos'));
  assert.equal(dlMissing.status, 503);
  assert.match(await dlMissing.text(), new RegExp(MACOS_COMING_SOON_MESSAGE));
  assert.equal((await latestFn(new Request('https://hub.example/api/latest?target=macos'))).status, 404);
  assert.equal((await checkUpdate('macos')).status, 404);
  const stMissing = (await (await latestFn(new Request('https://hub.example/api/download-status'))).json()) as Record<string, unknown>;
  assert.equal(stMissing.macos, false);
  assert.equal(stMissing.macosComingSoon, true);
  assert.equal(stMissing.macosTag, null);

  // 5b. Missing macosTag on 1.0.8 WITH verified history -> offers previous verified 1.0.7 (never 1.0.8).
  await s.store.setJSON('config/latest', {
    tag: '1.0.8',
    url: '',
    notes: '',
    published: '2026-12-18T00:00:00Z',
    macosHistory: [{ tag: '1.0.7', published: '2026-12-16T00:00:00Z' }],
  });
  const macUpPrev = await checkUpdate('macos');
  assert.equal(macUpPrev.status, 200);
  assert.equal(((await macUpPrev.json()) as { manifestVersion: string }).manifestVersion, '1.0.7');
  assert.equal((await latestFn(new Request('https://hub.example/download?os=macos'))).status, 503);

  // 5c. Missing macOS archive or storage error on legacy 1.0.7 -> /download?os=macos fails closed with 503 (never 302).
  const macHostCookie = await hostAccountCookie(s);
  await s.store.setJSON('config/latest', { tag: '1.0.7', url: '', notes: '', published: '2026-12-16T00:00:00Z' });
  assert.equal((await latestFn(new Request('https://hub.example/download?os=macos', { headers: { Cookie: macHostCookie } }))).status, 302);
  s.objects.set(`${BASE}/releases/1.0.7/HNMO-macos.zip`, { length: 0 });
  assert.equal((await latestFn(new Request('https://hub.example/download?os=macos'))).status, 503);
  s.objects.delete(`${BASE}/releases/1.0.7/HNMO-macos.zip`);
  assert.equal((await latestFn(new Request('https://hub.example/download?os=macos'))).status, 503);
  s.objects.set(`${BASE}/releases/1.0.7/HNMO-macos.zip`, { status: 503 });
  assert.equal((await latestFn(new Request('https://hub.example/download?os=macos'))).status, 503);

  // 5d. Transitioning from legacy 1.0.7 to 1.0.8 (no macOS) fails with 502 on storage error and clears macosTag when artifact missing.
  const storageErrRes = await send(signed('1.0.8', NOW));
  assert.equal(storageErrRes.status, 502);
  assert.deepEqual(await storageErrRes.json(), { error: 'storage' });
  assert.equal((await latest(s))!.tag, '1.0.7');

  s.objects.delete(`${BASE}/releases/1.0.7/HNMO-macos.zip`);
  const missingLegacyRes = await send(signed('1.0.8', NOW + 1));
  assert.equal(missingLegacyRes.status, 200);
  assert.equal((await latest(s))!.tag, '1.0.8');
  assert.equal((await latest(s))!.macosTag, '');

  // 5e. Publishing 1.0.9 (no macOS) when 1.0.8 had missing macosTag NEVER calls legacy probe on 1.0.8 or promotes 1.0.8.
  await s.store.setJSON('config/latest', {
    tag: '1.0.8',
    url: '',
    notes: '',
    published: '2026-12-18T00:00:00Z',
    highWaterTag: '1.0.8',
    revision: 5,
  });
  s.stageSignedPerOs('1.0.9', relKey, { includeMacos: false });
  const p9 = await send(signed('1.0.9', NOW + 2));
  assert.equal(p9.status, 200);
  assert.equal((await latest(s))!.macosTag, '');
});

// ---------------------------------------------------------------------------
// F2: Rollback, unpublish, freeze/resume, and deterministic cases 1-8
// ---------------------------------------------------------------------------

test('F2 cases 1-8: deterministic state machine for deferred macOS, rollback, unpublish, freeze/resume, and older-tag protection', async (t) => {
  // Case 1: Full 1.0.7 -> deferred 1.0.8.
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    s.stageSignedPerOs('1.0.7', relKey);
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);
    const r1 = (await latest(s))!;
    assert.deepEqual([r1.tag, r1.macosTag, r1.highWaterTag, r1.revision], ['1.0.7', '1.0.7', '1.0.7', 1]);

    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
    assert.equal((await send(signed('1.0.8', NOW + 1))).status, 200);
    const r2 = (await latest(s))!;
    assert.deepEqual([r2.tag, r2.macosTag, r2.highWaterTag, r2.revision], ['1.0.8', '1.0.7', '1.0.8', 2]);
    assert.equal(r2.macosPublished, r1.published);

    assert.equal(((await (await checkUpdate('win-x64')).json()) as { manifestVersion: string }).manifestVersion, '1.0.8');
    assert.equal(((await (await checkUpdate('macos')).json()) as { manifestVersion: string }).manifestVersion, '1.0.7');
    assert.equal((await latestFn(new Request('https://hub.example/download?os=macos'))).status, 503);
    const f2Cookie = await hostAccountCookie(s);
    const winRes = await latestFn(new Request('https://hub.example/download?os=windows', { headers: { Cookie: f2Cookie } }));
    assert.equal(winRes.status, 302);
    assert.equal(winRes.headers.get('location'), `${BASE}/releases/1.0.8/HNMO-windows-x64.zip`);
  }

  // Case 2: Owner rollback while late macOS publish is in verification (barrier).
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    const consolePost = await ownerPost(s);
    s.stageSignedPerOs('1.0.7', relKey);
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
    assert.equal((await send(signed('1.0.8', NOW + 1))).status, 200);

    // Stage complete signed macOS for 1.0.8, pause during verification before CAS.
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let waiting!: () => void;
    const reached = new Promise<void>((resolve) => { waiting = resolve; });
    s.hold = (url) => (url === `${BASE}/releases/1.0.8/manifest-macos.json` ? (waiting(), gate) : undefined);

    const lateMac = send(signed('1.0.8', NOW + 2));
    await reached;
    s.hold = () => undefined;

    // Owner rolls back to 1.0.7 while late 1.0.8 macOS is verifying.
    const down = await consolePost('latest', { tag: '1.0.7', url: '', notes: 'rollback' });
    assert.equal(down.status, 200);
    assert.equal(((await down.json()) as { held: boolean }).held, true);
    s.purged.length = 0;

    open();
    const lateRes = await lateMac;
    assert.equal(lateRes.status, 409);
    assert.deepEqual(await lateRes.json(), { error: 'held' });
    const stored = (await latest(s))!;
    assert.deepEqual([stored.tag, stored.macosTag, stored.highWaterTag, stored.frozen, stored.revision], ['1.0.7', '1.0.7', '1.0.8', true, 3]);
    assert.deepEqual(s.purged, []);
  }

  // Case 3: Owner unpublish before CAS (barrier) and after CAS.
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    const consolePost = await ownerPost(s);
    s.stageSignedPerOs('1.0.7', relKey);
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
    assert.equal((await send(signed('1.0.8', NOW + 1))).status, 200);

    // 3a. Unpublish BEFORE CAS while late 1.0.8 macOS is paused in verification.
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let waiting!: () => void;
    const reached = new Promise<void>((resolve) => { waiting = resolve; });
    s.hold = (url) => (url === `${BASE}/releases/1.0.8/manifest-macos.json` ? (waiting(), gate) : undefined);

    const lateMac = send(signed('1.0.8', NOW + 2));
    await reached;
    s.hold = () => undefined;

    s.purged.length = 0;
    const unpub = await consolePost('latest', { tag: '', url: '', notes: '' });
    assert.equal(unpub.status, 200);
    assert.deepEqual(s.purged, [['latest'], ['download-policy']]);
    open();
    const lateRes = await lateMac;
    assert.equal(lateRes.status, 409);
    assert.deepEqual(await lateRes.json(), { error: 'held' });
    const afterUnpub = (await latest(s))!;
    assert.deepEqual([afterUnpub.tag, afterUnpub.macosTag, afterUnpub.highWaterTag, afterUnpub.frozen, afterUnpub.revision], ['', '', '1.0.8', true, 3]);
    assert.equal(afterUnpub.macosPublished, undefined);
    assert.equal(afterUnpub.macosManifestSha256, undefined);

    // 3b. Unpublish AFTER CAS on a complete release also clears macosTag and rejects valid pre-unpublish tokens.
    const s2 = setup(t);
    const rk2 = await s2.seedReleaseKey();
    const cp2 = await ownerPost(s2);
    s2.stageSignedPerOs('1.0.8', rk2, { includeMacos: true });
    assert.equal((await send(signed('1.0.8', NOW))).status, 200);
    const macTokenRes = await checkUpdate('macos');
    assert.equal(macTokenRes.status, 200);
    const { token } = (await macTokenRes.json()) as { token: string };

    s2.purged.length = 0;
    assert.equal((await cp2('latest', { tag: '', url: '', notes: '' })).status, 200);
    assert.deepEqual(s2.purged, [['latest'], ['download-policy']]);
    const stUnpub = (await latest(s2))!;
    assert.deepEqual([stUnpub.tag, stUnpub.macosTag, stUnpub.highWaterTag, stUnpub.frozen, stUnpub.revision], ['', '', '1.0.8', true, 2]);
    assert.equal((await latestFn(new Request('https://hub.example/api/latest'))).status, 404);
    assert.equal((await latestFn(new Request('https://hub.example/api/latest?target=macos'))).status, 404);
    assert.equal((await checkUpdate('macos')).status, 404);
    assert.equal((await latestFn(new Request('https://hub.example/download?os=macos'))).status, 503);
    const tokenAfterUnpub = await handleUpdateFile(
      new Request(`https://hub.example/api/update-file?path=server/f0.dll&token=${encodeURIComponent(token)}`),
      CTX,
    );
    assert.equal(tokenAfterUnpub.status, 403);
    assert.equal((await send(signed('1.0.8', NOW + 1))).status, 409);
  }

  // Case 4 & Case 6a & Case 7 & Case 8:
  // 1.0.7 (full) -> 1.0.8 (no macOS) -> 1.0.9 (full) -> rollback to 1.0.8 -> Case 7, Case 8, Case 4, Case 6a.
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    const consolePost = await ownerPost(s);

    s.stageSignedPerOs('1.0.7', relKey);
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
    assert.equal((await send(signed('1.0.8', NOW + 1))).status, 200);
    s.stageSignedPerOs('1.0.9', relKey, { includeMacos: true });
    assert.equal((await send(signed('1.0.9', NOW + 2))).status, 200);
    const mac9Token = ((await (await checkUpdate('macos')).json()) as { token: string }).token;

    // Case 7: Rollback to 1.0.8 (which lacks macOS) while current.macosTag is 1.0.9 -> clamps macosTag to 1.0.7 (newest verified <= 1.0.8)!
    s.purged.length = 0;
    const rb = await consolePost('latest', { tag: '1.0.8', url: '', notes: 'roll back 1.0.9' });
    assert.equal(rb.status, 200);
    assert.equal(((await rb.json()) as { held: boolean }).held, true);
    assert.deepEqual(s.purged, [['latest'], ['download-policy']]);
    const st7 = (await latest(s))!;
    assert.deepEqual([st7.tag, st7.macosTag, st7.highWaterTag, st7.frozen, st7.revision], ['1.0.8', '1.0.7', '1.0.9', true, 4]);
    assert.equal((await latestFn(new Request('https://hub.example/download?os=macos'))).status, 503);
    assert.equal(((await (await latestFn(new Request('https://hub.example/api/latest?target=macos'))).json()) as { tag_name: string }).tag_name, '1.0.7');
    assert.equal(((await (await checkUpdate('macos')).json()) as { manifestVersion: string }).manifestVersion, '1.0.7');
    // Previously issued 1.0.9 macOS update token is rejected after rollback.
    const rbTokenRes = await handleUpdateFile(
      new Request(`https://hub.example/api/update-file?path=server/f0.dll&token=${encodeURIComponent(mac9Token)}`),
      CTX,
    );
    assert.equal(rbTokenRes.status, 403);

    // Case 8: Owner edits notes or URL in frozen state -> preserves frozen, highWaterTag, macosTag, increments revision by 1.
    const editFrozen = await consolePost('latest', { tag: '1.0.8', url: 'https://hnmo.au/dl/1.0.8', notes: 'Updated notes while frozen' });
    assert.equal(editFrozen.status, 200);
    assert.equal(((await editFrozen.json()) as { held: boolean }).held, true);
    const st8 = (await latest(s))!;
    assert.deepEqual(
      [st8.tag, st8.url, st8.notes, st8.macosTag, st8.highWaterTag, st8.frozen, st8.revision],
      ['1.0.8', 'https://hnmo.au/dl/1.0.8', 'Updated notes while frozen', '1.0.7', '1.0.9', true, 5],
    );

    // Case 4: Late publish of 1.0.8 (same tag as current) once 1.0.8 macOS lands while frozen -> refused 409 held!
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    const lateFrozen = await send(signed('1.0.8', NOW + 3));
    assert.equal(lateFrozen.status, 409);
    assert.deepEqual(await lateFrozen.json(), { error: 'held' });
    assert.equal((await latest(s))!.revision, 5);
    assert.equal((await latest(s))!.macosTag, '1.0.7');

    // Case 6a: Explicit resume after rollback -> unfreezes (revision 6), STILL refuses rolled-back 1.0.8 & 1.0.9, accepts 1.0.10.
    const resumed = await consolePost('latest-resume', {});
    assert.equal(resumed.status, 200);
    assert.deepEqual(await resumed.json(), { ok: true, resumed: true });
    const stResumed = (await latest(s))!;
    assert.deepEqual([stResumed.tag, stResumed.macosTag, stResumed.highWaterTag, stResumed.frozen, stResumed.revision], ['1.0.8', '1.0.7', '1.0.9', undefined, 6]);

    const lateAfterResume = await send(signed('1.0.8', NOW + 4));
    assert.equal(lateAfterResume.status, 409);
    assert.deepEqual(await lateAfterResume.json(), { error: 'superseded' });
    const stale109 = await send(signed('1.0.9', NOW + 5));
    assert.equal(stale109.status, 409);
    assert.deepEqual(await stale109.json(), { error: 'superseded' });
    assert.equal((await latest(s))!.revision, 6);

    s.stageSignedPerOs('1.0.10', relKey, { includeMacos: true });
    const p10 = await send(signed('1.0.10', NOW + 6));
    assert.equal(p10.status, 200);
    const st10 = (await latest(s))!;
    assert.deepEqual([st10.tag, st10.macosTag, st10.highWaterTag, st10.revision], ['1.0.10', '1.0.10', '1.0.10', 7]);
  }

  // Case 5: Late publish older tag (1.0.8) after 1.0.9 advertised -> refused 409 superseded with zero storage calls.
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    s.stageSignedPerOs('1.0.7', relKey);
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
    assert.equal((await send(signed('1.0.8', NOW + 1))).status, 200);
    s.stageSignedPerOs('1.0.9', relKey, { includeMacos: false });
    assert.equal((await send(signed('1.0.9', NOW + 2))).status, 200);

    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    const callsBefore = s.calls.length;
    s.purged.length = 0;
    const stale = await send(signed('1.0.8', NOW + 3));
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { error: 'superseded' });
    assert.equal(s.calls.length, callsBefore, 'superseded older tag makes no storage requests');
    assert.deepEqual(s.purged, []);
    assert.deepEqual([(await latest(s))!.tag, (await latest(s))!.macosTag, (await latest(s))!.revision], ['1.0.9', '1.0.7', 3]);
  }

  // Case 6b & Case 7b: Explicit resume after unpublish; rollback to tag without macOS when NO older macOS exists.
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    const consolePost = await ownerPost(s);

    s.stageSignedPerOs('1.0.7', relKey, { includeMacos: false });
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    assert.equal((await send(signed('1.0.8', NOW + 1))).status, 200);
    assert.equal((await latest(s))!.macosTag, '1.0.8');

    // Case 7b: rollback to 1.0.7 (never had macOS) -> macosTag MUST become '' (never stays 1.0.8).
    await consolePost('latest', { tag: '1.0.7', url: '', notes: 'no mac' });
    assert.equal((await latest(s))!.macosTag, '');
    assert.equal((await latestFn(new Request('https://hub.example/download?os=macos'))).status, 503);

    // Case 6b: unpublish + explicit resume -> refuses stale 1.0.8, accepts 1.0.9.
    await consolePost('latest', { tag: '', url: '', notes: '' });
    await consolePost('latest-resume', {});
    assert.equal((await send(signed('1.0.8', NOW + 2))).status, 409);
    s.stageSignedPerOs('1.0.9', relKey, { includeMacos: true });
    assert.equal((await send(signed('1.0.9', NOW + 3))).status, 200);
    assert.equal((await latest(s))!.tag, '1.0.9');
  }
});

// ---------------------------------------------------------------------------
// F3: Verify macOS signature, digests, and platform boundaries before promoting
// ---------------------------------------------------------------------------

test('F3 negative controls: missing sig, bad sig, wrong key id, digest mismatch, and Win/Linux files inside macOS manifest all refuse promotion', async (t) => {
  const setupDeferred108 = async (s: Fixture) => {
    const relKey = await s.seedReleaseKey();
    s.stageSignedPerOs('1.0.7', relKey, { includeMacos: true });
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
    assert.equal((await send(signed('1.0.8', NOW + 1))).status, 200);
    return relKey;
  };

  // 1. Missing signature (manifest-macos.json.sig absent).
  {
    const s = setup(t);
    const relKey = await setupDeferred108(s);
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    s.objects.delete(`${BASE}/releases/1.0.8/manifest-macos.json.sig`);
    const v = await verifyRelease('1.0.8', s.store);
    assert.equal(v.ok, true);
    if (v.ok) {
      assert.equal(v.hasMacos, false);
      assert.equal(v.macosReason, 'signature-missing');
    }
    const expectedPortableSha = createHash('sha256').update(s.objects.get(`${BASE}/releases/1.0.8/manifest.json`)!.body!).digest('hex');
    const r = await send(signed('1.0.8', NOW + 2));
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, tag: '1.0.8', changed: false, manifestSha256: expectedPortableSha });
    assert.equal((await latest(s))!.macosTag, '1.0.7');
  }

  // 2. Bad signature (corrupted signature bytes, valid JSON schema with wrong 64-byte signature, and tampered manifest bytes).
  {
    const s = setup(t);
    const relKey = await setupDeferred108(s);
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    s.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json.sig`, {
      length: 128,
      body: JSON.stringify({
        schemaVersion: 1,
        algorithm: 'Ed25519',
        keyId: relKey.keyId,
        signature: Buffer.alloc(64, 0xaa).toString('base64'),
      }),
    });
    const v = await verifyRelease('1.0.8', s.store);
    assert.equal(v.ok, true);
    if (v.ok) {
      assert.equal(v.hasMacos, false);
      assert.equal(v.macosReason, 'invalid-signature');
    }
    assert.equal(((await (await send(signed('1.0.8', NOW + 2))).json()) as { changed: boolean }).changed, false);
    assert.equal((await latest(s))!.macosTag, '1.0.7');

    // Tampered manifest bytes after signing -> invalid-signature too.
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    const orig = s.objects.get(`${BASE}/releases/1.0.8/manifest-macos.json`)!;
    s.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json`, {
      length: orig.body!.length + 1,
      body: `${orig.body!} `,
    });
    const vTamper = await verifyRelease('1.0.8', s.store);
    assert.equal(vTamper.ok, true);
    if (vTamper.ok) {
      assert.equal(vTamper.hasMacos, false);
      assert.equal(vTamper.macosReason, 'invalid-signature');
    }
  }

  // 3. Wrong key id (signed with a different valid Ed25519 keypair).
  {
    const s = setup(t);
    const relKey = await setupDeferred108(s);
    const rogueKey = makeTestReleaseKey();
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    const macBody = s.objects.get(`${BASE}/releases/1.0.8/manifest-macos.json`)!.body!;
    s.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json.sig`, {
      length: 128,
      body: signManifestBytes(macBody, rogueKey),
    });
    const v = await verifyRelease('1.0.8', s.store);
    assert.equal(v.ok, true);
    if (v.ok) {
      assert.equal(v.hasMacos, false);
      assert.equal(v.macosReason, 'wrong-key-id');
    }
    assert.equal(((await (await send(signed('1.0.8', NOW + 2))).json()) as { changed: boolean }).changed, false);
    assert.equal((await latest(s))!.macosTag, '1.0.7');
  }

  // 4. Digest mismatch (file size mismatch, x-amz-meta-sha256 mismatch, portable manifest changed mid-publish, pin mismatch).
  {
    const s = setup(t);
    const relKey = await setupDeferred108(s);
    const macOnlySha = sha(120);

    // 4a. File content-length mismatch against manifest-macos.json declared size.
    s.stageSignedPerOs('1.0.8', relKey, {
      includeMacos: true,
      macFiles: [
        ...manifestOf('1.0.8').files,
        { path: 'server/libmac.dylib', sha256: macOnlySha, size: 77 },
      ],
    });
    s.objects.set(`${BASE}/files/${macOnlySha}`, { length: 999 });
    const vLen = await verifyRelease('1.0.8', s.store);
    assert.equal(vLen.ok, true);
    if (vLen.ok) {
      assert.equal(vLen.hasMacos, false);
      assert.equal(vLen.macosReason, 'digest-mismatch');
    }

    // 4b. File x-amz-meta-sha256 mismatch.
    s.objects.set(`${BASE}/files/${macOnlySha}`, { length: 77, headers: { 'x-amz-meta-sha256': 'f'.repeat(64) } });
    const vMeta = await verifyRelease('1.0.8', s.store);
    assert.equal(vMeta.ok, true);
    if (vMeta.ok) {
      assert.equal(vMeta.hasMacos, false);
      assert.equal(vMeta.macosReason, 'digest-mismatch');
    }

    // 4c. Portable manifest.json changed during late macOS publish -> refused 409 manifest-mismatch.
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    const altPortable = JSON.stringify({
      version: '1.0.8',
      files: [{ path: 'server/f0.dll', sha256: sha(0), size: 10 }],
    });
    s.objects.set(`${BASE}/releases/1.0.8/manifest.json`, { length: altPortable.length, body: altPortable });
    s.objects.set(`${BASE}/releases/1.0.8/manifest.json.sig`, { length: 128, body: signManifestBytes(altPortable, relKey) });
    const mismatchRes = await send(signed('1.0.8', NOW + 2));
    assert.equal(mismatchRes.status, 409);
    assert.deepEqual(await mismatchRes.json(), { error: 'not-uploaded', reason: 'manifest-mismatch' });
    assert.equal((await latest(s))!.macosTag, '1.0.7');

    // 4d. Pinned macosManifestSha256 mismatch in update-check / resolveManifest -> refused 404.
    const s2 = setup(t);
    const rk2 = await s2.seedReleaseKey();
    s2.stageSignedPerOs('1.0.8', rk2, { includeMacos: true });
    assert.equal((await send(signed('1.0.8', NOW))).status, 200);
    const stored8 = (await latest(s2))!;
    const expectedMacSha = createHash('sha256').update(s2.objects.get(`${BASE}/releases/1.0.8/manifest-macos.json`)!.body!).digest('hex');
    assert.equal(stored8.macosManifestSha256, expectedMacSha);
    // Replace manifest-macos.json with a different signed manifest -> pin catches tampering!
    const swappedMac = JSON.stringify({ version: '1.0.8', files: [{ path: 'server/other.dylib', sha256: sha(0), size: 10 }] });
    s2.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json`, { length: swappedMac.length, body: swappedMac });
    s2.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json.sig`, { length: 128, body: signManifestBytes(swappedMac, rk2) });
    assert.equal((await checkUpdate('macos')).status, 404);
    assert.equal(await resolveManifest(s2.store, '1.0.8', null, 'macos', expectedMacSha), null);

    // 4e. Cached unsigned manifest-macos in Blobs is refused for > 1.0.7 when keys/release is present.
    await s2.store.setJSON('releases/1.0.8/manifest-macos', {
      format: 2,
      version: '1.0.8',
      sha256: expectedMacSha,
      files: [{ path: 'server/f0.dll', sha256: sha(0), size: 10 }],
    });
    assert.equal(await resolveManifest(s2.store, '1.0.8', null, 'macos', expectedMacSha), null);
  }

  // 5. Windows/Linux files (or packageTarget mismatch) inside signed macOS manifest -> refused cross-platform-manifest.
  {
    const badMacPayloads: Record<string, unknown>[] = [
      { version: '1.0.8', files: [{ path: 'server/HNMO.Startup.exe', sha256: sha(0), size: 10 }] },
      { version: '1.0.8', files: [{ path: 'web/HNMO.exe', sha256: sha(0), size: 10 }] },
      { version: '1.0.8', files: [{ path: 'runtime/win-x64/dotnet.exe', sha256: sha(0), size: 10 }] },
      { version: '1.0.8', files: [{ path: 'runtime/linux-x64/libcoreclr.so', sha256: sha(0), size: 10 }] },
      { version: '1.0.8', files: [{ path: 'server/runtimes/win-x64/native/HNMO.Security.Native.dll', sha256: sha(0), size: 10 }] },
      { version: '1.0.8', files: [{ path: 'postgres/linux-x64/bin/pg_ctl', sha256: sha(0), size: 10 }] },
      { version: '1.0.8', files: [{ path: 'launcher/HNMO.Tray.dll', sha256: sha(0), size: 10 }] },
      { version: '1.0.8', files: [{ path: 'server/HNMO.Startup', sha256: sha(0), size: 10 }] },
      { version: '1.0.8', buildMetadata: { packageTarget: 'win-x64' }, files: [{ path: 'server/f0.dll', sha256: sha(0), size: 10 }] },
    ];
    for (const [idx, badManifest] of badMacPayloads.entries()) {
      const s = setup(t);
      const relKey = await setupDeferred108(s);
      s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
      const badBody = JSON.stringify(badManifest);
      s.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json`, { length: badBody.length, body: badBody });
      s.objects.set(`${BASE}/releases/1.0.8/manifest-macos.json.sig`, { length: 128, body: signManifestBytes(badBody, relKey) });
      const v = await verifyRelease('1.0.8', s.store);
      assert.equal(v.ok, true, `case ${idx}`);
      if (v.ok) {
        assert.equal(v.hasMacos, false, `case ${idx}`);
        assert.equal(v.macosReason, 'cross-platform-manifest', `case ${idx}`);
      }
      assert.equal(((await (await send(signed('1.0.8', NOW + 2))).json()) as { changed: boolean }).changed, false);
      assert.equal((await latest(s))!.macosTag, '1.0.7');
    }
  }
});

// ---------------------------------------------------------------------------
// F4: Purge from the committed state & CAS race while switch is changing
// ---------------------------------------------------------------------------

test('F4: purge targets derive from committed (previous, committed) across CAS conflicts and reconcile failed purges', async (t) => {
  // 1. Barrier race: beforeRecord is 1.0.7 (comingSoon=false). 1.0.9 (full macOS) verifies while 1.0.8 (deferred, comingSoon=true)
  // commits first. 1.0.9 commits after 1.0.8 and MUST purge BOTH latest and download-policy!
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    s.stageSignedPerOs('1.0.7', relKey, { includeMacos: true });
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);

    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
    s.stageSignedPerOs('1.0.9', relKey, { includeMacos: true });

    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let waiting!: () => void;
    const reached = new Promise<void>((resolve) => { waiting = resolve; });
    s.hold = (url) => (url === `${BASE}/releases/1.0.9/HNMO.zip` ? (waiting(), gate) : undefined);

    const p9 = send(signed('1.0.9', NOW + 1));
    await reached;
    s.hold = () => undefined;

    s.purged.length = 0;
    assert.equal((await send(signed('1.0.8', NOW + 2))).status, 200);
    assert.deepEqual(s.purged, [['latest'], ['download-policy']]);

    s.purged.length = 0;
    open();
    const p9Res = await p9;
    assert.equal(p9Res.status, 200);
    assert.deepEqual(s.purged, [['latest'], ['download-policy']], '1.0.9 must purge download-policy based on committed 1.0.8 -> 1.0.9');
    const st9 = (await latest(s))!;
    assert.deepEqual([st9.tag, st9.macosTag, st9.revision], ['1.0.9', '1.0.9', 3]);
  }

  // 2. True ETag CAS conflict inside updateLatest while macosComingSoon flips: attempt 0 loses ETag race to 1.0.8 deferred,
  // attempt 1 reads 1.0.8 (comingSoon=true) and commits 1.0.9 (comingSoon=false), purging both tags.
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    s.stageSignedPerOs('1.0.7', relKey, { includeMacos: true });
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);

    s.stageSignedPerOs('1.0.9', relKey, { includeMacos: true });
    let readHits = 0;
    const origGetWithMeta = s.store.getWithMetadata.bind(s.store);
    s.store.getWithMetadata = (async (...args: Parameters<typeof origGetWithMeta>) => {
      const res = await origGetWithMeta(...args);
      if (args[0] === 'config/latest' && readHits++ === 0) {
        // Inject concurrent 1.0.8 deferred write before attempt 0's onlyIfMatch write lands.
        await s.store.setJSON('config/latest', {
          tag: '1.0.8',
          url: '',
          notes: '',
          published: '2026-12-18T00:00:00Z',
          highWaterTag: '1.0.8',
          revision: 2,
          macosTag: '1.0.7',
          macosPublished: '2026-12-17T00:00:00Z',
          macosHistory: [{ tag: '1.0.7', published: '2026-12-17T00:00:00Z' }],
        });
      }
      return res;
    }) as typeof origGetWithMeta;

    s.purged.length = 0;
    const p9 = await send(signed('1.0.9', NOW + 1));
    assert.equal(p9.status, 200);
    assert.equal(readHits, 2);
    assert.deepEqual(s.purged, [['latest'], ['download-policy']]);
    assert.equal((await latest(s))!.revision, 3);
  }

  // 3. Concurrent owner download-policy toggle alongside macOS promotion -> neither loses its update.
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    const consolePost = await ownerPost(s);
    s.stageSignedPerOs('1.0.7', relKey, { includeMacos: true });
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
    assert.equal((await send(signed('1.0.8', NOW + 1))).status, 200);

    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let waiting!: () => void;
    const reached = new Promise<void>((resolve) => { waiting = resolve; });
    s.hold = (url) => (url === `${BASE}/releases/1.0.8/manifest-macos.json` ? (waiting(), gate) : undefined);

    const promote = send(signed('1.0.8', NOW + 2));
    await reached;
    s.hold = () => undefined;

    assert.equal((await consolePost('download-policy', { macos: false })).status, 200);
    s.purged.length = 0;
    open();
    assert.equal((await promote).status, 200);
    assert.deepEqual(s.purged, [['latest'], ['download-policy']]);
    assert.equal((await latest(s))!.macosTag, '1.0.8');
    // Owner's macos=false switch remains preserved in download-status.
    const st = (await (await latestFn(new Request('https://hub.example/api/download-status'))).json()) as { macos: boolean; macosTag: string };
    assert.equal(st.macos, false);
    assert.equal(st.macosTag, '1.0.8');
  }

  // 4. Partial purge failure (download-policy fails while latest succeeds, then latest fails) + idempotent retry reconciliation.
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    s.stageSignedPerOs('1.0.7', relKey, { includeMacos: true });
    assert.equal((await send(signed('1.0.7', NOW))).status, 200);

    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
    const man8PortableSha = createHash('sha256').update(s.objects.get(`${BASE}/releases/1.0.8/manifest.json`)!.body!).digest('hex');
    s.failPurgeTags.add('download-policy');
    s.purged.length = 0;
    const rPartialFail = await send(signed('1.0.8', NOW + 1));
    assert.equal(rPartialFail.status, 200);
    assert.deepEqual(await rPartialFail.json(), { ok: true, tag: '1.0.8', changed: true, manifestSha256: man8PortableSha, warnings: ['cdn-purge-failed'] });
    assert.deepEqual(s.purged, [['latest']]);
    assert.deepEqual(await s.store.get(PURGE_PENDING_KEY, { type: 'json' }), { tags: ['download-policy'] });

    // Recover purger and retry same tag -> reconciles pending download-policy purge and clears marker.
    s.failPurgeTags.clear();
    s.purged.length = 0;
    const rRetry = await send(signed('1.0.8', NOW + 2));
    assert.equal(rRetry.status, 200);
    assert.deepEqual(await rRetry.json(), { ok: true, tag: '1.0.8', changed: false, manifestSha256: man8PortableSha });
    assert.deepEqual(s.purged, [['download-policy']]);
    assert.equal(await s.store.get(PURGE_PENDING_KEY, { type: 'json' }), null);

    // Partial failure in the reverse direction: latest fails while download-policy succeeds on 1.0.8 macOS promotion.
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    const man8MacSha = createHash('sha256').update(s.objects.get(`${BASE}/releases/1.0.8/manifest-macos.json`)!.body!).digest('hex');
    s.failPurgeTags.add('latest');
    s.purged.length = 0;
    const rLatestFail = await send(signed('1.0.8', NOW + 3));
    assert.equal(rLatestFail.status, 200);
    assert.deepEqual(await rLatestFail.json(), {
      ok: true,
      tag: '1.0.8',
      changed: true,
      manifestSha256: man8PortableSha,
      macosManifestSha256: man8MacSha,
      warnings: ['cdn-purge-failed'],
    });
    assert.deepEqual(s.purged, [['download-policy']]);
    assert.deepEqual(await s.store.get(PURGE_PENDING_KEY, { type: 'json' }), { tags: ['latest'] });

    s.failPurgeTags.clear();
    s.purged.length = 0;
    const rRetry2 = await send(signed('1.0.8', NOW + 4));
    assert.equal(rRetry2.status, 200);
    assert.deepEqual(await rRetry2.json(), {
      ok: true,
      tag: '1.0.8',
      changed: false,
      manifestSha256: man8PortableSha,
      macosManifestSha256: man8MacSha,
    });
    assert.deepEqual(s.purged, [['latest']]);
    assert.equal(await s.store.get(PURGE_PENDING_KEY, { type: 'json' }), null);
  }
});

// ---------------------------------------------------------------------------
// F5: No fallback past a verification failure
// ---------------------------------------------------------------------------

test('F5: <= 1.0.7 falls back to manifest.json ONLY when manifest-macos.json is absent; bad sig or storage error never falls back', async (t) => {
  const s = setup(t);
  const relKey = await s.seedReleaseKey();
  const portable7 = JSON.stringify(manifestOf('1.0.7'));
  s.release('1.0.7', { manifestText: portable7 });
  s.objects.set(`${BASE}/releases/1.0.7/manifest.json.sig`, { length: 128, body: signManifestBytes(portable7, relKey) });
  await s.store.setJSON('config/latest', { tag: '1.0.7', url: '', notes: '', published: '2026-12-16T00:00:00Z' });

  // 1. manifest-macos.json & .sig absent (404) on 1.0.7 -> falls back to portable manifest.json.
  const okLegacy = await checkUpdate('macos');
  assert.equal(okLegacy.status, 200);
  const okLegacyJson = (await okLegacy.json()) as { manifestVersion: string; token: string };
  assert.equal(okLegacyJson.manifestVersion, '1.0.7');
  const legacyClaims = verifyUpdateToken<{ version: string; target?: string; exp: number }>(okLegacyJson.token);
  assert.equal(legacyClaims?.version, '1.0.7');
  assert.equal(legacyClaims?.target, 'macos');

  // 2. manifest-macos.json storage error (500) on 1.0.7 -> MUST NOT fall back to manifest.json!
  s.objects.set(`${BASE}/releases/1.0.7/manifest-macos.json`, { status: 500 });
  assert.equal(await resolveManifest(s.store, '1.0.7', null, 'macos'), null);
  assert.equal((await checkUpdate('macos')).status, 404);

  // 2b. manifest-macos.json containing Windows/Linux binary on 1.0.7 -> MUST NOT fall back to manifest.json!
  const crossMac7 = JSON.stringify({ version: '1.0.7', files: [{ path: 'server/HNMO.Startup.exe', sha256: sha(0), size: 10 }] });
  s.objects.set(`${BASE}/releases/1.0.7/manifest-macos.json`, { length: crossMac7.length, body: crossMac7 });
  s.objects.set(`${BASE}/releases/1.0.7/manifest-macos.json.sig`, { length: 128, body: signManifestBytes(crossMac7, relKey) });
  assert.equal(await resolveManifest(s.store, '1.0.7', null, 'macos'), null);
  assert.equal((await checkUpdate('macos')).status, 404);

  // 3. manifest-macos.json present + manifest-macos.json.sig storage error (503) -> MUST NOT fall back!
  const mac7Body = JSON.stringify({ version: '1.0.7', files: [{ path: 'server/mac.dylib', sha256: sha(0), size: 10 }] });
  s.objects.set(`${BASE}/releases/1.0.7/manifest-macos.json`, { length: mac7Body.length, body: mac7Body });
  s.objects.set(`${BASE}/releases/1.0.7/manifest-macos.json.sig`, { status: 503 });
  assert.equal(await resolveManifest(s.store, '1.0.7', null, 'macos'), null);
  assert.equal((await checkUpdate('macos')).status, 404);

  // 4. manifest-macos.json present + bad signature -> MUST NOT fall back!
  s.objects.set(`${BASE}/releases/1.0.7/manifest-macos.json.sig`, {
    length: 128,
    body: JSON.stringify({ schemaVersion: 1, algorithm: 'Ed25519', keyId: relKey.keyId, signature: Buffer.alloc(64, 1).toString('base64') }),
  });
  assert.equal(await resolveManifest(s.store, '1.0.7', null, 'macos'), null);
  assert.equal((await checkUpdate('macos')).status, 404);

  // 5. manifest-macos.json present + missing signature when keys/release exists -> MUST NOT fall back!
  s.objects.delete(`${BASE}/releases/1.0.7/manifest-macos.json.sig`);
  assert.equal(await resolveManifest(s.store, '1.0.7', null, 'macos'), null);
  assert.equal((await checkUpdate('macos')).status, 404);

  // 6. manifest-macos.json absent + stray manifest-macos.json.sig present -> MUST NOT fall back!
  s.objects.delete(`${BASE}/releases/1.0.7/manifest-macos.json`);
  s.objects.set(`${BASE}/releases/1.0.7/manifest-macos.json.sig`, { length: 128, body: signManifestBytes(mac7Body, relKey) });
  assert.equal(await resolveManifest(s.store, '1.0.7', null, 'macos'), null);
  assert.equal((await checkUpdate('macos')).status, 404);

  // 7. > 1.0.7 NEVER falls back to portable manifest.json even when manifest-macos.json is absent.
  s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
  assert.equal(await resolveManifest(s.store, '1.0.8', null, 'macos'), null);
});

// ---------------------------------------------------------------------------
// F6: Legacy record commitSha backfill on digest-matching publish
// ---------------------------------------------------------------------------

test('F6: legacy record with matching macosManifestSha256 and missing/empty macosCommitSha backfills once via CAS and rejects divergent commits', async (t) => {
  const portable8 = createHash('sha256').update(JSON.stringify(manifestOf('1.0.8'))).digest('hex');
  const mac8 = createHash('sha256').update(JSON.stringify({ version: '1.0.8', files: manifestOf('1.0.8').files })).digest('hex');
  const commitA = '0123456789abcdef0123456789abcdef01234567';
  const commitB = 'fedcba9876543210fedcba9876543210fedcba98';
  const targetShas = { 'win-x64': sha(10), 'linux-x64': sha(11), 'linux-arm64': sha(12) };

  // 1. Legacy 1.0.8 records with missing, empty-string, or null macosCommitSha.
  for (const [idx, rawCommit] of [undefined, '', null].entries()) {
    const s = setup(t);
    await s.store.setJSON('config/latest', {
      tag: '1.0.8',
      url: 'https://hnmo.au/dl/1.0.8',
      notes: 'Legacy release notes',
      published: '2026-12-17T00:00:00Z',
      highWaterTag: '1.0.8',
      revision: 4,
      manifestSha256: portable8,
      macosTag: '1.0.8',
      macosManifestSha256: mac8,
      ...(rawCommit !== undefined ? { macosCommitSha: rawCommit } : {}),
      macosHistory: [
        { tag: '1.0.7', published: '2026-12-16T00:00:00Z', manifestSha256: sha(90), commitSha: '9'.repeat(40) },
        { tag: '1.0.8', published: '2026-12-17T00:00:00Z', manifestSha256: mac8 },
      ],
      targetManifestSha256: targetShas,
    });

    // Omitting commitSha keeps existing behavior (200 changed: false, no commitSha pinned).
    const noCommitRes = await send(signed('1.0.8', NOW + idx * 10, KEY, { macosManifestSha256: mac8 }));
    assert.equal(noCommitRes.status, 200);
    assert.deepEqual(await noCommitRes.json(), {
      ok: true,
      tag: '1.0.8',
      changed: false,
      manifestSha256: portable8,
      macosManifestSha256: mac8,
    });
    assert.equal((await latest(s))!.revision, 4);

    // First publish with valid commitSha (uppercase) backfills lowercase macosCommitSha in store & macosHistory and echoes it.
    const first = await send(signed('1.0.8', NOW + idx * 10 + 1, KEY, {
      macosManifestSha256: mac8.toUpperCase(),
      commitSha: commitA.toUpperCase(),
    }));
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), {
      ok: true,
      tag: '1.0.8',
      changed: true,
      manifestSha256: portable8,
      macosManifestSha256: mac8,
      commitSha: commitA,
    });
    const stored = (await latest(s))!;
    assert.equal(stored.macosCommitSha, commitA);
    assert.equal(stored.revision, 5);
    assert.equal(stored.url, 'https://hnmo.au/dl/1.0.8');
    assert.equal(stored.notes, 'Legacy release notes');
    assert.equal(stored.published, '2026-12-17T00:00:00Z');
    assert.deepEqual(stored.targetManifestSha256, targetShas);
    assert.deepEqual(stored.macosHistory, [
      { tag: '1.0.7', published: '2026-12-16T00:00:00Z', manifestSha256: sha(90), commitSha: '9'.repeat(40) },
      { tag: '1.0.8', published: '2026-12-17T00:00:00Z', manifestSha256: mac8, commitSha: commitA },
    ]);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.purged, [['latest']]);

    // Different commitSha with the same macosManifestSha256 fails closed with 409 not-uploaded.
    const mismatch = await send(signed('1.0.8', NOW + idx * 10 + 2, KEY, {
      macosManifestSha256: mac8,
      commitSha: commitB,
    }));
    assert.equal(mismatch.status, 409);
    assert.deepEqual(await mismatch.json(), { error: 'not-uploaded', reason: 'manifest-mismatch' });
    assert.equal((await latest(s))!.macosCommitSha, commitA);
    assert.equal((await latest(s))!.revision, 5);

    // Same commitSha retry succeeds idempotently (changed: false), echoes commitSha, and does not re-purge.
    s.purged.length = 0;
    const retrySame = await send(signed('1.0.8', NOW + idx * 10 + 3, KEY, {
      macosManifestSha256: mac8,
      commitSha: commitA.toUpperCase(),
    }));
    assert.equal(retrySame.status, 200);
    assert.deepEqual(await retrySame.json(), {
      ok: true,
      tag: '1.0.8',
      changed: false,
      manifestSha256: portable8,
      macosManifestSha256: mac8,
      commitSha: commitA,
    });
    assert.equal((await latest(s))!.revision, 5);
    assert.deepEqual(s.purged, []);
  }

  // 2. Legacy <= 1.0.7 record (missing macosTag, has macosManifestSha256, no macosCommitSha) backfills cleanly and survives console save + deferred 1.0.8.
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    const consolePost = await ownerPost(s);
    const man7 = createHash('sha256').update(JSON.stringify(manifestOf('1.0.7'))).digest('hex');
    const mac7 = createHash('sha256').update(JSON.stringify({ version: '1.0.7', files: manifestOf('1.0.7').files })).digest('hex');
    await s.store.setJSON('config/latest', {
      tag: '1.0.7',
      url: 'https://hnmo.au/dl/1.0.7',
      notes: 'Legacy 1.0.7',
      published: '2026-12-16T00:00:00Z',
      highWaterTag: '1.0.7',
      revision: 1,
      manifestSha256: man7,
      macosManifestSha256: mac7,
    });

    const p7 = await send(signed('1.0.7', NOW, KEY, { macosManifestSha256: mac7, commitSha: commitA.toUpperCase() }));
    assert.equal(p7.status, 200);
    assert.deepEqual(await p7.json(), {
      ok: true,
      tag: '1.0.7',
      changed: true,
      manifestSha256: man7,
      macosManifestSha256: mac7,
      commitSha: commitA,
    });
    const st7 = (await latest(s))!;
    assert.equal(st7.macosTag, '1.0.7');
    assert.equal(st7.macosCommitSha, commitA);
    assert.equal(st7.revision, 2);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.purged, [['latest']]);

    assert.equal((await send(signed('1.0.7', NOW + 1, KEY, { macosManifestSha256: mac7, commitSha: commitB }))).status, 409);
    s.purged.length = 0;
    const p7Retry = await send(signed('1.0.7', NOW + 2, KEY, { macosManifestSha256: mac7, commitSha: commitA }));
    assert.equal(p7Retry.status, 200);
    assert.deepEqual(await p7Retry.json(), {
      ok: true,
      tag: '1.0.7',
      changed: false,
      manifestSha256: man7,
      macosManifestSha256: mac7,
      commitSha: commitA,
    });
    assert.deepEqual(s.purged, []);

    // Console edit on 1.0.7 with matching staged manifest-macos.json preserves backfilled macosCommitSha.
    s.stageSignedPerOs('1.0.7', relKey, { includeMacos: true });
    assert.equal((await consolePost('latest', { tag: '1.0.7', url: 'https://hnmo.au/dl/1.0.7', notes: 'Edited' })).status, 200);
    assert.equal((await latest(s))!.macosCommitSha, commitA);
  }

  // 3. Frozen (held) legacy record refuses backfill (409 held).
  {
    const s = setup(t);
    await s.store.setJSON('config/latest', {
      tag: '1.0.8',
      url: '',
      notes: 'held',
      published: '2026-12-17T00:00:00Z',
      highWaterTag: '1.0.9',
      frozen: true,
      revision: 3,
      manifestSha256: portable8,
      macosTag: '1.0.8',
      macosManifestSha256: mac8,
    });
    const heldRes = await send(signed('1.0.8', NOW, KEY, { macosManifestSha256: mac8, commitSha: commitA }));
    assert.equal(heldRes.status, 409);
    assert.deepEqual(await heldRes.json(), { error: 'held' });
    assert.equal((await latest(s))!.macosCommitSha, undefined);
  }

  // 4. CAS conflict during backfill: racing same-commit succeeds idempotently, racing different-commit fails 409.
  for (const [racerCommit, expectStatus, expectChanged] of [
    [commitA, 200, false],
    [commitB, 409, undefined],
  ] as const) {
    const s = setup(t);
    await s.store.setJSON('config/latest', {
      tag: '1.0.8',
      url: '',
      notes: '',
      published: '2026-12-17T00:00:00Z',
      highWaterTag: '1.0.8',
      revision: 2,
      manifestSha256: portable8,
      macosTag: '1.0.8',
      macosManifestSha256: mac8,
    });
    let hits = 0;
    const origGetWithMeta = s.store.getWithMetadata.bind(s.store);
    s.store.getWithMetadata = (async (...args: Parameters<typeof origGetWithMeta>) => {
      const read = await origGetWithMeta(...args);
      if (args[0] === 'config/latest' && hits++ === 0) {
        await s.store.setJSON('config/latest', {
          tag: '1.0.8',
          url: '',
          notes: '',
          published: '2026-12-17T00:00:00Z',
          highWaterTag: '1.0.8',
          revision: 3,
          manifestSha256: portable8,
          macosTag: '1.0.8',
          macosManifestSha256: mac8,
          macosCommitSha: racerCommit,
        });
      }
      return read;
    }) as typeof origGetWithMeta;

    const raceRes = await send(signed('1.0.8', NOW, KEY, { macosManifestSha256: mac8, commitSha: commitA }));
    assert.equal(raceRes.status, expectStatus);
    assert.equal(hits, 2);
    const body = (await raceRes.json()) as Record<string, unknown>;
    if (expectStatus === 200) {
      assert.deepEqual(body, {
        ok: true,
        tag: '1.0.8',
        changed: expectChanged,
        manifestSha256: portable8,
        macosManifestSha256: mac8,
        commitSha: commitA,
      });
    } else {
      assert.deepEqual(body, { error: 'not-uploaded', reason: 'manifest-mismatch' });
    }
    assert.equal((await latest(s))!.macosCommitSha, racerCommit);
  }

  // 5. Deferred promotion race: while R2 is verifying, a legacy publish commits 1.0.8 without macosCommitSha -> buildCasDecision backfills commitSha.
  {
    const s = setup(t);
    const relKey = await s.seedReleaseKey();
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: false });
    assert.equal((await send(signed('1.0.8', NOW))).status, 200);
    s.stageSignedPerOs('1.0.8', relKey, { includeMacos: true });
    const actualMac8 = createHash('sha256').update(s.objects.get(`${BASE}/releases/1.0.8/manifest-macos.json`)!.body!).digest('hex');

    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let waiting!: () => void;
    const reached = new Promise<void>((resolve) => { waiting = resolve; });
    s.hold = (url) => (url === `${BASE}/releases/1.0.8/manifest-macos.json` ? (waiting(), gate) : undefined);

    const reqWithCommit = send(signed('1.0.8', NOW + 1, KEY, { macosManifestSha256: actualMac8, commitSha: commitA }));
    await reached;
    s.hold = () => undefined;

    // Concurrent legacy publish (no commitSha) wins first.
    const legFirst = await send(signed('1.0.8', NOW + 2, KEY, { macosManifestSha256: actualMac8 }));
    assert.equal(legFirst.status, 200);
    assert.equal((await latest(s))!.macosCommitSha, undefined);

    open();
    const res = await reqWithCommit;
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      ok: true,
      tag: '1.0.8',
      changed: true,
      manifestSha256: portable8,
      macosManifestSha256: actualMac8,
      commitSha: commitA,
    });
    assert.equal((await latest(s))!.macosCommitSha, commitA);
    assert.equal((await send(signed('1.0.8', NOW + 3, KEY, { macosManifestSha256: actualMac8, commitSha: commitB }))).status, 409);
  }

  // 6. Failed CDN purge during commit backfill records pending latest purge and reconciles on retry.
  {
    const s = setup(t);
    await s.store.setJSON('config/latest', {
      tag: '1.0.8',
      url: '',
      notes: '',
      published: '2026-12-17T00:00:00Z',
      highWaterTag: '1.0.8',
      revision: 2,
      manifestSha256: portable8,
      macosTag: '1.0.8',
      macosManifestSha256: mac8,
    });

    s.failPurgeTags.add('latest');
    const firstFail = await send(signed('1.0.8', NOW, KEY, { macosManifestSha256: mac8, commitSha: commitA }));
    assert.equal(firstFail.status, 200);
    assert.deepEqual(await firstFail.json(), {
      ok: true,
      tag: '1.0.8',
      changed: true,
      manifestSha256: portable8,
      macosManifestSha256: mac8,
      commitSha: commitA,
      warnings: ['cdn-purge-failed'],
    });
    assert.deepEqual(s.purged, []);
    assert.deepEqual(await s.store.get(PURGE_PENDING_KEY, { type: 'json' }), { tags: ['latest'] });

    s.failPurgeTags.clear();
    const retryRecover = await send(signed('1.0.8', NOW + 1, KEY, { macosManifestSha256: mac8, commitSha: commitA }));
    assert.equal(retryRecover.status, 200);
    assert.deepEqual(await retryRecover.json(), {
      ok: true,
      tag: '1.0.8',
      changed: false,
      manifestSha256: portable8,
      macosManifestSha256: mac8,
      commitSha: commitA,
    });
    assert.deepEqual(s.purged, [['latest']]);
    assert.equal(await s.store.get(PURGE_PENDING_KEY, { type: 'json' }), null);
  }
});
