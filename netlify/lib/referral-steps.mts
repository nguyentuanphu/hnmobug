import { createHash } from 'node:crypto';
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';

/** Single shared hash helper used across referral records, host-links lookup, and earned-gift files. */
export function hashGoogleAccountId(accountId: string): string {
  return createHash('sha256').update(accountId).digest('hex').slice(0, 16);
}

// Single source of truth for owner-configurable Hub referral reward steps (DEFAULT OFF, no second copy in code).

export const REFERRAL_STEPS_STORE_KEY = 'referral/steps.json';

export const ALLOWED_REFERRAL_GIFTS = [
  {
    key: 'autoplay_human_loop',
    labelEn: 'Advanced Auto Play',
    labelVi: 'Tự động chơi nâng cao',
  },
] as const;

export type ReferralGiftKey = (typeof ALLOWED_REFERRAL_GIFTS)[number]['key'];

export interface ReferralStep {
  id: string;
  requiredHosts: number; // integer 1..1000
  gift: ReferralGiftKey;
  durationDays: number | null; // null = forever, otherwise integer 1..3650
}

export interface ReferralStepHistoryEntry {
  atUtc: string;
  action: 'add' | 'edit' | 'remove';
  stepId: string;
  requiredHosts: number;
  gift: ReferralGiftKey;
  durationDays: number | null;
  by: string;
}

export interface ReferralStepsConfig {
  schemaVersion: 1;
  steps: ReferralStep[];
  history: ReferralStepHistoryEntry[];
  updatedAtUtc: string;
}

export interface ReferralStepInput {
  requiredHosts: unknown;
  gift: unknown;
  durationDays: unknown;
}

export interface ReferralStepValidationResult {
  ok: true;
  value: { requiredHosts: number; gift: ReferralGiftKey; durationDays: number | null };
}

export interface ReferralStepValidationError {
  ok: false;
  code: string;
  errorEn: string;
  errorVi: string;
}

export const REFERRAL_EARNED_STORE_KEY = 'referral/earned.json';
export const REFERRAL_EARNED_ACCOUNT_PREFIX = 'referral/earned/';
export const REFERRAL_EARNED_CORRUPT_ALERTS_KEY = 'referral/earned-corrupt-alerts.json';

export function earnedAccountStoreKey(accountKey: string): string {
  return `${REFERRAL_EARNED_ACCOUNT_PREFIX}${encodeURIComponent(accountKey)}.json`;
}

export interface ReferralEarnedAccountDoc {
  schemaVersion: 1;
  accountKey: string;
  gifts: ReferralEarnedGiftRecord[];
  migratedTo?: string;
}

export interface ReferralCorruptEarnedAlert {
  accountKey: string;
  detectedAtUtc: string;
}

export function isEarnedGiftActive(record: ReferralEarnedGiftRecord, now: Date = new Date()): boolean {
  if (record.expiresAtUtc === null) return true;
  const expMs = Date.parse(record.expiresAtUtc);
  return Number.isFinite(expMs) && expMs > now.getTime();
}

export const DEFAULT_REFERRAL_STEPS: readonly ReferralStep[] = [
  {
    id: 'step_default_5_autoplay',
    requiredHosts: 5,
    gift: 'autoplay_human_loop',
    durationDays: null, // Owner decision: Advanced Auto Play for 5 hosts is forever ("vĩnh viễn").
  },
] as const;

export interface ReferralEarnedGiftRecord {
  googleAccountHash: string;
  gift: ReferralGiftKey;
  earnedAtUtc: string;
  expiresAtUtc: string | null; // null = forever
  stepId: string;
}

export interface ReferralEarnedStore {
  schemaVersion: 1;
  byGoogleAccount: Record<string, ReferralEarnedGiftRecord[]>;
}

export function defaultReferralEarnedStore(): ReferralEarnedStore {
  return { schemaVersion: 1, byGoogleAccount: {} };
}

