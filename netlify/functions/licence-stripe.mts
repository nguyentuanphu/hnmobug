// Payment webhooks of the licence shop, in one function.
// POST /api/licence-stripe: Stripe (signature checked over the exact body): a paid checkout issues the licence, a renewal
//      invoice extends it, a refund or dispute withdraws it.
// POST /api/licence-payos: PayOS (bank transfer/VietQR; signature over the sorted data fields): code '00' for the
//      order's amount issues the licence. PayOS checks the address with a test call when it is set up: answered 200.
import { hub, json, methodNotAllowed } from '../lib/hub.mts';
import { appendInFlightWebhookAudit, isStripeCheckoutEnabled, readPaymentPolicy } from '../lib/payment-policy.mts';
import { applyPayosWebhook, applyStripeEvent, authenticStripeEvent, detectStripeKeyMismatch, payosFor, stripeSettings } from '../lib/shop.mts';

export default async (req: Request) => {
  if (req.method !== 'POST') return methodNotAllowed('POST', 'method');
  const body = await req.text();
  if (body.length > 128_000) return json({ error: 'size' }, 413);
  const path = new URL(req.url).pathname;
  const store = hub();

  if (path === '/api/licence-payos') {
    const settings = await payosFor(store);
    if (!settings) return json({ error: 'offline' }, 503);
    let hook: unknown;
    try {
      hook = JSON.parse(body);
    } catch {
      return json({ error: 'body' }, 400);
    }
    const outcome = await applyPayosWebhook(store, hook, settings);
    return outcome === 'invalid' ? json({ error: 'signature' }, 400) : outcome === 'retry' ? json({ error: 'retry' }, 503) : json({ success: true });
  }

  if (detectStripeKeyMismatch()) return json({ error: 'mode_mismatch' }, 400);
  const policy = await readPaymentPolicy(store);
  const settings = stripeSettings();
  if (!settings) return json({ error: policy.enabled ? 'offline' : 'stripe_disabled' }, 503);
  const webhookKeys = settings.previousWebhookKey ? [settings.webhookKey, settings.previousWebhookKey] : settings.webhookKey;
  if (!authenticStripeEvent(body, req.headers.get('stripe-signature') ?? '', webhookKeys, Date.now(), policy.webhookReplayWindowSeconds)) {
    return json({ error: 'signature' }, 400);
  }
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return json({ error: 'body' }, 400);
  }
  const outcome = await applyStripeEvent(store, event, settings);
  if (outcome === 'retry') return json({ error: 'retry' }, 503);
  const enabled = await isStripeCheckoutEnabled(store, settings);
  if (!enabled && outcome === 'applied') {
    const eventId = typeof (event as { id?: unknown })?.id === 'string' ? (event as { id: string }).id : 'unknown';
    await appendInFlightWebhookAudit(store, eventId, policy);
    return json({ ok: true, receivedWhileDisabled: true });
  }
  return json({ ok: true });
};

export const config = { path: ['/api/licence-stripe', '/api/licence-payos'] };
