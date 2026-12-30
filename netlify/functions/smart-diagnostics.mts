// HBX-AF-03: POST /api/smart-diagnostics
// Fail-closed (DEFAULT OFF): requires hub-brain:smart-diagnostics enabled, <= 10 KB redacted payload.

import { hub, json } from '../lib/hub.mts';
import {
  defaultOwnerSwitchRegistryState,
  isOwnerSwitchEnabledForHost,
  type OwnerSwitchRegistryState,
} from '../lib/owner-switch-registry.mts';
import { evaluateSmartDiagnostics } from '../lib/smart-diagnostics.mts';

export const SMART_DIAGNOSTICS_REGISTRY_KEY = 'config/owner-switch-registry-v1';

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return json({ error: 'method-not-allowed' }, 405, { Allow: 'POST' });
  }

  const store = hub();
  const state =
    ((await store.get(SMART_DIAGNOSTICS_REGISTRY_KEY, { type: 'json' })) as OwnerSwitchRegistryState | null) ??
    defaultOwnerSwitchRegistryState();

  if (!isOwnerSwitchEnabledForHost(state, 'hub-brain:smart-diagnostics')) {
    return json({ error: 'smart_diagnostics_disabled', enabled: false }, 403);
  }

  const rawText = await req.text();
  const evaluated = evaluateSmartDiagnostics(rawText);
  if (!evaluated.ok) {
    return json({ error: evaluated.error }, evaluated.status);
  }

  return json(evaluated.result, 200);
};

export const config = { path: '/api/smart-diagnostics' };