/**
 * Records a newly earned gift keyed by Google account hash so it survives step edits,
 * a new licence, and changing computers on the same Google account. Never removes existing entries.
 */
export function recordEarnedReferralGift(
  store: ReferralEarnedStore,
  googleAccountHash: string,
  step: ReferralStep,
  now: Date = new Date(),
): ReferralEarnedStore {
  const existing = store.byGoogleAccount[googleAccountHash] ?? [];
  if (existing.some((g) => g.gift === step.gift && isEarnedGiftActive(g, now) && (g.expiresAtUtc === null || step.durationDays !== null))) {
    return store;
  }

  const expiresAtUtc = step.durationDays === null
    ? null
    : new Date(now.getTime() + step.durationDays * 86_400_000).toISOString();
  const nextEntry: ReferralEarnedGiftRecord = {
    googleAccountHash,
    gift: step.gift,
    earnedAtUtc: now.toISOString(),
    expiresAtUtc,
    stepId: step.id,
  };
  return {
    schemaVersion: 1,
    byGoogleAccount: {
      ...store.byGoogleAccount,
      [googleAccountHash]: [...existing.filter((g) => g.gift !== step.gift), nextEntry],
    },
  };
}

/**
 * Called whenever a host's qualified referral count updates: records any newly reached step
 * into the per-Google-account earned store so subsequent step edits or removals never revoke it.
 */
export function awardReachedReferralSteps(
  earnedStore: ReferralEarnedStore,
  stepsConfig: ReferralStepsConfig,
  googleAccountHash: string,
  qualifiedHostsCount: number,
  now: Date = new Date(),
): ReferralEarnedStore {
  let next = earnedStore;
  for (const step of stepsConfig.steps) {
    if (qualifiedHostsCount >= step.requiredHosts) {
      next = recordEarnedReferralGift(next, googleAccountHash, step, now);
    }
  }
  return next;
}

const ALLOWED_GIFT_KEYS = new Set<string>(ALLOWED_REFERRAL_GIFTS.map((g) => g.key));
const MAX_HISTORY_ENTRIES = 100;

export function getReferralGiftLabel(gift: string, locale: 'en' | 'vi'): string {
  const found = ALLOWED_REFERRAL_GIFTS.find((g) => g.key === gift);
  if (!found) return gift;
  return locale === 'vi' ? found.labelVi : found.labelEn;
}

export function defaultReferralStepsConfig(now: Date = new Date()): ReferralStepsConfig {
  return {
    schemaVersion: 1,
    steps: DEFAULT_REFERRAL_STEPS.map((s) => ({ ...s })),
    history: [],
    updatedAtUtc: now.toISOString(),
  };
}

export function validateReferralStepInput(
  input: ReferralStepInput | null | undefined,
): ReferralStepValidationResult | ReferralStepValidationError {
  if (!input || typeof input !== 'object') {
    return {
      ok: false,
      code: 'invalid_input',
      errorEn: 'Step settings are missing.',
      errorVi: 'Thiếu thông tin bậc thưởng.',
    };
  }

  const hosts = Number(input.requiredHosts);
  if (!Number.isInteger(hosts) || hosts < 1 || hosts > 1000) {
    return {
      ok: false,
      code: 'invalid_hosts',
      errorEn: 'Number of hosts must be a whole number between 1 and 1000.',
      errorVi: 'Số lượng host phải là số nguyên từ 1 đến 1000.',
    };
  }

  if (typeof input.gift !== 'string' || !ALLOWED_GIFT_KEYS.has(input.gift)) {
    return {
      ok: false,
      code: 'invalid_gift',
      errorEn: 'Please choose a gift from the allowed list.',
      errorVi: 'Vui lòng chọn phần quà trong danh sách được phép.',
    };
  }

  let durationDays: number | null = null;
  if (input.durationDays !== null && input.durationDays !== undefined && input.durationDays !== '') {
    const days = Number(input.durationDays);
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      return {
        ok: false,
        code: 'invalid_duration',
        errorEn: 'Duration must be empty (forever) or a whole number of days from 1 to 3650.',
        errorVi: 'Thời hạn phải để trống (vĩnh viễn) hoặc là số ngày nguyên từ 1 đến 3650.',
      };
    }
    durationDays = days;
  }

  return {
    ok: true,
    value: {
      requiredHosts: hosts,
      gift: input.gift as ReferralGiftKey,
      durationDays,
    },
  };
}

