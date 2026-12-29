import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign as edSign } from 'node:crypto';
import accountFn from '../netlify/functions/account-portal.mts';
import heartbeatFn from '../netlify/functions/licence-heartbeat.mts';
import { createSession, RECENT_AUTH_WINDOW_MS } from '../netlify/lib/accounts.mts';
import { confirmViews, readComputerConfirm } from '../netlify/lib/computer-confirm.mts';
import { hashPassword } from '../netlify/lib/auth.mts';
import { useStoreForTests, type LicenceRecord } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem, signLicence } from '../netlify/lib/keys.mts';
import { buildHeartbeatProofMessage, LEGACY_CUTOVER_KEY } from '../netlify/lib/licence-concurrency.mts';
import {
  consumeStepUpToken,
  issueStepUpToken,
  readStepUpAudit,
  STEP_UP_TTL_MS,
  type HubMachineMoveRequest,
} from '../netlify/lib/step-up.mts';
import { memoryStore } from './memory-store.mts';

process.env.SESSION_SECRET ??= 's'.repeat(40);
process.env.LICENCE_KEY_SECRET ??= 'k'.repeat(40);
process.env.HNMO_ACCOUNTS_SECRET ??= 'x'.repeat(40);
process.env.CONSOLE_SLUG ??= 'a1b2c3d4e5f6a7b8';
process.env.CONSOLE_TOTP_SECRET ??= 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.CONSOLE_PASSWORD_HASH ??= hashPassword('correct horse battery');
process.env.HUB_URL ??= 'https://hnmo.au';

const OLD = '1111222233334444';
const NEW = '5555666677778888';
const ID = 'L-stepup-1';
const STEP_UP_API = 'https://hnmo.au/api/account/step-up';
const CONFIRM_API = 'https://hnmo.au/api/account/confirm-computer';

async function setupMoveFixture(t: TestContext) {
  const store = memoryStore();
  useStoreForTests(store);
  t.after(() => useStoreForTests(null));

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  await store.setJSON(LEGACY_CUTOVER_KEY, { legacyCutoverUtc: '2026-12-15T00:00:00Z', setAt: '2026-12-15T00:00:00Z', source: 'console' });
  const body = {
    licensee: 'StepUp Host',
    maxPlayers: 40,
    expires: null,
    machine: OLD,
    issued: '2026-12-20T00:00:00.000Z',
    id: ID,
    revision: 1,
    features: [],
    seasons: ['s6' as const],
  };
  const file = signLicence(body, privatePem(key));
  await store.setJSON(`licences/${ID}`, { ...body, requestId: null, accountId: 'acc-stepup-1', revoked: null, legacyAllowed: false, file });
  await store.set(`machine-licences/${OLD}`, ID);
  for (const id of ['acc-stepup-1', 'acc-stepup-other']) {
    await store.setJSON(`accounts/${id}`, {
      id,
      emailSealed: null,
      emailHash: id,
      canonicalEmailHash: id,
      googleSubHash: null,
      displayName: null,
      verifiedMethods: ['email'],
      createdAt: body.issued,
      lastLoginAt: body.issued,
      deletedAt: null,
    });
    await store.setJSON(`account-licences/${id}`, { accountId: id, licenceIds: [ID] });
  }

  for (const machine of [OLD, NEW]) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const bootId = randomUUID();
    const sentAtUtc = new Date().toISOString();
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const message = buildHeartbeatProofMessage({ licenceId: ID, machine, legacyMachine: null, bootId, sentAtUtc, hasRealMachineId: true });
    await heartbeatFn(new Request('https://hnmo.au/api/licence-heartbeat', {
      method: 'POST',
      body: JSON.stringify({
        licenceId: ID,
        licence: file,
        machine,
        bootId,
        sentAtUtc,
        hasRealMachineId: true,
        proof: { pubKeySpki: spki, signature: edSign(null, message, privateKey).toString('base64') },
      }),
    }));
  }

  const views = await confirmViews(store, 'acc-stepup-1');
  const ref = views[0].waiting[0].ref;
  const session = await createSession(store, 'acc-stepup-1', 'web', '198.51.100.9');
  const cookie = `hnmo_account=${session.cookieValue}`;
  return { store, ref, cookie, sessionId: session.session.id };
}

