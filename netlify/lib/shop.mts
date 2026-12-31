// The licence shop (owner, 2026-11-28: everything automatic, every package gets updates). The owner fills prices in the
// console; an HNMO server shows the priced packages on its admin panel, opens a checkout (Stripe cards, or PayOS bank
// transfer/VietQR in VND), and the hub signs the licence itself as soon as the payment is confirmed. The server's poll
// of /api/licence then brings the file back. Records:
//   config/licence-packages   the catalogue (Package[], JSON edited in the console)
//   shop-orders/<uuid>        an order: package snapshot, machine, request, amount, provider and status
//   shop-refs/<kind>/<id>     Stripe session, subscription and payment intent ids, PayOS order codes, transfer notes → order id
//                             (kept for cancelled and ended orders too: late money can still be traced)
//   shop-ledger/<licence>     one record per licence: its entitlement and revision, folder holds of unpaid orders, markers
//                             of every change made (order, invoice, withdrawal); written with conditional writes
//   shop-intents/<hash>       the live order of one request+package+currency+provider (a retry gets the same order)
//   shop-events/refund-<pi>   a refund seen before its payment
//   machine-licences/<m>      the shop licence id of a computer (one per computer, kept across renewals)
//   pending-licences/<m>      a licence waiting for a computer's next request (a move or a second machine)
//   trials/<machine>          the trial a computer had (one each)
//   autoerror-keys/<machine>  the sha256 of a computer's automatic error key
//   config/bank               the owner's bank account for VietQR transfers (not a secret; set in the console)
import { isStripeCheckoutEnabled } from './payment-policy.mts';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { accountEmail, linkLicenceToAccount, type AccountRecord } from './accounts.mts';
import { sydneyDay } from './day.mts';
import { acceptOrderedWebhookEvent } from './webhook-replay.mts';
import { hostDisabledFeatures, isFeatureDisabledInSet, readFeaturePolicy, type FeaturePolicyConfig } from './features.mts';
import { cleanFolder } from './limits.mts';
import { ensureLicenceKey, listJson, type LicenceRecord, type RequestRecord, type Store } from './hub.mts';
import { readHostLink } from './host-links.mts';
import { applyDonationPayosWebhook, applyDonationStripeEvent, rememberDonationEarlyRefund } from './donate.mts';
import { countAllowedConcurrentBootsFromList, EXACT_MACHINE_RE, isLegacyEligible, pubKeysEqual } from './licence-concurrency.mts';
import { cleanMachine } from './report.mts';
import { markServers } from './host-mark.mts';
import { mutate, mutateText, readVersioned } from './ledger.mts';
import { clampFolders, mergeFeatureIds, normalizeFeatureIds, normalizeSeasons, openText, privatePem, sealText, signLicence, VALID_SEASONS, type LicenceBody, type SealedText, type Season, type StoredKey } from './keys.mts';

export type { Season };
export type Currency = 'vnd' | 'aud' | 'usd';
export type Provider = 'stripe' | 'payos' | 'bank';
export type Billing = 'month' | 'year' | 'lifetime' | 'once';
export type Addon = 'players' | 'folders' | 'move' | 'second-machine' | 'upgrade' | 'feature';

export interface Text { en: string; vi: string }

export interface Package {
  id: string;
  kind: 'plan' | 'trial' | 'addon';
  name: Text;
  description: Text;
  maxPlayers?: number;
  addPlayers?: number;
  /** For a 'folders' add-on: folders that may run at once on the licensed computer. */
  addFolders?: number;
  addon?: Addon;
  /** For an 'upgrade' add-on: the plan whose players and seasons the licence takes. */
  upgradeTo?: string;
  /** For a 'feature' add-on: commercial/exclusive feature IDs unlocked by this add-on. */
  features?: string[];
  seasons: Season[];
  billing: Billing;
  durationDays: number | null;
  prices: Partial<Record<Currency, number>>;
  highlight?: boolean;
  order: number;
  active: boolean;
}

export type OrderStatus = 'pending' | 'awaiting-transfer' | 'paid' | 'paid-needs-review' | 'issued' | 'refunded' | 'failed' | 'cancelled' | 'expired';

/** Why money that arrived could not be turned into what was bought; a person decides (owner, 2026-11-29: refund by hand by default). */
export type ReviewReason = 'licence-missing' | 'licence-revoked' | 'licence-expired' | 'licence-changed' | 'machine-moved' | 'hold-lost' | 'no-capacity'
  | 'bad-package' | 'late-after-cancelled' | 'late-after-expired' | 'late-after-failed' | 'paid-after-refund' | 'refunded-before-paid' | 'duplicate-payment' | 'renewal-while-review';
export interface Review { reason: ReviewReason; at: string; ref?: string }
/** Proof of a payment kept with its order: the purchase (a session, an order code, a transfer note) or one renewal invoice. */
export interface Receipt { kind: 'purchase' | 'invoice'; ref: string; amount: number; currency: Currency; source: Provider; at: string }

export interface ShopOrder {
  id: string;
  at: string;
  package: Package;
  machine: string;
  legacyMachine: string | null;
  request: string;
  /** The other computer of a move or a second machine. */
  toMachine: string | null;
  currency: Currency;
  amount: number;
  provider: Provider;
  status: OrderStatus;
  /** The licence this order changes (or creates), fixed at checkout. */
  targetLicence: string;
  /** A licence this order creates (a first plan, a move, a second computer), its id fixed at checkout. */
  newLicence?: string;
  /** The licence it ended up with, once issued. */
  licenceId?: string;
  /** Folders held on the target licence while unpaid. */
  heldFolders?: number;
  /** Same request, package, currency and provider: the same order. */
  intent?: string;
  checkoutUrl?: string;
  linkAsked?: boolean;
  receipts?: Receipt[];
  reviews?: Review[];
  lastRenewalAt?: string;
  sessionId?: string;
  subscriptionId?: string;
  paymentIntent?: string;
  orderCode?: number;
  /** A bank transfer's note, which the owner matches on the bank statement. */
  transferCode?: string;
  paidAt?: string;
  issuedAt?: string;
  refundedAt?: string;
  note?: string;
}

/** The licence record of the shop: the console's record plus what the package gave. */
export interface ShopLicenceRecord extends LicenceRecord {
  seasons?: Season[];
  package?: string;
  /** Players bought as add-ons; they stay on renewals and upgrades. */
  bonusPlayers?: number;
  /** Folders bought as add-ons (on top of the one a licence has). */
  bonusFolders?: number;
  /** Folders allowed at once (signed into the file; 1 to 50). */
  folders?: number;
  /** Commercial feature IDs bought as add-ons; kept across renewals and upgrades. */
  bonusFeatures?: string[];
  /** Signed commercial features present in the file. */
  features?: string[];
  /** True only when backed by an explicit lifetime player plan (not a perpetual 10-player feature-only add-on). */
  lifetimePlan?: boolean;
  /** True only while the licence holds standalone feature add-ons on the free 10-player cap before any plan or trial. */
  featureAddonOnly?: boolean;
  /** The licence revision (counts the shop's changes; signed into the file). */
  revision?: number;
  /** The ledger revision this record was copied from. */
  shopRev?: number;
  /** Computers this licence was moved away from by a confirmation, with the account that confirmed it. Payments made for one of them follow. */
  confirmedFrom?: { machine: string; accountId: string }[];
  /** The licence which took this one's place on another computer (the paid move). */
  movedTo?: string;
  /** Players and seasons come from an upgrade, which is bought for the time already paid: the next renewal gives what its plan has. */
  upgraded?: boolean;
}

const CURRENCIES: Currency[] = ['vnd', 'aud', 'usd'];
const SEASONS: Season[] = [...VALID_SEASONS];
const ALL_SEASONS: Season[] = [...VALID_SEASONS];
const DAY = 24 * 3600 * 1000;
export const CHECKOUTS_PER_DAY = 10;
const catalogueKey = 'config/licence-packages';

const text = (en: string, vi: string): Text => ({ en, vi });

const SEASON_DISPLAY_ORDER: Season[] = ['s6', 's9', 'classic', 'arena'];
const SEASON_LABELS: Record<Season, Text> = {
  s6: text('Season 6.3', 'Season 6.3'),
  s9: text('Season 9', 'Season 9'),
  classic: text('Classic 0.97d', 'Classic 0.97d'),
  arena: text('the Arena', 'Arena'),
};