function appendHistory(
  existing: readonly ReferralStepHistoryEntry[],
  entry: ReferralStepHistoryEntry,
): ReferralStepHistoryEntry[] {
  return [entry, ...existing].slice(0, MAX_HISTORY_ENTRIES);
}

export function addReferralStep(
  config: ReferralStepsConfig,
  input: ReferralStepInput,
  now: Date = new Date(),
  by: string = 'owner',
): { ok: true; config: ReferralStepsConfig; step: ReferralStep } | ReferralStepValidationError {
  const checked = validateReferralStepInput(input);
  if (!checked.ok) return checked;

  const id = `step_${checked.value.requiredHosts}_${checked.value.gift}_${now.getTime().toString(36)}`;
  const step: ReferralStep = { id, ...checked.value };
  const steps = [...config.steps, step].sort((a, b) => a.requiredHosts - b.requiredHosts);
  return {
    ok: true,
    step,
    config: {
      schemaVersion: 1,
      steps,
      history: appendHistory(config.history, {
        atUtc: now.toISOString(),
        action: 'add',
        stepId: step.id,
        requiredHosts: step.requiredHosts,
        gift: step.gift,
        durationDays: step.durationDays,
        by,
      }),
      updatedAtUtc: now.toISOString(),
    },
  };
}

export function editReferralStep(
  config: ReferralStepsConfig,
  stepId: string,
  input: ReferralStepInput,
  now: Date = new Date(),
  by: string = 'owner',
): { ok: true; config: ReferralStepsConfig; step: ReferralStep } | ReferralStepValidationError {
  const existing = config.steps.find((s) => s.id === stepId);
  if (!existing) {
    return {
      ok: false,
      code: 'not_found',
      errorEn: 'Step not found.',
      errorVi: 'Không tìm thấy bậc thưởng.',
    };
  }

  const checked = validateReferralStepInput(input);
  if (!checked.ok) return checked;

  const updated: ReferralStep = { id: existing.id, ...checked.value };
  const steps = config.steps
    .map((s) => (s.id === existing.id ? updated : s))
    .sort((a, b) => a.requiredHosts - b.requiredHosts);

  return {
    ok: true,
    step: updated,
    config: {
      schemaVersion: 1,
      steps,
      history: appendHistory(config.history, {
        atUtc: now.toISOString(),
        action: 'edit',
        stepId: updated.id,
        requiredHosts: updated.requiredHosts,
        gift: updated.gift,
        durationDays: updated.durationDays,
        by,
      }),
      updatedAtUtc: now.toISOString(),
    },
  };
}

export function removeReferralStep(
  config: ReferralStepsConfig,
  stepId: string,
  now: Date = new Date(),
  by: string = 'owner',
): { ok: true; config: ReferralStepsConfig; removed: ReferralStep } | ReferralStepValidationError {
  const existing = config.steps.find((s) => s.id === stepId);
  if (!existing) {
    return {
      ok: false,
      code: 'not_found',
      errorEn: 'Step not found.',
      errorVi: 'Không tìm thấy bậc thưởng.',
    };
  }

  return {
    ok: true,
    removed: existing,
    config: {
      schemaVersion: 1,
      steps: config.steps.filter((s) => s.id !== stepId),
      history: appendHistory(config.history, {
        atUtc: now.toISOString(),
        action: 'remove',
        stepId: existing.id,
        requiredHosts: existing.requiredHosts,
        gift: existing.gift,
        durationDays: existing.durationDays,
        by,
      }),
      updatedAtUtc: now.toISOString(),
    },
  };
}

export interface ReferralStepsReadResult {
  ok: true;
  config: ReferralStepsConfig;
}

