import test from 'node:test';
import assert from 'node:assert/strict';

import canaryAccessFn from '../netlify/functions/canary-access.mts';
import { ACCOUNT_COOKIE, createSession } from '../netlify/lib/accounts.mts';
import {
  CANARY_DOWNLOAD_AUDIT_KEY,
  CANARY_URL_TTL_SECONDS,
  revokeCanaryLease,
  signCanaryDownloadUrl,
  signCanaryLease,
  verifyCanaryDownloadSignature,
  verifyCanaryLease,
} from '../netlify/lib/canary-lease.mts';
import { CANARY_PILOT_KEY } from '../netlify/lib/canary-rollout.mts';
import { HOST_LINK_PREFIX } from '../netlify/lib/host-links.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import { makeLicenceKey, privatePem } from '../netlify/lib/keys.mts';
import { memoryStore } from './memory-store.mts';

process.env.LICENCE_KEY_SECRET ||= 'test-licence-key-secret-32-chars-minimum-ok';

const MACHINE_ID = 'aabbccdd11223344';
const OTHER_MACHINE_ID = '9988776655443322';
const HMAC_SECRET = 'canary-hmac-secret-at-least-32-chars-long';

test('Canary Lock Layer 1: HMAC 15m download URL signs, verifies, and rejects expiry/tamper/machine mismatch', () => {
  const now = new Date('2026-12-30T10:00:00Z');
  const signed = signCanaryDownloadUrl({
    baseUrl: 'https://hub.example/api/canary-download',
    versionTag: '1.1.0-rc.1',
    machineId: MACHINE_ID,
    accountId: 'acc_123',
    artifactName: 'HNMO-1.1.0-rc.1.zip',
    secret: HMAC_SECRET,
    now,
  });
  assert.equal(signed.ok, true);
  if (!signed.ok) return;

  const ok = verifyCanaryDownloadSignature({
    url: signed.url,
    secret: HMAC_SECRET,
    expectedMachineId: MACHINE_ID,
    expectedAccountId: 'acc_123',
    now: new Date('2026-12-30T10:10:00Z'),
  });
  assert.equal(ok.ok, true);

  // Expired after 15m
  const expired = verifyCanaryDownloadSignature({
    url: signed.url,
    secret: HMAC_SECRET,
    now: new Date(now.getTime() + CANARY_URL_TTL_SECONDS * 1000 + 1000),
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.reason, 'url_expired');

  // Machine mismatch
  const wrongMachine = verifyCanaryDownloadSignature({
    url: signed.url,
    secret: HMAC_SECRET,
    expectedMachineId: OTHER_MACHINE_ID,
    now: new Date('2026-12-30T10:05:00Z'),
  });
  assert.equal(wrongMachine.ok, false);
  if (!wrongMachine.ok) assert.equal(wrongMachine.reason, 'machine_mismatch');

  // Tampered artifact
  const tamperedUrl = signed.url.replace('HNMO-1.1.0-rc.1.zip', 'HNMO-1.1.0-other.zip');
  const tampered = verifyCanaryDownloadSignature({
    url: tamperedUrl,
    secret: HMAC_SECRET,
    now: new Date('2026-12-30T10:05:00Z'),
  });
  assert.equal(tampered.ok, false);
  if (!tampered.ok) assert.equal(tampered.reason, 'invalid_signature');
});

test('Canary Lock Layer 2: Ed25519 HNMO-CANARY-LEASE-V1 binds machineIdHash, blocks clock rollback, and supports instant revoke', async () => {
  const key = makeLicenceKey();
  const now = new Date('2026-12-30T10:00:00Z');
  const signed = signCanaryLease({
    machineId: MACHINE_ID,
    versionTag: '1.1.0-canary.2',
    expiresAtUtc: '2027-01-06T10:00:00Z',
    revision: 2,
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    now,
  });
  assert.equal(signed.ok, true);
  if (!signed.ok) return;

  const ok = verifyCanaryLease({
    envelope: signed.envelope,
    publicKeyPem: key.publicPem,
    expectedMachineId: MACHINE_ID,
    expectedVersionTag: '1.1.0-canary.2',
    persistedClockHighWaterUtc: '2026-12-30T10:30:00Z',
    lastAcceptedRevision: 2,
    now: new Date('2026-12-30T10:31:00Z'),
  });
  assert.equal(ok.ok, true);

  // Copied to another machine -> fails closed
  const wrongPc = verifyCanaryLease({
    envelope: signed.envelope,
    publicKeyPem: key.publicPem,
    expectedMachineId: OTHER_MACHINE_ID,
    now: new Date('2026-12-30T10:31:00Z'),
  });
  assert.equal(wrongPc.ok, false);
  if (!wrongPc.ok) assert.equal(wrongPc.reason, 'machine_mismatch');

  // Clock rollback -> fails closed
  const rollback = verifyCanaryLease({
    envelope: signed.envelope,
    publicKeyPem: key.publicPem,
    persistedClockHighWaterUtc: '2026-12-31T00:00:00Z',
    now: new Date('2026-12-30T12:00:00Z'),
  });
  assert.equal(rollback.ok, false);
  if (!rollback.ok) assert.equal(rollback.reason, 'clock_rollback_detected');

  // Instant Hub revoke
  const store = memoryStore();
  const cfg = await revokeCanaryLease(store, { leaseId: signed.envelope.payload.leaseId }, now);
  const revoked = verifyCanaryLease({
    envelope: signed.envelope,
    publicKeyPem: key.publicPem,
    revokedLeaseIds: cfg.revokedLeaseIds,
    now: new Date('2026-12-30T10:31:00Z'),
  });
  assert.equal(revoked.ok, false);
  if (!revoked.ok) assert.equal(revoked.reason, 'lease_revoked');
});

test('Canary Lock API: POST /api/canary-access requires authenticated Google account + allowlisted linked host and logs audit', async () => {
  const store = memoryStore();
  useStoreForTests(store);

  const key = makeLicenceKey();
  await store.setJSON('keys/licence', key);
  await store.setJSON('accounts/acc_1', {
    id: 'acc_1',
    emailSealed: null,
    emailHash: 'b'.repeat(64),
    canonicalEmailHash: 'b'.repeat(64),
    googleSubHash: 'c'.repeat(64),
    displayName: 'Tester',
    verifiedMethods: ['google'],
    createdAt: '2026-12-01T00:00:00Z',
    lastLoginAt: '2026-12-30T00:00:00Z',
    deletedAt: null,
  });
  const { cookieValue } = await createSession(store, 'acc_1', 'web', '127.0.0.1');
  await store.setJSON(CANARY_PILOT_KEY, {
    schemaVersion: 1,
    status: 'pilot',
    revision: 1,
    tag: '1.1.0-rc.1',
    manifestSha256: 'a'.repeat(64),
    signatureVerified: true,
    signatureKeyId: key.publicPem ? '0123456789abcdef' : null,
    r2Prefix: 'canary/1.1.0-rc.1',
    testMachineIds: [MACHINE_ID],
    stagedAt: '2026-12-30T00:00:00Z',
    stagedBy: 'owner',
    pilotStartedAt: '2026-12-30T01:00:00Z',
    pilotStartedBy: 'owner',
    promotedAt: null,
    promotedBy: null,
    withdrawnAt: null,
    withdrawnBy: null,
  });
  await store.setJSON(`${HOST_LINK_PREFIX}${MACHINE_ID}`, {
    accountId: 'acc_1',
    machineId: MACHINE_ID,
    linkedAt: '2026-12-20T00:00:00Z',
  });

  // Unauthenticated -> 401
  const unauthRes = await canaryAccessFn(
    new Request('https://hub.example/api/canary-access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: MACHINE_ID }),
    }),
  );
  assert.equal(unauthRes.status, 401);

  // Non-allowlisted machine -> 403
  const deniedRes = await canaryAccessFn(
    new Request('https://hub.example/api/canary-access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `${ACCOUNT_COOKIE}=${cookieValue}` },
      body: JSON.stringify({ machineId: OTHER_MACHINE_ID }),
    }),
  );
  assert.equal(deniedRes.status, 403);

  // Valid allowlisted + linked machine -> 200 with 15m HMAC URL + Ed25519 lease
  const okRes = await canaryAccessFn(
    new Request('https://hub.example/api/canary-access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `${ACCOUNT_COOKIE}=${cookieValue}` },
      body: JSON.stringify({ machineId: MACHINE_ID, artifactName: 'HNMO-1.1.0-rc.1.zip' }),
    }),
  );
  assert.equal(okRes.status, 200);
  const okBody = (await okRes.json()) as { ok: boolean; downloadUrl: string; lease: unknown; publicKeyPem: string };
  assert.equal(okBody.ok, true);
  assert.match(okBody.downloadUrl, /sig=/);

  const audit = (await store.get(CANARY_DOWNLOAD_AUDIT_KEY, { type: 'json' })) as Array<{ outcome: string; machineIdHash: string }>;
  assert.ok(Array.isArray(audit) && audit.length >= 2);
  assert.equal(audit[0].outcome, 'issued');
  assert.equal(audit[0].machineIdHash.includes(MACHINE_ID), false);
});
