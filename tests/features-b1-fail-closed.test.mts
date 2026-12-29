// HUB-110-B1: Port of HNMspare tests-spec/hub-b1-policy-fail-closed.test-spec.ts (B1-01..B1-19).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign as edSign, generateKeyPairSync } from 'node:crypto';
import {
  evaluateSignedFeaturePolicy,
  FEATURE_POLICY_DOMAIN,
  type SignedFeaturePolicy,
} from '../netlify/lib/features.mts';

const TEST_MACHINE = '0123456789abcdef';
const OTHER_MACHINE = 'fedcba9876543210';
const BASE_NOW = '2026-12-29T02:00:00.000Z';
const VALID_EXP = '2027-01-12T02:00:00.000Z';
const EXPIRED_AT = '2026-12-28T02:00:00.000Z';
const OVER_TTL_EXP = '2027-01-13T02:00:01.000Z';

function signEnvelope(
  claims: Record<string, unknown>,
  privPem: string,
  domain = FEATURE_POLICY_DOMAIN,
): SignedFeaturePolicy {
  const payloadJson = JSON.stringify(claims);
  const payload = Buffer.from(payloadJson, 'utf8').toString('base64');
  const signature = edSign(null, Buffer.concat([Buffer.from(domain, 'utf8'), Buffer.from(payloadJson, 'utf8')]), privPem).toString('base64');
  return {
    ...(claims as Omit<SignedFeaturePolicy, 'payload' | 'signature'>),
    payload,
    signature,
  };
}

function baseClaims(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    machine: TEST_MACHINE,
    enforceFeatureGates: false,
    globalDisable: [],
    enabledFeatures: ['ultimate-autoplay', 'directory'],
    disabledFeatures: [],
    revision: 5,
    issuedAt: BASE_NOW,
    expiresAt: VALID_EXP,
    ...overrides,
  };
}