export interface ReferralStepsReadError {
  ok: false;
}

export interface ReferralEarnedAccountReadResult {
  ok: true;
  gifts: ReferralEarnedGiftRecord[];
  migratedTo?: string;
}

export interface ReferralEarnedStoreReadResult {
  ok: true;
  store: ReferralEarnedStore;
}

export interface ReferralEarnedStoreReadError {
  ok: false;
  corrupt?: boolean;
}

/**
 * Reads the single stored referral steps setting (`referral/steps.json`).
 * Returns the default 5-host forever Advanced Auto Play step ONLY when the key is missing (`null`/`undefined`).
 * Returns `{ ok: false }` on read errors or corrupt JSON so callers award nothing instead of locking in a fallback.
 */
export async function readReferralStepsFromStore(
  store: Store,
  now: Date = new Date(),
): Promise<ReferralStepsReadResult | ReferralStepsReadError> {
  try {
    const raw = (await store.get(REFERRAL_STEPS_STORE_KEY, { type: 'json' })) as ReferralStepsConfig | null | undefined;
    if (raw === null || raw === undefined) {
      return { ok: true, config: defaultReferralStepsConfig(now) };
    }
    if (typeof raw !== 'object' || !Array.isArray(raw.steps)) {
      return { ok: false };
    }
    return { ok: true, config: raw };
  } catch {
    return { ok: false };
  }
}

/**
 * Reads the legacy single-file `referral/earned.json` safely.
 * Returns `{ ok: false }` if the store throws or contains corrupt data.
 */
export async function readEarnedStoreFromStore(
  store: Store,
): Promise<ReferralEarnedStoreReadResult | ReferralEarnedStoreReadError> {
  try {
    const raw = (await store.get(REFERRAL_EARNED_STORE_KEY, { type: 'json' })) as ReferralEarnedStore | null | undefined;
    if (raw === null || raw === undefined) {
      return { ok: true, store: defaultReferralEarnedStore() };
    }
    if (typeof raw !== 'object' || !raw.byGoogleAccount || typeof raw.byGoogleAccount !== 'object') {
      return { ok: false };
    }
    return { ok: true, store: raw };
  } catch {
    return { ok: false };
  }
}

function isValidEarnedDoc(raw: unknown): raw is ReferralEarnedAccountDoc {
  return Boolean(
    raw &&
    typeof raw === 'object' &&
    Array.isArray((raw as ReferralEarnedAccountDoc).gifts),
  );
}

/**
 * Reads one account's earned gifts file (`referral/earned/<accountKey>.json`) as text and parses JSON itself
 * so malformed non-JSON files are reported as `corrupt: true` (triggering an owner alert), distinct from
 * transient store read errors (`corrupt: false`).
 */
export async function readEarnedAccountGifts(
  store: Store,
  accountKey: string,
): Promise<ReferralEarnedAccountReadResult | ReferralEarnedStoreReadError> {
  let raw: unknown;
  try {
    const key = earnedAccountStoreKey(accountKey);
    raw = await store.get(key, { type: 'text' });
  } catch {
    return { ok: false, corrupt: false };
  }
  if (raw === null || raw === undefined) {
    return { ok: true, gifts: [] };
  }
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return { ok: false, corrupt: true };
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, corrupt: true };
    }
  }
  if (!isValidEarnedDoc(parsed)) {
    return { ok: false, corrupt: true };
  }
  if (typeof parsed.migratedTo === 'string' && parsed.migratedTo.length > 0) {
    return { ok: true, gifts: [], migratedTo: parsed.migratedTo };
  }
  return { ok: true, gifts: parsed.gifts };
}

