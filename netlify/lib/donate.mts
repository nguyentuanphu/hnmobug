// Host donations to the HNMO developer (i308): configured only on the Hub console, carried to every HNMO AdminPanel
// via GET /api/licence-packages, and started via POST /api/donate-checkout. Never issues or alters any licence.
// Records (kept strictly separate from shop-orders/ and shop-ledger/):
//   config/donate               DonateSettings (master toggle, per-method toggles, suggested VND amounts, EN/VI copy)
//   donations/<uuid>            DonationRecord (amount, currency='vnd', provider, status, checkout/transfer metadata)
//   donate-index/recent         Bounded newest-first index of recent donation IDs (avoids full prefix scans on console load)
//   donate-refs/<kind>/<id>     session, intent, payos orderCode, or transfer note -> donation id
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { RequestRecord, Store } from './hub.mts';
import { listJson, READ_AT_ONCE } from './hub.mts';
import {
  TRANSFER_ALPHABET,
  TRANSFER_DAYS,
  amountText,
  authenticPayos,
  bankSettings,
  hubOrigin,
  payosFor,
  payosSignature,
  readText,
  stripeSettings,
  type BankSettings,
  type CheckoutAnswer,
  type Provider,
  type Receipt,
  ShopError,
  type StripeSettings,
  type Text,
} from './shop.mts';
import { mutate } from './ledger.mts';

export const MIN_DONATE_VND = 10_000;
export const STRIPE_MIN_DONATION_VND = 20_000;
export const MAX_DONATE_VND = 500_000_000;
export const DONATE_IP_CHECKOUTS_PER_DAY = 20;
export const MAX_RECENT_DONATIONS = 200;
const DAY = 86_400_000;
const DONATION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DONATION_INDEX_KEY = 'donate-index/recent';
const THANK_YOU_CLAIMS_RECEIPT_EN = /\breceived\b/i;
const THANK_YOU_CLAIMS_RECEIPT_VI = /(?:đã\s+nhận|nhận\s+được|\bda\s+nhan\b|\bnhan\s+duoc\b)/i;

const claimsReceipt = (value: string): boolean => {
  const norm = value.normalize('NFC');
  return THANK_YOU_CLAIMS_RECEIPT_EN.test(norm) || THANK_YOU_CLAIMS_RECEIPT_VI.test(norm);
};

export interface DonateMethods {
  qr: boolean;
  transfer: boolean;
  other: boolean;
}

export interface DonateSettings {
  enabled: boolean;
  methods: DonateMethods;
  amounts: number[];
  stripTitle: Text;
  stripMessage: Text;
  buttonLabel: Text;
  thankYou: Text;
}

export const DEFAULT_DONATE_SETTINGS: DonateSettings = {
  enabled: false,
  methods: { qr: true, transfer: true, other: true },
  amounts: [50_000, 100_000, 200_000, 500_000],
  stripTitle: { en: 'Support HNMO', vi: 'Ủng hộ phát triển HNMO' },
  stripMessage: { en: 'Enjoying HNMO? Help keep updates coming.', vi: 'HNMO hữu ích cho server của bạn? Chung tay ủng hộ cập nhật.' },
  buttonLabel: { en: 'Donate', vi: 'Ủng hộ' },
  thankYou: {
    en: 'Thank you for supporting HNMO! If you completed the payment step, we deeply appreciate it.',
    vi: 'Cảm ơn bạn đã ủng hộ HNMO! Nếu bạn đã hoàn tất bước thanh toán, chúng tôi rất trân trọng sự đồng hành của bạn.',
  },
};

export type DonationStatus = 'pending' | 'awaiting-transfer' | 'paid' | 'refunded' | 'cancelled' | 'expired' | 'failed';

export interface PublicDonateSettings extends DonateSettings {
  minCardVnd: number;
}

export interface DonationRecord {
  id: string;
  at: string;
  machine: string;
  request?: string;
  currency: 'vnd';
  amount: number;
  provider: Provider;
  status: DonationStatus;
  checkoutUrl?: string;
  qrCode?: string;
  sessionId?: string;
  paymentIntent?: string;
  orderCode?: number;
  transferCode?: string;
  paidAt?: string;
  refundedAt?: string;
  note?: string;
  receipts?: Receipt[];
}

interface DonationIndexEntry {
  id: string;
  at: string;
}