const joinTextList = (items: string[], conjunction: string): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} ${conjunction} ${items[items.length - 1]}`;

function formatSeasonText(seasons: Season[]): Text {
  const ordered = SEASON_DISPLAY_ORDER.filter(s => seasons.includes(s));
  const list = ordered.length > 0 ? ordered : (['s6'] as Season[]);
  return text(
    joinTextList(list.map(s => SEASON_LABELS[s].en), 'and'),
    joinTextList(list.map(s => SEASON_LABELS[s].vi), 'và'),
  );
}

const plan = (id: string, tier: string, players: number, seasons: Season[], billing: Billing, order: number, highlight = false): Package => {
  const days = billing === 'month' ? 31 : billing === 'year' ? 366 : null;
  const span = billing === 'month' ? text('1 month', '1 tháng') : billing === 'year' ? text('12 months', '12 tháng') : text('lifetime', 'vĩnh viễn');
  const seasonText = formatSeasonText(seasons);
  return {
    id, kind: 'plan', name: text(`${tier} · ${span.en}`, `${tier} · ${span.vi}`),
    description: text(`Up to ${players} players at once, ${seasonText.en}, every update.`, `Tối đa ${players} người chơi cùng lúc, ${seasonText.vi}, nhận mọi bản cập nhật.`),
    maxPlayers: players, seasons, billing, durationDays: days, prices: {}, highlight, order, active: true,
  };
};

/** The catalogue the hub starts with: no prices, so nothing is sold until the owner fills them in. */
export const DEFAULT_CATALOGUE: Package[] = [
  {
    id: 'trial-14', kind: 'trial', name: text('Trial · 14 days', 'Dùng thử · 14 ngày'),
    description: text('100 players, Season 6.3, Season 9, Classic 0.97d and the Arena, for 14 days. Free, once per computer.', '100 người chơi, Season 6.3, Season 9, Classic 0.97d và Arena, trong 14 ngày. Miễn phí, mỗi máy một lần.'),
    maxPlayers: 100, seasons: ALL_SEASONS, billing: 'once', durationDays: 14, prices: {}, order: 0, active: true,
  },
  plan('starter-month', 'Starter', 50, ALL_SEASONS, 'month', 10),
  plan('standard-month', 'Standard', 200, ALL_SEASONS, 'month', 11, true),
  plan('pro-month', 'Pro', 1000, ALL_SEASONS, 'month', 12),
  plan('starter-year', 'Starter', 50, ALL_SEASONS, 'year', 20),
  plan('standard-year', 'Standard', 200, ALL_SEASONS, 'year', 21, true),
  plan('pro-year', 'Pro', 1000, ALL_SEASONS, 'year', 22),
  plan('starter-lifetime', 'Starter', 50, ALL_SEASONS, 'lifetime', 30),
  plan('standard-lifetime', 'Standard', 200, ALL_SEASONS, 'lifetime', 31),
  plan('pro-lifetime', 'Pro', 1000, ALL_SEASONS, 'lifetime', 32),
  {
    id: 'players-100', kind: 'addon', addon: 'players', addPlayers: 100, name: text('+100 players', '+100 người chơi'),
    description: text('100 more players at once on the licence you have, until it ends.', 'Thêm 100 người chơi cùng lúc cho license đang dùng, tới khi hết hạn.'),
    seasons: [], billing: 'once', durationDays: null, prices: {}, order: 40, active: true,
  },
  {
    id: 'folders-1', kind: 'addon', addon: 'folders', addFolders: 1, name: text('+1 server folder on this computer', '+1 folder server trên máy này'),
    description: text('Lets one more HNMO server folder run at once on your licensed computer, until the licence ends.', 'Cho chạy thêm 1 folder server HNMO cùng lúc trên máy đã có license, tới khi hết hạn.'),
    seasons: [], billing: 'once', durationDays: null, prices: {}, order: 45, active: true,
  },
  {
    id: 'upgrade-to-standard', kind: 'addon', addon: 'upgrade', upgradeTo: 'standard-year', name: text('Upgrade to Standard', 'Nâng cấp lên Standard'),
    description: text('Standard players and Seasons for the rest of your licence.', 'Số người chơi và Season của Standard cho thời gian còn lại của license.'),
    seasons: [], billing: 'once', durationDays: null, prices: {}, order: 41, active: true,
  },
  {
    id: 'upgrade-to-pro', kind: 'addon', addon: 'upgrade', upgradeTo: 'pro-year', name: text('Upgrade to Pro', 'Nâng cấp lên Pro'),
    description: text('Pro players, Season 6.3, Season 9, Classic 0.97d and the Arena for the rest of your licence.', 'Số người chơi của Pro, Season 6.3, Season 9, Classic 0.97d và Arena cho thời gian còn lại của license.'),
    seasons: [], billing: 'once', durationDays: null, prices: {}, order: 42, active: true,
  },
  {
    id: 'move', kind: 'addon', addon: 'move', name: text('Move to another computer', 'Chuyển sang máy khác'),
    description: text('Moves your licence to a new computer; this one goes back to the free 10 players.', 'Chuyển license sang máy mới; máy này về bản miễn phí 10 người.'),
    seasons: [], billing: 'once', durationDays: null, prices: {}, order: 43, active: true,
  },
  {
    id: 'second-machine', kind: 'addon', addon: 'second-machine', maxPlayers: 20, name: text('Second computer (test server)', 'Máy thứ hai (server test)'),
    description: text('A licence for a second computer with up to 20 players, ending with your main licence.', 'License cho máy thứ hai, tối đa 20 người, hết hạn cùng license chính.'),
    seasons: [], billing: 'once', durationDays: null, prices: {}, order: 44, active: true,
  },
];

const plainText = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max ? value.trim() : null;

export function readText(value: unknown, max: number): Text | null {
  if (typeof value === 'string') {
    const one = plainText(value, max);
    return one ? { en: one, vi: one } : null;
  }
  if (!value || typeof value !== 'object') return null;
  const { en, vi } = value as Record<string, unknown>;
  const english = plainText(en, max);
  const vietnamese = plainText(vi, max) ?? english;
  return english && vietnamese ? { en: english, vi: vietnamese } : null;
}

const whole = (value: unknown, min: number, max: number): number | null =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? value as number : null;

/** Checks one package; old catalogues (name, description, currency, unitAmount) are read as a plan without a limit. */
export function readPackage(value: unknown, strict = false): Package | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const id = typeof item.id === 'string' && /^[a-z0-9-]{1,40}$/.test(item.id) ? item.id : null;
  const name = readText(item.name, 80);
  const description = readText(item.description, 600);
  if (!id || !name || !description) return null;

  if (item.kind === undefined && typeof item.currency === 'string' && 'unitAmount' in item) {
    const currency = CURRENCIES.find(c => c === item.currency);
    const amount = whole(item.unitAmount, 1, 99_999_999);
    if (!currency || amount === null) return null;
    return { id, kind: 'plan', name, description, maxPlayers: 50, seasons: ALL_SEASONS, billing: 'lifetime', durationDays: null, prices: { [currency]: amount }, order: 100, active: true };
  }

  const kind = item.kind === 'plan' || item.kind === 'trial' || item.kind === 'addon' ? item.kind : null;
  const billing = (['month', 'year', 'lifetime', 'once'] as const).find(b => b === item.billing) ?? null;
  if (!kind || !billing) return null;
  const seasons = Array.isArray(item.seasons) ? normalizeSeasons(item.seasons) : null;
  if (!seasons || seasons.length !== (item.seasons as unknown[]).length || (item.seasons as unknown[]).some((s, i) => s !== seasons[i])) return null;
  const durationDays = item.durationDays === null || item.durationDays === undefined ? null : whole(item.durationDays, 1, 3660);
  if (item.durationDays !== null && item.durationDays !== undefined && durationDays === null) return null;
  const prices: Partial<Record<Currency, number>> = {};
  if (item.prices !== undefined) {
    if (!item.prices || typeof item.prices !== 'object' || Array.isArray(item.prices)) return null;
    for (const [key, amount] of Object.entries(item.prices as Record<string, unknown>)) {
      const currency = CURRENCIES.find(c => c === key);
      if (!currency) return null;
      if (amount === null || amount === 0) continue;
      const checked = whole(amount, 1, 99_999_999_999);
      if (checked === null) return null;
      prices[currency] = checked;
    }
  }
  const result: Package = {
    id, kind, name, description, seasons, billing, durationDays, prices,
    order: whole(item.order, -1000, 1000) ?? 0, active: item.active !== false,
  };
  if (item.highlight === true) result.highlight = true;

  if (kind === 'plan' || kind === 'trial') {
    const players = whole(item.maxPlayers, 1, 100_000);
    if (players === null || seasons.length === 0) return null;
    if ((billing === 'month' || billing === 'year') && durationDays === null) return null;
    result.maxPlayers = players;
  } else {
    const addon = (['players', 'folders', 'move', 'second-machine', 'upgrade', 'feature'] as const).find(a => a === item.addon);
    if (!addon || billing === 'month' || billing === 'year') return null;
    result.addon = addon;
    if (addon === 'players') {
      const more = whole(item.addPlayers, 1, 100_000);
      if (more === null) return null;
      result.addPlayers = more;
    }
    if (addon === 'folders') {
      const more = whole(item.addFolders, 1, strict ? MAX_FOLDERS - 1 : MAX_FOLDERS);
      if (more === null) return null;
      result.addFolders = more;
    }
    if (addon === 'second-machine') {
      const players = whole(item.maxPlayers, 1, 100_000);
      if (players === null) return null;
      result.maxPlayers = players;
    }
    if (addon === 'upgrade') {
      const target = typeof item.upgradeTo === 'string' && /^[a-z0-9-]{1,40}$/.test(item.upgradeTo) ? item.upgradeTo : null;
      if (!target) return null;
      result.upgradeTo = target;
    }
    if (addon === 'feature') {
      const feats = normalizeFeatureIds(item.features);
      if (feats.length === 0) return null;
      result.features = feats;
    }
  }
  return result;
}

/** The whole catalogue, or null when one package is wrong, ids repeat, an upgrade names no plan or there are too many. */
export function parseCatalogue(value: unknown, strict = false): Package[] | null {
  if (!Array.isArray(value) || value.length > 60) return null;
  const packages = value.map(p => readPackage(p, strict));
  if (packages.some(p => p === null)) return null;
  const checked = packages as Package[];
  if (new Set(checked.map(p => p.id)).size !== checked.length) return null;
  if (checked.filter(p => p.kind === 'trial').length > 1) return null;
  for (const p of checked) {
    if (p.addon === 'upgrade' && !checked.some(t => t.id === p.upgradeTo && t.kind === 'plan')) return null;
  }
  return checked;
}

/** The stored catalogue; the default one (without prices) when none is stored yet or it can't be read. */
export async function readCatalogue(store: Store): Promise<Package[]> {
  // Reading is lenient: a stored package of 50 folders stays readable (it just cannot be bought, the licence has one already).
  return parseCatalogue(await store.get(catalogueKey, { type: 'json' })) ?? DEFAULT_CATALOGUE;
}

export async function saveCatalogue(store: Store, value: unknown): Promise<boolean> {
  const packages = parseCatalogue(value, true);
  if (!packages) return false;
  await store.setJSON(catalogueKey, packages);
  return true;
}

export const isPriced = (p: Package): boolean => Object.values(p.prices).some(amount => typeof amount === 'number' && amount > 0);

export interface PolicyTarget {
  machine?: string | null;
  legacyMachine?: string | null;
}

export function isPackageAllowedByPolicy(
  p: Package,
  policy?: Pick<FeaturePolicyConfig, 'enforceFeatureGates' | 'globalDisable'> & { hostOverrides?: FeaturePolicyConfig['hostOverrides'] },
  target?: PolicyTarget,
): boolean {
  if (p.addon !== 'feature') return true;
  const feats = normalizeFeatureIds(p.features);
  if (feats.length === 0 || !policy?.enforceFeatureGates) return false;
  const killed = new Set(hostDisabledFeatures(policy, target?.machine, target?.legacyMachine));
  return !feats.some((f) => isFeatureDisabledInSet(f, killed));
}

/** What a server shows: active priced packages (respecting feature gates/kill-switches and optional host overrides) and the trial (free), in the owner's order. */
export function forSale(
  packages: Package[],
  policy?: Pick<FeaturePolicyConfig, 'enforceFeatureGates' | 'globalDisable'> & { hostOverrides?: FeaturePolicyConfig['hostOverrides'] },
  target?: PolicyTarget,
): Package[] {
  return packages
    .filter(p => p.active && (p.kind === 'trial' || isPriced(p)) && isPackageAllowedByPolicy(p, policy, target))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

// ---------- providers ----------

export interface StripeSettings { apiKey: string; webhookKey: string; previousWebhookKey?: string; publishableKey?: string | null; live: boolean }
export interface PayosSettings { clientId: string; apiKey: string; checksumKey: string }

export function detectStripeKeyMismatch(env: NodeJS.ProcessEnv = process.env): 'mode_mismatch' | null {
  const liveSec = (env.STRIPE_SECRET_KEY ?? '').trim();
  const testSec = (env.LICENCE_STRIPE_TEST_KEY ?? '').trim();
  const pub = (env.STRIPE_PUBLISHABLE_KEY ?? '').trim();
  if (/^(sk|rk)_test_[A-Za-z0-9]+$/.test(liveSec)) return 'mode_mismatch';
  if (/^(sk|rk)_live_[A-Za-z0-9]+$/.test(testSec)) return 'mode_mismatch';
  if (/^(sk|rk)_live_[A-Za-z0-9]+$/.test(liveSec) && /^pk_test_[A-Za-z0-9]+$/.test(pub)) return 'mode_mismatch';
  if (env.HNMO_ALLOW_TEST_PAYMENTS === '1' && /^(sk|rk)_test_[A-Za-z0-9]+$/.test(testSec) && /^pk_live_[A-Za-z0-9]+$/.test(pub)) {
    return 'mode_mismatch';
  }
  return null;
}

/**
 * Live keys (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, optional STRIPE_PUBLISHABLE_KEY) first. The test keys count only where HNMO_ALLOW_TEST_PAYMENTS is 1:
 * a test payment costs nothing and still gives a real licence, so the public site must never have that setting.
 */
export function stripeSettings(env: NodeJS.ProcessEnv = process.env): StripeSettings | null {
  if (detectStripeKeyMismatch(env)) return null;
  const live = { apiKey: env.STRIPE_SECRET_KEY ?? '', webhookKey: env.STRIPE_WEBHOOK_SECRET ?? '', previous: env.STRIPE_WEBHOOK_SECRET_PREVIOUS ?? '' };
  if (/^(sk|rk)_live_[A-Za-z0-9]+$/.test(live.apiKey) && /^whsec_[A-Za-z0-9]+$/.test(live.webhookKey)) {
    const pub = (env.STRIPE_PUBLISHABLE_KEY ?? '').trim();
    return {
      apiKey: live.apiKey,
      webhookKey: live.webhookKey,
      ...(/^whsec_[A-Za-z0-9]+$/.test(live.previous) ? { previousWebhookKey: live.previous } : {}),
      publishableKey: /^pk_live_[A-Za-z0-9]+$/.test(pub) ? pub : null,
      live: true,
    };
  }
  if (env.HNMO_ALLOW_TEST_PAYMENTS !== '1') return null;
  const test = { apiKey: env.LICENCE_STRIPE_TEST_KEY ?? '', webhookKey: env.LICENCE_STRIPE_WEBHOOK_SECRET ?? '', previous: env.LICENCE_STRIPE_WEBHOOK_SECRET_PREVIOUS ?? '' };
  if (/^(sk|rk)_test_[A-Za-z0-9]+$/.test(test.apiKey) && /^whsec_[A-Za-z0-9]+$/.test(test.webhookKey)) {
    const pub = (env.STRIPE_PUBLISHABLE_KEY ?? '').trim();
    return {
      apiKey: test.apiKey,
      webhookKey: test.webhookKey,
      ...(/^whsec_[A-Za-z0-9]+$/.test(test.previous) ? { previousWebhookKey: test.previous } : {}),
      publishableKey: /^pk_test_[A-Za-z0-9]+$/.test(pub) ? pub : null,
      live: false,
    };
  }
  return null;
}

export function payosSettings(env: NodeJS.ProcessEnv = process.env): PayosSettings | null {
  const clientId = (env.PAYOS_CLIENT_ID ?? '').trim();
  const apiKey = (env.PAYOS_API_KEY ?? '').trim();
  const checksumKey = (env.PAYOS_CHECKSUM_KEY ?? '').trim();
  return clientId.length >= 8 && apiKey.length >= 8 && checksumKey.length >= 16 ? { clientId, apiKey, checksumKey } : null;
}

/** The hub's own address for the checkout pages (HUB_ORIGIN, else the old test setting, else the site). */
export function hubOrigin(env: NodeJS.ProcessEnv = process.env): string {
  for (const value of [env.HUB_ORIGIN, env.LICENCE_CHECKOUT_ORIGIN]) {
    try {
      const url = new URL(value ?? '');
      if (url.protocol === 'https:' && url.origin === value) return url.origin;
    } catch { /* next */ }
  }
  return 'https://hnmo.au';
}

/** The owner's bank for an ordinary transfer from a VietQR code (NAPAS bank BIN, account, its name, the note's prefix). */
export interface BankSettings { bin: string; account: string; accountName: string; notePrefix: string }

export function readBankSettings(value: unknown): BankSettings | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const bin = typeof v.bin === 'string' && /^\d{6}$/.test(v.bin.trim()) ? v.bin.trim() : null;
  const account = typeof v.account === 'string' && /^[0-9A-Za-z]{4,19}$/.test(v.account.trim()) ? v.account.trim() : null;
  const name = typeof v.accountName === 'string' ? v.accountName.trim().toUpperCase() : '';
  const accountName = /^[A-Z0-9 .-]{2,50}$/.test(name) ? name : null;
  const prefix = typeof v.notePrefix === 'string' && v.notePrefix.trim() ? v.notePrefix.trim().toUpperCase() : 'HNMO';
  const notePrefix = /^[A-Z0-9]{2,8}$/.test(prefix) ? prefix : null;
  return bin && account && accountName && notePrefix ? { bin, account, accountName, notePrefix } : null;
}

export async function bankSettings(store: Store): Promise<BankSettings | null> {
  return readBankSettings(await store.get('config/bank', { type: 'json' }));
}

/** Saves the bank (null clears it); false when a field is wrong. */
export async function saveBankSettings(store: Store, value: unknown): Promise<boolean> {
  if (value === null) {
    await store.delete('config/bank');
    return true;
  }
  const bank = readBankSettings(value);
  if (!bank) return false;
  await store.setJSON('config/bank', bank);
  return true;
}

const payosKey = 'config/payos';

/** PayOS keys: the site's settings first (PAYOS_*), else the ones the owner typed in the console (kept encrypted). */
export async function payosFor(store: Store, env: NodeJS.ProcessEnv = process.env): Promise<PayosSettings | null> {
  const fromEnv = payosSettings(env);
  if (fromEnv) return fromEnv;
  try {
    const sealed = await store.get(payosKey, { type: 'json' }) as SealedText | null;
    if (!sealed) return null;
    return payosSettings(JSON.parse(openText(sealed)) as NodeJS.ProcessEnv);
  } catch {
    return null;
  }
}

/** Saves (or, with null, removes) the PayOS keys typed in the console; the keys are never shown again. */
export async function savePayos(store: Store, value: unknown): Promise<boolean> {
  if (value === null) {
    await store.delete(payosKey);
    return true;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const settings = payosSettings({ PAYOS_CLIENT_ID: String(v.clientId ?? ''), PAYOS_API_KEY: String(v.apiKey ?? ''), PAYOS_CHECKSUM_KEY: String(v.checksumKey ?? '') });
  if (!settings || [settings.clientId, settings.apiKey, settings.checksumKey].some(x => x.length > 200 || /\s/.test(x))) return false;
  await store.setJSON(payosKey, sealText(JSON.stringify({ PAYOS_CLIENT_ID: settings.clientId, PAYOS_API_KEY: settings.apiKey, PAYOS_CHECKSUM_KEY: settings.checksumKey })));
  return true;
}

/** What the console shows about the card and PayOS keys: whether they work and where they come from, never the keys. */
export async function paymentStatus(store: Store, env: NodeJS.ProcessEnv = process.env) {
  const stripe = stripeSettings(env);
  const payos = await payosFor(store, env);
  return {
    stripe: stripe ? (stripe.live ? 'live' : 'test') : null,
    stripeEnabled: stripe ? await isStripeCheckoutEnabled(store, stripe) : false,
    stripePublishableKeyPresent: Boolean(stripe?.publishableKey),
    payos: payos ? (payosSettings(env) ? 'site' : 'console') : null,
    payosClientTail: payos ? payos.clientId.slice(-4) : null,
  };
}

export const providers = async (store: Store, env: NodeJS.ProcessEnv = process.env) => {
  const stripe = stripeSettings(env);
  return {
    stripe: await isStripeCheckoutEnabled(store, stripe),
    payos: !!(await payosFor(store, env)),
    bank: !!(await bankSettings(store)),
  };
};

/** A bank transfer stays open this long; then it expires. */
export const TRANSFER_DAYS = 7;
export const TRANSFER_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function authenticStripeEvent(raw: string, header: string, keys: string | readonly string[], now = Date.now(), maxSkewSeconds = 300): boolean {
  const keyList = (Array.isArray(keys) ? keys : [keys]).filter((k): k is string => typeof k === 'string' && k.length > 0);
  if (keyList.length === 0) return false;
  const parts = header.split(',').map(part => part.trim().split('=', 2));
  const stamps = parts.filter(([name]) => name === 't').map(([, value]) => value);
  if (stamps.length !== 1 || !/^\d{1,12}$/.test(stamps[0])) return false;
  const maxSkew = Math.min(300, Math.max(30, Math.floor(maxSkewSeconds)));
  if (Math.abs(Math.floor(now / 1000) - Number(stamps[0])) > maxSkew) return false;
  const v1Sigs = parts
    .filter(([name, value]) => name === 'v1' && /^[a-f0-9]{64}$/i.test(value ?? ''))
    .map(([, value]) => Buffer.from(value, 'hex'));
  if (v1Sigs.length === 0) return false;
  return keyList.some((key) => {
    const hmac = createHmac('sha256', key).update(stamps[0] + '.' + raw).digest();
    return v1Sigs.some((sig) => timingSafeEqual(hmac, sig));
  });
}

/** PayOS's signature: HMAC-SHA256 of the fields sorted by name as key=value&…, null and undefined as ''. */
export function payosSignature(data: Record<string, unknown>, checksumKey: string): string {
  const line = Object.keys(data).sort().filter(key => data[key] !== undefined).map(key => {
    let value = data[key];
    if (Array.isArray(value)) value = JSON.stringify(value.map(item => item && typeof item === 'object'
      ? Object.fromEntries(Object.keys(item).sort().map(k => [k, (item as Record<string, unknown>)[k]])) : item));
    if (value === null || value === 'null' || value === 'undefined') value = '';
    return `${key}=${value}`;
  }).join('&');
  return createHmac('sha256', checksumKey).update(line).digest('hex');
}

export function authenticPayos(data: Record<string, unknown>, signature: unknown, checksumKey: string): boolean {
  if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  return timingSafeEqual(Buffer.from(payosSignature(data, checksumKey), 'hex'), Buffer.from(signature.toLowerCase(), 'hex'));
}

// ---------- orders ----------

const orderKey = (id: string) => `shop-orders/${id}`;
type RefKind = 'session' | 'subscription' | 'intent' | 'payos' | 'request' | 'transfer';
const refKey = (kind: RefKind, id: string | number) => `shop-refs/${kind}/${id}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function readOrder(store: Store, id: unknown): Promise<ShopOrder | null> {
  return typeof id === 'string' && UUID.test(id) ? (await store.get(orderKey(id), { type: 'json' })) as ShopOrder | null : null;
}

/** Changes an order with a conditional write (strong read, newest record again after a lost race). `change` returns null for no change. */
async function updateOrder(store: Store, id: string, change: (order: ShopOrder) => ShopOrder | null): Promise<{ order: ShopOrder | null; changed: boolean }> {
  return mutate<ShopOrder, { order: ShopOrder | null; changed: boolean }>(store, orderKey(id), async current => {
    if (!current) return { keep: { order: null, changed: false } };
    const next = change(current);
    return next ? { next, result: { order: next, changed: true } } : { keep: { order: current, changed: false } };
  });
}

async function orderByRef(store: Store, kind: RefKind, id: string | number): Promise<ShopOrder | null> {
  return readOrder(store, await store.get(refKey(kind, id)));
}

export interface CheckoutInput {
  machine: string;
  /** False when the raw HTTP machine value failed strict lowercase 16-hex validation (checked for new-licence checkouts). */
  strictMachine?: boolean;
  legacyMachine: string | null;
  request: RequestRecord;
  packageId: unknown;
  currency: unknown;
  provider: unknown;
  toMachine: string | null;
}

