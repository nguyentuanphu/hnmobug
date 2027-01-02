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
  if (existing.some((g) => g.gift === step.gift && (g.expiresAtUtc === null || step.durationDays !== null))) {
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

export interface ReferralEarnedStoreReadResult {
  ok: true;
  store: ReferralEarnedStore;
}

export interface ReferralEarnedStoreReadError {
  ok: false;
}

interface MinimalBlobStore {
  get: (key: string, opts?: { type?: string }) => Promise<unknown>;
  setJSON: (key: string, value: unknown, opts?: unknown) => Promise<unknown>;
}

/**
 * Reads the single stored referral steps setting (`referral/steps.json`).
 * Returns the default 5-host forever Advanced Auto Play step only when the key is missing.
 */
export async function readReferralStepsFromStore(
  store: MinimalBlobStore,
  now: Date = new Date(),
): Promise<ReferralStepsConfig> {
  try {
    const raw = (await store.get(REFERRAL_STEPS_STORE_KEY, { type: 'json' })) as ReferralStepsConfig | null;
    if (raw && Array.isArray(raw.steps)) {
      return raw;
    }
    return defaultReferralStepsConfig(now);
  } catch {
    return defaultReferralStepsConfig(now);
  }
}

/**
 * Reads `referral/earned.json` safely. Returns `{ ok: false }` if the store throws or contains corrupt data,
 * so callers never overwrite an unreadable store with an empty list.
 */
export async function readEarnedStoreFromStore(
  store: MinimalBlobStore,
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

// In-process serialization so two concurrent policy builds cannot clobber each other's earned entries.
let earnedWriteQueue: Promise<unknown> = Promise.resolve();

/**
 * Records newly reached referral steps for `googleAccountHash` into `referral/earned.json` without losing
 * concurrent updates or overwriting an unreadable store.
 */
export async function persistEarnedReferralSteps(
  store: MinimalBlobStore,
  googleAccountHash: string,
  stepsConfig: ReferralStepsConfig,
  qualifiedHostsCount: number,
  now: Date = new Date(),
): Promise<ReferralEarnedStoreReadResult | ReferralEarnedStoreReadError> {
  const run = async (): Promise<ReferralEarnedStoreReadResult | ReferralEarnedStoreReadError> => {
    const readRes = await readEarnedStoreFromStore(store);
    if (!readRes.ok) {
      return readRes;
    }
    const prevCount = (readRes.store.byGoogleAccount[googleAccountHash] ?? []).length;
    const next = awardReachedReferralSteps(readRes.store, stepsConfig, googleAccountHash, qualifiedHostsCount, now);
    const nextCount = (next.byGoogleAccount[googleAccountHash] ?? []).length;
    if (next !== readRes.store && (nextCount > prevCount || JSON.stringify(next.byGoogleAccount[googleAccountHash]) !== JSON.stringify(readRes.store.byGoogleAccount[googleAccountHash]))) {
      await store.setJSON(REFERRAL_EARNED_STORE_KEY, next);
    }
    return { ok: true, store: next };
  };

  const task = earnedWriteQueue.then(run, run);
  earnedWriteQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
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