export type DonateCheckoutAnswer =
  | { url: string; order: string; qrCode?: string }
  | { order: string; bank: { bin: string; account: string; accountName: string }; amount: number; note: string };

const parseUrl = (value: unknown): URL | null => {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

const makeOrderCode = (now: Date): number =>
  Number(`${String(now.getTime() % 1_000_000_000).padStart(9, '0')}${String(randomBytes(2).readUInt16BE() % 1000).padStart(3, '0')}`);

const donationKey = (id: string) => `donations/${id}`;
type DonateRefKind = 'session' | 'intent' | 'payos' | 'transfer';
const donateRefKey = (kind: DonateRefKind, id: string | number) => `donate-refs/${kind}/${id}`;
const donateRefundSeen = (intent: string) => `donate-events/refund-${intent}`;

const donateLifeMs = (d: DonationRecord) => (d.provider === 'bank' ? TRANSFER_DAYS * DAY : 30 * 60_000);
const isDonateLive = (d: DonationRecord, now: Date) =>
  (d.status === 'pending' || d.status === 'awaiting-transfer') && now.getTime() - Date.parse(d.at) < donateLifeMs(d);

/** Parses and validates Hub donation settings; returns null when any required field is invalid. */
export function parseDonateSettings(value: unknown): DonateSettings | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.enabled !== 'boolean') return null;
  if (!v.methods || typeof v.methods !== 'object' || Array.isArray(v.methods)) return null;
  const m = v.methods as Record<string, unknown>;
  if (typeof m.qr !== 'boolean' || typeof m.transfer !== 'boolean' || typeof m.other !== 'boolean') return null;
  if (!Array.isArray(v.amounts) || v.amounts.length > 10) return null;
  const amounts: number[] = [];
  for (const entry of v.amounts) {
    if (!Number.isInteger(entry) || (entry as number) < MIN_DONATE_VND || (entry as number) > MAX_DONATE_VND) return null;
    if (!amounts.includes(entry as number)) amounts.push(entry as number);
  }
  const stripTitle = readText(v.stripTitle, 80);
  const stripMessage = readText(v.stripMessage, 240);
  const buttonLabel = readText(v.buttonLabel, 40);
  const thankYou = readText(v.thankYou, 300);
  if (!stripTitle || !stripMessage || !buttonLabel || !thankYou) return null;
  if (claimsReceipt(thankYou.en) || claimsReceipt(thankYou.vi)) return null;
  return {
    enabled: v.enabled,
    methods: { qr: m.qr, transfer: m.transfer, other: m.other },
    amounts,
    stripTitle,
    stripMessage,
    buttonLabel,
    thankYou,
  };
}

/** Reads the Hub's donation settings, falling back to disabled defaults when unset. */
export async function readDonateSettings(store: Store): Promise<DonateSettings> {
  return parseDonateSettings(await store.get('config/donate', { type: 'json' })) ?? DEFAULT_DONATE_SETTINGS;
}

/** Validates and saves the Hub's donation settings; returns null when invalid. */
export async function saveDonateSettings(store: Store, value: unknown): Promise<DonateSettings | null> {
  const parsed = parseDonateSettings(value);
  if (!parsed) return null;
  await store.setJSON('config/donate', parsed);
  return parsed;
}

/** Projects Hub donation settings for /api/licence-packages: hides the strip whenever every method is off. */
export function publicDonateSettings(settings: DonateSettings): PublicDonateSettings {
  const anyMethod = settings.methods.qr || settings.methods.transfer || settings.methods.other;
  return { ...settings, enabled: settings.enabled && anyMethod, minCardVnd: STRIPE_MIN_DONATION_VND };
}

async function addDonationToIndex(store: Store, entry: DonationIndexEntry): Promise<void> {
  await mutate<DonationIndexEntry[], void>(store, DONATION_INDEX_KEY, async current => {
    const existing = Array.isArray(current) ? current.filter(e => e && typeof e.id === 'string' && typeof e.at === 'string' && e.id !== entry.id) : [];
    const next = [entry, ...existing]
      .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
      .slice(0, MAX_RECENT_DONATIONS);
    return { next, result: undefined };
  });
}

