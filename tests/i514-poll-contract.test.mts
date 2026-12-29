import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import {
  sanitizeV1PollCommands,
  signHostPollEnvelope,
  validateHostPollRequest,
  verifyHostPollEnvelope,
} from '../netlify/lib/host-poll-contract.mts';

test('validateHostPollRequest enforces header-only Bearer auth, external consent, and owner-server exception', () => {
  const machineId = '0123456789abcdef';
  const reqWithAuth = new Request('https://hub.example/api/host-poll', {
    method: 'POST',
    headers: { Authorization: 'Bearer host-poll-token-123456' },
  });

  // External host without consentId or publicTermsAccepted -> 403
  const extDenied = validateHostPollRequest({
    req: reqWithAuth,
    body: { machineId, after: 'cur_1' },
    isOwnerServer: false,
    switches: { remoteControlEnabled: true, publicTermsAccepted: false },
  });
  assert.deepEqual(extDenied, { ok: false, status: 403, error: 'external_host_consent_required' });

  // External host with valid consentId + publicTermsAccepted -> ok
  const extOk = validateHostPollRequest({
    req: reqWithAuth,
    body: { machineId, after: 'cur_1' },
    isOwnerServer: false,
    consentId: 'consent_12345678',
    switches: { remoteControlEnabled: true, publicTermsAccepted: true },
  });
  assert.equal(extOk.ok, true);
  if (extOk.ok) {
    assert.equal(extOk.authMode, 'external-consent');
    assert.equal(extOk.switches.remoteControlEnabled, true);
    assert.equal(extOk.switches.publicTermsAccepted, true);
  }

  // Owner server with signed owner link + local confirmation -> allowed without external consentId
  const ownerOk = validateHostPollRequest({
    req: reqWithAuth,
    body: { machineId, after: 'cur_2' },
    isOwnerServer: true,
    hasSignedOwnerLink: true,
    hasLocalConfirmation: true,
    switches: { remoteControlEnabled: true, publicTermsAccepted: false },
  });
  assert.equal(ownerOk.ok, true);
  if (ownerOk.ok) assert.equal(ownerOk.authMode, 'owner-link');

  // Token in body -> 400
  const bodyToken = validateHostPollRequest({
    req: reqWithAuth,
    body: { machineId, token: 'leak' },
    isOwnerServer: true,
    hasSignedOwnerLink: true,
    hasLocalConfirmation: true,
    switches: { remoteControlEnabled: true, publicTermsAccepted: true },
  });
  assert.deepEqual(bodyToken, { ok: false, status: 400, error: 'token_in_body_forbidden' });
});

test('sanitizeV1PollCommands & verifyHostPollEnvelope reject restart, strip unknown fields, and reject tampered signatures', () => {
  assert.deepEqual(
    sanitizeV1PollCommands([{ id: 'c1', kind: 'restart', issuedAt: '2026-12-29T10:00:00Z' }]),
    { ok: false, error: 'restart_disallowed_in_v1' },
  );

  const sanitized = sanitizeV1PollCommands([
    { id: 'c2', kind: 'config-sync', issuedAt: '2026-12-29T10:00:00Z', extraEvilField: 'drop-me' },
  ]);
  assert.equal(sanitized.ok, true);
  if (sanitized.ok) {
    assert.deepEqual(sanitized.commands, [{ id: 'c2', kind: 'config-sync', issuedAt: '2026-12-29T10:00:00Z' }]);
  }

  const kp = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const signed = signHostPollEnvelope(
    {
      commands: [{ id: 'c2', kind: 'notice', issuedAt: '2026-12-29T10:00:00Z' }],
      switches: { remoteControlEnabled: true, publicTermsAccepted: true },
      after: 'cur_3',
    },
    kp.privateKey,
  );
  const verified = verifyHostPollEnvelope(signed, kp.publicKey);
  assert.equal(verified.ok, true);

  const [p, s] = signed.split('.');
  const tampered = `${p}.${s.slice(0, -2)}AA`;
  assert.deepEqual(verifyHostPollEnvelope(tampered, kp.publicKey), { ok: false, error: 'bad_signature' });
});
