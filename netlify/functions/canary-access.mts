// HUB-110-W7-CANARY-LOCK: POST /api/canary-access
// Issues a 15-minute HMAC-signed pre-release download URL + machine-bound Ed25519 HNMO-CANARY-LEASE-V1 lease
// ONLY to authenticated Hub Google accounts whose linked machineId is in the active Canary pilot allowlist.

import { readAuthenticatedAccount } from '../lib/accounts.mts';
import {
  hashMachineId,
  readCanaryLeaseConfig,
  recordCanaryDownloadAudit,
  sha256Hex,
  signCanaryDownloadUrl,
  signCanaryLease,
} from '../lib/canary-lease.mts';
import { CANARY_PILOT_KEY, type PilotReleaseRecord } from '../lib/canary-rollout.mts';
import { HOST_LINK_PREFIX, type HostLinkRecord } from '../lib/host-links.mts';
import { ensureLicenceKey, hub, json } from '../lib/hub.mts';
import { privatePem } from '../lib/keys.mts';

const HEX16_RE = /^[0-9a-f]{16}$/;
const DEFAULT_LEASE_TTL_MS = 7 * 24 * 3600 * 1000;

function canaryHmacSecret(): string {
  return process.env.CANARY_URL_HMAC_SECRET || process.env.LICENCE_KEY_SECRET || '';
}

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'POST' });
  }

  const store = hub();
  const auth = await readAuthenticatedAccount(req, store);
  if (!auth) {
    return json({ error: 'authentication_required' }, 401);
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const machineId = typeof body?.machineId === 'string' ? body.machineId.trim().toLowerCase() : '';
  const artifactName = typeof body?.artifactName === 'string' && body.artifactName.trim() ? body.artifactName.trim() : 'HNMO-canary.zip';
  if (!HEX16_RE.test(machineId)) {
    return json({ error: 'invalid_machine_id' }, 400);
  }

  const now = new Date();
  const pilot = (await store.get(CANARY_PILOT_KEY, { type: 'json' })) as Partial<PilotReleaseRecord> | null;
  const pilotTag = typeof pilot?.tag === 'string' ? pilot.tag.trim() : '';
  const pilotMachines = Array.isArray(pilot?.testMachineIds) ? pilot.testMachineIds : [];
  if (!pilot || pilot.status !== 'pilot' || !pilotTag || !pilotMachines.includes(machineId)) {
    await recordCanaryDownloadAudit(store, {
      timestamp: now.toISOString(),
      machineIdHash: hashMachineId(machineId),
      accountHash: sha256Hex(auth.account.id),
      versionTag: pilotTag || 'none',
      artifactName,
      outcome: 'denied',
      reason: 'not_in_canary_allowlist',
    });
    return json({ error: 'not_in_canary_allowlist' }, 403);
  }

  const link = (await store.get(`${HOST_LINK_PREFIX}${machineId}`, { type: 'json' })) as HostLinkRecord | null;
  if (!link || link.accountId !== auth.account.id || link.revokedAt) {
    await recordCanaryDownloadAudit(store, {
      timestamp: now.toISOString(),
      machineIdHash: hashMachineId(machineId),
      accountHash: sha256Hex(auth.account.id),
      versionTag: pilotTag,
      artifactName,
      outcome: 'denied',
      reason: 'host_not_linked_to_account',
    });
    return json({ error: 'host_not_linked_to_account' }, 403);
  }

  const leaseCfg = await readCanaryLeaseConfig(store);
  const mHash = hashMachineId(machineId);
  if (leaseCfg.revokedMachineHashes.includes(mHash)) {
    await recordCanaryDownloadAudit(store, {
      timestamp: now.toISOString(),
      machineIdHash: mHash,
      accountHash: sha256Hex(auth.account.id),
      versionTag: pilotTag,
      artifactName,
      outcome: 'denied',
      reason: 'canary_access_revoked',
    });
    return json({ error: 'canary_access_revoked' }, 403);
  }

  const secret = canaryHmacSecret();
  if (!secret || secret.length < 16) {
    return json({ error: 'canary_signing_unconfigured' }, 503);
  }

  const urlRes = signCanaryDownloadUrl({
    baseUrl: `${new URL(req.url).origin}/api/canary-download`,
    versionTag: pilotTag,
    machineId,
    accountId: auth.account.id,
    artifactName,
    secret,
    now,
  });
  if (!urlRes.ok) {
    return json({ error: urlRes.error }, 400);
  }

  const key = await ensureLicenceKey(store);
  const leaseRes = signCanaryLease({
    machineId,
    versionTag: pilotTag,
    expiresAtUtc: new Date(now.getTime() + DEFAULT_LEASE_TTL_MS).toISOString(),
    revision: leaseCfg.revision,
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    now,
  });
  if (!leaseRes.ok) {
    return json({ error: leaseRes.error }, 400);
  }

  await recordCanaryDownloadAudit(store, {
    timestamp: now.toISOString(),
    machineIdHash: mHash,
    accountHash: sha256Hex(auth.account.id),
    versionTag: pilotTag,
    artifactName,
    outcome: 'issued',
  });

  return json({
    ok: true,
    versionTag: pilotTag,
    downloadUrl: urlRes.url,
    downloadExpiresAtUtc: urlRes.expiresAtUtc,
    lease: leaseRes.envelope,
    publicKeyPem: key.publicPem,
  });
};

export const config = { path: '/api/canary-access' };
