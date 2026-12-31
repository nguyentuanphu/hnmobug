// HBX-AF-03: POST /api/smart-diagnostics
// Fail-closed (DEFAULT OFF): requires hub-brain:smart-diagnostics enabled, <= 10 KB redacted payload.

import { readFeaturePolicy } from '../lib/features.mts';
import { hub, json } from '../lib/hub.mts';
import {
  defaultOwnerSwitchRegistryState,
  isOwnerSwitchEnabledForHost,
  type OwnerSwitchRegistryState,
} from '../lib/owner-switch-registry.mts';
import { evaluateSmartDiagnostics, MAX_DIAGNOSTIC_PAYLOAD_BYTES } from '../lib/smart-diagnostics.mts';

export const SMART_DIAGNOSTICS_REGISTRY_KEY = 'config/owner-switch-registry-v1';

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'POST' });
  }

  const contentLen = Number(req.headers.get('content-length') ?? '');
  if (Number.isFinite(contentLen) && contentLen > MAX_DIAGNOSTIC_PAYLOAD_BYTES) {
    return json({ error: 'payload_too_large', maxBytes: MAX_DIAGNOSTIC_PAYLOAD_BYTES }, 413);
  }

  const store = hub();
  const [state, featurePolicy] = await Promise.all([
    store.get(SMART_DIAGNOSTICS_REGISTRY_KEY, { type: 'json' }) as Promise<OwnerSwitchRegistryState | null>,
    readFeaturePolicy(store).catch(() => null),
  ]);
  const effectiveState = state ?? defaultOwnerSwitchRegistryState();

  const disabledInPolicy = Boolean(featurePolicy?.globalDisable?.includes('hub-brain:smart-diagnostics'));
  if (!isOwnerSwitchEnabledForHost(effectiveState, 'hub-brain:smart-diagnostics') || disabledInPolicy) {
    return json({ error: 'smart_diagnostics_disabled', enabled: false }, 403);
  }

  const rawText = await req.text();
  if (Buffer.byteLength(rawText, 'utf8') > MAX_DIAGNOSTIC_PAYLOAD_BYTES) {
    return json({ error: 'payload_too_large', maxBytes: MAX_DIAGNOSTIC_PAYLOAD_BYTES }, 413);
  }
  const evaluated = evaluateSmartDiagnostics(rawText);
  if (!evaluated.ok) {
    return json({ error: evaluated.error }, evaluated.status);
  }

  return json(evaluated.result, 200);
};

export const config = { path: '/api/smart-diagnostics' };
