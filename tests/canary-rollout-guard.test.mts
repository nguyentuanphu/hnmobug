import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createCanaryRolloutGuardState,
  promoteCanaryToStable,
  recordCanaryTelemetry,
  resolveChannelManifestForHost,
  rollbackToPreviousStable,
  stageOrPatchCanary,
  verifyCanaryGuardAuditChain,
  type CanaryChannelManifest,
} from '../netlify/lib/canary-rollout-guard.mts';

const SHA_108 = 'a'.repeat(64);
const SHA_RC2 = 'b'.repeat(64);
const SHA_109 = 'c'.repeat(64);
const KEY_ID = '0123456789abcdef';
const CANARY_HOST = '1111222233334444';
const PUBLIC_HOST = '9999888877776666';

const MANIFEST_108: CanaryChannelManifest = {
  version: '1.0.8',
  manifestSha256: SHA_108,
  signatureVerified: true,
  signatureKeyId: KEY_ID,
  releasedAt: '2026-12-20T00:00:00.000Z',
};

test('HUB-110-CANARY-ROLLOUT-GUARD: allowlist isolation, hotfix-on-canary, signed promotion, and rollback preserving telemetry', () => {
  let state = createCanaryRolloutGuardState({
    initialStable: MANIFEST_108,
    allowlistedHostIds: [CANARY_HOST, 'invalid-id'],
  });
  assert.deepEqual(state.allowlistedHostIds, [CANARY_HOST]);

  // Stage 1.0.9-rc.2 on canary
  const staged = stageOrPatchCanary(
    state,
    {
      version: '1.0.9-rc.2',
      manifestSha256: SHA_RC2,
      signatureVerified: true,
      signatureKeyId: KEY_ID,
      releasedAt: '2026-12-29T18:00:00.000Z',
    },
    'owner@hnmo.au',
    'initial canary',
  );
  assert.equal(staged.ok, true);
  if (!staged.ok) return;
  state = staged.state;

  // Allowlisted host gets canary; non-allowlisted host always gets stable
  assert.equal(resolveChannelManifestForHost(state, CANARY_HOST).channel, 'canary');
  assert.equal(resolveChannelManifestForHost(state, CANARY_HOST).manifest.version, '1.0.9-rc.2');
  assert.equal(resolveChannelManifestForHost(state, PUBLIC_HOST).channel, 'stable');
  assert.equal(resolveChannelManifestForHost(state, PUBLIC_HOST).manifest.version, '1.0.8');

  // Record canary telemetry
  state = recordCanaryTelemetry(state, {
    machineId: CANARY_HOST,
    version: '1.0.9-rc.2',
    reportedAt: '2026-12-29T18:10:00.000Z',
    healthy: true,
  });

  // Hotfix-on-canary: 1.0.9-rc.2 -> 1.0.9
  const patched = stageOrPatchCanary(
    state,
    {
      version: '1.0.9',
      manifestSha256: SHA_109,
      signatureVerified: true,
      signatureKeyId: KEY_ID,
      releasedAt: '2026-12-29T18:30:00.000Z',
    },
    'owner@hnmo.au',
    'hotfix on canary',
  );
  assert.equal(patched.ok, true);
  if (!patched.ok) return;
  state = patched.state;
  assert.equal(resolveChannelManifestForHost(state, CANARY_HOST).manifest.version, '1.0.9');

  // Promote canary -> stable with SHA-256 confirmation
  const wrongSha = promoteCanaryToStable(state, SHA_RC2, 'owner@hnmo.au');
  assert.equal(wrongSha.ok, false);
  if (!wrongSha.ok) assert.equal(wrongSha.error, 'sha256_mismatch');

  const promoted = promoteCanaryToStable(state, SHA_109, 'owner@hnmo.au');
  assert.equal(promoted.ok, true);
  if (!promoted.ok) return;
  state = promoted.state;

  assert.equal(resolveChannelManifestForHost(state, PUBLIC_HOST).manifest.version, '1.0.9');
  assert.equal(state.previousStable?.version, '1.0.8');

  // Instant rollback restores 1.0.8 without deleting canary telemetry
  const rolled = rollbackToPreviousStable(state, 'owner@hnmo.au', 'regression detected');
  assert.equal(rolled.ok, true);
  if (!rolled.ok) return;
  state = rolled.state;

  assert.equal(resolveChannelManifestForHost(state, PUBLIC_HOST).manifest.version, '1.0.8');
  assert.equal(state.telemetry.length, 1);
  assert.equal(state.telemetry[0].version, '1.0.9-rc.2');
  assert.equal(state.auditTrail.length, 4);
  assert.deepEqual(
    state.auditTrail.map((e) => e.action),
    ['canary-published', 'canary-patched', 'promoted-to-stable', 'rolled-back'],
  );
  assert.equal(verifyCanaryGuardAuditChain(state.auditTrail), true);
});

test('HUB-110-CANARY-ROLLOUT-GUARD: rejects unsigned manifest promotion and missing previousStable rollback', () => {
  const state = createCanaryRolloutGuardState({
    initialStable: MANIFEST_108,
    allowlistedHostIds: [CANARY_HOST],
  });

  const unsignedStage = stageOrPatchCanary(
    state,
    {
      version: '1.0.9',
      manifestSha256: SHA_109,
      signatureVerified: false,
      signatureKeyId: null,
      releasedAt: '2026-12-29T18:40:00.000Z',
    },
    'owner@hnmo.au',
  );
  assert.equal(unsignedStage.ok, false);
  if (!unsignedStage.ok) {
    assert.equal(unsignedStage.error, 'unsigned_manifest_rejected');
  }

  const noPrev = rollbackToPreviousStable(state, 'owner@hnmo.au', 'nothing to roll back');
  assert.equal(noPrev.ok, false);
  if (!noPrev.ok) {
    assert.equal(noPrev.error, 'no_previous_stable');
  }
});