export async function clearCorruptEarnedAlert(store: Store, accountKey: string): Promise<void> {
  try {
    const existing = await readCorruptEarnedAlerts(store);
    if (!existing.some((a) => a.accountKey === accountKey)) return;
    await mutate<ReferralCorruptEarnedAlert[], void>(store, REFERRAL_EARNED_CORRUPT_ALERTS_KEY, async (current) => {
      const list = Array.isArray(current) ? current : [];
      const next = list.filter((a) => a.accountKey !== accountKey);
      if (next.length === list.length) return { keep: undefined };
      return { next, result: undefined };
    });
  } catch (err) {
    console.error('Failed to clear corrupt earned alert:', err);
  }
}

export async function readCorruptEarnedAlerts(store: Store): Promise<ReferralCorruptEarnedAlert[]> {
  try {
    const raw = (await store.get(REFERRAL_EARNED_CORRUPT_ALERTS_KEY, { type: 'json' })) as ReferralCorruptEarnedAlert[] | null | undefined;
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export async function recordCorruptEarnedAlert(store: Store, accountKey: string, now: Date = new Date()): Promise<void> {
  try {
    await mutate<ReferralCorruptEarnedAlert[], void>(store, REFERRAL_EARNED_CORRUPT_ALERTS_KEY, async (current) => {
      const list = Array.isArray(current) ? current : [];
      if (list.some((a) => a.accountKey === accountKey)) {
        return { keep: undefined };
      }
      return {
        next: [{ accountKey, detectedAtUtc: now.toISOString() }, ...list].slice(0, 50),
        result: undefined,
      };
    });
  } catch (err) {
    console.error('Failed to record corrupt earned alert:', err);
  }
}

function mergeGiftRecords(
  current: readonly ReferralEarnedGiftRecord[],
  incoming: readonly ReferralEarnedGiftRecord[],
  accountKey: string,
  now: Date,
): ReferralEarnedGiftRecord[] {
  const byGift = new Map<string, ReferralEarnedGiftRecord>();
  for (const r of current) {
    if (!isEarnedGiftActive(r, now)) continue;
    byGift.set(r.gift, { ...r, googleAccountHash: accountKey });
  }
  for (const r of incoming) {
    if (!isEarnedGiftActive(r, now)) continue;
    const prev = byGift.get(r.gift);
    if (!prev) {
      byGift.set(r.gift, { ...r, googleAccountHash: accountKey });
      continue;
    }
    if (prev.expiresAtUtc === null) continue;
    if (r.expiresAtUtc === null || Date.parse(r.expiresAtUtc) > Date.parse(prev.expiresAtUtc)) {
      byGift.set(r.gift, { ...r, googleAccountHash: accountKey });
    }
  }
  return [...byGift.values()];
}

function computeNextAccountGifts(
  existingGifts: readonly ReferralEarnedGiftRecord[],
  accountKey: string,
  stepsConfig: ReferralStepsConfig,
  qualifiedHostsCount: number,
  now: Date,
): { changed: boolean; gifts: ReferralEarnedGiftRecord[] } {
  const tempStore: ReferralEarnedStore = {
    schemaVersion: 1,
    byGoogleAccount: { [accountKey]: [...existingGifts] },
  };
  const updated = awardReachedReferralSteps(tempStore, stepsConfig, accountKey, qualifiedHostsCount, now);
  const nextGifts = updated.byGoogleAccount[accountKey] ?? [];
  const changed = updated !== tempStore && JSON.stringify(nextGifts) !== JSON.stringify(existingGifts);
  return { changed, gifts: nextGifts };
}

/**
 * Records newly reached referral steps into the account's own file (`referral/earned/<accountKey>.json`)
 * using optimistic concurrency (`mutate()` in `ledger.mts`) so concurrent requests across processes never clobber writes.
 * Throws on unreadable/corrupt store so callers can distinguish read failure from write failure.
 */
export async function persistEarnedAccountGifts(
  store: Store,
  accountKey: string,
  stepsConfig: ReferralStepsConfig,
  qualifiedHostsCount: number,
  now: Date = new Date(),
  extraToMerge: readonly ReferralEarnedGiftRecord[] = [],
): Promise<ReferralEarnedGiftRecord[]> {
  const key = earnedAccountStoreKey(accountKey);
  return mutate<ReferralEarnedAccountDoc, ReferralEarnedGiftRecord[]>(store, key, async (current) => {
    if (current !== null && !isValidEarnedDoc(current)) {
      throw new Error(`corrupt earned referral store for ${accountKey}`);
    }
    // Never award or overwrite a machine:<id> file that has already been moved to an account.
    if (current && typeof current.migratedTo === 'string' && current.migratedTo.length > 0) {
      return { keep: [] };
    }
    const base = current ? current.gifts : [];
    const merged = extraToMerge.length > 0 ? mergeGiftRecords(base, extraToMerge, accountKey, now) : base;
    const { changed, gifts } = computeNextAccountGifts(merged, accountKey, stepsConfig, qualifiedHostsCount, now);
    const mergedChanged = extraToMerge.length > 0 && JSON.stringify(merged) !== JSON.stringify(base);
    if (!changed && !mergedChanged) {
      return { keep: gifts };
    }
    return {
      next: { schemaVersion: 1, accountKey, gifts },
      result: gifts,
    };
  });
}

/**
 * Moves (not copies) any legacy `machine:<id>` earned gifts into the Google account's own file
 * and marks the `machine:<id>` file with `migratedTo: googleAccountHash` so linking this computer
 * to another account later can never copy the first account's gift.
 */
export async function migrateLegacyMachineEarnedGifts(
  store: Store,
  machineId: string,
  googleAccountHash: string,
  now: Date = new Date(),
): Promise<ReferralEarnedGiftRecord[] | null> {
  const legacyKey = `machine:${machineId}`;
  const legacyRes = await readEarnedAccountGifts(store, legacyKey);
  if (!legacyRes.ok) {
    throw new Error(`unreadable legacy earned referral store for ${legacyKey}`);
  }
  if (legacyRes.migratedTo) {
    return null;
  }
  const activeLegacy = legacyRes.gifts.filter((g) => isEarnedGiftActive(g, now));
  if (activeLegacy.length === 0) return null;

  const targetKey = earnedAccountStoreKey(googleAccountHash);
  const mergedResult = await mutate<ReferralEarnedAccountDoc, ReferralEarnedGiftRecord[]>(store, targetKey, async (current) => {
    if (current !== null && !isValidEarnedDoc(current)) {
      throw new Error(`corrupt earned referral store for ${googleAccountHash}`);
    }
    const base = current ? current.gifts : [];
    const merged = mergeGiftRecords(base, activeLegacy, googleAccountHash, now);
    if (JSON.stringify(merged) === JSON.stringify(base)) {
      return { keep: merged };
    }
    return {
      next: { schemaVersion: 1, accountKey: googleAccountHash, gifts: merged },
      result: merged,
    };
  });

  // Mark the source machine:<id> file as moved so a future account linked to this machine never receives it.
  const srcKey = earnedAccountStoreKey(legacyKey);
  await mutate<ReferralEarnedAccountDoc, void>(store, srcKey, async () => ({
    next: { schemaVersion: 1, accountKey: legacyKey, gifts: [], migratedTo: googleAccountHash },
    result: undefined,
  }));

  return mergedResult;
}

/**
 * Evaluates which gifts a host holds after reaching qualifiedHostsCount.
 * Never removes a gift that a host already earned, even after the owner edits or removes steps.
 */
export function evaluateEarnedReferralGifts(
  config: ReferralStepsConfig,
  qualifiedHostsCount: number,
  alreadyEarnedGifts: readonly string[] = [],
): ReferralGiftKey[] {
  const out = new Set<ReferralGiftKey>();
  for (const prev of alreadyEarnedGifts) {
    if (ALLOWED_GIFT_KEYS.has(prev)) {
      out.add(prev as ReferralGiftKey);
    }
  }
  for (const step of config.steps) {
    if (qualifiedHostsCount >= step.requiredHosts && ALLOWED_GIFT_KEYS.has(step.gift)) {
      out.add(step.gift);
    }
  }
  return [...out];
}