export class ShopError extends Error {
  readonly code: string;
  readonly status: number;
  /** Small numbers the answer may carry (for the folder limit: current, requested, remaining, max). */
  readonly detail: Record<string, number>;
  constructor(code: string, status: number, detail: Record<string, number> = {}) {
    super(code);
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

const amountText = (amount: number, currency: Currency) => currency === 'vnd' ? `${amount} VND` : `${(amount / 100).toFixed(2)} ${currency.toUpperCase()}`;

/** How long a folders order keeps its place (owner, 2026-11-29): 30 minutes for a card or PayOS link, 24 hours for a bank transfer. */
export const HOLD_MS: Record<Provider, number> = { stripe: 30 * 60_000, payos: 30 * 60_000, bank: DAY };
/** How long any other order waits for its payment. */
const ORDER_MS: Record<Provider, number> = { stripe: DAY, payos: DAY, bank: TRANSFER_DAYS * DAY };
/** An order's life: its hold's lifetime when it holds folders, else the usual wait. */
export const lifeMs = (order: ShopOrder): number => order.heldFolders ? HOLD_MS[order.provider] : ORDER_MS[order.provider];

// ---------- folder capacity and the licence ledger ----------

/** Folders a licence allows at most (the one every licence has plus bought ones). */
export const MAX_FOLDERS = 50;

/** The folders a licence allows now: its signed `folders`, or one plus the add-on folders (older records). */
export function foldersOf(record: ShopLicenceRecord | null): number {
  if (!record) return 1;
  const bought = 1 + (Number.isInteger(record.bonusFolders) ? record.bonusFolders as number : 0);
  return clampFolders(Math.max(clampFolders(record.folders), clampFolders(bought)));
}

export interface Hold {
  order: string; folders: number; at: string; expires: string; provider: Provider;
  machine: string; request: string; amount: number; currency: Currency; ref?: string;
}
interface Effect {
  rev: number; at: string;
  /** What a move needs of the licence it withdrew. */
  snapshot?: { licensee: string; maxPlayers: number; seasons: Season[]; expires: string | null; package: string; bonusPlayers: number; bonusFolders: number; bonusFeatures?: string[]; lifetimePlan?: boolean; featureAddonOnly?: boolean; upgraded?: boolean; accountId?: string };
}
/**
 * The one authoritative record of a licence's shop changes: its entitlement (until it is copied to licences/<id>), the
 * places held for unpaid orders, and one marker per change already made (an order, an invoice, a withdrawal). A change
 * and its marker are one conditional write, so nothing is applied twice and nothing is lost to a parallel change.
 */
interface Ledger {
  id: string;
  /** The licence revision: counts the entitlement changes; it is signed into the licence file. */
  rev: number;
  /** The newest revision copied to licences/<id> and the request. */
  projected: number;
  entitlement: ShopLicenceRecord | null;
  holds: Record<string, Hold>;
  effects: Record<string, Effect>;
  deliver?: { request: string | null; pending: string | null };
  dropMachine?: string;
}
const ledgerKey = (id: string) => `shop-ledger/${id}`;
const emptyLedger = (id: string): Ledger => ({ id, rev: 0, projected: 0, entitlement: null, holds: {}, effects: {} });

async function readLicence(store: Store, id: string): Promise<ShopLicenceRecord | null> {
  return (await store.get(`licences/${id}`, { type: 'json', consistency: 'strong' })) as ShopLicenceRecord | null;
}
const baseOf = (ledger: Ledger, record: ShopLicenceRecord | null): ShopLicenceRecord | null =>
  ledger.rev > ledger.projected ? ledger.entitlement : record;

function aliveHolds(holds: Record<string, Hold>, now: Date): Record<string, Hold> {
  return Object.fromEntries(Object.entries(holds).filter(([, hold]) => Date.parse(hold.expires) > now.getTime()));
}
const heldBy = (holds: Record<string, Hold>, except?: string): number =>
  Object.values(holds).reduce((sum, hold) => hold.order === except ? sum : sum + hold.folders, 0);

/** The licence as it is now, with changes not yet copied. */
async function currentBase(store: Store, id: string): Promise<ShopLicenceRecord | null> {
  const ledger = (await readVersioned<Ledger>(store, ledgerKey(id))).value ?? emptyLedger(id);
  return baseOf(ledger, await readLicence(store, id));
}

/**
 * Holds `hold.folders` of the licence for an unpaid order: current folders + holds alive + requested must stay within
 * MAX_FOLDERS. Throws folder-capacity (409) when they do not fit; nothing is written then.
 */
async function reserveHold(store: Store, licenceId: string, hold: Hold, now: Date): Promise<void> {
  await mutate<Ledger, void>(store, ledgerKey(licenceId), async stored => {
    const ledger = stored ?? emptyLedger(licenceId);
    const base = baseOf(ledger, await readLicence(store, licenceId));
    const holds = aliveHolds(ledger.holds, now);
    const current = foldersOf(base);
    const remaining = MAX_FOLDERS - current - heldBy(holds, hold.order);
    if (hold.folders > remaining) throw new ShopError('folder-capacity', 409, { current, requested: hold.folders, remaining: Math.max(0, remaining), max: MAX_FOLDERS });
    return { next: { ...ledger, holds: { ...holds, [hold.order]: hold } }, result: undefined };
  });
}

async function releaseHold(store: Store, licenceId: string | undefined, orderId: string): Promise<void> {
  if (!licenceId) return;
  await mutate<Ledger, void>(store, ledgerKey(licenceId), async stored => {
    if (!stored?.holds[orderId]) return { keep: undefined };
    const { [orderId]: _gone, ...rest } = stored.holds;
    return { next: { ...stored, holds: rest }, result: undefined };
  });
}

type Fields = Omit<LicenceBody, 'issued' | 'folders' | 'revision' | 'features' | 'legacyAllowed'> & {
  seasons: Season[];
  package: string;
  bonusPlayers?: number;
  bonusFolders?: number;
  bonusFeatures?: string[];
  lifetimePlan?: boolean;
  featureAddonOnly?: boolean;
  upgraded?: boolean;
  parentLicenceId?: string | null;
};

function buildRecord(fields: Fields, requestId: string | null, previous: ShopLicenceRecord | null, now: Date, rev: number, pem: string): ShopLicenceRecord {
  const { seasons, package: packageId, bonusPlayers, bonusFolders, bonusFeatures, lifetimePlan, featureAddonOnly, upgraded, parentLicenceId, ...body } = fields;
  const folders = bonusFolders ? clampFolders(1 + bonusFolders) : undefined;
  const features = mergeFeatureIds(bonusFeatures);
  // Newly issued licences always sign `legacyAllowed: false`; renewals/upgrades preserve pre-cutover `previous?.legacyAllowed`.
  const legacyAllowed = previous === null ? false : previous.legacyAllowed;
  const licence: LicenceBody & { seasons: Season[] } = {
    ...body,
    issued: now.toISOString(),
    revision: rev,
    seasons,
    ...(legacyAllowed !== undefined ? { legacyAllowed } : {}),
    ...(folders ? { folders } : {}),
    ...(features.length > 0 ? { features } : {}),
  };
  const file = signLicence(licence as LicenceBody, pem);
  const linkedParent = parentLicenceId !== undefined ? parentLicenceId : previous?.parentLicenceId;
  const allowedConcurrentBoots = previous === null ? 1 : previous.allowedConcurrentBoots;
  return {
    ...licence,
    requestId: requestId ?? previous?.requestId ?? null,
    revoked: null,
    file,
    seasons,
    package: packageId,
    ...(bonusPlayers ? { bonusPlayers } : {}),
    ...(folders ? { bonusFolders: folders - 1 } : {}),
    ...(features.length > 0 ? { bonusFeatures: features } : {}),
    ...(lifetimePlan !== undefined ? { lifetimePlan } : {}),
    ...(featureAddonOnly !== undefined ? { featureAddonOnly } : {}),
    ...(upgraded ? { upgraded: true } : {}),
    ...(linkedParent ? { parentLicenceId: linkedParent } : {}),
    ...(allowedConcurrentBoots !== undefined ? { allowedConcurrentBoots } : {}),
    ...(previous?.legacyRetired !== undefined ? { legacyRetired: previous.legacyRetired } : {}),
    ...(previous?.migratedToMachine !== undefined ? { migratedToMachine: previous.migratedToMachine } : {}),
    ...(previous?.migratedFromLegacy !== undefined ? { migratedFromLegacy: previous.migratedFromLegacy } : {}),
    ...(previous?.migratedAt !== undefined ? { migratedAt: previous.migratedAt } : {}),
    ...(previous?.clientPubKeySpki ? { clientPubKeySpki: previous.clientPubKeySpki } : {}),
    ...(previous?.sharedFlaggedAt !== undefined ? { sharedFlaggedAt: previous.sharedFlaggedAt } : {}),
    ...(previous?.sharedFlagReason !== undefined ? { sharedFlagReason: previous.sharedFlagReason } : {}),
    ...(previous?.manyComputers ? { manyComputers: true } : {}),
    ...(previous?.accountId ? { accountId: previous.accountId } : {}),
    ...(previous?.confirmedFrom ? { confirmedFrom: previous.confirmedFrom } : {}),
  };
}

type Outcome =
  | { record: ShopLicenceRecord; deliver?: Ledger['deliver']; dropHold?: string; snapshot?: Effect['snapshot']; dropMachine?: string }
  | { review: ReviewReason }
  | { noop: true };
type Applied =
  | { state: 'applied' | 'already'; record: ShopLicenceRecord | null; effect: Effect; ledger: Ledger }
  | { state: 'review'; reason: ReviewReason }
  | { state: 'noop' };

/**
 * The one way an entitlement changes (an order, a renewal invoice, a move, a withdrawal): the new entitlement, the revision,
 * the marker and the released hold are written together, conditionally; then copied to the licence record and the request.
 * A change whose marker exists is not made again, only copied again if the copy was interrupted.
 */
async function commitEffect(store: Store, licenceId: string, effectKey: string, now: Date, compute: (base: ShopLicenceRecord | null, ledger: Ledger, rev: number) => Promise<Outcome>): Promise<Applied> {
  const result = await mutate<Ledger, Applied>(store, ledgerKey(licenceId), async stored => {
    const ledger = stored ?? emptyLedger(licenceId);
    const base = baseOf(ledger, await readLicence(store, licenceId));
    const done = ledger.effects[effectKey];
    if (done) return { keep: { state: 'already', record: base, effect: done, ledger } };
    const rev = Math.max(ledger.rev, base?.revision ?? 0, base?.shopRev ?? 0) + 1;
    const outcome = await compute(base, ledger, rev);
    if ('review' in outcome) return { keep: { state: 'review', reason: outcome.review } };
    if ('noop' in outcome) return { keep: { state: 'noop' } };
    const effect: Effect = { rev, at: now.toISOString(), ...(outcome.snapshot ? { snapshot: outcome.snapshot } : {}) };
    const holds = aliveHolds(ledger.holds, now);
    if (outcome.dropHold) delete holds[outcome.dropHold];
    const record: ShopLicenceRecord = { ...outcome.record, shopRev: rev };
    const next: Ledger = { ...ledger, rev, entitlement: record, holds, effects: { ...ledger.effects, [effectKey]: effect }, deliver: outcome.deliver, dropMachine: outcome.dropMachine };
    return { next, result: { state: 'applied', record, effect, ledger: next } };
  });
  if ((result.state === 'applied' || result.state === 'already') && result.ledger.rev > result.ledger.projected) await project(store, result.ledger, now);
  return result;
}

/** Whether a licence gives more than another one: players first, then how long it runs. */
function givesMore(a: ShopLicenceRecord, b: ShopLicenceRecord): boolean {
  const end = (r: ShopLicenceRecord) => r.expires ?? '9999-12-31';
  return a.maxPlayers !== b.maxPlayers ? a.maxPlayers > b.maxPlayers : end(a) > end(b);
}

/** Makes this the licence of its computer, unless another one in force there gives as much or more. */
async function pointComputerTo(store: Store, record: ShopLicenceRecord, today: string): Promise<void> {
  await mutateText<void>(store, `machine-licences/${record.machine}`, async (cur) => {
    if (cur === record.id) return { keep: undefined };
    const other = cur ? await readLicence(store, cur) : null;
    const isOtherInForce = !!other && other.machine === record.machine && !other.revoked && (!other.expires || other.expires >= today);
    return isOtherInForce && !givesMore(record, other) ? { keep: undefined } : { next: record.id, result: undefined };
  });
}

/** Copies the ledger's entitlement to the licence record, the computer's pointer and the request; safe to repeat. */
async function project(store: Store, ledger: Ledger, now = new Date()): Promise<void> {
  const record = ledger.entitlement;
  if (!record) return;
  await mutate<ShopLicenceRecord, void>(store, `licences/${record.id}`, async stored =>
    stored && (stored.shopRev ?? 0) >= ledger.rev ? { keep: undefined } : { next: record, result: undefined });
  if (ledger.dropMachine && (await store.get(`machine-licences/${ledger.dropMachine}`, { type: 'text' })) === record.id) await store.delete(`machine-licences/${ledger.dropMachine}`);
  if (record.machine && !record.revoked) await pointComputerTo(store, record, sydneyDay(now));
  const requestId = ledger.deliver?.request;
  if (requestId && !record.revoked) {
    const request = await readRequest(store, requestId);
    if (request && (request.licenceId !== record.id || (request.licenceRevision ?? 0) < ledger.rev)) {
      await store.setJSON(`requests/${request.id}`, { ...request, status: 'issued', licenceId: record.id, licenceRevision: ledger.rev, licence: record.file, decidedAt: record.issued });
    }
    if (request?.accountId) await linkLicenceToAccount(store, request.accountId, record.id);
  }
  if (record.accountId && !record.revoked) await linkLicenceToAccount(store, record.accountId, record.id);
  if (ledger.deliver?.pending && !record.requestId) await store.set(`pending-licences/${ledger.deliver.pending}`, record.id);
  await mutate<Ledger, void>(store, ledgerKey(record.id), async stored2 => {
    if (!stored2 || stored2.projected >= ledger.rev) return { keep: undefined };
    return { next: { ...stored2, projected: ledger.rev }, result: undefined };
  });
  // Bought, renewed, refunded, given or withdrawn: every change of a licence ends here, and its server fetches it at once.
  const changed = [record.machine, ledger.dropMachine].filter((m): m is string => !!m);
  if (changed.length) await markServers(store, [...new Set(changed)], now).catch((err: unknown) => console.error('host-mark', err));
}

async function readRequest(store: Store, id: string): Promise<RequestRecord | null> {
  return (await store.get(`requests/${id}`, { type: 'json' })) as RequestRecord | null;
}

/** Recomputes and stores `allowedConcurrentBoots` (`1 + active linked second-machine add-ons`) on a parent licence. */
export async function syncParentAllowedBoots(store: Store, parentLicenceId: string, today = sydneyDay()): Promise<number> {
  const allLicences = await listJson<LicenceRecord>(store, 'licences/');
  const allowed = countAllowedConcurrentBootsFromList(parentLicenceId, allLicences, today);
  await mutate<ShopLicenceRecord, void>(store, `licences/${parentLicenceId}`, async (cur) => {
    if (!cur || cur.allowedConcurrentBoots === allowed) return { keep: undefined };
    return { next: { ...cur, allowedConcurrentBoots: allowed }, result: undefined };
  });
  await mutate<Ledger, void>(store, ledgerKey(parentLicenceId), async (cur) => {
    if (!cur?.entitlement || cur.entitlement.allowedConcurrentBoots === allowed) return { keep: undefined };
    return { next: { ...cur, entitlement: { ...cur.entitlement, allowedConcurrentBoots: allowed } }, result: undefined };
  });
  return allowed;
}

/**
 * Atomically updates `machine-licences/<machine>` (preserving any different active licence and flagging for owner review)
 * and conditionally clears `machine-licences/<legacyMachine>` only when it still points to `licenceId`.
 */
export async function reconcileMigratedMachinePointers(
  store: Store,
  input: { licenceId: string; machine: string; legacyMachine: string | null; today: string; nowIso: string },
): Promise<{ conflictWith: string | null }> {
  const { licenceId, machine, legacyMachine, today, nowIso } = input;
  const pointerResult = await mutateText<{ conflictWith: string | null }>(store, `machine-licences/${machine}`, async (cur) => {
    if (!cur || cur === licenceId) {
      return cur === licenceId
        ? { keep: { conflictWith: null } }
        : { next: licenceId, result: { conflictWith: null } };
    }
    const existing = await readLicence(store, cur);
    const otherActive = Boolean(existing && !existing.revoked && (!existing.expires || existing.expires >= today));
    if (otherActive) {
      return { keep: { conflictWith: cur } };
    }
    return { next: licenceId, result: { conflictWith: null } };
  });

  if (pointerResult.conflictWith) {
    const reason = `machine-pointer-conflict: active licence ${pointerResult.conflictWith} already bound to ${machine}`;
    await mutate<ShopLicenceRecord, void>(store, `licences/${licenceId}`, async (cur) => {
      if (!cur) return { keep: undefined };
      if (cur.sharedFlagReason === reason) return { keep: undefined };
      return {
        next: { ...cur, sharedFlaggedAt: cur.sharedFlaggedAt ?? nowIso, sharedFlagReason: reason },
        result: undefined,
      };
    });
    await mutate<Ledger, void>(store, ledgerKey(licenceId), async (cur) => {
      if (!cur?.entitlement) return { keep: undefined };
      if (cur.entitlement.sharedFlagReason === reason) return { keep: undefined };
      return {
        next: {
          ...cur,
          entitlement: { ...cur.entitlement, sharedFlaggedAt: cur.entitlement.sharedFlaggedAt ?? nowIso, sharedFlagReason: reason },
        },
        result: undefined,
      };
    });
  }

  if (legacyMachine && legacyMachine !== machine) {
    const oldKey = `machine-licences/${legacyMachine}`;
    const found = await store.getWithMetadata(oldKey, { type: 'text', consistency: 'strong' }) as { data: string; etag?: string } | null;
    if (found && found.data === licenceId) {
      if (found.etag) {
        const cleared = await store.set(oldKey, '', { onlyIfMatch: found.etag });
        if (cleared.modified !== false) {
          await store.delete(oldKey);
        }
      } else {
        await store.delete(oldKey);
      }
    }
  }

  return pointerResult;
}

export type MigrateLicenceResult =
  | { kind: 'ok'; record: ShopLicenceRecord; legacyMoved: true; migratedLicence: string; prunedMachine: string }
  | { kind: 'key-mismatch' }
  | { kind: 'legacy-rejected'; record: ShopLicenceRecord };

/**
 * Executes the L4 one-time atomic legacy-to-real machine migration, keeping `shop-ledger/<id>` in sync
 * whenever a ledger exists so subsequent shop renewals/add-ons strictly increment `rev` and preserve L4 fields.
 */
export async function migrateLicenceWithLedger(
  store: Store,
  input: {
    licenceId: string;
    machine: string;
    legacyMachine: string;
    pubKeyB64: string;
    parsedIssued: string | null | undefined;
    parsedRevision: number;
    parsedFeatures: readonly string[] | undefined;
    cutoverUtc: string;
    signingKey: StoredKey;
    fallbackIssued: ShopLicenceRecord;
    today: string;
    nowIso: string;
  },
): Promise<MigrateLicenceResult> {
  const { licenceId, machine, legacyMachine, pubKeyB64, parsedIssued, parsedRevision, parsedFeatures, cutoverUtc, signingKey, fallbackIssued, today, nowIso } = input;
  const makeMigrated = (base: ShopLicenceRecord, nextRev: number, includeShopRev: boolean): { nextRec: ShopLicenceRecord; migratedLicence: string } => {
    const mergedFeatures = mergeFeatureIds(base.features, base.bonusFeatures, parsedFeatures);
    const nextBody: LicenceBody = {
      licensee: base.licensee,
      maxPlayers: base.maxPlayers,
      expires: base.expires,
      machine,
      issued: nowIso,
      id: base.id,
      revision: nextRev,
      legacyAllowed: false,
      ...(base.folders !== undefined ? { folders: clampFolders(base.folders) } : {}),
      ...(mergedFeatures.length > 0 ? { features: mergedFeatures } : {}),
      ...(base.seasons ? { seasons: base.seasons } : {}),
    };
    const migratedLicence = signLicence(nextBody, privatePem(signingKey));
    const nextRec: ShopLicenceRecord = {
      ...base,
      machine,
      issued: nowIso,
      revision: nextRev,
      ...(includeShopRev ? { shopRev: nextRev } : {}),
      file: migratedLicence,
      legacyRetired: true,
      legacyAllowed: false,
      migratedToMachine: machine,
      migratedFromLegacy: legacyMachine,
      migratedAt: nowIso,
      clientPubKeySpki: { ...(base.clientPubKeySpki ?? {}), [machine]: pubKeyB64 },
    };
    return { nextRec, migratedLicence };
  };

  const hasLedger = (await readVersioned<Ledger>(store, ledgerKey(licenceId))).value !== null;
  if (hasLedger) {
    const outcome = await mutate<Ledger, MigrateLicenceResult>(store, ledgerKey(licenceId), async (stored) => {
      const ledger = stored ?? emptyLedger(licenceId);
      const storedLic = await readLicence(store, licenceId);
      const base = ledger.rev > ledger.projected && ledger.entitlement ? ledger.entitlement : storedLic;
      if (!base) return { keep: { kind: 'legacy-rejected', record: fallbackIssued } };
      const effectivePin = base.clientPubKeySpki?.[machine] ?? storedLic?.clientPubKeySpki?.[machine];
      if (effectivePin && !pubKeysEqual(effectivePin, pubKeyB64)) {
        return { keep: { kind: 'key-mismatch' } };
      }
      if (base.legacyRetired === true || storedLic?.legacyRetired === true) {
        return { keep: { kind: 'legacy-rejected', record: storedLic?.legacyRetired ? storedLic : base } };
      }
      if (base.revoked || storedLic?.revoked) {
        return { keep: { kind: 'legacy-rejected', record: storedLic?.revoked ? storedLic : base } };
      }
      if (!isLegacyEligible(base, parsedIssued, cutoverUtc) || cleanMachine(base.machine) !== legacyMachine) {
        return { keep: { kind: 'legacy-rejected', record: base } };
      }
      const nextRev = Math.max(
        ledger.rev,
        ledger.projected,
        base.revision ?? 0,
        base.shopRev ?? 0,
        storedLic?.revision ?? 0,
        storedLic?.shopRev ?? 0,
        parsedRevision,
      ) + 1;
      const { nextRec, migratedLicence } = makeMigrated(base, nextRev, true);
      const nextLedger: Ledger = {
        ...ledger,
        rev: nextRev,
        entitlement: nextRec,
        effects: { ...ledger.effects, [`l4-migrate:${machine}`]: { rev: nextRev, at: nowIso } },
        dropMachine: legacyMachine,
      };
      return {
        next: nextLedger,
        result: { kind: 'ok', record: nextRec, legacyMoved: true, migratedLicence, prunedMachine: legacyMachine },
      };
    });

    if (outcome.kind === 'ok') {
      const nextRev = outcome.record.revision!;
      const syncedLic = await mutate<ShopLicenceRecord, ShopLicenceRecord>(store, `licences/${licenceId}`, async (cur) => {
        if (cur && (cur.shopRev ?? 0) >= nextRev) return { keep: cur };
        const merged: ShopLicenceRecord = cur?.revoked
          ? {
              ...outcome.record,
              revoked: cur.revoked,
              ...(cur.revokedScope !== undefined ? { revokedScope: cur.revokedScope } : {}),
              ...(cur.revokedReason !== undefined ? { revokedReason: cur.revokedReason } : {}),
            }
          : outcome.record;
        return { next: merged, result: merged };
      });
      await reconcileMigratedMachinePointers(store, { licenceId, machine, legacyMachine, today, nowIso });
      await mutate<Ledger, void>(store, ledgerKey(licenceId), async (cur) => {
        if (!cur) return { keep: undefined };
        const nextProjected = Math.max(cur.projected, nextRev);
        const nextEnt = cur.entitlement && syncedLic.revoked && !cur.entitlement.revoked
          ? {
              ...cur.entitlement,
              revoked: syncedLic.revoked,
              ...(syncedLic.revokedScope !== undefined ? { revokedScope: syncedLic.revokedScope } : {}),
              ...(syncedLic.revokedReason !== undefined ? { revokedReason: syncedLic.revokedReason } : {}),
            }
          : cur.entitlement;
        if (cur.projected === nextProjected && nextEnt === cur.entitlement) return { keep: undefined };
        return { next: { ...cur, projected: nextProjected, entitlement: nextEnt }, result: undefined };
      });
      return { ...outcome, record: syncedLic };
    }
    return outcome;
  }

  const outcome = await mutate<ShopLicenceRecord, MigrateLicenceResult>(store, `licences/${licenceId}`, async (cur) => {
    if (!cur) return { keep: { kind: 'legacy-rejected', record: fallbackIssued } };
    const curPin = cur.clientPubKeySpki?.[machine];
    if (curPin && !pubKeysEqual(curPin, pubKeyB64)) {
      return { keep: { kind: 'key-mismatch' } };
    }
    if (cur.legacyRetired === true) return { keep: { kind: 'legacy-rejected', record: cur } };
    if (cur.revoked) return { keep: { kind: 'legacy-rejected', record: cur } };
    if (!isLegacyEligible(cur, parsedIssued, cutoverUtc) || cleanMachine(cur.machine) !== legacyMachine) {
      return { keep: { kind: 'legacy-rejected', record: cur } };
    }
    const nextRev = Math.max(cur.revision ?? 0, cur.shopRev ?? 0, parsedRevision) + 1;
    const { nextRec, migratedLicence } = makeMigrated(cur, nextRev, false);
    return {
      next: nextRec,
      result: { kind: 'ok', record: nextRec, legacyMoved: true, migratedLicence, prunedMachine: legacyMachine },
    };
  });

  if (outcome.kind === 'ok') {
    await reconcileMigratedMachinePointers(store, { licenceId, machine, legacyMachine, today, nowIso });
    // If a shop ledger was created concurrently during the migration, bring it up to date conditionally.
    const lateLedger = await readVersioned<Ledger>(store, ledgerKey(licenceId));
    if (lateLedger.value) {
      const nextRev = outcome.record.revision!;
      await mutate<Ledger, void>(store, ledgerKey(licenceId), async (cur) => {
        if (!cur) return { keep: undefined };
        const syncedRev = Math.max(cur.rev, nextRev);
        const syncedProjected = Math.max(cur.projected, nextRev);
        const baseEnt = cur.entitlement ?? outcome.record;
        const nextEnt: ShopLicenceRecord = {
          ...baseEnt,
          machine: outcome.record.machine,
          issued: outcome.record.issued,
          revision: syncedRev,
          shopRev: syncedRev,
          file: outcome.record.file,
          legacyRetired: true,
          legacyAllowed: false,
          migratedToMachine: outcome.record.migratedToMachine,
          migratedFromLegacy: outcome.record.migratedFromLegacy,
          migratedAt: outcome.record.migratedAt,
          clientPubKeySpki: { ...(baseEnt.clientPubKeySpki ?? {}), ...(outcome.record.clientPubKeySpki ?? {}) },
        };
        return {
          next: { ...cur, rev: syncedRev, projected: syncedProjected, entitlement: nextEnt, dropMachine: legacyMachine },
          result: undefined,
        };
      });
    }
  }
  return outcome;
}

/**
 * Writes a licence for another computer of the same host, or for the same one with a new key: same licence, next revision,
 * and only the new computer's key counts. Once per decision. Null when the licence isn't in force any more, or is for
 * another computer than the one the decision was made for.
 */
export async function rebindLicence(
  store: Store,
  input: { licenceId: string; decision: string; from: string; machine: string; pubKey: string; accountId: string },
  now = new Date(),
): Promise<ShopLicenceRecord | null> {
  const { licenceId, decision, from, machine, pubKey, accountId } = input;
  const pem = await signingKey(store);
  const applied = await commitEffect(store, licenceId, `confirm:${decision}`, now, async (base, _ledger, rev) => {
    if (!base || base.revoked || (base.expires && base.expires < sydneyDay(now)) || cleanMachine(base.machine) !== from) return { noop: true };
    const features = mergeFeatureIds(base.features, base.bonusFeatures);
    const body: LicenceBody = {
      licensee: base.licensee,
      maxPlayers: base.maxPlayers,
      expires: base.expires,
      machine,
      issued: now.toISOString(),
      id: base.id,
      revision: rev,
      legacyAllowed: false,
      ...(base.folders !== undefined ? { folders: clampFolders(base.folders) } : {}),
      ...(features.length > 0 ? { features } : {}),
      ...(base.seasons ? { seasons: base.seasons } : {}),
    };
    const record: ShopLicenceRecord = {
      ...base,
      machine,
      issued: body.issued,
      revision: rev,
      legacyAllowed: false,
      file: signLicence(body, pem),
      clientPubKeySpki: { [machine]: pubKey },
      ...(from !== machine
        ? { confirmedFrom: [{ machine: from, accountId }, ...(base.confirmedFrom ?? []).filter(c => c.machine !== from && c.machine !== machine)].slice(0, 50) } : {}),
    };
    return { record, ...(from !== machine ? { dropMachine: from } : {}) };
  });
  return applied.state === 'applied' || applied.state === 'already' ? applied.record : null;
}

/** Clears a machine's pinned heartbeat Ed25519 public key from `shop-ledger/<id>` if present so future renewals never restore it. */
export async function clearLedgerClientPubKey(store: Store, licenceId: string, machine: string): Promise<void> {
  await mutate<Ledger, void>(store, ledgerKey(licenceId), async (cur) => {
    const pins = cur?.entitlement?.clientPubKeySpki;
    if (!cur?.entitlement || !pins || !(machine in pins)) return { keep: undefined };
    const { [machine]: _removed, ...rest } = pins;
    const { clientPubKeySpki: _drop, ...entWithoutPins } = cur.entitlement;
    const nextEnt: ShopLicenceRecord = Object.keys(rest).length > 0
      ? { ...entWithoutPins, clientPubKeySpki: rest }
      : entWithoutPins;
    return { next: { ...cur, entitlement: nextEnt }, result: undefined };
  });
}

/** Withdraws a licence (a refund, a dispute): once per key; nothing to do when it is gone or already withdrawn. */
async function revokeLicence(store: Store, id: string | undefined, reason: string, key: string, now: Date): Promise<void> {
  if (!id) return;
  const applied = await commitEffect(store, id, key, now, async base => base && !base.revoked
    ? { record: { ...base, revoked: now.toISOString(), revokedReason: reason } } : { noop: true });
  if ((applied.state === 'applied' || applied.state === 'already') && applied.record?.parentLicenceId) {
    await syncParentAllowedBoots(store, applied.record.parentLicenceId, sydneyDay(now));
  }
}

/**
 * The owner withdraws a licence in the console (completely, or only its paid extras) or gives it back. Each change is a new
 * revision, in the ledger and in the licence: a server ends a withdrawal only when it hears a higher revision than before.
 * The licence file itself stays the same. Null when there is no such licence.
 */
export async function setWithdrawal(store: Store, licenceId: string, change: 'full' | 'extras' | 'back', now = new Date()): Promise<ShopLicenceRecord | null> {
  if (!await currentBase(store, licenceId)) return null;
  const applied = await commitEffect(store, licenceId, `console:${change}:${randomUUID()}`, now, async base => {
    if (!base) return { noop: true };
    if (change === 'back') {
      return base.revoked
        ? { record: { ...base, revoked: null, revokedScope: null, revokedReason: null, manyComputers: base.manyComputers === true || !!base.revokedReason } } : { noop: true };
    }
    if (base.revoked && base.revokedScope === change) return { noop: true };
    return { record: { ...base, revoked: now.toISOString(), revokedScope: change, revokedReason: change === 'extras' ? 'concurrent-boot-ids' : null } };
  });
  if (applied.state === 'noop') {
    // It is like that already; perhaps the press before was interrupted before the copy.
    const ledger = (await readVersioned<Ledger>(store, ledgerKey(licenceId))).value;
    if (ledger && ledger.rev > ledger.projected) await project(store, ledger, now);
  }
  // A mark by hand would keep it on the weekly list of withdrawn licences.
  if (change === 'back') await store.delete(`withdrawn/${licenceId}`);
  const record = await readLicence(store, licenceId);
  if (record?.revoked && record.machine && (await store.get(`machine-licences/${record.machine}`, { type: 'text' })) === record.id) {
    // Another licence of the same computer that is still in force takes its place.
    const today = sydneyDay(now);
    const others = (await listJson<ShopLicenceRecord>(store, 'licences/'))
      .filter(l => l.id !== record.id && l.machine === record.machine && !l.revoked && (!l.expires || l.expires >= today));
    for (const other of others) await pointComputerTo(store, other, today);
  }
  if (record?.parentLicenceId) await syncParentAllowedBoots(store, record.parentLicenceId, sydneyDay(now));
  return record;
}

// ---------- checkout ----------

/** Makes an order and the provider's payment page; gives the page's address. */
export type CheckoutAnswer =
  | { url: string; order: string }
  | { order: string; bank: { bin: string; account: string; accountName: string }; amount: number; note: string };

const intentHash = (input: CheckoutInput, item: Package, currency: Currency, provider: Provider) =>
  createHash('sha256').update([input.request.id, item.id, currency, provider, input.toMachine ?? ''].join('|')).digest('hex').slice(0, 32);

const isLive = (order: ShopOrder, now: Date) =>
  (order.status === 'pending' || order.status === 'awaiting-transfer') && now.getTime() - Date.parse(order.at) < lifeMs(order);

/** Makes this order the one of its intent (same request, package, currency, provider): the winner's id, which may be another worker's. */
async function claimIntent(store: Store, hash: string, orderId: string, now: Date): Promise<string> {
  const key = `shop-intents/${hash}`;
  return mutate<{ order: string }, string>(store, key, async current => {
    if (current) {
      const other = await readOrder(store, current.order);
      if (other && other.id !== orderId && isLive(other, now)) return { keep: other.id };
    }
    return { next: { order: orderId }, result: orderId };
  });
}

function bankAnswer(order: ShopOrder, bank: BankSettings): CheckoutAnswer {
  return { order: order.id, bank: { bin: bank.bin, account: bank.account, accountName: bank.accountName }, amount: order.amount, note: order.transferCode! };
}

export async function payosAddonsEnabled(store: Store, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (env.HNMO_PAYOS_ADDONS === '1') return true;
  const saved = (await store.get('config/payos-addons', { type: 'json' })) as { enabled?: boolean } | null;
  return saved?.enabled === true;
}

export async function startCheckout(store: Store, input: CheckoutInput, send: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<CheckoutAnswer> {
  const featurePolicy = await readFeaturePolicy(store);
  const item = forSale(await readCatalogue(store), featurePolicy).find(p => p.id === input.packageId);
  if (!item || item.kind === 'trial') throw new ShopError('package', 404);
  if (!isPackageAllowedByPolicy(item, featurePolicy, { machine: input.machine, legacyMachine: input.legacyMachine })) {
    throw new ShopError('feature-disabled', 403);
  }
  const currency = CURRENCIES.find(c => c === input.currency);
  const amount = currency ? item.prices[currency] : undefined;
  if (!currency || !amount) throw new ShopError('currency', 400);
  const provider = (['stripe', 'payos', 'bank'] as const).find(p => p === input.provider);
  if (!provider) throw new ShopError('provider', 400);
  if ((provider === 'payos' || provider === 'bank') && currency !== 'vnd') throw new ShopError('currency', 400);

  const current = await activeLicence(store, input.machine);
  const hasPlayerPlan = Boolean(current && current.featureAddonOnly !== true);
  if (!current && (input.strictMachine === false || !EXACT_MACHINE_RE.test(input.machine))) throw new ShopError('machine', 400);
  if (item.kind === 'addon' && item.addon !== 'feature' && (!current || (item.addon !== 'move' && !hasPlayerPlan))) throw new ShopError('no licence', 409);
  if ((item.addon === 'move' || item.addon === 'second-machine') && (!input.toMachine || !EXACT_MACHINE_RE.test(input.toMachine) || input.toMachine === input.machine)) throw new ShopError('to machine', 400);
  // Checked before anything is paid: a plan for a time adds nothing to one for life; the upgrade is the way to a bigger one.
  if (current && item.kind === 'plan' && item.durationDays !== null && (current.lifetimePlan === true || (current.lifetimePlan === undefined && current.expires === null))) {
    throw new ShopError('lifetime-plan', 409);
  }
  // The folder limit is checked before anything exists: no order, no reference, no provider call, no QR code.
  let folders = 0;
  if (item.addon === 'folders') {
    folders = item.addFolders ?? 0;
    if (!Number.isInteger(folders) || folders < 1) throw new ShopError('package', 400);
    const have = foldersOf(current);
    if (folders > MAX_FOLDERS - have) throw new ShopError('folder-capacity', 409, { current: have, requested: folders, remaining: MAX_FOLDERS - have, max: MAX_FOLDERS });
  }

  // Add-ons via PayOS stay OFF by default until explicitly enabled (i086).
  if (item.kind === 'addon' && provider === 'payos' && !(await payosAddonsEnabled(store, env))) {
    throw new ShopError('addon-provider', 400);
  }

  if (provider === 'stripe') {
    if (detectStripeKeyMismatch(env)) throw new ShopError('mode_mismatch', 400);
    const stripe = stripeSettings(env);
    if (!stripe) throw new ShopError('offline', 503);
    if (!(await isStripeCheckoutEnabled(store, stripe))) throw new ShopError('stripe_disabled', 503);
  }
  const payos = await payosFor(store, env);
  const bank = provider === 'bank' ? await bankSettings(store) : null;
  if ((provider === 'payos' && !payos) || (provider === 'bank' && !bank)) throw new ShopError('offline', 503);

  // The same intent again (a retry after a timeout, a second click) gets the same order and the same payment.
  const hash = intentHash(input, item, currency, provider);
  const before = await store.get(`shop-intents/${hash}`, { type: 'json' }) as { order?: string } | null;
  const earlier = before?.order ? await readOrder(store, before.order) : null;
  if (earlier && isLive(earlier, now) && earlier.package.id === item.id) return resumeCheckout(store, earlier, bank, send, env);

  const id = randomUUID();
  const moves = item.addon === 'move' || item.addon === 'second-machine';
  const order: ShopOrder = {
    id, at: now.toISOString(), package: item, machine: input.machine, legacyMachine: input.legacyMachine,
    request: input.request.id, toMachine: moves ? input.toMachine : null,
    currency, amount, provider, status: provider === 'bank' ? 'awaiting-transfer' : 'pending', intent: hash,
    targetLicence: current?.id ?? newLicenceId(now, id),
    ...(!current || moves ? { newLicence: newLicenceId(now, id) } : {}),
    ...(folders ? { heldFolders: folders } : {}),
  };
  if (!current) order.targetLicence = order.newLicence!;
  if (provider === 'bank') order.transferCode = bank!.notePrefix + Array.from(randomBytes(6), b => TRANSFER_ALPHABET[b % TRANSFER_ALPHABET.length]).join('');
  if (provider === 'payos') order.orderCode = Number(`${now.getTime() % 1_000_000_000}${randomBytes(2).readUInt16BE() % 1000}`.padEnd(12, '0').slice(0, 12));

  // 1. the place (atomic with every other checkout of the licence), 2. the order, 3. its intent, 4. its references, 5. the link.
  if (folders) {
    await reserveHold(store, current!.id, {
      order: id, folders, at: order.at, expires: new Date(now.getTime() + HOLD_MS[provider]).toISOString(), provider,
      machine: input.machine, request: input.request.id, amount, currency,
    }, now);
  }
  try {
    await store.setJSON(orderKey(id), order, { onlyIfNew: true });
    const winner = await claimIntent(store, hash, id, now);
    if (winner !== id) {
      await store.delete(orderKey(id));
      await releaseHold(store, folders ? current!.id : undefined, id);
      const other = await readOrder(store, winner);
      if (other) return resumeCheckout(store, other, bank, send, env);
      throw new ShopError('busy', 503);
    }
  } catch (error) {
    if (!(error instanceof ShopError)) await releaseHold(store, folders ? current!.id : undefined, id).catch(() => undefined);
    throw error;
  }
  await store.set(refKey('request', input.request.id), id);
  if (order.transferCode) await store.set(refKey('transfer', order.transferCode), id);
  if (order.orderCode) await store.set(refKey('payos', order.orderCode), id);
  if (provider === 'bank') return bankAnswer(order, bank!);
  return { url: await openPaymentPage(store, order, send, env), order: id };
}

async function resumeCheckout(store: Store, order: ShopOrder, bank: BankSettings | null, send: typeof fetch, env: NodeJS.ProcessEnv): Promise<CheckoutAnswer> {
  await store.set(refKey('request', order.request), order.id);
  if (order.provider === 'bank') {
    if (!bank) throw new ShopError('offline', 503);
    return bankAnswer(order, bank);
  }
  return { url: order.checkoutUrl ?? await openPaymentPage(store, order, send, env), order: order.id };
}

/**
 * Asks the provider for the order's payment page, keeping everything the order needs to find its payment again before
 * the call: the order id is Stripe's idempotency key, PayOS's order code is saved (and is a reference) already. A timeout
 * keeps the order and its place; the next try finds the same page.
 */
async function openPaymentPage(store: Store, order: ShopOrder, send: typeof fetch, env: NodeJS.ProcessEnv): Promise<string> {
  const origin = hubOrigin(env);
  const back = (result: 'paid' | 'cancelled') => `${origin}/packages.html?checkout=${result}&order=${order.id}`;
  const item = order.package;
  const keep = async (fields: Partial<ShopOrder>) => {
    const saved = await updateOrder(store, order.id, o => ({ ...o, ...fields }));
    if (!saved.order) throw new ShopError('unknown order', 404);
  };
  const reject = async (status: number) => {
    // The provider said no for good (not a timeout or its own failure): the order ends and the place is given back.
    if (status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 429) {
      await updateOrder(store, order.id, o => o.status === 'pending' ? { ...o, status: 'failed', note: 'provider refused' } : null);
      await releaseHold(store, order.heldFolders ? order.targetLicence : undefined, order.id);
    }
    throw new ShopError('checkout', 502);
  };

  if (order.provider === 'stripe') {
    const stripe = stripeSettings(env);
    if (!stripe) throw new ShopError('offline', 503);
    const recurring = item.billing === 'month' || item.billing === 'year';
    const fields = new URLSearchParams({
      mode: recurring ? 'subscription' : 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': order.currency,
      'line_items[0][price_data][unit_amount]': String(order.amount),
      'line_items[0][price_data][product_data][name]': `HNMO · ${item.name.en}`,
      'metadata[hnmo_order]': order.id,
      client_reference_id: order.id,
      success_url: back('paid'),
      cancel_url: back('cancelled'),
    });
    // A folders order keeps its place 30 minutes: its payment page ends then too (Stripe's shortest time).
    if (order.heldFolders) fields.set('expires_at', String(Math.floor((Date.parse(order.at) + HOLD_MS.stripe) / 1000) + 5));
    if (recurring) {
      fields.set('line_items[0][price_data][recurring][interval]', item.billing);
      fields.set('subscription_data[metadata][hnmo_order]', order.id);
    } else {
      fields.set('payment_intent_data[metadata][hnmo_order]', order.id);
    }
    const result = await send('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + stripe.apiKey, 'Idempotency-Key': order.id, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: fields,
      signal: AbortSignal.timeout(10_000),
    });
    if (!result.ok) return reject(result.status);
    const data = await result.json() as { id?: string; url?: string; livemode?: boolean };
    const url = data.url ? new URL(data.url) : null;
    if (!url || url.origin !== 'https://checkout.stripe.com' || url.username || url.password
      || data.livemode !== stripe.live || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(data.id ?? '')) throw new ShopError('checkout', 502);
    const known = (await readOrder(store, order.id))?.sessionId;
    if (known && known !== data.id) throw new ShopError('checkout', 502);
    await keep({ sessionId: data.id, checkoutUrl: url.href });
    await store.set(refKey('session', data.id!), order.id);
    return url.href;
  }

  // PayOS
  const payos = await payosFor(store, env);
  if (!payos) throw new ShopError('offline', 503);
  const orderCode = order.orderCode!;
  const headers = { 'x-client-id': payos.clientId, 'x-api-key': payos.apiKey, 'Content-Type': 'application/json' };
  if (order.linkAsked) {
    // An earlier try may have reached PayOS without an answer: look for the payment request by the saved order code.
    const found = await send(`https://api-merchant.payos.vn/v2/payment-requests/${orderCode}`, { headers, signal: AbortSignal.timeout(10_000) });
    if (found.ok) {
      const info = await found.json() as { code?: string; data?: { id?: string; orderCode?: number; amount?: number; status?: string } };
      if (info.code === '00' && info.data?.orderCode === orderCode) {
        if (info.data.amount !== order.amount || info.data.status !== 'PENDING' || !/^[A-Za-z0-9]{16,64}$/.test(info.data.id ?? '')) throw new ShopError('checkout-closed', 409);
        const address = `https://pay.payos.vn/web/${info.data.id}`;
        await keep({ checkoutUrl: address });
        return address;
      }
    }
  }
  await keep({ linkAsked: true });
  const description = `HNMO${String(orderCode).slice(-5)}`;
  const signed = { amount: order.amount, cancelUrl: back('cancelled'), description, orderCode, returnUrl: back('paid') };
  const result = await send('https://api-merchant.payos.vn/v2/payment-requests', {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...signed, items: [{ name: `HNMO ${item.id}`.slice(0, 25), quantity: 1, price: order.amount }], signature: payosSignature(signed, payos.checksumKey) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!result.ok) return reject(result.status);
  const answer = await result.json() as { code?: string; data?: { checkoutUrl?: string; orderCode?: number; amount?: number } };
  const url = answer.data?.checkoutUrl ? new URL(answer.data.checkoutUrl) : null;
  if (answer.code !== '00' || !url || url.protocol !== 'https:' || !/(^|\.)payos\.vn$/.test(url.hostname)
    || answer.data?.orderCode !== orderCode || answer.data?.amount !== order.amount) throw new ShopError('checkout', 502);
  await keep({ checkoutUrl: url.href });
  return url.href;
}

export interface PollInfo { retryAfterSeconds?: number; order?: { id: string; status: string; licence?: string; revision?: number } }

/**
 * What a server's poll of /api/licence also learns: the order of its request (a neutral status, never the reason of a
 * review) with the licence and revision it issued, and when to ask again (soon while an order is being paid).
 */
export async function pollInfo(store: Store, request: RequestRecord, now = new Date()): Promise<PollInfo> {
  const order = await orderByRef(store, 'request', request.id);
  // Hourly while the request is new (the server's own schedule for its first 6 hours), then every 6 hours.
  if (!order) return request.status === 'open' ? { retryAfterSeconds: now.getTime() - Date.parse(request.at) < 6 * 3600_000 ? 3300 : 21_600 } : {};
  const age = now.getTime() - Date.parse(order.at);
  const waiting = order.status === 'pending' || order.status === 'awaiting-transfer' || order.status === 'paid';
  let retryAfterSeconds: number | undefined;
  if (order.status === 'awaiting-transfer' && age < TRANSFER_DAYS * DAY) retryAfterSeconds = 3600;
  else if ((order.status === 'pending' || order.status === 'paid') && age < 30 * 60 * 1000) retryAfterSeconds = 30;
  else if (order.status === 'paid-needs-review') retryAfterSeconds = 600;
  else if (request.status === 'open') retryAfterSeconds = 21_600;
  const recent = waiting || order.status === 'paid-needs-review' || age < 2 * DAY;
  let revision: number | undefined;
  if (order.status === 'issued' && order.licenceId) revision = ((await readLicence(store, order.licenceId))?.revision) ?? undefined;
  return {
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
    ...(recent ? { order: { id: order.id, status: order.status === 'paid-needs-review' ? 'needs-review' : order.status, ...(order.status === 'issued' && order.licenceId ? { licence: order.licenceId, ...(revision ? { revision } : {}) } : {}) } } : {}),
  };
}

/** Seconds until a server should ask /api/licence again (kept for callers that only need that). */
export async function retryAfterSeconds(store: Store, request: RequestRecord, now = new Date()): Promise<number> {
  return (await pollInfo(store, request, now)).retryAfterSeconds ?? 21_600;
}

// ---------- licences ----------

/** The shop licence a computer has now (not withdrawn, not ended), or null. */
export async function activeLicence(store: Store, machine: string, today = sydneyDay()): Promise<ShopLicenceRecord | null> {
  const id = await store.get(`machine-licences/${machine}`);
  if (typeof id !== 'string') return null;
  const record = await currentBase(store, id);
  if (!record || record.revoked || (record.expires && record.expires < today)) return null;
  return record;
}

const addDays = (day: string, days: number) => new Date(Date.parse(day + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);

async function signingKey(store: Store) {
  return privatePem(await ensureLicenceKey(store));
}

const newLicenceId = (now: Date, order?: string) => `L-${sydneyDay(now)}-${(order ?? randomUUID()).replaceAll('-', '').slice(0, 6)}`;

interface EffectContext { store: Store; order: ShopOrder; request: RequestRecord | null; payer: Payer; now: Date; pem: string; renewal: boolean }

/** The account an order was made with, if any, and whether the licence is in that account's own list. */
interface Payer { account: string | null; hasLicence: boolean }

async function payerOf(store: Store, request: RequestRecord | null, licenceId: string): Promise<Payer> {
  const account = request?.accountId ?? null;
  const list = account ? (await store.get(`account-licences/${account}`, { type: 'json', consistency: 'strong' })) as { licenceIds?: string[] } | null : null;
  return { account, hasLicence: !!list?.licenceIds?.includes(licenceId) };
}

/**
 * The computer a paid change counts for: the order's own, or the licence's computer of now when the licence was moved there
 * by a confirmation or from the computer's old name id. The order names the licence, so only its own payments follow; one of another account never does.
 */
function computerOf(base: ShopLicenceRecord | null, order: ShopOrder, payer: Payer): string {
  const isFromOldId = base?.legacyRetired === true && !!base.migratedFromLegacy && cleanMachine(base.migratedFromLegacy) === order.machine;
  const from = base?.confirmedFrom?.find(c => c.machine === order.machine) ?? (isFromOldId ? { accountId: null } : undefined);
  if (!base?.machine || base.machine === order.machine || !from) return order.machine;
  const owner = base.accountId ?? from.accountId;
  const isSameAccount = !payer.account || (owner ? payer.account === owner : payer.hasLicence);
  return isSameAccount ? base.machine : order.machine;
}

/**
 * A paid licence belongs to the account it was paid with, so a linked server fetches a renewal by itself. One that has an
 * account keeps it; one without gets the payer's only when this payer's own request or list already has the licence.
 */
function withPayer(outcome: Outcome, base: ShopLicenceRecord | null, order: ShopOrder, payer: Payer): Outcome {
  if (!('record' in outcome) || outcome.record.accountId || !payer.account) return outcome;
  if (base && !payer.hasLicence && base.requestId !== order.request) return outcome;
  return { ...outcome, record: { ...outcome.record, accountId: payer.account } };
}

/** Why an existing licence can no longer take a paid change, or null when it can. */
function unfit(base: ShopLicenceRecord | null, order: ShopOrder, today: string, payer: Payer): ReviewReason | null {
  if (!base) return 'licence-missing';
  if (base.revoked) return 'licence-revoked';
  if (base.expires && base.expires < today) return 'licence-expired';
  if (base.machine !== computerOf(base, order, payer)) return 'machine-moved';
  return null;
}

/** With an account, a request of another account is left alone. */
async function deliveryFor(ctx: Pick<EffectContext, 'store'>, machine: string, requests?: RequestRecord[], account?: string | null): Promise<Ledger['deliver']> {
  const open = (requests ?? await listJson<RequestRecord>(ctx.store, 'requests/')).filter(r => r.machine === machine && r.status === 'open' && (!account || !r.accountId || r.accountId === account)).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
  return open ? { request: open.id, pending: null } : { request: null, pending: machine };
}

/** The change one paid order (or renewal invoice) makes to the licence it targets; a review reason when it no longer fits. */
async function orderOutcome(ctx: EffectContext, base: ShopLicenceRecord | null, ledger: Ledger, rev: number): Promise<Outcome> {
  const { order, now, pem, renewal } = ctx;
  const item = order.package;
  const today = sydneyDay(now);
  const fresh = !renewal && order.newLicence === order.targetLicence && (item.kind === 'plan' || item.addon === 'feature');
  const machine = computerOf(base, order, ctx.payer);
  const hasMoved = machine !== order.machine;
  // The order's request belongs to the computer it was bought on: after a move the new computer gets the licence.
  const deliver = hasMoved
    ? await deliveryFor(ctx, machine, undefined, base?.accountId ?? ctx.request?.accountId) : { request: ctx.request ? order.request : null, pending: null };
  const licensee = base?.licensee ?? (ctx.request?.name || 'HNMO host');
  if (fresh) {
    if (base) return { review: 'licence-changed' };
    const isFeatureOnly = item.addon === 'feature';
    const lifetime = item.durationDays === null;
    const bonusFeatures = isFeatureOnly ? normalizeFeatureIds(item.features) : undefined;
    return { deliver, record: buildRecord({
      licensee, id: order.targetLicence, machine: order.machine,
      maxPlayers: item.maxPlayers ?? (isFeatureOnly ? 10 : 1),
      seasons: item.seasons.length > 0 ? item.seasons : ALL_SEASONS,
      package: item.id,
      expires: lifetime ? null : addDays(today, item.durationDays!),
      lifetimePlan: !isFeatureOnly && lifetime,
      featureAddonOnly: isFeatureOnly,
      ...(bonusFeatures?.length ? { bonusFeatures } : {}),
    }, order.request, null, now, rev, pem) };
  }
  const why = unfit(base, order, today, ctx.payer);
  if (why || !base) return { review: why ?? 'licence-missing' };

  const bonus = base.bonusPlayers ?? 0;
  const bonusFolders = foldersOf(base) - 1;
  const bonusFeatures = mergeFeatureIds(base.bonusFeatures, base.features);
  const hadLifetimePlan = base.lifetimePlan === true || (base.lifetimePlan === undefined && base.expires === null);
  const isFeatureOnlyBase = base.featureAddonOnly === true;
  const basePlayers = isFeatureOnlyBase ? 0 : base.maxPlayers - bonus;
  const seasons = base.seasons ?? ['s6'];
  const same = {
    licensee,
    id: base.id,
    machine,
    expires: base.expires,
    package: base.package ?? item.id,
    lifetimePlan: hadLifetimePlan,
    featureAddonOnly: isFeatureOnlyBase,
    ...(base.upgraded ? { upgraded: true } : {}),
    ...(bonusFeatures.length ? { bonusFeatures } : {}),
  };
  const make = (fields: Fields): ShopLicenceRecord => hasMoved
    ? { ...buildRecord(fields, null, base, now, rev, pem), requestId: deliver?.request ?? null } : buildRecord(fields, order.request, base, now, rev, pem);
  if (item.kind === 'plan' || item.kind === 'trial') {
    // A plan bought again (or its renewal invoice) extends from the current end; standalone feature-only grants never escalate timed plans to lifetime.
    // A plan for a time never becomes one for life: money which came anyway is for the owner to decide.
    if (hadLifetimePlan && item.durationDays !== null && !renewal) return { review: 'licence-changed' };
    const from = base.expires && base.expires >= today ? base.expires : today;
    const lifetime = item.durationDays === null || hadLifetimePlan;
    const keepsSize = renewal && (hadLifetimePlan || !base.upgraded);
    return { deliver, record: make({
      ...same,
      maxPlayers: (keepsSize ? (base.maxPlayers - bonus) : item.maxPlayers ?? 1) + bonus,
      expires: lifetime ? null : addDays(from, item.durationDays!),
      seasons: keepsSize ? seasons : item.seasons,
      package: item.id,
      upgraded: hadLifetimePlan && base.upgraded === true,
      bonusPlayers: bonus,
      bonusFolders,
      lifetimePlan: lifetime && item.kind === 'plan',
      featureAddonOnly: false,
    }) };
  }
  if (item.addon === 'players') {
    if (isFeatureOnlyBase) return { review: 'licence-changed' };
    const more = bonus + (item.addPlayers ?? 0);
    return { deliver, record: make({ ...same, maxPlayers: basePlayers + more, seasons, bonusPlayers: more, bonusFolders }) };
  }
  if (item.addon === 'folders') {
    if (isFeatureOnlyBase) return { review: 'licence-changed' };
    const asked = item.addFolders ?? 0;
    if (!Number.isInteger(asked) || asked < 1) return { review: 'bad-package' };
    // Money that came after the place was given up is for the owner to decide (late-money policy is not set).
    if (order.paidAt && Date.parse(order.paidAt) > Date.parse(order.at) + lifeMs(order)) return { review: 'hold-lost' };
    if (foldersOf(base) + asked + heldBy(aliveHolds(ledger.holds, now), order.id) > MAX_FOLDERS) return { review: 'no-capacity' };
    return { deliver, dropHold: order.id, record: make({ ...same, maxPlayers: base.maxPlayers, seasons, bonusPlayers: bonus, bonusFolders: bonusFolders + asked }) };
  }
  if (item.addon === 'upgrade') {
    if (isFeatureOnlyBase) return { review: 'licence-changed' };
    const target = (await readCatalogue(ctx.store)).find(p => p.id === item.upgradeTo);
    return { deliver, record: make({ ...same, maxPlayers: Math.max(basePlayers, target?.maxPlayers ?? basePlayers) + bonus, seasons: target?.seasons ?? seasons, package: target?.id ?? same.package, upgraded: true, bonusPlayers: bonus, bonusFolders }) };
  }
  if (item.addon === 'feature') {
    const added = normalizeFeatureIds(item.features);
    if (added.length === 0) return { review: 'bad-package' };
    const nextSeasons = isFeatureOnlyBase
      ? (item.seasons.length > 0 ? [...new Set([...seasons, ...item.seasons])] : ALL_SEASONS)
      : seasons;
    return { deliver, record: make({ ...same, maxPlayers: base.maxPlayers, seasons: nextSeasons, bonusPlayers: bonus, bonusFolders, bonusFeatures: mergeFeatureIds(bonusFeatures, added) }) };
  }
  return { review: 'bad-package' };
}

/** Applies one paid change (key = the order, or the invoice of a renewal) to its licence; moves and second computers touch two. */
async function runEffect(store: Store, order: ShopOrder, key: string, renewal: boolean, now: Date): Promise<{ record: ShopLicenceRecord | null } | { review: ReviewReason }> {
  const request = await readRequest(store, order.request);
  const target = (renewal ? order.licenceId : undefined) ?? order.targetLicence;
  const ctx: EffectContext = { store, order, request, payer: await payerOf(store, request, target), now, pem: await signingKey(store), renewal };
  const item = order.package;
  // The computer must still use the licence the order was made for (a move or a new licence since then changes the id). Two
  // licences that met on one computer by a confirmation both go on, whichever of them the computer uses.
  const usesAnother = async (): Promise<boolean> => {
    const pointer = await store.get(`machine-licences/${order.machine}`, { type: 'text' });
    if (typeof pointer !== 'string' || pointer === target) return false;
    const base = await currentBase(store, target);
    return computerOf(base, order, ctx.payer) === order.machine && !base?.confirmedFrom?.length && !(await currentBase(store, pointer))?.confirmedFrom?.length;
  };

  if ((item.addon === 'move' || item.addon === 'second-machine') && order.toMachine && order.newLicence) {
    const toMachine = order.toMachine;
    if (await usesAnother()) return { review: 'licence-changed' };
    const fromOld = async (snapshot: NonNullable<Effect['snapshot']>): Promise<Applied> => commitEffect(store, order.newLicence!, key, now, async (base, _ledger, rev) => {
      if (base) return { review: 'licence-changed' };
      const fields: Fields = item.addon === 'move'
        ? {
            licensee: snapshot.licensee,
            id: order.newLicence!,
            machine: toMachine,
            maxPlayers: snapshot.maxPlayers,
            expires: snapshot.expires,
            seasons: snapshot.seasons,
            package: snapshot.package,
            bonusPlayers: snapshot.bonusPlayers,
            bonusFolders: snapshot.bonusFolders,
            ...(snapshot.lifetimePlan !== undefined ? { lifetimePlan: snapshot.lifetimePlan } : {}),
            ...(snapshot.featureAddonOnly !== undefined ? { featureAddonOnly: snapshot.featureAddonOnly } : {}),
            ...(snapshot.upgraded ? { upgraded: true } : {}),
            ...(snapshot.bonusFeatures?.length ? { bonusFeatures: snapshot.bonusFeatures } : {}),
          }
        : { licensee: snapshot.licensee, id: order.newLicence!, machine: toMachine, maxPlayers: item.maxPlayers ?? 20, expires: snapshot.expires, seasons: snapshot.seasons, package: item.id, lifetimePlan: snapshot.lifetimePlan, featureAddonOnly: false, parentLicenceId: target };
      const deliver = await deliveryFor(ctx, toMachine);
      const record = buildRecord(fields, deliver?.request ?? null, null, now, rev, pem(ctx));
      return { deliver, record: { ...record, ...(snapshot.accountId ? { accountId: snapshot.accountId } : {}) } };
    });
    let snapshot: Effect['snapshot'];
    if (item.addon === 'move') {
      // The old licence is withdrawn first, in the same write that keeps what the new one is made of.
      const left = await commitEffect(store, target, `${key}:source`, now, async base => {
        const why = unfit(base, order, sydneyDay(now), ctx.payer);
        if (why || !base) return { review: why ?? 'licence-missing' };
        const movedFeatures = mergeFeatureIds(base.bonusFeatures, base.features);
        const hadLifetimePlan = base.lifetimePlan === true || (base.lifetimePlan === undefined && base.expires === null);
        return {
          dropMachine: base.machine ?? order.machine,
          snapshot: {
            licensee: base.licensee,
            maxPlayers: base.maxPlayers,
            seasons: base.seasons ?? ['s6'],
            expires: base.expires,
            package: base.package ?? item.id,
            bonusPlayers: base.bonusPlayers ?? 0,
            bonusFolders: foldersOf(base) - 1,
            lifetimePlan: hadLifetimePlan,
            featureAddonOnly: base.featureAddonOnly === true,
            ...(base.upgraded ? { upgraded: true } : {}),
            ...(movedFeatures.length ? { bonusFeatures: movedFeatures } : {}),
            ...(base.accountId ? { accountId: base.accountId } : {}),
          },
          record: { ...base, revoked: now.toISOString(), revokedReason: `moved to ${toMachine}`, movedTo: order.newLicence! },
        };
      });
      if (left.state === 'review') return { review: left.reason };
      if (left.state === 'noop') return { review: 'licence-missing' };
      snapshot = left.effect.snapshot;
    } else {
      const base = await currentBase(store, target);
      const why = unfit(base, order, sydneyDay(now), ctx.payer);
      if (why || !base) return { review: why ?? 'licence-missing' };
      if (base.featureAddonOnly === true) return { review: 'licence-changed' };
      const hadLifetimePlan = base.lifetimePlan === true || (base.lifetimePlan === undefined && base.expires === null);
      snapshot = { licensee: base.licensee, maxPlayers: base.maxPlayers, seasons: base.seasons ?? ['s6'], expires: base.expires, package: base.package ?? item.id, bonusPlayers: 0, bonusFolders: 0, lifetimePlan: hadLifetimePlan, featureAddonOnly: false, ...(base.accountId ? { accountId: base.accountId } : {}) };
    }
    if (!snapshot) return { review: 'licence-missing' };
    const done = await fromOld(snapshot);
    if (item.addon === 'second-machine' && (done.state === 'applied' || done.state === 'already')) {
      await syncParentAllowedBoots(store, target, sydneyDay(now));
    }
    return done.state === 'review' ? { review: done.reason } : { record: done.state === 'noop' ? null : done.record };
  }

  if (!renewal && order.newLicence === order.targetLicence) {
    // A new licence: the computer must not have got another one since the checkout.
    const now2 = await activeLicence(store, order.machine, sydneyDay(now));
    if (now2 && now2.id !== target) return { review: 'licence-changed' };
  }
  if (!(!renewal && order.newLicence === order.targetLicence) && await usesAnother()) return { review: 'licence-changed' };
  const done = await commitEffect(store, target, key, now, async (base, ledger, rev) => withPayer(await orderOutcome(ctx, base, ledger, rev), base, order, ctx.payer));
  if (done.state === 'review') return { review: done.reason };
  return { record: done.state === 'noop' ? null : done.record };
}
const pem = (ctx: EffectContext) => ctx.pem;

type Paid = { kind: 'purchase' | 'invoice'; ref: string; amount: number; currency: Currency; source: Provider };

/**
 * Writes the receipt of a payment (the order is paid from now on) before anything is acknowledged. The same receipt twice
 * changes nothing. Money for an order that is cancelled, ended or refunded keeps the order and its receipt and goes to review.
 */
async function recordPaid(store: Store, orderId: string, paid: Paid, now: Date, hint?: ReviewReason): Promise<ShopOrder | null> {
  const at = now.toISOString();
  const { order } = await updateOrder(store, orderId, o => {
    if (o.receipts?.some(r => r.kind === paid.kind && r.ref === paid.ref)) return null;
    const receipts = [...(o.receipts ?? []), { ...paid, at }].slice(-20);
    const review = (reason: ReviewReason): Review[] => [...(o.reviews ?? []), { reason, at, ref: paid.ref }].slice(-10);
    if (paid.kind === 'invoice') return { ...o, receipts };
    if (o.status === 'pending' || o.status === 'awaiting-transfer') {
      return hint ? { ...o, receipts, status: 'paid-needs-review', paidAt: at, reviews: review(hint) } : { ...o, receipts, status: 'paid', paidAt: at };
    }
    if (o.status === 'cancelled' || o.status === 'expired' || o.status === 'failed') {
      return { ...o, receipts, status: 'paid-needs-review', paidAt: at, reviews: review(o.status === 'cancelled' ? 'late-after-cancelled' : o.status === 'expired' ? 'late-after-expired' : 'late-after-failed') };
    }
    if (o.status === 'refunded') return { ...o, receipts, reviews: review('paid-after-refund') };
    return { ...o, receipts, reviews: review('duplicate-payment') };
  });
  return order;
}

/** Issues what a paid order bought, or moves it to review when the licence no longer fits. Safe to repeat. */
async function settlePurchase(store: Store, orderId: string, now: Date): Promise<ShopOrder | null> {
  const order = await readOrder(store, orderId);
  if (!order || order.status !== 'paid') return order;
  const outcome = await runEffect(store, order, `order:${order.id}`, false, now);
  if ('review' in outcome) {
    const saved = await updateOrder(store, order.id, o => o.status === 'paid'
      ? { ...o, status: 'paid-needs-review', reviews: [...(o.reviews ?? []), { reason: outcome.review, at: now.toISOString() }].slice(-10) } : null);
    return saved.order;
  }
  const saved = await updateOrder(store, order.id, o => o.status === 'paid'
    ? { ...o, status: 'issued', issuedAt: now.toISOString(), ...(outcome.record ? { licenceId: outcome.record.id } : {}) } : null);
  // A refund that came in between: the licence just issued is withdrawn again.
  if (saved.order?.status === 'refunded') await revokeLicence(store, saved.order.licenceId ?? outcome.record?.id, 'refunded', `revoke:${order.id}`, now);
  return saved.order;
}

/** Applies a paid order to its licence directly (for tools and tests); gives the licence, or null when it went to review. */
export async function issueOrder(store: Store, order: ShopOrder, now = new Date(), renewal = false): Promise<ShopLicenceRecord | null> {
  const outcome = await runEffect(store, order, `${renewal ? 'invoice' : 'order'}:${order.id}`, renewal, now);
  if ('review' in outcome || !outcome.record) {
    order.status = 'paid-needs-review';
    order.reviews = [...(order.reviews ?? []), { reason: 'review' in outcome ? outcome.review : 'licence-missing', at: now.toISOString() }];
    await store.setJSON(orderKey(order.id), order);
    return null;
  }
  order.status = 'issued';
  order.issuedAt = now.toISOString();
  order.licenceId = outcome.record.id;
  await store.setJSON(orderKey(order.id), order);
  return outcome.record;
}

/** One renewal invoice of a subscription: extends the licence once (the marker is the invoice id). */
async function settleInvoice(store: Store, orderId: string, invoiceId: string, now: Date): Promise<void> {
  const order = await readOrder(store, orderId);
  if (!order) return;
  const outcome = await runEffect(store, order, `invoice:${invoiceId}`, true, now);
  if ('review' in outcome) {
    await updateOrder(store, order.id, o => ({ ...o, reviews: [...(o.reviews ?? []), { reason: outcome.review, at: now.toISOString(), ref: invoiceId }].slice(-10) }));
  } else {
    await updateOrder(store, order.id, o => ({ ...o, lastRenewalAt: now.toISOString() }));
  }
}

/** The licence which took this one's place on another computer, if any. Moves made before it was written down are found by their order. */
async function movedTo(store: Store, id: string): Promise<string | undefined> {
  const licence = await readLicence(store, id) as ShopLicenceRecord | null;
  if (!licence) return undefined;
  if (licence.movedTo) return licence.movedTo;
  if (!licence.revokedReason?.startsWith('moved to ')) return undefined;
  const move = (await listOrders(store)).find(o => o.package.addon === 'move' && o.targetLicence === id && o.newLicence && o.newLicence !== id && o.status === 'issued');
  return move?.newLicence;
}

/** Ends a subscription at Stripe, so nobody goes on paying for a licence which was withdrawn. One that is gone already is fine. */
async function endSubscription(id: string, settings: StripeSettings, send: typeof fetch): Promise<void> {
  if (!/^sub_[A-Za-z0-9]+$/.test(id)) return;
  const answer = await send(`https://api.stripe.com/v1/subscriptions/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${settings.apiKey}` }, signal: AbortSignal.timeout(8000) });
  if (!answer.ok && answer.status !== 404) throw new Error(`stripe ${answer.status}`);
}

/** The licence the order's package withdrew (a refund or a dispute): once; the open decision is what that does to a base licence. */
async function withdraw(store: Store, order: ShopOrder, reason: string, now: Date): Promise<void> {
  // The withdrawal first: if this stops half-way, the repeated event finishes it.
  // A licence which moved to another computer since then is followed there.
  const seen = new Set<string>();
  for (let id = order.licenceId; id && !seen.has(id); id = await movedTo(store, id)) {
    seen.add(id);
    await revokeLicence(store, id, reason, `revoke:${order.id}`, now);
  }
  await releaseHold(store, order.heldFolders ? order.targetLicence : undefined, order.id);
  await updateOrder(store, order.id, o => o.status === 'refunded' ? null : { ...o, status: 'refunded', refundedAt: now.toISOString(), note: reason });
  await store.setJSON(`audit/shop-${now.toISOString()}-${order.id}`, {
    at: now.toISOString(),
    action: 'withdraw',
    orderId: order.id,
    licenceId: order.licenceId ?? null,
    reason,
  });
}

type StripeObject = {
  id?: string; object?: string; metadata?: Record<string, string>; client_reference_id?: string; currency?: string;
  amount_total?: number; amount_paid?: number; payment_status?: string; payment_intent?: string | null;
  subscription?: string | null; billing_reason?: string; mode?: string;
};

const refundSeen = (intent: string) => `shop-events/refund-${intent}`;

async function guarded<T extends string>(work: () => Promise<T>): Promise<T | 'retry'> {
  try {
    return await work();
  } catch {
    // A storage problem: nothing is acknowledged, the provider sends it again and every step is safe to repeat.
    return 'retry';
  }
}

/**
 * A verified Stripe event: issue on a paid checkout, extend on a renewal invoice, withdraw on a refund or dispute.
 * The receipt is saved before 'applied' is returned; 'retry' (storage problem, or the purchase not applied yet) is answered
 * with an error so Stripe sends the event again.
 */
export async function applyStripeEvent(store: Store, event: unknown, settings: StripeSettings, now = new Date(), send: typeof fetch = fetch): Promise<'applied' | 'ignored' | 'retry'> {
  if (!event || typeof event !== 'object') return 'ignored';
  const e = event as { id?: string; type?: string; created?: number; livemode?: boolean; data?: { object?: StripeObject } };
  if (typeof e.id !== 'string' || !/^evt_[A-Za-z0-9_]+$/.test(e.id) || e.livemode !== settings.live) return 'ignored';
  const object = e.data?.object;
  if (!object) return 'ignored';
  const eventCreated = typeof e.created === 'number' && Number.isFinite(e.created) ? e.created : null;
  const orderEntityKey = typeof object.subscription === 'string'
    ? `sub_${object.subscription}`
    : typeof object.payment_intent === 'string'
      ? `pi_${object.payment_intent}`
      : typeof object.id === 'string'
        ? `obj_${object.id}`
        : null;
  if (eventCreated !== null && orderEntityKey) {
    const accepted = await acceptOrderedWebhookEvent(store, orderEntityKey, eventCreated);
    if (!accepted) return 'ignored';
  }

  const eventKey = `stripe-events/${e.id}`;
  const claimed = await store.setJSON(eventKey, { id: e.id, type: e.type ?? null, livemode: e.livemode, status: 'in-flight', at: now.toISOString() }, { onlyIfNew: true });
  if (!claimed.modified) {
    const existing = (await store.get(eventKey, { type: 'json' })) as { status?: string } | null;
    if (existing?.status === 'applied') return 'applied';
    if (existing?.status === 'ignored') return 'ignored';
    return 'retry';
  }

  const outcome = await (async (): Promise<'applied' | 'ignored' | 'retry'> => {
  if (e.type === 'checkout.session.completed' || e.type === 'checkout.session.async_payment_succeeded') {
    return guarded(async () => {
      if (typeof object.metadata?.hnmo_donation === 'string') {
        return applyDonationStripeEvent(store, e.type!, object, settings, now);
      }
      const order = await readOrder(store, object.metadata?.hnmo_order ?? object.client_reference_id);
      if (!order) {
        return applyDonationStripeEvent(store, e.type!, object, settings, now);
      }
      if (order.provider !== 'stripe') return 'ignored';
      if (typeof object.id !== 'string' || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(object.id)) return 'ignored';
      if ((order.sessionId && order.sessionId !== object.id) || order.currency !== object.currency || order.amount !== object.amount_total
        || (object.payment_status !== 'paid' && object.payment_status !== 'no_payment_required')) return 'ignored';
      // The event may come before our checkout call returned: the signed event itself names the order, so its session is adopted.
      if (!order.sessionId) {
        await updateOrder(store, order.id, o => o.sessionId ? null : { ...o, sessionId: object.id });
        await store.set(refKey('session', object.id), order.id);
      }
      const intent = typeof object.payment_intent === 'string' ? object.payment_intent : null;
      const hint: ReviewReason | undefined = intent && await store.get(refundSeen(intent)) ? 'refunded-before-paid' : undefined;
      await recordPaid(store, order.id, { kind: 'purchase', ref: object.id, amount: order.amount, currency: order.currency, source: 'stripe' }, now, hint);
      if (intent) {
        await updateOrder(store, order.id, o => o.paymentIntent === intent ? null : { ...o, paymentIntent: intent });
        await store.set(refKey('intent', intent), order.id);
      }
      if (typeof object.subscription === 'string') {
        await updateOrder(store, order.id, o => o.subscriptionId === object.subscription ? null : { ...o, subscriptionId: object.subscription as string });
        await store.set(refKey('subscription', object.subscription), order.id);
      }
      await settlePurchase(store, order.id, now);
      return 'applied';
    });
  }

  if (e.type === 'invoice.paid') {
    if (typeof object.subscription !== 'string') return 'ignored';
    if (object.billing_reason === 'subscription_create') {
      // The checkout already counts this payment, but only its invoice names it: a refund of it has to find the order.
      const intent = object.payment_intent;
      if (typeof intent !== 'string') return 'ignored';
      return guarded(async () => {
        const order = await orderByRef(store, 'subscription', object.subscription as string);
        if (!order || order.provider !== 'stripe') return 'retry';
        await updateOrder(store, order.id, o => o.paymentIntent === intent ? null : { ...o, paymentIntent: intent });
        await store.set(refKey('intent', intent), order.id);
        if (await store.get(refundSeen(intent))) {
          await withdraw(store, order, 'refunded', now);
          await endSubscription(object.subscription as string, settings, send);
        }
        return 'applied';
      });
    }
    const invoice = typeof object.id === 'string' && /^in_[A-Za-z0-9_]+$/.test(object.id) ? object.id : null;
    return guarded(async () => {
      const order = await orderByRef(store, 'subscription', object.subscription as string);
      if (!order || order.provider !== 'stripe' || !invoice) return 'ignored';
      if (object.currency !== order.currency || object.amount_paid !== order.amount) return 'ignored';
      // The first payment must be applied before a renewal makes sense.
      if (order.status === 'pending' || order.status === 'paid') return 'retry';
      await recordPaid(store, order.id, { kind: 'invoice', ref: invoice, amount: order.amount, currency: order.currency, source: 'stripe' }, now);
      if (typeof object.payment_intent === 'string') await store.set(refKey('intent', object.payment_intent), order.id);
      if (order.status === 'issued') await settleInvoice(store, order.id, invoice, now);
      else await updateOrder(store, order.id, o => ({ ...o, reviews: [...(o.reviews ?? []), { reason: 'renewal-while-review' as const, at: now.toISOString(), ref: invoice }].slice(-10) }));
      return 'applied';
    });
  }

  if (e.type === 'charge.refunded' || e.type === 'charge.dispute.created') {
    if (typeof object.payment_intent !== 'string') return 'ignored';
    const intent = object.payment_intent;
    return guarded(async () => {
      const order = await orderByRef(store, 'intent', intent);
      if (!order) {
        const donated = await applyDonationStripeEvent(store, e.type!, object, settings, now);
        if (donated === 'applied') return 'applied';
        // Before its payment was seen: remembered, so the payment arriving later is not issued.
        await store.set(refundSeen(intent), now.toISOString());
        await rememberDonationEarlyRefund(store, intent, now);
        return 'ignored';
      }
      await withdraw(store, order, e.type === 'charge.refunded' ? 'refunded' : 'payment disputed', now);
      if (order.subscriptionId) await endSubscription(order.subscriptionId, settings, send);
      return 'applied';
    });
  }
  return 'ignored';
  })();

  if (outcome === 'applied') {
    await store.setJSON(eventKey, { id: e.id, type: e.type ?? null, livemode: e.livemode, status: 'applied', at: now.toISOString() });
  } else {
    await store.delete(eventKey);
  }
  return outcome;
}

/** A PayOS webhook: verified by its signature; code '00' for the right order code and amount records the payment and issues once. */
export async function applyPayosWebhook(store: Store, body: unknown, settings: PayosSettings, now = new Date()): Promise<'applied' | 'ignored' | 'invalid' | 'retry'> {
  if (!body || typeof body !== 'object') return 'invalid';
  const hook = body as { code?: string; success?: boolean; data?: Record<string, unknown>; signature?: unknown };
  if (!hook.data || typeof hook.data !== 'object' || !authenticPayos(hook.data, hook.signature, settings.checksumKey)) return 'invalid';
  const orderCode = hook.data.orderCode;
  if (!Number.isInteger(orderCode)) return 'ignored';
  return guarded(async () => {
    const order = await orderByRef(store, 'payos', orderCode as number);
    if (!order) {
      const donated = await applyDonationPayosWebhook(store, hook, settings.checksumKey, now);
      return donated === 'applied' ? 'applied' : 'ignored';
    }
    if (order.provider !== 'payos' || order.orderCode !== orderCode) return 'ignored';
    if (hook.code !== '00' || hook.data!.code !== '00' || hook.data!.amount !== order.amount) return 'ignored';
    if (hook.data!.currency !== undefined && hook.data!.currency !== 'VND') return 'ignored';
    await recordPaid(store, order.id, { kind: 'purchase', ref: `payos-${orderCode}`, amount: order.amount, currency: order.currency, source: 'payos' }, now);
    await settlePurchase(store, order.id, now);
    return 'applied';
  });
}

/** An order left unpaid for its hold's lifetime ends (its place is given back); gives whether it did. */
async function expireIfOld(store: Store, order: ShopOrder, now: Date): Promise<boolean> {
  if ((order.status !== 'awaiting-transfer' && order.status !== 'pending') || isLive(order, now)) return false;
  const saved = await updateOrder(store, order.id, o => (o.status === 'awaiting-transfer' || o.status === 'pending') && !isLive(o, now) ? { ...o, status: 'expired' } : null);
  if (saved.order) Object.assign(order, saved.order);
  if (saved.changed) await releaseHold(store, order.heldFolders ? order.targetLicence : undefined, order.id);
  return saved.changed;
}

export interface Statement { amount?: unknown; note?: unknown }

/**
 * The owner saw the transfer on the statement: recorded like a webhook's payment. A statement that does not match the
 * order's amount and note changes nothing. A transfer for an order that ended goes to review with its receipt.
 */
export async function markTransferPaid(store: Store, id: unknown, now = new Date(), statement: Statement = {}): Promise<ShopOrder> {
  const order = await readOrder(store, id);
  if (!order || order.provider !== 'bank') throw new ShopError('unknown order', 404);
  if ((statement.amount !== undefined && statement.amount !== order.amount) || (statement.note !== undefined && statement.note !== order.transferCode)) throw new ShopError('statement mismatch', 409);
  if (order.status === 'issued' || order.status === 'refunded' || order.status === 'paid-needs-review') throw new ShopError(order.status === 'paid-needs-review' ? 'needs review' : 'not waiting', 409);
  await expireIfOld(store, order, now);
  const latest = (await readOrder(store, order.id))!;
  if (latest.status === 'paid') {
    // Paid but not issued (the issue broke off): the second click finishes it.
    return (await settlePurchase(store, order.id, now)) ?? latest;
  }
  if (latest.status !== 'awaiting-transfer' && latest.status !== 'expired' && latest.status !== 'cancelled') throw new ShopError('not waiting', 409);
  await recordPaid(store, order.id, { kind: 'purchase', ref: `bank-${order.transferCode}`, amount: order.amount, currency: order.currency, source: 'bank' }, now);
  return (await settlePurchase(store, order.id, now)) ?? (await readOrder(store, order.id))!;
}

export async function cancelTransfer(store: Store, id: unknown): Promise<ShopOrder> {
  const order = await readOrder(store, id);
  if (!order || order.provider !== 'bank') throw new ShopError('unknown order', 404);
  const saved = await updateOrder(store, order.id, o => o.status === 'awaiting-transfer' ? { ...o, status: 'cancelled' } : null);
  if (!saved.changed) throw new ShopError('not waiting', 409);
  await releaseHold(store, order.heldFolders ? order.targetLicence : undefined, order.id);
  return saved.order!;
}

export async function listOrders(store: Store, now = new Date()): Promise<ShopOrder[]> {
  const orders = (await listJson<ShopOrder>(store, 'shop-orders/', 5000)).sort((a, b) => b.at.localeCompare(a.at));
  for (const order of orders) await expireIfOld(store, order, now);
  return orders;
}

export { amountText };

// ---------- packages the owner gives by hand ----------

/** What the owner gives a computer from the console: the whole entitlement, not something on top of it. */
export interface Grant {
  /** The package it came from, or null for numbers chosen by hand. */
  package: string | null;
  maxPlayers: number;
  /** The last day (YYYY-MM-DD), or null for one that never ends. */
  expires: string | null;
  seasons: Season[];
  folders: number;
  features: string[];
}

export interface GrantView { id: string; revision: number; licensee: string; maxPlayers: number; expires: string | null; seasons: Season[] | null; folders: number; features: string[] }

export interface GrantResult {
  machine: string;
  /** The licence the computer has now, or null. */
  now: GrantView | null;
  /** The account the licence belongs to once given: its server fetches it by itself. Null: it needs a request. */
  account: { id: string; email: string } | null;
  /** The licence belongs to another account than the one the computer is linked to, so it doesn't arrive by itself. */
  otherAccount: boolean;
  /** The computer would lose something it has now (players, days, a Season, a folder or a feature). */
  less: boolean;
  /** given: written; waiting: it comes with the computer's next request; error: nothing changed. */
  state: 'preview' | 'given' | 'error';
  waiting?: boolean;
  licence?: string;
  error?: string;
}

const grantView = (r: ShopLicenceRecord): GrantView => ({
  id: r.id, revision: r.revision ?? 0, licensee: r.licensee, maxPlayers: r.maxPlayers, expires: r.expires, seasons: r.seasons ?? null,
  folders: foldersOf(r), features: mergeFeatureIds(r.features, r.bonusFeatures),
});

/** Whether the grant takes something away from a licence that is running. */
export function grantsLess(now: GrantView | null, grant: Grant): boolean {
  if (!now) return false;
  return grant.maxPlayers < now.maxPlayers
    || (grant.expires !== null && (now.expires === null || grant.expires < now.expires))
    || grant.folders < now.folders
    || (now.seasons ?? ALL_SEASONS).some(s => !grant.seasons.includes(s))
    || now.features.some(f => !grant.features.includes(f));
}

/** Checks what the console sent; null when a number, day or Season is wrong. */
export function readGrant(value: unknown, today = sydneyDay()): Grant | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const maxPlayers = whole(v.maxPlayers, 1, 100_000);
  const folders = whole(v.folders ?? 1, 1, MAX_FOLDERS);
  const seasons = normalizeSeasons(v.seasons);
  const expires = v.expires === null || v.expires === undefined || v.expires === '' ? null : v.expires;
  if (maxPlayers === null || folders === null || seasons.length === 0) return null;
  if (expires !== null && (typeof expires !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(expires)
    || Number.isNaN(Date.parse(expires)) || new Date(expires).toISOString().slice(0, 10) !== expires || expires < today)) return null;
  const pack = typeof v.package === 'string' && /^[a-z0-9-]{1,40}$/.test(v.package) ? v.package : null;
  return { package: pack, maxPlayers, folders, seasons, expires, features: normalizeFeatureIds(v.features) };
}

/** The running licence of each computer (the shop's own one first, else the newest one issued by hand for it), and its newest one of any kind. */
async function runningLicences(store: Store, machines: string[], today: string): Promise<{ found: Map<string, ShopLicenceRecord>; last: Map<string, string> }> {
  const all = (await listJson<ShopLicenceRecord>(store, 'licences/')).sort((a, b) => b.issued.localeCompare(a.issued));
  const runs = (r: ShopLicenceRecord | null | undefined): r is ShopLicenceRecord => !!r && !r.revoked && (!r.expires || r.expires >= today);
  const found = new Map<string, ShopLicenceRecord>();
  const last = new Map<string, string>();
  for (const machine of machines) {
    last.set(machine, all.find(r => r.machine === machine)?.id ?? '');
    const own = await activeLicence(store, machine, today);
    const record = own && own.machine === machine ? own : all.find(r => r.machine === machine && runs(r));
    if (record) found.set(machine, record);
  }
  return { found, last };
}

/**
 * Gives computers a licence (owner, 24 Dec 2026: one host or many at once). A running licence is changed (same id, next
 * revision), so a computer never has two. An open request gets it at once; otherwise it waits for the next request.
 * `batch` names one press of the button: the same batch again changes nothing twice. `seen` is what the owner was shown
 * ("licence:revision", or "" for none): when a computer has something else by now, for example because it bought more, it
 * stays as it is and the answer says licence-changed. `account` is the account the owner was shown, checked the same way.
 * A licence that already belongs to an account keeps it; otherwise it goes to the account the computer is linked to now.
 */
export async function grantLicences(store: Store, hosts: { machine: string; name: string; seen?: string; account?: string }[], grant: Grant, options: { batch: string; preview?: boolean }, now = new Date()): Promise<GrantResult[]> {
  const today = sydneyDay(now);
  const { found: running, last } = await runningLicences(store, hosts.map(h => h.machine), today);
  const results: GrantResult[] = [];
  const key = options.preview ? '' : await signingKey(store);
  const requests = options.preview ? [] : await listJson<RequestRecord>(store, 'requests/');
  for (const { machine, name, seen, account: seenAccount } of hosts) {
    const current = running.get(machine) ?? null;
    const view = current ? grantView(current) : null;
    const less = grantsLess(view, grant);
    const link = await readHostLink(store, machine);
    const linked = link?.active && !link.disabled && !link.deleted ? link.accountId : null;
    const accountId = current?.accountId ?? linked;
    const account = accountId && accountId === linked
      ? { id: accountId, email: accountEmail((await store.get(`accounts/${accountId}`, { type: 'json' })) as AccountRecord | null) } : null;
    const otherAccount = Boolean(linked && accountId !== linked);
    if (options.preview) {
      results.push({ machine, now: view, account, otherAccount, less, state: 'preview' });
      continue;
    }
    try {
      // The new id comes from the computer and its last licence, so two presses at the same moment meet at one licence.
      const id = current?.id ?? newLicenceId(now, createHash('sha256').update(`${machine}:${last.get(machine)}`).digest('hex'));
      const deliver = await deliveryFor({ store }, machine, requests);
      const request = deliver?.request ? await readRequest(store, deliver.request) : null;
      let error = '';
      const done = await commitEffect(store, id, `grant:${options.batch}`, now, async (base, ledger, rev) => {
        if (base && base.machine !== machine) error = 'machine-moved';
        else if (base?.revoked) error = 'licence-revoked';
        else if ((base ? `${base.id}:${base.revision ?? 0}` : '') !== (seen ?? (current ? `${current.id}:${current.revision ?? 0}` : ''))) error = 'licence-changed';
        else if (seenAccount !== undefined && seenAccount !== (account?.id ?? '')) error = 'licence-changed';
        else if (grant.folders + heldBy(aliveHolds(ledger.holds, now)) > MAX_FOLDERS) error = 'no-capacity';
        if (error) return { noop: true };
        const bonus = base?.bonusPlayers ?? 0;
        const record = buildRecord({
          licensee: base?.licensee ?? (request?.name || name || 'HNMO host'), id, machine,
          maxPlayers: grant.maxPlayers, expires: grant.expires, seasons: grant.seasons,
          package: grant.package ?? 'console',
          // Players bought on top stay marked as bought while they fit; the number given is the whole number.
          ...(bonus && bonus < grant.maxPlayers ? { bonusPlayers: bonus } : {}),
          bonusFolders: grant.folders - 1,
          bonusFeatures: grant.features,
          lifetimePlan: grant.expires === null,
          featureAddonOnly: false,
        }, null, base, now, rev, key);
        return { deliver, record: { ...record, requestId: deliver?.request ?? null, ...((base?.accountId ?? linked) ? { accountId: base?.accountId ?? linked! } : {}) } };
      });
      if (done.state === 'noop' || done.state === 'review') results.push({ machine, now: view, account, otherAccount, less, state: 'error', error: error || 'licence-changed' });
      else results.push({ machine, now: view, account, otherAccount, less, state: 'given', licence: id, waiting: !done.ledger.deliver?.request });
    } catch {
      results.push({ machine, now: view, account, otherAccount, less, state: 'error', error: 'storage' });
    }
  }
  return results;
}

export type HostLicenceAnswer =
  | { state: 'none' | 'current' | 'other-account' }
  | { state: 'new'; id: string; revision: number; licence: string };

/**
 * The licence a linked server may fetch without a request (owner, 24 Dec 2026: what the owner gives arrives by itself).
 * The caller has checked the account's session and its active link to the computer. A licence goes only to the account that
 * is written in it; one without an account comes with the server's own request, so nobody gets it by linking the computer.
 */
export async function licenceForLinkedHost(store: Store, link: { machine: string; accountId: string }, have: { id: string; revision: number } | null, now = new Date()): Promise<HostLicenceAnswer> {
  const record = await activeLicence(store, link.machine, sydneyDay(now));
  if (!record || record.machine !== link.machine) return { state: 'none' };
  if (record.accountId !== link.accountId) return { state: 'other-account' };
  const revision = record.revision ?? 0;
  if (have && have.id === record.id && have.revision >= revision) return { state: 'current' };
  return { state: 'new', id: record.id, revision, licence: record.file };
}

/** A new request of a computer that a licence is waiting for (a move or a second machine) gets it at once. */
export async function deliverPending(store: Store, request: RequestRecord, now = new Date()): Promise<boolean> {
  const id = await store.get(`pending-licences/${request.machine}`);
  if (typeof id !== 'string') return false;
  const record = await readLicence(store, id);
  if (!record || record.revoked || (record.expires && record.expires < sydneyDay(now))) return false;
  await store.setJSON(`requests/${request.id}`, { ...request, status: 'issued', licenceId: record.id, licenceRevision: record.revision, licence: record.file, decidedAt: now.toISOString() });
  await store.setJSON(`licences/${record.id}`, { ...record, requestId: request.id });
  await store.delete(`pending-licences/${request.machine}`);
  return true;
}

export interface TrialClaimContext {
  accountId?: string;
  canonicalEmailHash?: string;
  googleSubHash?: string | null;
  folder: string;
  legacyFolder?: string;
  legacyMachine?: string | null;
  requireAccount?: boolean;
}

/** The free trial: once per computer, folder, and (when enforced/present) verified Hub account; never after a paid player plan. */
export async function startTrial(store: Store, request: RequestRecord, claim?: TrialClaimContext, now = new Date()): Promise<ShopLicenceRecord> {
  const trial = (await readCatalogue(store)).find(p => p.kind === 'trial' && p.active);
  if (!trial) throw new ShopError('no trial', 404);
  const requireAccount = claim?.requireAccount ?? process.env.REQUIRE_TRIAL_ACCOUNT !== '0';
  if (!claim || (requireAccount && !claim.accountId)) throw new ShopError('account-required', 401);

  const folder = cleanFolder(claim.folder);
  if (!folder) throw new ShopError('folder', 400);
  const legacyFolder = claim.legacyFolder ? cleanFolder(claim.legacyFolder) : '';
  const machine = request.machine;
  const legacyMachine = claim.legacyMachine && claim.legacyMachine !== machine ? claim.legacyMachine : null;

  // Allow eligible trials when a computer only bought a standalone 10-player feature add-on; block any paid player tier.
  const inspectExisting = async (m: string): Promise<{ blocked: boolean; base: ShopLicenceRecord | null }> => {
    const id = await store.get(`machine-licences/${m}`, { type: 'text' });
    if (typeof id !== 'string' || !id) return { blocked: false, base: null };
    const existing = await currentBase(store, id);
    if (existing && existing.featureAddonOnly === true && !existing.revoked) {
      return { blocked: false, base: existing };
    }
    return { blocked: true, base: null };
  };
  const currentCheck = await inspectExisting(machine);
  const legacyCheck = legacyMachine ? await inspectExisting(legacyMachine) : { blocked: false, base: null };

  // Read-only duplicate checks (including pre-i122 trials/<machine> keys).
  if (
    currentCheck.blocked
    || legacyCheck.blocked
    || await store.get(`trials/${machine}`)
    || await store.get(`trials/m-${machine}`)
    || (legacyMachine && (await store.get(`trials/${legacyMachine}`) || await store.get(`trials/m-${legacyMachine}`)))
    || await store.get(`trials/f-${folder}`)
    || (legacyFolder && legacyFolder !== folder && await store.get(`trials/f-${legacyFolder}`))
    || (claim.accountId && await store.get(`trials-accounts/${claim.accountId}`))
    || (claim.canonicalEmailHash && await store.get(`trials-emails/${claim.canonicalEmailHash}`))
    || (claim.googleSubHash && await store.get(`trials-google/${claim.googleSubHash}`))
  ) {
    throw new ShopError('trial-used', 409);
  }

  const lockKeys = [
    `trials/m-${machine}`,
    `trials/f-${folder}`,
    ...(claim.accountId ? [`trials-accounts/${claim.accountId}`] : []),
    ...(claim.canonicalEmailHash ? [`trials-emails/${claim.canonicalEmailHash}`] : []),
    ...(claim.googleSubHash ? [`trials-google/${claim.googleSubHash}`] : []),
  ];
  const lockPayload = {
    at: now.toISOString(),
    machine,
    folder,
    ...(claim.accountId ? { accountId: claim.accountId } : { legacy107: true }),
    requestId: request.id,
  };
  const reserved: string[] = [];
  for (const k of lockKeys) {
    const res = await store.setJSON(k, lockPayload, { onlyIfNew: true });
    if (res.modified === false) {
      for (const prev of reserved) await store.delete(prev);
      throw new ShopError('trial-used', 409);
    }
    reserved.push(k);
  }

  const baseFeatureLicence = currentCheck.base ?? legacyCheck.base;
  const id = baseFeatureLicence?.id ?? newLicenceId(now);
  const pem = await signingKey(store);
  const done = await commitEffect(store, id, 'trial', now, async (base, _ledger, rev) => {
    const existing = base ?? baseFeatureLicence;
    const preservedFeatures = mergeFeatureIds(existing?.bonusFeatures, existing?.features);
    const bonusPlayers = existing?.bonusPlayers ?? 0;
    const bonusFolders = existing ? foldersOf(existing) - 1 : 0;
    const built = buildRecord({
      licensee: existing?.licensee ?? (request.name || 'HNMO host'),
      id,
      machine,
      maxPlayers: (trial.maxPlayers ?? 100) + bonusPlayers,
      expires: addDays(sydneyDay(now), trial.durationDays ?? 14),
      seasons: trial.seasons,
      package: trial.id,
      bonusPlayers,
      bonusFolders,
      ...(preservedFeatures.length ? { bonusFeatures: preservedFeatures } : {}),
      lifetimePlan: false,
      featureAddonOnly: false,
    }, request.id, existing, now, rev, pem);
    return {
      deliver: { request: request.id, pending: null },
      record: claim.accountId ? { ...built, accountId: claim.accountId } : built,
    };
  });
  if (done.state === 'review' || done.state === 'noop' || !done.record) {
    for (const prev of reserved) await store.delete(prev);
    throw new ShopError('trial-used', 409);
  }
  if (claim.accountId) await linkLicenceToAccount(store, claim.accountId, done.record.id, now);
  return done.record;
}

// ---------- automatic error keys ----------

const keyHash = (key: string) => createHash('sha256').update(`hnmo-auto-error|${key}`).digest('hex');

/** A new automatic error key for a computer (its old one stops working); only its hash is kept. */
export async function newAutoErrorKey(store: Store, machine: string, now = new Date()): Promise<string> {
  const key = randomBytes(32).toString('base64url');
  await store.setJSON(`autoerror-keys/${machine}`, { hash: keyHash(key), made: now.toISOString() });
  return key;
}

/** The key the first-setup answer brings: only when the computer has none yet. */
export async function firstAutoErrorKey(store: Store, machine: string, now = new Date()): Promise<string | null> {
  return await store.get(`autoerror-keys/${machine}`) ? null : newAutoErrorKey(store, machine, now);
}

export async function checkAutoErrorKey(store: Store, machine: string, supplied: unknown): Promise<boolean> {
  if (typeof supplied !== 'string' || supplied.length < 32 || supplied.length > 256) return false;
  const saved = (await store.get(`autoerror-keys/${machine}`, { type: 'json' })) as { hash?: string } | null;
  if (!saved?.hash) return false;
  return timingSafeEqual(Buffer.from(saved.hash, 'hex'), Buffer.from(keyHash(supplied), 'hex'));
}
