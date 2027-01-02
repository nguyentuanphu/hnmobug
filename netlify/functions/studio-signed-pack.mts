// MS-AF-02: GET /api/studio-signed-pack?hostId=<hex16>&kind=map|custom[&realmKey=<realmKey>]
// Authenticated host pull API for its newest signed Map Studio / Custom Modules envelope
// (only signed-in host, only its own pack, only when map-studio:enabled is on, <= 32 KB).

import { readAuthenticatedAccount } from '../lib/accounts.mts';
import { isLinkedTo, readHostLink } from '../lib/host-links.mts';
import { hub, json } from '../lib/hub.mts';
import {
  defaultOwnerSwitchRegistryState,
  isOwnerSwitchEnabledForHost,
  type OwnerSwitchRegistryState,
} from '../lib/owner-switch-registry.mts';
import { readReferralTimeGateState } from '../lib/referral-timegate-entitlement.mts';
import {
  MAX_CUSTOM_SERVER_BYTES,
  MAX_MAP_OVERRIDE_BYTES,
  resolveStudioPackVerifyPublicKey,
  STUDIO_PACK_STORAGE_PREFIX,
  verifyStudioEnvelope,
  type SignedStudioEnvelope,
} from '../lib/studio-signer.mts';

const HEX16_RE = /^[0-9a-f]{16}$/;
const REALM_KEY_RE = /^[a-z0-9_-]{1,32}$/;
const CUSTOM_SWITCH_KEYS = [
  'custom:titles-and-crest-glow',
  'custom:shader-tint-reskin',
  'custom:monster-invasion-builder',
  'custom:map-weather-festival',
  'custom:rank-badge-and-rings',
] as const;
const OWNER_SWITCH_REGISTRY_KEY = 'config/owner-switch-registry-v1';

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'GET') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'GET' });
  }

  const url = new URL(req.url);
  const hostId = (url.searchParams.get('hostId') ?? '').trim().toLowerCase();
  const kind = (url.searchParams.get('kind') ?? 'map').trim().toLowerCase();
  const realmKey = (url.searchParams.get('realmKey') ?? '').trim();
  if (!HEX16_RE.test(hostId) || (kind !== 'map' && kind !== 'custom')) {
    return json({ error: 'invalid_request' }, 400);
  }
  if (realmKey && !REALM_KEY_RE.test(realmKey)) {
    return json({ error: 'invalid_realm_key' }, 400);
  }

  const store = hub();
  const auth = await readAuthenticatedAccount(req, store);
  if (!auth) {
    return json({ error: 'unauthenticated' }, 401);
  }

  const link = await readHostLink(store, hostId);
  if (!isLinkedTo(link, auth.account.id)) {
    return json({ error: 'forbidden_host_mismatch' }, 403);
  }

  const { config: tgCfg } = await readReferralTimeGateState(store);
  if (!tgCfg.enabled || tgCfg.revokedMachineIds.includes(hostId)) {
    return json({ error: 'studio_disabled_or_revoked', enabled: false }, 403);
  }

  const switchState =
    ((await store.get(OWNER_SWITCH_REGISTRY_KEY, { type: 'json' })) as OwnerSwitchRegistryState | null) ??
    defaultOwnerSwitchRegistryState();
  if (kind === 'map') {
    if (!isOwnerSwitchEnabledForHost(switchState, 'map-studio:enabled', hostId)) {
      return json({ error: 'map_studio_disabled', enabled: false }, 403);
    }
  } else if (!CUSTOM_SWITCH_KEYS.some((key) => isOwnerSwitchEnabledForHost(switchState, key, hostId))) {
    return json({ error: 'custom_modules_disabled', enabled: false }, 403);
  }

  const stored =
    (realmKey
      ? await store.get(`${STUDIO_PACK_STORAGE_PREFIX}${hostId}/${kind}/${realmKey}`, { type: 'json' })
      : null)
    ?? (await store.get(`${STUDIO_PACK_STORAGE_PREFIX}${hostId}/${kind}`, { type: 'json' }));

  if (!stored || typeof stored !== 'object') {
    return json({ error: 'not-found' }, 404);
  }

  const envelope = stored as { payload?: { hostId?: string; realmKey?: string } };
  if (envelope.payload?.hostId?.trim().toLowerCase() !== hostId) {
    return json({ error: 'forbidden_host_mismatch' }, 403);
  }
  if (realmKey && envelope.payload?.realmKey?.trim().toLowerCase() !== realmKey.toLowerCase()) {
    return json({ error: 'not-found' }, 404);
  }

  const maxBytes = kind === 'custom' ? MAX_CUSTOM_SERVER_BYTES : MAX_MAP_OVERRIDE_BYTES;
  if (Buffer.byteLength(JSON.stringify(stored), 'utf8') > maxBytes) {
    return json({ error: 'envelope_oversized' }, 500);
  }

  const publicKeyPem = await resolveStudioPackVerifyPublicKey(store);
  if (!publicKeyPem) {
    return json({ error: 'verifier_not_configured' }, 503);
  }

  const expectedDomain = kind === 'custom' ? 'HNMO-CUSTOM-PACK-V1' : 'HNMO-MAP-OVERRIDE-V1';
  if (!verifyStudioEnvelope(stored as SignedStudioEnvelope<Record<string, unknown>>, expectedDomain, publicKeyPem)) {
    return json({ error: 'signature_invalid_or_expired' }, 403);
  }

  return json(stored, 200);
};

export const config = { path: '/api/studio-signed-pack' };
