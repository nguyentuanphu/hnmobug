import { randomUUID } from 'node:crypto';
import {
  RECENT_AUTH_WINDOW_MS,
  signAccountValue,
  unsignAccountValue,
  type AuthenticatedAccount,
} from './accounts.mts';
import type { Store } from './hub.mts';
import { mutate } from './ledger.mts';

/** Short-lived TTL for a single-use step-up re-authentication token (5 minutes). */
export const STEP_UP_TTL_MS = 5 * 60_000;
export const STEP_UP_AUDIT_KEY = 'audit/step-up';
const STEP_UP_PREFIX = 'step-up-tokens/';
const MAX_AUDIT_ENTRIES = 500;
const REF_RE = /^[0-9a-f]{32}$/;

export type StepUpPurpose = 'machine-move' | 'canary-promote' | 'canary-withdraw' | 'backup-restore' | 'maintenance-toggle';

export interface HubMachineMoveRequest {
  ref: string;
  stepUpToken: string;
}

export interface StepUpTokenRecord {
  id: string;
  accountId: string;
  purpose: StepUpPurpose;
  targetRef: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
}

export interface StepUpAuditEntry {
  id: string;
  at: string;
  accountId: string;
  action: 'issued' | 'verified' | 'rejected';
  purpose: StepUpPurpose;
  targetRef: string;
  tokenId?: string;
  reason?: string;
}

export type IssueStepUpResult =
  | { ok: true; stepUpToken: string; expiresAt: string; tokenId: string }
  | { ok: false; error: 'invalid-ref' | 'recent-auth-required' };

export type ConsumeStepUpResult =
  | { ok: true; tokenId: string; record: StepUpTokenRecord }
  | {
      ok: false;
      reason:
        | 'step-up-required'
        | 'invalid-signature'
        | 'expired'
        | 'already-used'
        | 'account-mismatch'
        | 'ref-mismatch'
        | 'purpose-mismatch'
        | 'not-found';
    };

async function appendStepUpAudit(store: Store, entry: StepUpAuditEntry): Promise<void> {
  await mutate<StepUpAuditEntry[], void>(store, STEP_UP_AUDIT_KEY, async (cur) => {
    const list = Array.isArray(cur) ? cur : [];
    return { next: [entry, ...list].slice(0, MAX_AUDIT_ENTRIES), result: undefined };
  });
}

export async function readStepUpAudit(store: Store): Promise<StepUpAuditEntry[]> {
  const list = (await store.get(STEP_UP_AUDIT_KEY, { type: 'json' })) as StepUpAuditEntry[] | null;
  return Array.isArray(list) ? list : [];
}

/**
 * Issues a short-lived, single-use step-up token bound to the authenticated account and target machine-move ref.
 * Requires recent authentication within RECENT_AUTH_WINDOW_MS (15 minutes).
 */
export async function issueStepUpToken(
  store: Store,
  auth: AuthenticatedAccount,
  targetRef: string,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<IssueStepUpResult> {
  if (!REF_RE.test(targetRef)) {
    return { ok: false, error: 'invalid-ref' };
  }
  const sessionAgeMs = now.getTime() - Date.parse(auth.session.createdAt);
  if (!Number.isFinite(sessionAgeMs) || sessionAgeMs > RECENT_AUTH_WINDOW_MS) {
    await appendStepUpAudit(store, {
      id: randomUUID(),
      at: now.toISOString(),
      accountId: auth.account.id,
      action: 'rejected',
      purpose: 'machine-move',
      targetRef,
      reason: 'recent-auth-required',
    });
    return { ok: false, error: 'recent-auth-required' };
  }

  const issued = await (async () => {
    const id = randomUUID();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + STEP_UP_TTL_MS).toISOString();
    const record: StepUpTokenRecord = {
      id,
      accountId: auth.account.id,
      purpose: 'machine-move',
      targetRef,
      createdAt,
      expiresAt,
      usedAt: null,
    };
    await store.setJSON(`${STEP_UP_PREFIX}${id}`, record);

    const stepUpToken = signAccountValue(
      { sid: id, aid: auth.account.id, p: 'machine-move', r: targetRef, exp: Date.parse(expiresAt) },
      env,
    );
    await appendStepUpAudit(store, {
      id: randomUUID(),
      at: createdAt,
      accountId: auth.account.id,
      action: 'issued',
      purpose: 'machine-move',
      targetRef,
      tokenId: id,
    });
    return { ok: true as const, stepUpToken, expiresAt, tokenId: id };
  })();
  return issued;
}