test('HUB-110-STEPUP rejects missing stepUpToken on confirm-computer and audits rejection', async (t) => {
  const { store, ref, cookie } = await setupMoveFixture(t);

  const res = await accountFn(new Request(CONFIRM_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', cookie },
    body: JSON.stringify({ ref }),
  }));
  assert.equal(res.status, 403);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, 'step-up-required');

  const licence = (await store.get(`licences/${ID}`, { type: 'json' })) as LicenceRecord;
  assert.equal(licence.machine, OLD);

  const audit = await readStepUpAudit(store);
  assert.equal(audit[0]?.action, 'rejected');
  assert.equal(audit[0]?.reason, 'step-up-required');
  assert.equal(audit[0]?.targetRef, ref);
});

test('HUB-110-STEPUP issues single-use stepUpToken, enforces one-time consumption, and completes move', async (t) => {
  const { store, ref, cookie } = await setupMoveFixture(t);

  const stepRes = await accountFn(new Request(STEP_UP_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', cookie },
    body: JSON.stringify({ purpose: 'machine-move', ref }),
  }));
  assert.equal(stepRes.status, 200);
  const stepJson = (await stepRes.json()) as { ok: boolean; stepUpToken: string; expiresAt: string };
  assert.equal(stepJson.ok, true);
  assert.ok(stepJson.stepUpToken);

  const movePayload: HubMachineMoveRequest = { ref, stepUpToken: stepJson.stepUpToken };
  const moveRes = await accountFn(new Request(CONFIRM_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', cookie },
    body: JSON.stringify(movePayload),
  }));
  assert.equal(moveRes.status, 200);
  const moveJson = (await moveRes.json()) as { ok: boolean; result: string };
  assert.equal(moveJson.ok, true);
  assert.equal(moveJson.result, 'done');

  const licence = (await store.get(`licences/${ID}`, { type: 'json' })) as LicenceRecord;
  assert.equal(licence.machine, NEW);
  assert.equal((await readComputerConfirm(store, ID))?.done?.applied, true);

  // Replay of the same single-use stepUpToken must be rejected.
  const replayRes = await accountFn(new Request(CONFIRM_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://hnmo.au', cookie },
    body: JSON.stringify(movePayload),
  }));
  assert.equal(replayRes.status, 403);
  const replayJson = (await replayRes.json()) as { error: string; reason: string };
  assert.equal(replayJson.error, 'step-up-invalid');
  assert.equal(replayJson.reason, 'already-used');

  const audit = await readStepUpAudit(store);
  assert.deepEqual(
    audit.slice(0, 3).map((e) => e.action),
    ['rejected', 'verified', 'issued'],
  );
});

test('HUB-110-STEPUP rejects stale session on issue, expired token, wrong ref, and wrong account', async (t) => {
  const { store, ref, sessionId } = await setupMoveFixture(t);
  const now = new Date('2026-12-29T12:00:00.000Z');
  const account = (await store.get('accounts/acc-stepup-1', { type: 'json' })) as any;

  // 1. Stale session (> 15 min) cannot mint a step-up token.
  const staleSession = {
    id: sessionId,
    accountId: 'acc-stepup-1',
    clientType: 'web' as const,
    createdAt: new Date(now.getTime() - RECENT_AUTH_WINDOW_MS - 1000).toISOString(),
    lastSeenAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 86_400_000).toISOString(),
    ip: '198.51.100.9',
  };
  const staleIssue = await issueStepUpToken(store, { account, session: staleSession, tokenExp: now.getTime() + 86_400_000, bearer: false }, ref, now);
  assert.deepEqual(staleIssue, { ok: false, error: 'recent-auth-required' });

  // 2. Fresh session mints token bound to account + ref.
  const freshSession = { ...staleSession, createdAt: now.toISOString() };
  const freshIssue = await issueStepUpToken(store, { account, session: freshSession, tokenExp: now.getTime() + 86_400_000, bearer: false }, ref, now);
  assert.equal(freshIssue.ok, true);
  if (!freshIssue.ok) return;

  // 3. Wrong ref rejected.
  const otherRef = 'f'.repeat(32);
  const wrongRef = await consumeStepUpToken(store, 'acc-stepup-1', freshIssue.stepUpToken, otherRef, now);
  assert.deepEqual(wrongRef, { ok: false, reason: 'ref-mismatch' });

  // 4. Wrong account rejected.
  const wrongAccount = await consumeStepUpToken(store, 'acc-stepup-other', freshIssue.stepUpToken, ref, now);
  assert.deepEqual(wrongAccount, { ok: false, reason: 'account-mismatch' });

  // 5. Expired token (> 5 min) rejected.
  const expiredAt = new Date(now.getTime() + STEP_UP_TTL_MS + 1000);
  const expired = await consumeStepUpToken(store, 'acc-stepup-1', freshIssue.stepUpToken, ref, expiredAt);
  assert.deepEqual(expired, { ok: false, reason: 'expired' });
});
