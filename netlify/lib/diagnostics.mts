// HUB-110-HEALTH-DIAGNOSTICS: Safe boolean readiness flags for Owner Console diagnostics (zero raw secrets/keys/PII).
import { readPilotRelease } from './canary-rollout.mts';
import { readFeaturePolicy } from './features.mts';
import { licenceKey, type Store } from './hub.mts';
import { isStripeCheckoutEnabled } from './payment-policy.mts';
import { stripeSettings } from './shop.mts';

export interface ConsoleDiagnostics {
  blobsReachable: boolean;
  signingKeyConfigured: boolean;
  stripeConfigured: boolean;
  stripePaymentEnabled: boolean;
  enforceFeatureGates: boolean;
  canaryActive: boolean;
}

export async function readConsoleDiagnostics(
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConsoleDiagnostics> {
  let blobsReachable = false;
  try {
    await store.get('config/latest', { type: 'text' });
    blobsReachable = true;
  } catch {
    blobsReachable = false;
  }

  let signingKeyConfigured = false;
  try {
    signingKeyConfigured = Boolean(await licenceKey(store));
  } catch {
    signingKeyConfigured = false;
  }

  const stripe = stripeSettings(env);
  const stripeConfigured = Boolean(stripe);
  const stripePaymentEnabled = blobsReachable ? await isStripeCheckoutEnabled(store, stripe) : false;

  let enforceFeatureGates = false;
  try {
    enforceFeatureGates = (await readFeaturePolicy(store)).enforceFeatureGates;
  } catch {
    enforceFeatureGates = false;
  }

  let canaryActive = false;
  try {
    canaryActive = (await readPilotRelease(store))?.status === 'pilot';
  } catch {
    canaryActive = false;
  }

  return {
    blobsReachable,
    signingKeyConfigured,
    stripeConfigured,
    stripePaymentEnabled,
    enforceFeatureGates,
    canaryActive,
  };
}