/**
 * Issues a short-lived single-use step-up token for Console canary promote or withdraw/rollback.
 */
export async function issueConsoleCanaryStepUpToken(
  store: Store,
  deviceId: string,
  purpose: 'canary-promote' | 'canary-withdraw' | 'backup-restore' | 'maintenance-toggle',
  tag: string,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: true; stepUpToken: string; expiresAt: string; tokenId: string }> {
  const id = randomUUID();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + STEP_UP_TTL_MS).toISOString();
  const record: StepUpTokenRecord = {
    id,
    accountId: deviceId,
    purpose,
    targetRef: tag,
    createdAt,
    expiresAt,
    usedAt: null,
  };
  await store.setJSON(`${STEP_UP_PREFIX}${id}`, record);
  const stepUpToken = signAccountValue(
    { sid: id, aid: deviceId, p: purpose, r: tag, exp: Date.parse(expiresAt) },
    env,
  );
  await appendStepUpAudit(store, {
    id: randomUUID(),
    at: createdAt,
    accountId: deviceId,
    action: 'issued',
    purpose,
    targetRef: tag,
    tokenId: id,
  });
  return { ok: true, stepUpToken, expiresAt, tokenId: id };
}

/**
 * Verifies and atomically consumes a single-use step-up token for a Hub machine-move request.
 * Every verification outcome (success or rejection) is recorded in audit/step-up.
 */
export async function consumeStepUpToken(
  store: Store,
  accountId: string,
  token: unknown,
  targetRef: string,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
  expectedPurpose: StepUpPurpose = 'machine-move',
): Promise<ConsumeStepUpResult> {
  const at = now.toISOString();
  const reject = async (reason: Extract<ConsumeStepUpResult, { ok: false }>['reason'], tokenId?: string): Promise<ConsumeStepUpResult> => {
    await appendStepUpAudit(store, {
      id: randomUUID(),
      at,
      accountId,
      action: 'rejected',
      purpose: expectedPurpose,
      targetRef,
      ...(tokenId ? { tokenId } : {}),
      reason,
    });
    return { ok: false, reason };
  };

  if (typeof token !== 'string' || !token.trim()) {
    return reject('step-up-required');
  }

  const parsed = unsignAccountValue<{ sid?: string; aid?: string; p?: string; r?: string; exp?: number }>(token.trim(), env);
  if (!parsed?.sid || !parsed.aid || typeof parsed.exp !== 'number') {
    return reject('invalid-signature');
  }
  if (parsed.p !== expectedPurpose) {
    return reject('purpose-mismatch', parsed.sid);
  }
  if (parsed.aid !== accountId) {
    return reject('account-mismatch', parsed.sid);
  }
  if (parsed.r !== targetRef) {
    return reject('ref-mismatch', parsed.sid);
  }
  if (parsed.exp <= now.getTime()) {
    return reject('expired', parsed.sid);
  }

  type MutateResult =
    | { ok: true; record: StepUpTokenRecord }
    | { ok: false; reason: Extract<ConsumeStepUpResult, { ok: false }>['reason'] };

  const outcome = await mutate<StepUpTokenRecord, MutateResult>(store, `${STEP_UP_PREFIX}${parsed.sid}`, async (cur) => {
    if (!cur) return { keep: { ok: false, reason: 'not-found' } };
    if (cur.usedAt) return { keep: { ok: false, reason: 'already-used' } };
    if (cur.purpose !== expectedPurpose) return { keep: { ok: false, reason: 'purpose-mismatch' } };
    if (cur.accountId !== accountId) return { keep: { ok: false, reason: 'account-mismatch' } };
    if (cur.targetRef !== targetRef) return { keep: { ok: false, reason: 'ref-mismatch' } };
    if (Date.parse(cur.expiresAt) <= now.getTime()) return { keep: { ok: false, reason: 'expired' } };
    const next: StepUpTokenRecord = { ...cur, usedAt: at };
    return { next, result: { ok: true, record: next } };
  });

  if (!outcome.ok) {
    return reject(outcome.reason, parsed.sid);
  }

  await appendStepUpAudit(store, {
    id: randomUUID(),
    at,
    accountId,
    action: 'verified',
    purpose: expectedPurpose,
    targetRef,
    tokenId: outcome.record.id,
  });
  return { ok: true, tokenId: outcome.record.id, record: outcome.record };
}