test('HUB-110-B1 fail-closed invariants B1-01..B1-19 (strictly keeping enforceFeatureGates=false)', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const wrongKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  // B1-01 Valid signed policy with enforceFeatureGates=false
  const r01 = evaluateSignedFeaturePolicy(signEnvelope(baseClaims(), priv), pub, { machineId: TEST_MACHINE, nowUtc: BASE_NOW, persistedRevision: 4 });
  assert.equal(r01.status, 'Valid');
  assert.equal(r01.isVerified, true);
  assert.equal(r01.enforceFeatureGates, false);
  assert.equal(r01.isFeatureDisabled('ultimate-autoplay'), false);

  // B1-02 globalDisable kill-switch disables feature + child sub-features
  const r02 = evaluateSignedFeaturePolicy(
    signEnvelope(baseClaims({ globalDisable: ['ultimate-autoplay'], disabledFeatures: ['ultimate-autoplay'] }), priv),
    pub,
    { machineId: TEST_MACHINE, nowUtc: BASE_NOW, persistedRevision: 4 },
  );
  assert.equal(r02.status, 'Valid');
  assert.equal(r02.isFeatureDisabled('ultimate-autoplay'), true);
  assert.equal(r02.isFeatureDisabled('ultimate-autoplay:offlevel'), true);
  assert.equal(r02.isFeatureDisabled('directory'), false);

  // B1-03 Stripped signature -> InvalidSignature + retain prior kill-switch
  const env03 = signEnvelope(baseClaims(), priv);
  const r03 = evaluateSignedFeaturePolicy({ ...env03, signature: '' }, pub, {
    machineId: TEST_MACHINE, nowUtc: BASE_NOW, persistedRevision: 4,
    lastVerifiedGlobalDisable: ['directory'], lastVerifiedDisabledFeatures: ['directory'],
  });
  assert.equal(r03.status, 'InvalidSignature');
  assert.equal(r03.isVerified, false);
  assert.equal(r03.enforceFeatureGates, false);
  assert.equal(r03.isFeatureDisabled('directory'), true);

  // B1-04 Tampered payload byte -> InvalidSignature
  const env04 = signEnvelope(baseClaims(), priv);
  const badPayload = Buffer.from(env04.payload!, 'base64');
  badPayload[0] ^= 0xff;
  const r04 = evaluateSignedFeaturePolicy({ ...env04, payload: badPayload.toString('base64') }, pub, {
    machineId: TEST_MACHINE, nowUtc: BASE_NOW, persistedRevision: 4, lastVerifiedGlobalDisable: ['studio-content'],
  });
  assert.equal(r04.status, 'InvalidSignature');
  assert.deepEqual(r04.globalDisable, ['studio-content']);

  // B1-05 Wrong key & B1-06 Wrong domain prefix -> InvalidSignature
  assert.equal(evaluateSignedFeaturePolicy(signEnvelope(baseClaims(), wrongKey), pub, { machineId: TEST_MACHINE, nowUtc: BASE_NOW }).status, 'InvalidSignature');
  assert.equal(evaluateSignedFeaturePolicy(signEnvelope(baseClaims(), priv, 'HNMO-HOST-LINK-V1\n'), pub, { machineId: TEST_MACHINE, nowUtc: BASE_NOW }).status, 'InvalidSignature');

  // B1-07 Outer enforceFeatureGates mismatch & B1-08 GAP G2 outer hostRules mismatch -> EnvelopeMismatch
  const env07 = signEnvelope(baseClaims({ enforceFeatureGates: true }), priv);
  const r07 = evaluateSignedFeaturePolicy({ ...env07, enforceFeatureGates: false }, pub, { machineId: TEST_MACHINE, nowUtc: BASE_NOW, persistedRevision: 4 });
  assert.equal(r07.status, 'EnvelopeMismatch');
  assert.equal(r07.enforceFeatureGates, false);

  const env08 = signEnvelope(baseClaims({ hostRules: { offline: { players: 3 } } }), priv);
  const r08 = evaluateSignedFeaturePolicy({ ...env08, hostRules: { offline: { players: 10 } } as unknown as SignedFeaturePolicy['hostRules'] }, pub, {
    machineId: TEST_MACHINE, nowUtc: BASE_NOW, persistedRevision: 4,
  });
  assert.equal(r08.status, 'EnvelopeMismatch');
  assert.equal(r08.enforceFeatureGates, false);

  // B1-10 Expired & B1-11 >14d TTL -> Expired
  assert.equal(evaluateSignedFeaturePolicy(signEnvelope(baseClaims({ issuedAt: '2026-12-10T02:00:00.000Z', expiresAt: EXPIRED_AT }), priv), pub, {
    machineId: TEST_MACHINE, nowUtc: BASE_NOW, persistedRevision: 4,
  }).status, 'Expired');
  assert.equal(evaluateSignedFeaturePolicy(signEnvelope(baseClaims({ expiresAt: OVER_TTL_EXP }), priv), pub, {
    machineId: TEST_MACHINE, nowUtc: BASE_NOW, persistedRevision: 4,
  }).status, 'Expired');

  // B1-12 Revision downgrade & B1-13 Replay equal revision -> StaleRevision
  assert.equal(evaluateSignedFeaturePolicy(signEnvelope(baseClaims({ revision: 3 }), priv), pub, {
    machineId: TEST_MACHINE, nowUtc: BASE_NOW, persistedRevision: 5,
  }).status, 'StaleRevision');
  assert.equal(evaluateSignedFeaturePolicy(signEnvelope(baseClaims({ revision: 5, issuedAt: BASE_NOW }), priv), pub, {
    machineId: TEST_MACHINE, nowUtc: BASE_NOW, persistedRevision: 5, persistedIssuedAtUtc: BASE_NOW,
  }).status, 'StaleRevision');

  // B1-14 ClockRollback
  assert.equal(evaluateSignedFeaturePolicy(signEnvelope(baseClaims({ revision: 6 }), priv), pub, {
    machineId: TEST_MACHINE, nowUtc: '2026-12-20T00:00:00.000Z', persistedRevision: 5, persistedClockHighWaterUtc: '2026-12-29T01:00:00.000Z',
  }).status, 'ClockRollback');

  // B1-15 MachineMismatch & B1-16 developerMachine via legacyMachineId -> MachineMismatch
  assert.equal(evaluateSignedFeaturePolicy(signEnvelope(baseClaims({ machine: OTHER_MACHINE }), priv), pub, {
    machineId: TEST_MACHINE, nowUtc: BASE_NOW,
  }).status, 'MachineMismatch');
  assert.equal(evaluateSignedFeaturePolicy(signEnvelope(baseClaims({ machine: OTHER_MACHINE, developerMachine: true }), priv), pub, {
    machineId: TEST_MACHINE, legacyMachineId: OTHER_MACHINE, nowUtc: BASE_NOW,
  }).status, 'MachineMismatch');

  // B1-17 UnsupportedVersion
  assert.equal(evaluateSignedFeaturePolicy(signEnvelope(baseClaims({ version: 2 }), priv), pub, {
    machineId: TEST_MACHINE, nowUtc: BASE_NOW,
  }).status, 'UnsupportedVersion');

  // B1-18 Malformed & B1-19 Missing
  const r18 = evaluateSignedFeaturePolicy(null, pub, {
    machineId: TEST_MACHINE, nowUtc: BASE_NOW, stateCorrupt: true, lastVerifiedGlobalDisable: ['ultimate-autoplay'],
  });
  assert.equal(r18.status, 'Malformed');
  assert.equal(r18.isFeatureDisabled('ultimate-autoplay'), true);

  const r19 = evaluateSignedFeaturePolicy(null, pub, { machineId: TEST_MACHINE, nowUtc: BASE_NOW });
  assert.equal(r19.status, 'Missing');
  assert.equal(r19.enforceFeatureGates, false);
  assert.equal(r19.isFeatureDisabled('enterprise-security:anti-cheat'), false);
});