/** Removes a deleted unpaid donation ID from the bounded console index (no-op if index is absent). */
export async function removeDonationFromIndex(store: Store, id: string): Promise<void> {
  await mutate<DonationIndexEntry[], void>(store, DONATION_INDEX_KEY, async current => {
    if (!Array.isArray(current)) return { keep: undefined };
    const next = current.filter(entry => entry.id !== id);
    if (next.length === current.length) return { keep: undefined };
    return { next, result: undefined };
  });
}

export async function readDonation(store: Store, id: unknown): Promise<DonationRecord | null> {
  if (typeof id !== 'string' || !DONATION_UUID.test(id)) return null;
  return (await store.get(donationKey(id), { type: 'json' })) as DonationRecord | null;
}

async function updateDonation(store: Store, id: string, edit: (current: DonationRecord) => DonationRecord | null) {
  let changed = false;
  const saved = await mutate<DonationRecord, DonationRecord | null>(store, donationKey(id), async current => {
    if (!current) return { keep: null };
    const next = edit(current);
    if (!next) return { keep: current };
    changed = true;
    return { next, result: next };
  });
  return { donation: saved, changed };
}

export async function donationByRef(store: Store, kind: DonateRefKind, refId: string | number): Promise<DonationRecord | null> {
  const id = await store.get(donateRefKey(kind, refId));
  return typeof id === 'string' ? readDonation(store, id) : null;
}

async function recordDonationPaid(store: Store, id: string, receipt: Receipt, now: Date, note?: string): Promise<DonationRecord | null> {
  const { donation } = await updateDonation(store, id, d => {
    const known = (d.receipts ?? []).some(r => r.ref === receipt.ref && r.kind === receipt.kind);
    if (known) return null;
    const receipts = [...(d.receipts ?? []), receipt].slice(-10);
    if (d.status === 'pending' || d.status === 'awaiting-transfer' || d.status === 'expired' || d.status === 'cancelled') {
      return { ...d, status: 'paid', paidAt: d.paidAt ?? now.toISOString(), receipts, ...(note ? { note } : {}) };
    }
    return { ...d, receipts };
  });
  return donation;
}

export interface DonationCheckoutInput {
  machine: string;
  request?: RequestRecord | null;
  amount: unknown;
  currency: unknown;
  provider: unknown;
  idempotencyKey?: unknown;
}

interface DonationIdempotencyRecord {
  id: string;
  amount: number;
  provider: Provider;
}

const DONATE_IDEMPOTENCY_RE = /^[A-Za-z0-9_-]{8,64}$/;

function cleanDonateIdempotencyKey(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return DONATE_IDEMPOTENCY_RE.test(trimmed) ? trimmed : null;
}

function donateIdempotencyPath(machine: string, key: string): string {
  const digest = createHash('sha256').update(`${machine}|${key}`).digest('hex').slice(0, 32);
  return `donate-idem/${digest}`;
}

async function claimDonationIdempotency(
  store: Store,
  keyPath: string,
  entry: DonationIdempotencyRecord,
): Promise<{ claimed: true; entry: DonationIdempotencyRecord } | { claimed: false; entry: DonationIdempotencyRecord }> {
  return mutate<DonationIdempotencyRecord, { claimed: true; entry: DonationIdempotencyRecord } | { claimed: false; entry: DonationIdempotencyRecord }>(
    store,
    keyPath,
    async (current) => {
      if (current && typeof current.id === 'string') {
        return { keep: { claimed: false, entry: current } };
      }
      return { next: entry, result: { claimed: true, entry } };
    },
  );
}

async function resumePendingDonation(
  store: Store,
  earlier: DonationRecord,
  amount: number,
  provider: Provider,
  stripe: StripeSettings | null,
  payos: Awaited<ReturnType<typeof payosFor>>,
  bank: BankSettings | null,
  send: typeof fetch,
  env: NodeJS.ProcessEnv,
  now: Date,
): Promise<DonateCheckoutAnswer> {
  if (earlier.amount !== amount || earlier.provider !== provider || earlier.currency !== 'vnd') {
    throw new ShopError('idempotency-conflict', 409);
  }
  await expireDonationIfOld(store, earlier, now);
  if (!isDonateLive(earlier, now)) {
    throw new ShopError('idempotency-conflict', 409);
  }
  if (provider === 'bank') {
    if (!earlier.transferCode || !bank) throw new ShopError('offline', 503);
    return {
      order: earlier.id,
      bank: { bin: bank.bin, account: bank.account, accountName: bank.accountName },
      amount: earlier.amount,
      note: earlier.transferCode,
    } satisfies CheckoutAnswer;
  }
  if (earlier.checkoutUrl) {
    return {
      order: earlier.id,
      url: earlier.checkoutUrl,
      ...(earlier.qrCode ? { qrCode: earlier.qrCode } : {}),
    };
  }
  return openDonationProviderPage(store, earlier, stripe, payos, send, env);
}

async function openDonationProviderPage(
  store: Store,
  record: DonationRecord,
  stripe: StripeSettings | null,
  payos: Awaited<ReturnType<typeof payosFor>>,
  send: typeof fetch,
  env: NodeJS.ProcessEnv,
): Promise<DonateCheckoutAnswer> {
  const id = record.id;
  const amount = record.amount;
  const origin = hubOrigin(env);
  const back = (result: 'paid' | 'cancelled') => `${origin}/?donation=${result}&order=${id}`;

  if (record.provider === 'stripe') {
    // Do NOT pass payment_method_types so Stripe offers card, Apple Pay, and Google Pay automatically.
    const fields = new URLSearchParams({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'vnd',
      'line_items[0][price_data][unit_amount]': String(amount),
      'line_items[0][price_data][product_data][name]': 'HNMO · Developer Donation',
      'metadata[hnmo_donation]': id,
      client_reference_id: id,
      'payment_intent_data[metadata][hnmo_donation]': id,
      success_url: back('paid'),
      cancel_url: back('cancelled'),
    });
    const result = await send('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + stripe!.apiKey,
        'Idempotency-Key': `donate-${id}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: fields,
      signal: AbortSignal.timeout(10_000),
    });
    if (!result.ok) {
      if (result.status >= 400 && result.status < 500 && result.status !== 408 && result.status !== 409 && result.status !== 429) {
        await updateDonation(store, id, d => d.status === 'pending' ? { ...d, status: 'failed', note: 'provider refused' } : null);
      }
      throw new ShopError('checkout', 502);
    }
    const data = await result.json() as { id?: string; url?: string; livemode?: boolean };
    const url = parseUrl(data.url);
    if (!url || url.origin !== 'https://checkout.stripe.com' || url.username || url.password
      || data.livemode !== stripe!.live || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(data.id ?? '')) {
      throw new ShopError('checkout', 502);
    }
    await updateDonation(store, id, d => ({ ...d, sessionId: data.id, checkoutUrl: url.href }));
    await store.set(donateRefKey('session', data.id!), id);
    return { order: id, url: url.href };
  }

  // PayOS QR checkout (description <= 9 chars for non-linked VietQR bank accounts).
  const orderCode = record.orderCode!;
  const description = `HNDN${String(orderCode).slice(-5)}`;
  const signed = { amount, cancelUrl: back('cancelled'), description, orderCode, returnUrl: back('paid') };
  const result = await send('https://api-merchant.payos.vn/v2/payment-requests', {
    method: 'POST',
    headers: { 'x-client-id': payos!.clientId, 'x-api-key': payos!.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...signed,
      items: [{ name: 'HNMO Donation', quantity: 1, price: amount }],
      signature: payosSignature(signed, payos!.checksumKey),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!result.ok) {
    if (result.status >= 400 && result.status < 500 && result.status !== 408 && result.status !== 409 && result.status !== 429) {
      await updateDonation(store, id, d => d.status === 'pending' ? { ...d, status: 'failed', note: 'provider refused' } : null);
    }
    throw new ShopError('checkout', 502);
  }
  const answer = await result.json() as { code?: string; data?: { checkoutUrl?: string; orderCode?: number; amount?: number; qrCode?: string } };
  const url = parseUrl(answer.data?.checkoutUrl);
  if (answer.code !== '00' || !url || url.protocol !== 'https:' || !/(^|\.)payos\.vn$/.test(url.hostname)
    || answer.data?.orderCode !== orderCode || answer.data?.amount !== amount) {
    throw new ShopError('checkout', 502);
  }
  const qrCode = typeof answer.data?.qrCode === 'string' && /^[\x20-\x7E]{16,1000}$/.test(answer.data.qrCode)
    ? answer.data.qrCode
    : undefined;
  await updateDonation(store, id, d => ({ ...d, checkoutUrl: url.href, ...(qrCode ? { qrCode } : {}) }));
  return { order: id, url: url.href, ...(qrCode ? { qrCode } : {}) };
}

/** Opens a standalone donation checkout via Stripe, PayOS, or VietQR bank transfer; never issues a licence. */
export async function startDonationCheckout(
  store: Store,
  input: DonationCheckoutInput,
  send: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<DonateCheckoutAnswer> {
  const settings = await readDonateSettings(store);
  if (!settings.enabled) throw new ShopError('donation-disabled', 403);
  if (input.currency !== 'vnd') throw new ShopError('currency', 400);
  if (!Number.isInteger(input.amount) || (input.amount as number) < MIN_DONATE_VND || (input.amount as number) > MAX_DONATE_VND) {
    throw new ShopError('amount', 400);
  }
  const amount = input.amount as number;
  const provider = (['stripe', 'payos', 'bank'] as const).find(p => p === input.provider);
  if (!provider) throw new ShopError('provider', 400);
  const idemKey = cleanDonateIdempotencyKey(input.idempotencyKey);
  if (idemKey === null) throw new ShopError('idempotency', 400);
  if (provider === 'stripe' && amount < STRIPE_MIN_DONATION_VND) {
    throw new ShopError('card-minimum', 400, { minCardVnd: STRIPE_MIN_DONATION_VND });
  }

  const methodEnabled = provider === 'payos' ? settings.methods.qr : provider === 'bank' ? settings.methods.transfer : settings.methods.other;
  if (!methodEnabled) throw new ShopError('method-disabled', 403);

  const stripe = stripeSettings(env);
  const payos = await payosFor(store, env);
  const bank: BankSettings | null = provider === 'bank' ? await bankSettings(store) : null;
  if ((provider === 'stripe' && !stripe) || (provider === 'payos' && !payos) || (provider === 'bank' && !bank)) {
    throw new ShopError('offline', 503);
  }

  const idemPath = idemKey ? donateIdempotencyPath(input.machine, idemKey) : null;
  if (idemPath) {
    const existingClaim = (await store.get(idemPath, { type: 'json' })) as DonationIdempotencyRecord | null;
    if (existingClaim) {
      if (existingClaim.amount !== amount || existingClaim.provider !== provider) {
        throw new ShopError('idempotency-conflict', 409);
      }
      const earlier = await readDonation(store, existingClaim.id);
      if (!earlier) throw new ShopError('idempotency-conflict', 409);
      return resumePendingDonation(store, earlier, amount, provider, stripe, payos, bank, send, env, now);
    }
  }

  const id = randomUUID();
  const record: DonationRecord = {
    id,
    at: now.toISOString(),
    machine: input.machine,
    ...(input.request ? { request: input.request.id } : {}),
    currency: 'vnd',
    amount,
    provider,
    status: provider === 'bank' ? 'awaiting-transfer' : 'pending',
  };
  if (provider === 'bank') {
    record.transferCode = `${bank!.notePrefix}DN${Array.from(randomBytes(6), b => TRANSFER_ALPHABET[b % TRANSFER_ALPHABET.length]).join('')}`.slice(0, 48);
  }
  if (provider === 'payos') {
    let code = 0;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = makeOrderCode(now);
      if (candidate <= 0) continue;
      const [shopHit, donateHit] = await Promise.all([
        store.get(`shop-refs/payos/${candidate}`),
        store.get(donateRefKey('payos', candidate)),
      ]);
      if (!shopHit && !donateHit) {
        code = candidate;
        break;
      }
    }
    if (!code) throw new ShopError('busy', 503);
    record.orderCode = code;
  }

  await store.setJSON(donationKey(id), record, { onlyIfNew: true });
  if (idemPath) {
    const claim = await claimDonationIdempotency(store, idemPath, { id, amount, provider });
    if (!claim.claimed) {
      await store.delete(donationKey(id));
      if (claim.entry.amount !== amount || claim.entry.provider !== provider) {
        throw new ShopError('idempotency-conflict', 409);
      }
      const earlier = await readDonation(store, claim.entry.id);
      if (!earlier) throw new ShopError('busy', 503);
      return resumePendingDonation(store, earlier, amount, provider, stripe, payos, bank, send, env, now);
    }
  }

  await addDonationToIndex(store, { id, at: record.at });
  if (record.transferCode) {
    await store.set(donateRefKey('transfer', record.transferCode), id);
    return {
      order: id,
      bank: { bin: bank!.bin, account: bank!.account, accountName: bank!.accountName },
      amount,
      note: record.transferCode,
    } satisfies CheckoutAnswer;
  }
  if (record.orderCode) await store.set(donateRefKey('payos', record.orderCode), id);

  return openDonationProviderPage(store, record, stripe, payos, send, env);
}

/** Handles Stripe checkout completion / refund webhooks for donations without issuing any licence. */
export async function applyDonationStripeEvent(
  store: Store,
  eventType: string,
  object: {
    id?: string;
    metadata?: Record<string, string>;
    client_reference_id?: string;
    currency?: string;
    amount_total?: number;
    payment_status?: string;
    payment_intent?: string | null;
  },
  _settings: StripeSettings,
  now = new Date(),
): Promise<'applied' | 'ignored'> {
  if (eventType === 'checkout.session.completed' || eventType === 'checkout.session.async_payment_succeeded') {
    const id = object.metadata?.hnmo_donation ?? object.client_reference_id;
    const donation = await readDonation(store, id);
    if (!donation || donation.provider !== 'stripe') return 'ignored';
    if (typeof object.id !== 'string' || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(object.id)) return 'ignored';
    if ((donation.sessionId && donation.sessionId !== object.id)
      || donation.currency !== object.currency
      || donation.amount !== object.amount_total
      || (object.payment_status !== 'paid' && object.payment_status !== 'no_payment_required')) {
      return 'ignored';
    }
    if (!donation.sessionId) {
      const saved = await updateDonation(store, donation.id, d => d.sessionId ? null : { ...d, sessionId: object.id });
      if (saved.changed) {
        await store.set(donateRefKey('session', object.id), donation.id);
      } else if (saved.donation?.sessionId && saved.donation.sessionId !== object.id) {
        return 'ignored';
      }
    }
    const intent = typeof object.payment_intent === 'string' ? object.payment_intent : null;
    if (intent) {
      const savedIntent = await updateDonation(store, donation.id, d => d.paymentIntent === intent ? null : { ...d, paymentIntent: intent });
      if (savedIntent.changed || savedIntent.donation?.paymentIntent === intent) {
        await store.set(donateRefKey('intent', intent), donation.id);
      }
    }
    const refundedEarly = Boolean(intent && await store.get(donateRefundSeen(intent)));
    await recordDonationPaid(
      store,
      donation.id,
      { kind: 'purchase', ref: object.id, amount: donation.amount, currency: 'vnd', source: 'stripe', at: now.toISOString() },
      now,
      refundedEarly ? 'refunded-before-paid' : undefined,
    );
    if (refundedEarly) {
      await updateDonation(store, donation.id, d => d.status === 'refunded'
        ? null
        : { ...d, status: 'refunded', refundedAt: d.refundedAt ?? now.toISOString(), note: d.note && d.note !== 'refunded-before-paid' ? d.note : 'refunded' });
    }
    return 'applied';
  }
  if (eventType === 'charge.refunded' || eventType === 'charge.dispute.created') {
    if (typeof object.payment_intent !== 'string') return 'ignored';
    const intent = object.payment_intent;
    const donation = await donationByRef(store, 'intent', intent);
    if (!donation) return 'ignored';
    const reason = eventType === 'charge.refunded' ? 'refunded' : 'payment disputed';
    await updateDonation(store, donation.id, d => d.status === 'refunded' ? null : { ...d, status: 'refunded', refundedAt: now.toISOString(), note: reason });
    return 'applied';
  }
  return 'ignored';
}

/** Remembers an early Stripe refund when neither a shop order nor a donation has recorded the intent yet. */
export async function rememberDonationEarlyRefund(store: Store, intent: string, now = new Date()): Promise<void> {
  await store.set(donateRefundSeen(intent), now.toISOString());
}

/** Handles verified PayOS webhooks for donation order codes without issuing any licence. */
export async function applyDonationPayosWebhook(
  store: Store,
  hook: { code?: string; data?: Record<string, unknown>; signature?: unknown },
  checksumKey: string,
  now = new Date(),
): Promise<'applied' | 'ignored' | 'invalid'> {
  if (!hook.data || typeof hook.data !== 'object' || !authenticPayos(hook.data, hook.signature, checksumKey)) return 'invalid';
  const orderCode = hook.data.orderCode;
  if (!Number.isInteger(orderCode)) return 'ignored';
  const donation = await donationByRef(store, 'payos', orderCode as number);
  if (!donation || donation.provider !== 'payos' || donation.orderCode !== orderCode) return 'ignored';
  if (hook.code !== '00' || hook.data.code !== '00' || hook.data.amount !== donation.amount) return 'ignored';
  if (hook.data.currency !== undefined && hook.data.currency !== 'VND') return 'ignored';
  await recordDonationPaid(store, donation.id, { kind: 'purchase', ref: `payos-${orderCode}`, amount: donation.amount, currency: 'vnd', source: 'payos', at: now.toISOString() }, now);
  return 'applied';
}

async function expireDonationIfOld(store: Store, d: DonationRecord, now: Date): Promise<void> {
  if ((d.status !== 'awaiting-transfer' && d.status !== 'pending') || isDonateLive(d, now)) return;
  const saved = await updateDonation(store, d.id, cur => (cur.status === 'awaiting-transfer' || cur.status === 'pending') && !isDonateLive(cur, now) ? { ...cur, status: 'expired' } : null);
  if (saved.donation) Object.assign(d, saved.donation);
}

/** Confirms a manual bank-transfer donation on the owner console; never creates a licence. */
export async function markDonationPaid(
  store: Store,
  id: unknown,
  now = new Date(),
  statement: { amount?: unknown; note?: unknown } = {},
): Promise<DonationRecord> {
  const donation = await readDonation(store, id);
  if (!donation || donation.provider !== 'bank') throw new ShopError('unknown order', 404);
  if ((statement.amount !== undefined && statement.amount !== donation.amount)
    || (statement.note !== undefined && statement.note !== donation.transferCode)) {
    throw new ShopError('statement mismatch', 409);
  }
  await expireDonationIfOld(store, donation, now);
  const latest = (await readDonation(store, donation.id))!;
  if (latest.status === 'paid' || latest.status === 'refunded') throw new ShopError('not waiting', 409);
  return (await recordDonationPaid(
    store,
    donation.id,
    { kind: 'purchase', ref: `bank-${donation.transferCode}`, amount: donation.amount, currency: 'vnd', source: 'bank', at: now.toISOString() },
    now,
  ))!;
}

/** Cancels an awaiting bank-transfer donation on the owner console. */
export async function cancelDonationTransfer(store: Store, id: unknown): Promise<DonationRecord> {
  const donation = await readDonation(store, id);
  if (!donation || donation.provider !== 'bank') throw new ShopError('unknown order', 404);
  const saved = await updateDonation(store, donation.id, d => d.status === 'awaiting-transfer' ? { ...d, status: 'cancelled' } : null);
  if (!saved.changed) throw new ShopError('not waiting', 409);
  return saved.donation!;
}

/** Lists recent donations newest-first using the bounded index (no 5,000-blob scan), expiring stale entries. */
export async function listDonations(store: Store, now = new Date(), limit = MAX_RECENT_DONATIONS): Promise<DonationRecord[]> {
  const capped = Math.max(1, Math.min(MAX_RECENT_DONATIONS, Math.trunc(limit) || MAX_RECENT_DONATIONS));
  const index = (await store.get(DONATION_INDEX_KEY, { type: 'json' })) as DonationIndexEntry[] | null;
  let donations: DonationRecord[];
  if (Array.isArray(index)) {
    const ids = index.slice(0, capped).map(entry => entry.id);
    const rows: (DonationRecord | null)[] = new Array(ids.length).fill(null);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < ids.length) {
        const i = next++;
        rows[i] = await readDonation(store, ids[i]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(READ_AT_ONCE, ids.length) }, worker));
    donations = rows.filter((d): d is DonationRecord => d !== null);
  } else {
    donations = await listJson<DonationRecord>(store, 'donations/', capped);
  }
  donations.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  for (const d of donations) await expireDonationIfOld(store, d, now);
  return donations;
}

/** Formats a donation's amount in VND for console display. */
export function donationAmountText(d: Pick<DonationRecord, 'amount' | 'currency'>): string {
  return amountText(d.amount, d.currency);
}
