// Host-link receipts (signed by the dedicated hub-link Ed25519 key for both purpose "admin" and "account")
// and owner-only Console host account inspection, disabling (revoking link receipts -> 1 season on next check),
// re-enabling, account linking/refresh/unlinking, and deletion.
// Strict privacy: decrypted host emails are NEVER logged and are only returned over owner-only Console APIs.
import { createPublicKey, verify as edVerify } from 'node:crypto';
import {
  maskEmail,
  openAccountText,
  upsertVerifiedAccount,
  type AccountRecord,
  type AccountSession,
  type AuthMethod,
  type SignInHistoryEntry,
} from './accounts.mts';
import { listJson, type HostRecord, type SetupRecord, type Store } from './hub.mts';
import { HUB_LINK_KEY_PURPOSE, resolveHubLinkKey } from './hub-keys.mts';
import { signPayload, type Ed25519SigningKey } from './keys.mts';
import { mutate, readVersioned } from './ledger.mts';
import { deleteAccountDownloads } from './gated-downloads.mts';
import { wipeAccountHostIps } from './limits.mts';
import { accountsThatAccepted, AGREEMENT_LATEST_PREFIX, type AgreementSummary } from './host-agreement.mts';
import { endServerSessions } from './server-sessions.mts';

export const HOST_LINK_DOMAIN = 'HNMO-HOST-LINK-V1\n';
export const HOST_LINK_SIGN_DOMAIN = HOST_LINK_DOMAIN;
export const HOST_LINK_KEY_PURPOSE = HUB_LINK_KEY_PURPOSE;
export const HOST_LINK_TTL_DAYS = 30;
const HOST_LINK_TTL_MS = HOST_LINK_TTL_DAYS * 24 * 3600_000;
export const HOST_LINK_PREFIX = 'host-links/';
export const ACCOUNT_HOST_LINKS_PREFIX = 'account-host-links/';
export const HOST_ACCOUNT_AUDIT_KEY = 'audit/host-accounts';
export const MAX_HOST_ACCOUNT_AUDIT = 100;

export interface HostLinkRecord {
  machine: string;
  legacyMachine: string | null;
  folder: string | null;
  folders?: string[];
  accountId: string | null;
  authMethod?: AuthMethod;
  rev: number;
  active: boolean;
  disabled?: boolean;
  deleted?: boolean;
  purpose: 'admin' | 'account';
  keyId: string;
  createdAt: string;
  updatedAt: string;
  unlinkedAt?: string | null;
  revokedAt?: string;
  /** The newest host agreement this account accepted on this computer (the evidence itself is in host-agreements/). */
  agreement?: AgreementSummary;
}

export interface HostLinkClaims {
  v: 1;
  iss: 'hnmo-hub';
  authMethod: 'google-relay' | 'account';
  purpose: 'admin' | 'account';
  accountId: string;
  maskedEmail: string;
  authMethods: AuthMethod[];
  machine: string;
  legacyMachine: string | null;
  folder: string | null;
  rev: number;
  issuedAtUtc: string;
  expiresAtUtc: string;
  nonce?: string;
  unlimitedSeasons: true;
}

export interface HostLinkReceiptEnvelope {
  payload: string;
  signature: string;
  keyId: string;
}

export interface HostAccountAuditEntry {
  timestamp: string;
  deviceId: string;
  action: 'view' | 'disable' | 'enable' | 'delete';
  accountId?: string;
  hasSearch?: boolean;
  serversViewed?: number;
  revokedLinks?: number;
}

export type ConsoleOwnerKind = 'google' | 'email' | 'offline';
export type ConsolePlanKind = 'free-1-season' | 'free-all-seasons' | 'trial' | 'paid';

export interface ConsoleHostOtherServer {
  machine: string;
  serverName: string;
  version: string;
  test: boolean;
}

export interface ConsoleHostOwnerDetail {
  kind: ConsoleOwnerKind;
  accountId: string | null;
  email: string | null;
  displayName: string | null;
  authMethods: AuthMethod[];
  createdAt: string | null;
  lastLoginAt: string | null;
  disabledAt: string | null;
  signInHistory: SignInHistoryEntry[];
  otherServers: ConsoleHostOtherServer[];
  linkActive: boolean;
  linkRev: number;
  trialClaimed: boolean;
  trialClaimedAt: string | null;
}

export interface ConsoleHostPlanInfo {
  kind: ConsolePlanKind;
  trialDaysLeft?: number;
  licensee?: string | null;
  expires?: string | null;
  maxPlayers?: number | null;
}

export interface ConsoleHostEnrichedItem {
  machine: string;
  owner: ConsoleHostOwnerDetail;
  plan: ConsoleHostPlanInfo;
  /** The host agreement its present owner accepted; null when none was received. */
  agreement: Omit<AgreementSummary, 'accountId'> | null;
  /** Another account accepted it on this computer before; that evidence is in the CSV. */
  agreementOfFormer: boolean;
}

export interface ConsoleHostsSummary {
  total: number;
  google: number;
  email: number;
  offline: number;
  test: number;
}

export function signAdminHostLinkReceipt(
  signingKey: Ed25519SigningKey,
  claims: HostLinkClaims,
): HostLinkReceiptEnvelope {
  const privPem = signingKey.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const payloadBytes = Buffer.from(JSON.stringify(claims), 'utf8');
  return {
    payload: payloadBytes.toString('base64'),
    signature: signPayload(HOST_LINK_DOMAIN, payloadBytes, privPem),
    keyId: signingKey.keyId,
  };
}

function checkHostOrSetupOwner(
  curHost: HostRecord | null,
  curSetup: SetupRecord | null,
  accountId: string,
): 'machine-owned' | null {
  if (
    (curHost?.accountId && curHost.accountId !== accountId) ||
    (curSetup?.accountId && curSetup.accountId !== accountId)
  ) {
    return 'machine-owned';
  }
  return null;
}

function checkHostLinkRecordAvailability(
  current: HostLinkRecord | null,
  accountId: string,
): 'account-disabled' | 'machine-owned' | null {
  if (current?.disabled) {
    return current.accountId && current.accountId !== accountId ? 'machine-owned' : 'account-disabled';
  }
  const existingOwner = current?.deleted ? null : current?.accountId;
  if (existingOwner && existingOwner !== accountId) {
    return 'machine-owned';
  }
  return null;
}

export interface MachineOwnerHint {
  maskedEmail: string;
  signInMethods: AuthMethod[];
}

/**
 * Returns the masked e-mail and sign-in methods of the account that currently owns <paramref name="machine"/>,
 * or <c>null</c> when unavailable. Never returns raw emails, display names, or account IDs.
 */
export async function readMachineOwnerHint(
  store: Store,
  machine: string,
  excludeAccountId: string | null = null,
): Promise<MachineOwnerHint | null> {
  if (!machine) return null;
  const [curHost, curSetup, curLink] = await Promise.all([
    store.get(`hosts/${machine}`, { type: 'json' }) as Promise<HostRecord | null>,
    store.get(`setups/${machine}`, { type: 'json' }) as Promise<SetupRecord | null>,
    store.get(`${HOST_LINK_PREFIX}${machine}`, { type: 'json' }) as Promise<HostLinkRecord | null>,
  ]);
  const ownerId =
    (curHost?.accountId && curHost.accountId !== excludeAccountId ? curHost.accountId : null) ??
    (curSetup?.accountId && curSetup.accountId !== excludeAccountId ? curSetup.accountId : null) ??
    (!curLink?.deleted && curLink?.accountId && curLink.accountId !== excludeAccountId ? curLink.accountId : null);
  if (!ownerId) return null;

  const owner = (await store.get(`accounts/${ownerId}`, { type: 'json' })) as AccountRecord | null;
  if (!owner || owner.deletedAt) return null;

  const emailText = owner.emailSealed ? openAccountText(owner.emailSealed) : '';
  const maskedEmail = emailText ? maskEmail(emailText) : '';
  if (!maskedEmail || maskedEmail === '***') return null;

  const signInMethods: AuthMethod[] = [];
  if (owner.googleSubHash || owner.verifiedMethods?.includes('google')) {
    signInMethods.push('google');
  }
  if (owner.verifiedMethods?.includes('email')) {
    signInMethods.push('email');
  }
  return { maskedEmail, signInMethods };
}

/** Pre-flight eligibility check so PKCE exchange does not burn authCode on disabled/owned machines. */
export async function checkAccountHostLinkAvailability(
  store: Store,
  account: Pick<AccountRecord, 'id' | 'disabledAt' | 'deletedAt'>,
  machine: string,
): Promise<{ ok: true } | { ok: false; reason: 'account-disabled' | 'machine-owned' }> {
  if (account.disabledAt || account.deletedAt) {
    return { ok: false, reason: 'account-disabled' };
  }
  const [curHost, curSetup, curLink] = await Promise.all([
    store.get(`hosts/${machine}`, { type: 'json' }) as Promise<HostRecord | null>,
    store.get(`setups/${machine}`, { type: 'json' }) as Promise<SetupRecord | null>,
    store.get(`${HOST_LINK_PREFIX}${machine}`, { type: 'json' }) as Promise<HostLinkRecord | null>,
  ]);
  const hostConflict = checkHostOrSetupOwner(curHost, curSetup, account.id);
  if (hostConflict) return { ok: false, reason: hostConflict };
  const linkConflict = checkHostLinkRecordAvailability(curLink, account.id);
  if (linkConflict) return { ok: false, reason: linkConflict };
  return { ok: true };
}

/**
 * Attaches `accountId` to `hosts/<machine>` / `setups/<machine>` and updates `host-links/<machine>` whenever
 * a link receipt or relay sign-in arrives carrying `machine` (+ optional `folder`), joining servers to owners automatically.
 */
export async function recordMachineAccountLink(
  store: Store,
  input: {
    machine: string;
    legacyMachine?: string | null;
    folder?: string | null;
    accountId: string;
    method: AuthMethod;
    purpose: 'admin' | 'account';
    keyId?: string;
  },
  now = new Date(),
): Promise<{ allowed: boolean; reason?: 'account-disabled' | 'machine-owned'; record?: HostLinkRecord }> {
  const at = now.toISOString();
  const folderClean = input.folder?.trim() || null;

  // Reject ownership hijack if an existing host/setup record already belongs to another Hub account.
  const [curHost, curSetup] = await Promise.all([
    store.get(`hosts/${input.machine}`, { type: 'json' }) as Promise<HostRecord | null>,
    store.get(`setups/${input.machine}`, { type: 'json' }) as Promise<SetupRecord | null>,
  ]);
  if (checkHostOrSetupOwner(curHost, curSetup, input.accountId)) {
    return { allowed: false, reason: 'machine-owned' };
  }

  const linkOutcome = await mutate<HostLinkRecord | null, { allowed: boolean; reason?: 'account-disabled' | 'machine-owned'; record?: HostLinkRecord }>(
    store,
    `${HOST_LINK_PREFIX}${input.machine}`,
    async (current) => {
      const blockedReason = checkHostLinkRecordAvailability(current, input.accountId);
      if (blockedReason) {
        return { keep: { allowed: false, reason: blockedReason } };
      }
      const nextRev = (current?.rev ?? 0) + 1;
      const folderSet = new Set<string>(!current?.deleted && Array.isArray(current?.folders) ? current.folders : []);
      if (!current?.deleted && current?.folder) folderSet.add(current.folder);
      if (folderClean) folderSet.add(folderClean);
      const next: HostLinkRecord = {
        machine: input.machine,
        legacyMachine: input.legacyMachine ?? (!current?.deleted ? current?.legacyMachine : null) ?? null,
        folder: folderClean ?? (!current?.deleted ? current?.folder : null) ?? null,
        ...(folderSet.size > 0 ? { folders: [...folderSet] } : {}),
        accountId: input.accountId,
        authMethod: input.method,
        rev: nextRev,
        active: true,
        purpose: input.purpose,
        keyId: input.keyId ?? current?.keyId ?? '',
        createdAt: !current?.deleted && current?.createdAt ? current.createdAt : at,
        updatedAt: at,
        ...(current?.agreement?.accountId === input.accountId ? { agreement: current.agreement } : {}),
      };
      return { next, result: { allowed: true, record: next } };
    },
  );

  if (!linkOutcome.allowed || !linkOutcome.record) {
    return { allowed: false, reason: linkOutcome.reason };
  }

  if (folderClean) {
    await store.setJSON(`host-link-folders/${input.machine}/${folderClean}`, {
      machine: input.machine,
      folder: folderClean,
      accountId: input.accountId,
      updatedAt: at,
    });
  }

  await mutate<{ machines: string[] } | null, void>(
    store,
    `${ACCOUNT_HOST_LINKS_PREFIX}${input.accountId}`,
    async (current) => {
      const set = new Set<string>(Array.isArray(current?.machines) ? current.machines : []);
      set.add(input.machine);
      return { next: { machines: [...set] }, result: undefined };
    },
  );

  // Stamp accountId onto hosts/<machine> and setups/<machine> ONLY when unowned (never overwrite another owner).
  await mutate<HostRecord | null, void>(store, `hosts/${input.machine}`, async (cur) => {
    if (!cur || cur.accountId) return { keep: undefined };
    return { next: { ...cur, accountId: input.accountId }, result: undefined };
  });
  await mutate<SetupRecord | null, void>(store, `setups/${input.machine}`, async (cur) => {
    if (!cur || cur.accountId) return { keep: undefined };
    return { next: { ...cur, accountId: input.accountId }, result: undefined };
  });

  return linkOutcome;
}

/**
 * Records/refreshes the host link after Model A Google admin relay (`purpose: 'admin'`) and returns a signed
 * `hostLink` receipt verified against the dedicated `hub-link` key (`/api/hub-link/key`).
 * Refuses disabled accounts and prevents hijacking a machine bound to another account.
 */
export async function issueAdminHostLinkOnExchange(
  store: Store,
  hubLinkSigningKey: Ed25519SigningKey,
  input: {
    origin: string;
    email: string;
    displayName?: string | null;
    googleSub: string;
    machine: string;
    legacyMachine: string | null;
    folder: string;
    ip?: string;
  },
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: true; accountId: string; hostLink: HostLinkReceiptEnvelope } | { ok: false; reason: 'account-disabled' | 'machine-owned' }> {
  const at = now.toISOString();
  const account = await upsertVerifiedAccount(
    store,
    {
      email: input.email,
      displayName: input.displayName ?? null,
      method: 'google',
      googleSub: input.googleSub,
      ip: input.ip,
    },
    now,
    env,
  );
  if (account.disabledAt) {
    return { ok: false, reason: 'account-disabled' };
  }
  const effectiveAccountId = account.id;

  const linkOutcome = await recordMachineAccountLink(
    store,
    {
      machine: input.machine,
      legacyMachine: input.legacyMachine,
      folder: input.folder,
      accountId: effectiveAccountId,
      method: 'google',
      purpose: 'admin',
      keyId: hubLinkSigningKey.keyId,
    },
    now,
  );

  if (!linkOutcome.allowed || !linkOutcome.record) {
    return { ok: false, reason: linkOutcome.reason ?? 'account-disabled' };
  }

  const expiresAtUtc = new Date(now.getTime() + HOST_LINK_TTL_MS).toISOString();
  const claims: HostLinkClaims = {
    v: 1,
    iss: 'hnmo-hub',
    authMethod: 'google-relay',
    purpose: 'admin',
    accountId: effectiveAccountId,
    maskedEmail: maskEmail(input.email),
    authMethods: account.verifiedMethods,
    machine: input.machine,
    legacyMachine: input.legacyMachine,
    folder: input.folder || null,
    rev: linkOutcome.record.rev,
    issuedAtUtc: at,
    expiresAtUtc,
    unlimitedSeasons: true,
  };

  return {
    ok: true,
    accountId: effectiveAccountId,
    hostLink: signAdminHostLinkReceipt(hubLinkSigningKey, claims),
  };
}

export async function readHostLink(store: Store, machine: string): Promise<HostLinkRecord | null> {
  return (await store.get(`${HOST_LINK_PREFIX}${machine}`, { type: 'json' })) as HostLinkRecord | null;
}

/** Whether the computer is linked to this account now. */
export const isLinkedTo = (link: HostLinkRecord | null, accountId: string): boolean =>
  Boolean(link && link.active && !link.disabled && !link.deleted && link.accountId === accountId);

export type IssueAccountHostLinkResult =
  | { ok: true; hostLink: HostLinkReceiptEnvelope; record: HostLinkRecord }
  | { ok: false; reason: 'key-unavailable' | 'account-disabled' | 'machine-owned' };

/**
 * Binds `machine` to `account` with an atomically incremented monotonic `rev` in `host-links/<machine>`
 * using the unified Console/env `hub-link` Ed25519 key (`resolveHubLinkKey`). Honors disabled/deleted and
 * cross-account ownership guards identically to Model A relay linking.
 */
export async function issueAccountHostLinkReceipt(
  store: Store,
  opts: {
    account: AccountRecord;
    machine: string;
    legacyMachine?: string | null;
    folder?: string | null;
    nonce?: string | null;
    now?: Date;
    signingKey?: Ed25519SigningKey | null;
    env?: NodeJS.ProcessEnv;
  },
): Promise<IssueAccountHostLinkResult> {
  const { account, machine, legacyMachine = null, folder = null, nonce = null, now = new Date(), env = process.env } = opts;
  if (account.disabledAt || account.deletedAt) {
    return { ok: false, reason: 'account-disabled' };
  }
  const signingKey = opts.signingKey !== undefined ? opts.signingKey : await resolveHubLinkKey(store, env);
  if (!signingKey) return { ok: false, reason: 'key-unavailable' };

  const primaryMethod: AuthMethod = account.verifiedMethods.includes('google') ? 'google' : 'email';
  const linkOutcome = await recordMachineAccountLink(
    store,
    {
      machine,
      legacyMachine,
      folder,
      accountId: account.id,
      method: primaryMethod,
      purpose: 'account',
      keyId: signingKey.keyId,
    },
    now,
  );
  if (!linkOutcome.allowed || !linkOutcome.record) {
    return { ok: false, reason: linkOutcome.reason ?? 'account-disabled' };
  }

  const at = now.toISOString();
  const expiresAtUtc = new Date(now.getTime() + HOST_LINK_TTL_MS).toISOString();
  const emailText = account.emailSealed ? openAccountText(account.emailSealed, env) : '';
  const claims: HostLinkClaims = {
    v: 1,
    iss: 'hnmo-hub',
    authMethod: 'account',
    purpose: 'account',
    accountId: account.id,
    maskedEmail: emailText ? maskEmail(emailText) : '***',
    authMethods: [...account.verifiedMethods],
    machine: linkOutcome.record.machine,
    legacyMachine: linkOutcome.record.legacyMachine,
    folder: linkOutcome.record.folder,
    rev: linkOutcome.record.rev,
    issuedAtUtc: at,
    expiresAtUtc,
    ...(nonce ? { nonce } : {}),
    unlimitedSeasons: true,
  };
  return { ok: true, hostLink: signAdminHostLinkReceipt(signingKey, claims), record: linkOutcome.record };
}

/** Refreshes a signed host-link receipt only while `machine` is actively bound to non-disabled `account.id`. */
export async function refreshHostLinkReceipt(
  store: Store,
  opts: {
    account: AccountRecord;
    machine: string;
    legacyMachine?: string | null;
    folder?: string | null;
    nonce?: string | null;
    now?: Date;
    signingKey?: Ed25519SigningKey | null;
    env?: NodeJS.ProcessEnv;
  },
): Promise<
  | { status: 'ok'; hostLink: HostLinkReceiptEnvelope }
  | { status: 'not-linked' | 'disabled'; rev: number }
  | { status: 'key-unavailable' }
> {
  const { account, machine, legacyMachine = null, folder = null, nonce = null, now = new Date(), env = process.env } = opts;
  if (account.disabledAt || account.deletedAt) {
    const cur = await readHostLink(store, machine);
    return { status: 'disabled', rev: cur?.rev ?? 0 };
  }
  const signingKey = opts.signingKey !== undefined ? opts.signingKey : await resolveHubLinkKey(store, env);
  if (!signingKey) return { status: 'key-unavailable' };

  const at = now.toISOString();
  const folderClean = folder?.trim() || null;
  const refreshed = await mutate<
    HostLinkRecord | null,
    { status: 'ok'; record: HostLinkRecord } | { status: 'not-linked' | 'disabled'; rev: number }
  >(
    store,
    `${HOST_LINK_PREFIX}${machine}`,
    async (current) => {
      if (!current || current.deleted) {
        return { keep: { status: 'not-linked', rev: current?.rev ?? 0 } };
      }
      if (current.disabled) {
        return { keep: { status: 'disabled', rev: current.rev ?? 0 } };
      }
      if (!current.active || current.accountId !== account.id) {
        return { keep: { status: 'not-linked', rev: current.rev ?? 0 } };
      }
      const nextRev = (typeof current.rev === 'number' && Number.isInteger(current.rev) && current.rev >= 0 ? current.rev : 0) + 1;
      const folderSet = new Set<string>(Array.isArray(current.folders) ? current.folders : []);
      if (current.folder) folderSet.add(current.folder);
      if (folderClean) folderSet.add(folderClean);
      const next: HostLinkRecord = {
        ...current,
        legacyMachine: legacyMachine ?? current.legacyMachine,
        folder: folderClean ?? current.folder,
        ...(folderSet.size > 0 ? { folders: [...folderSet] } : {}),
        rev: nextRev,
        keyId: signingKey.keyId,
        updatedAt: at,
      };
      return { next, result: { status: 'ok', record: next } };
    },
  );

  if (refreshed.status !== 'ok') return refreshed;
  const expiresAtUtc = new Date(now.getTime() + HOST_LINK_TTL_MS).toISOString();
  const emailText = account.emailSealed ? openAccountText(account.emailSealed, env) : '';
  const claims: HostLinkClaims = {
    v: 1,
    iss: 'hnmo-hub',
    authMethod: 'account',
    purpose: 'account',
    accountId: account.id,
    maskedEmail: emailText ? maskEmail(emailText) : '***',
    authMethods: [...account.verifiedMethods],
    machine: refreshed.record.machine,
    legacyMachine: refreshed.record.legacyMachine,
    folder: refreshed.record.folder,
    rev: refreshed.record.rev,
    issuedAtUtc: at,
    expiresAtUtc,
    ...(nonce ? { nonce } : {}),
    unlimitedSeasons: true,
  };
  return { status: 'ok', hostLink: signAdminHostLinkReceipt(signingKey, claims) };
}

/**
 * Unlinks `machine` for owning `accountId`, atomically bumping monotonic `rev` while clearing active binding
 * (`hosts/`, `setups/`, `host-link-folders/`, and `account-host-links/`) so Console shows Offline and stale receipts invalidate.
 */
export async function unlinkHostLink(
  store: Store,
  accountId: string,
  machine: string,
  now = new Date(),
): Promise<{ unlinked: boolean; hadBinding: boolean; rev: number; forbidden?: boolean; disabled?: boolean }> {
  const nowIso = now.toISOString();
  const outcome = await mutate<
    HostLinkRecord | null,
    { unlinked: boolean; hadBinding: boolean; rev: number; forbidden?: boolean; disabled?: boolean }
  >(
    store,
    `${HOST_LINK_PREFIX}${machine}`,
    async (current) => {
      if (!current) {
        return { keep: { unlinked: false, hadBinding: false, rev: 0 } };
      }
      if (!current.deleted && current.accountId && current.accountId !== accountId) {
        return { keep: { unlinked: false, hadBinding: true, rev: current.rev ?? 0, forbidden: true } };
      }
      if (current.disabled) {
        return { keep: { unlinked: false, hadBinding: true, rev: current.rev ?? 0, disabled: true } };
      }
      if (current.deleted || !current.active || !current.accountId) {
        return { keep: { unlinked: false, hadBinding: false, rev: current.rev ?? 0 } };
      }
      const nextRev = (typeof current.rev === 'number' && Number.isInteger(current.rev) && current.rev >= 0 ? current.rev : 0) + 1;
      const next: HostLinkRecord = {
        ...current,
        accountId: null,
        active: false,
        rev: nextRev,
        unlinkedAt: nowIso,
        revokedAt: nowIso,
        updatedAt: nowIso,
      };
      return { next, result: { unlinked: true, hadBinding: true, rev: nextRev } };
    },
  );

  if (outcome.unlinked) {
    await mutate<HostRecord | null, void>(store, `hosts/${machine}`, async (cur) => {
      if (!cur || cur.accountId !== accountId) return { keep: undefined };
      const { accountId: _dropped, ...rest } = cur;
      return { next: rest, result: undefined };
    });
    await mutate<SetupRecord | null, void>(store, `setups/${machine}`, async (cur) => {
      if (!cur || cur.accountId !== accountId) return { keep: undefined };
      const { accountId: _dropped, ...rest } = cur;
      return { next: rest, result: undefined };
    });
    await mutate<{ machines: string[] } | null, void>(store, `${ACCOUNT_HOST_LINKS_PREFIX}${accountId}`, async (cur) => {
      if (!cur || !Array.isArray(cur.machines)) return { keep: undefined };
      const filtered = cur.machines.filter((m) => m !== machine);
      return { next: { machines: filtered }, result: undefined };
    });
    const folderBlobs = (await store.list({ prefix: `host-link-folders/${machine}/` })).blobs;
    for (const blob of folderBlobs) {
      await mutate<Record<string, unknown> | null, void>(store, blob.key, async (cur) => {
        if (!cur || cur.accountId !== accountId) return { keep: undefined };
        return { next: { ...cur, accountId: null, updatedAt: nowIso }, result: undefined };
      });
    }
  }
  // Also when it was unlinked before: an earlier try may have stopped before this.
  if (!outcome.forbidden && !outcome.disabled) await endServerSessions(store, machine, accountId, outcome.unlinked, now);
  return outcome;
}

const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;

/** Verifies a signed `HostLinkReceiptEnvelope` against the dedicated `hub-link` public key for `machine`. */
export async function verifyHostLinkReceiptProof(
  store: Store,
  machine: string,
  receiptRaw: unknown,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ valid: true; claims: { rev: number; accountId: string } } | { valid: false }> {
  if (!receiptRaw || typeof receiptRaw !== 'object' || Array.isArray(receiptRaw)) return { valid: false };
  const r = receiptRaw as Record<string, unknown>;
  if (typeof r.payload !== 'string' || typeof r.signature !== 'string' || !r.payload || !r.signature) {
    return { valid: false };
  }
  const key = await resolveHubLinkKey(store, env);
  if (!key) return { valid: false };
  try {
    const payloadBytes = Buffer.from(r.payload, 'base64');
    const sigBytes = Buffer.from(r.signature, 'base64');
    const msg = Buffer.concat([Buffer.from(HOST_LINK_DOMAIN, 'utf8'), payloadBytes]);
    if (!edVerify(null, msg, createPublicKey(key.publicPem), sigBytes)) return { valid: false };
    const claims = JSON.parse(payloadBytes.toString('utf8')) as Record<string, unknown>;
    if (claims.v !== 1 || claims.iss !== 'hnmo-hub' || claims.machine !== machine) return { valid: false };
    const expiresRaw = typeof claims.expiresAtUtc === 'string' ? claims.expiresAtUtc.trim() : '';
    if (!STRICT_ISO_UTC_RE.test(expiresRaw)) return { valid: false };
    const expiresMs = Date.parse(expiresRaw);
    if (!Number.isFinite(expiresMs) || now.getTime() >= expiresMs) return { valid: false };
    const rev = typeof claims.rev === 'number' && Number.isInteger(claims.rev) ? claims.rev : 0;
    const accountId = typeof claims.accountId === 'string' ? claims.accountId : '';
    return { valid: true, claims: { rev, accountId } };
  } catch {
    return { valid: false };
  }
}

/** Checks live host-link status for a machine (fails open when no record exists unless disabled/revoked). */
export async function readHostLinkStatus(
  store: Store,
  machine: string,
): Promise<{ exists: boolean; active: boolean; revoked: boolean; rev: number | null; accountId?: string | null; reason?: string }> {
  const link = (await store.get(`${HOST_LINK_PREFIX}${machine}`, { type: 'json' })) as HostLinkRecord | null;
  if (!link) return { exists: false, active: false, revoked: false, rev: null, accountId: null };
  if (link.deleted) return { exists: true, active: false, revoked: true, rev: link.rev, accountId: null, reason: 'account-deleted' };
  if (link.disabled) return { exists: true, active: false, revoked: true, rev: link.rev, accountId: link.accountId, reason: 'account-disabled' };
  if (!link.active || !link.accountId) return { exists: true, active: false, revoked: true, rev: link.rev, accountId: null, reason: 'unlinked' };
  if (link.accountId) {
    const account = (await store.get(`accounts/${link.accountId}`, { type: 'json' })) as AccountRecord | null;
    if (!account || account.deletedAt) return { exists: true, active: false, revoked: true, rev: link.rev, accountId: null, reason: 'account-deleted' };
    if (account.disabledAt) return { exists: true, active: false, revoked: true, rev: link.rev, accountId: link.accountId, reason: 'account-disabled' };
  }
  return { exists: true, active: true, revoked: false, rev: link.rev, accountId: link.accountId };
}

export async function listHostAccountAuditSafe(store: Store, limit = 30): Promise<HostAccountAuditEntry[]> {
  try {
    const raw = await store.get(HOST_ACCOUNT_AUDIT_KEY, { type: 'json' });
    if (!Array.isArray(raw)) return [];
    const out: HostAccountAuditEntry[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const r = item as Record<string, unknown>;
      if (
        typeof r.timestamp !== 'string' ||
        typeof r.deviceId !== 'string' ||
        (r.action !== 'view' && r.action !== 'disable' && r.action !== 'enable' && r.action !== 'delete')
      ) {
        continue;
      }
      out.push({
        timestamp: r.timestamp,
        deviceId: r.deviceId,
        action: r.action,
        ...(typeof r.accountId === 'string' ? { accountId: r.accountId } : {}),
        ...(typeof r.hasSearch === 'boolean' ? { hasSearch: r.hasSearch } : {}),
        ...(typeof r.serversViewed === 'number' ? { serversViewed: r.serversViewed } : {}),
        ...(typeof r.revokedLinks === 'number' ? { revokedLinks: r.revokedLinks } : {}),
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

export async function appendHostAccountAudit(
  store: Store,
  entry: HostAccountAuditEntry,
): Promise<HostAccountAuditEntry[]> {
  return mutate<HostAccountAuditEntry[], HostAccountAuditEntry[]>(
    store,
    HOST_ACCOUNT_AUDIT_KEY,
    async (stored) => {
      const existing = Array.isArray(stored) ? stored : [];
      const next = [entry, ...existing].slice(0, MAX_HOST_ACCOUNT_AUDIT);
      return { next, result: next };
    },
  );
}

interface StoredShopLicenceFields {
  id: string;
  licensee: string;
  maxPlayers?: number;
  expires: string | null;
  machine: string | null;
  revoked: string | null;
  package?: string;
  featureAddonOnly?: boolean;
}

/**
 * Joins all servers (`hosts/` + `setups/`) with their linked owner accounts (`hosts/<m>.accountId` or
 * `host-links/<m>`), decrypting emails strictly for the authenticated owner response (never logged).
 */
export async function buildConsoleHostsEnrichment(
  store: Store,
  today: string,
  now = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  summary: ConsoleHostsSummary;
  byMachine: Record<string, ConsoleHostEnrichedItem>;
  decryptedEmailsViewed: number;
}> {
  const [accepted, hosts, setups, marks, accounts, hostLinks, licences] = await Promise.all([
    accountsThatAccepted(store),
    listJson<HostRecord>(store, 'hosts/'),
    listJson<SetupRecord>(store, 'setups/'),
    listJson<{ machine: string }>(store, 'marks/'),
    listJson<AccountRecord>(store, 'accounts/'),
    listJson<HostLinkRecord>(store, HOST_LINK_PREFIX),
    listJson<StoredShopLicenceFields>(store, 'licences/'),
  ]);

  const markSet = new Set(marks.map((m) => m.machine));
  const accountMap = new Map(accounts.filter((a) => !a.deletedAt).map((a) => [a.id, a]));
  const linkByMachine = new Map(hostLinks.map((l) => [l.machine, l]));
  const hostByMachine = new Map(hosts.map((h) => [h.machine, h]));
  const setupByMachine = new Map(setups.map((s) => [s.machine, s]));
  const trialClaimsByAccount = new Map<string, string | null>();
  await Promise.all(
    [...accountMap.keys()].map(async (accountId) => {
      const t = (await store.get(`trials-accounts/${accountId}`, { type: 'json' })) as { at?: string } | null;
      trialClaimsByAccount.set(accountId, t?.at ?? null);
    }),
  );

  // Build union of every machine cleanly matching Console's machines() rule.
  const allMachines = new Map<string, { machine: string; host: HostRecord | null; setup: SetupRecord | null; test: boolean; at: string }>();
  for (const h of hosts) {
    allMachines.set(h.machine, {
      machine: h.machine,
      host: h,
      setup: null,
      test: Boolean(h.latest?.test || markSet.has(h.machine)),
      at: h.lastSeen,
    });
  }
  for (const s of setups) {
    const existing = allMachines.get(s.machine) ?? {
      machine: s.machine,
      host: null,
      setup: null,
      test: Boolean(s.test || markSet.has(s.machine)),
      at: s.at,
    };
    existing.setup = s;
    const sTest = Boolean(s.test || markSet.has(s.machine));
    existing.test = existing.host
      ? (markSet.has(s.machine) ? true : s.at > existing.host.lastSeen ? sTest : existing.test)
      : sTest;
    if (s.at > existing.at) existing.at = s.at;
    allMachines.set(s.machine, existing);
  }

  // Decrypt each referenced non-deleted account email at most once in memory (NEVER logged).
  const emailByAccount = new Map<string, string | null>();
  for (const acc of accountMap.values()) {
    let email: string | null = null;
    if (acc.emailSealed) {
      try {
        email = openAccountText(acc.emailSealed, env);
      } catch {
        email = null;
      }
    }
    emailByAccount.set(acc.id, email);
  }

  // Build reverse index accountId -> all servers owned by that account.
  const serversByAccount = new Map<string, ConsoleHostOtherServer[]>();
  const resolvedAccountIdForMachine = new Map<string, string | null>();
  for (const [m, entry] of allMachines) {
    const link = linkByMachine.get(m);
    const aid = link ? (link.deleted ? null : link.accountId) : (entry.host?.accountId ?? entry.setup?.accountId ?? null);
    resolvedAccountIdForMachine.set(m, aid);
    if (aid && accountMap.has(aid)) {
      const serverName = entry.host?.latest?.game?.name || entry.setup?.game?.name || '';
      const version = entry.host?.latest?.version || entry.setup?.version || '';
      const arr = serversByAccount.get(aid) ?? [];
      arr.push({ machine: m, serverName, version, test: entry.test });
      serversByAccount.set(aid, arr);
    }
  }

  const summary: ConsoleHostsSummary = { total: 0, google: 0, email: 0, offline: 0, test: 0 };
  const byMachine: Record<string, ConsoleHostEnrichedItem> = {};
  let decryptedEmailsViewed = 0;

  for (const [m, entry] of allMachines) {
    const link = linkByMachine.get(m);
    const aid = resolvedAccountIdForMachine.get(m) ?? null;
    const acc = aid ? accountMap.get(aid) ?? null : null;
    const email = acc ? emailByAccount.get(acc.id) ?? null : null;
    if (email) decryptedEmailsViewed++;

    let ownerKind: ConsoleOwnerKind = 'offline';
    if (acc) {
      if (acc.verifiedMethods.includes('google') || link?.authMethod === 'google') ownerKind = 'google';
      else if (acc.verifiedMethods.includes('email') || link?.authMethod === 'email') ownerKind = 'email';
    }

    const linkActive = Boolean(
      acc &&
      !acc.disabledAt &&
      !acc.deletedAt &&
      link &&
      link.active &&
      !link.disabled &&
      !link.deleted,
    );

    // Determine plan classification cleanly: Paid > Trial (days left) > Free, all seasons (linked) > Free, 1 season.
    const h = hostByMachine.get(m);
    const s = setupByMachine.get(m);
    const activeLicence = licences.find(
      (l) => !l.revoked && (!l.expires || l.expires >= today) && ((h?.licenceId && l.id === h.licenceId) || l.machine === m),
    );
    let plan: ConsoleHostPlanInfo;
    if (activeLicence && !activeLicence.featureAddonOnly) {
      const isTrial = typeof activeLicence.package === 'string' && activeLicence.package.startsWith('trial');
      if (isTrial && activeLicence.expires) {
        const msLeft = Date.parse(`${activeLicence.expires}T23:59:59Z`) - now.getTime();
        const trialDaysLeft = Math.max(0, Math.ceil(msLeft / 86_400_000));
        const maxPlayers = typeof activeLicence.maxPlayers === 'number' && activeLicence.maxPlayers > 0 ? activeLicence.maxPlayers : null;
        plan = { kind: 'trial', trialDaysLeft, licensee: activeLicence.licensee, expires: activeLicence.expires, maxPlayers };
      } else {
        const maxPlayers = typeof activeLicence.maxPlayers === 'number' && activeLicence.maxPlayers > 0 ? activeLicence.maxPlayers : null;
        plan = { kind: 'paid', licensee: activeLicence.licensee, expires: activeLicence.expires, maxPlayers };
      }
    } else if (!h?.licenceProblem && (h?.licensee || s?.licensee)) {
      plan = { kind: 'paid', licensee: h?.licensee ?? s?.licensee ?? null, expires: h?.licenceExpires ?? null };
    } else if (linkActive) {
      plan = { kind: 'free-all-seasons' };
    } else {
      plan = { kind: 'free-1-season' };
    }

    const trialClaimedAt = acc ? trialClaimsByAccount.get(acc.id) ?? null : null;
    const otherServers = acc
      ? (serversByAccount.get(acc.id) ?? []).filter((other) => other.machine !== m)
      : [];

    summary.total++;
    if (ownerKind === 'google') summary.google++;
    else if (ownerKind === 'email') summary.email++;
    else summary.offline++;
    if (entry.test) summary.test++;

    const acceptedBy = accepted.get(m) ?? new Set<string>();
    let summaryOfOwner = acc && link?.agreement?.accountId === acc.id ? link.agreement : null;
    // Only when a computer came back to an earlier account is the summary not on the link.
    if (acc && !summaryOfOwner && acceptedBy.has(acc.id)) {
      summaryOfOwner = (await store.get(`${AGREEMENT_LATEST_PREFIX}${m}/${acc.id}`, { type: 'json' })) as AgreementSummary | null;
    }
    const { accountId: _agreedBy, ...agreed } = summaryOfOwner ?? { accountId: null };
    byMachine[m] = {
      machine: m,
      owner: {
        kind: ownerKind,
        accountId: acc?.id ?? null,
        email,
        displayName: acc?.displayName ?? null,
        authMethods: acc?.verifiedMethods ?? [],
        createdAt: acc?.createdAt ?? null,
        lastLoginAt: acc?.lastLoginAt ?? null,
        disabledAt: acc?.disabledAt ?? null,
        signInHistory: acc?.signInHistory ?? [],
        otherServers,
        linkActive,
        linkRev: link?.rev ?? 0,
        trialClaimed: Boolean(trialClaimedAt),
        trialClaimedAt,
      },
      plan,
      agreement: summaryOfOwner ? agreed as ConsoleHostEnrichedItem['agreement'] : null,
      agreementOfFormer: [...acceptedBy].some((id) => id !== acc?.id),
    };
  }

  return { summary, byMachine, decryptedEmailsViewed };
}

async function collectOwnedMachines(store: Store, accountId: string): Promise<Set<string>> {
  const [hostLinks, ptrList] = await Promise.all([
    listJson<HostLinkRecord>(store, HOST_LINK_PREFIX),
    (store.get(`${ACCOUNT_HOST_LINKS_PREFIX}${accountId}`, { type: 'json' }) as Promise<{ machines?: string[] } | null>).catch(() => null),
  ]);
  const machines = new Set<string>(ptrList?.machines ?? []);
  for (const link of hostLinks) {
    if (link.accountId === accountId) machines.add(link.machine);
  }
  return machines;
}

/** One server of an account, as its owner may see it in another HNMO program: no address, contact or licence. */
export interface OwnServer {
  machine: string;
  name: string;
  version: string;
  seasons: string[];
  lastReport: string | null;
}

/** The servers which are linked to this account now, the newest report first; at most 50. */
export async function ownServers(store: Store, accountId: string): Promise<OwnServer[]> {
  const servers = await Promise.all([...await collectOwnedMachines(store, accountId)].map(async (machine): Promise<OwnServer | null> => {
    const [link, host, setup] = await Promise.all([
      store.get(`${HOST_LINK_PREFIX}${machine}`, { type: 'json' }) as Promise<HostLinkRecord | null>,
      store.get(`hosts/${machine}`, { type: 'json' }) as Promise<HostRecord | null>,
      store.get(`setups/${machine}`, { type: 'json' }) as Promise<SetupRecord | null>,
    ]);
    if (!link || link.accountId !== accountId || !link.active || link.disabled || link.deleted) return null;
    return {
      machine,
      name: host?.latest?.game?.name || setup?.game?.name || '',
      version: host?.latest?.version || setup?.version || '',
      seasons: setup?.game?.seasons ?? [],
      lastReport: host?.lastSeen ?? setup?.at ?? null,
    };
  }));
  return servers.filter((server) => server !== null)
    .sort((a, b) => (b.lastReport ?? '').localeCompare(a.lastReport ?? ''))
    .slice(0, 50);
}

export async function revokeLinksForAccount(store: Store, accountId: string, nowIso: string, markDeleted: boolean): Promise<number> {
  const machines = await collectOwnedMachines(store, accountId);
  let revokedCount = 0;
  for (const machine of machines) {
    if (markDeleted) {
      const { value: existingLink } = await readVersioned<HostLinkRecord>(store, `${HOST_LINK_PREFIX}${machine}`);
      if (existingLink && existingLink.accountId === accountId) {
        await store.delete(`${HOST_LINK_PREFIX}${machine}`);
        revokedCount++;
      }
      await mutate<HostRecord | null, void>(store, `hosts/${machine}`, async (cur) => {
        if (!cur || cur.accountId !== accountId) return { keep: undefined };
        const { accountId: _dropped, ...rest } = cur;
        return { next: rest, result: undefined };
      });
      await mutate<SetupRecord | null, void>(store, `setups/${machine}`, async (cur) => {
        if (!cur || cur.accountId !== accountId) return { keep: undefined };
        const { accountId: _dropped, ...rest } = cur;
        return { next: rest, result: undefined };
      });
    } else {
      const revoked = await mutate<HostLinkRecord | null, boolean>(store, `${HOST_LINK_PREFIX}${machine}`, async (cur) => {
        if (!cur || cur.accountId !== accountId) return { keep: false };
        return {
          next: {
            ...cur,
            active: false,
            disabled: true,
            rev: (cur.rev ?? 0) + 1,
            revokedAt: nowIso,
            updatedAt: nowIso,
          },
          result: true,
        };
      });
      if (revoked) revokedCount++;
    }
  }
  if (markDeleted) {
    const folderBlobs = (await store.list({ prefix: 'host-link-folders/' })).blobs;
    for (const blob of folderBlobs) {
      await mutate<Record<string, unknown> | null, void>(store, blob.key, async (cur) => {
        if (!cur || cur.accountId !== accountId) return { keep: undefined };
        return { next: { ...cur, accountId: null, updatedAt: nowIso }, result: undefined };
      });
    }
    await store.delete(`${ACCOUNT_HOST_LINKS_PREFIX}${accountId}`);
  }
  return revokedCount;
}

/** Disables a host account and revokes its host-links/receipts so its servers fall back to 1 season on next check. */
export async function disableHostAccount(
  store: Store,
  accountId: string,
  deviceId: string,
  now = new Date(),
): Promise<{ ok: true; disabledAt: string; revokedLinks: number; audit: HostAccountAuditEntry[] } | { ok: false; status: 404 }> {
  const at = now.toISOString();
  const updated = await mutate<AccountRecord | null, AccountRecord | null>(store, `accounts/${accountId}`, async (cur) => {
    if (!cur || cur.deletedAt) return { keep: null };
    const next: AccountRecord = { ...cur, disabledAt: cur.disabledAt ?? at };
    return { next, result: next };
  });
  if (!updated) return { ok: false, status: 404 };

  const revokedLinks = await revokeLinksForAccount(store, accountId, at, false);
  const { blobs } = await store.list({ prefix: 'account-sessions/' });
  for (const blob of blobs) {
    const s = (await store.get(blob.key, { type: 'json' })) as AccountSession | null;
    if (s?.accountId === accountId) await store.delete(blob.key);
  }
  const audit = await appendHostAccountAudit(store, {
    timestamp: at,
    deviceId: deviceId || 'unknown',
    action: 'disable',
    accountId,
    revokedLinks,
  });
  return { ok: true, disabledAt: updated.disabledAt ?? at, revokedLinks, audit };
}

/** Explicitly re-enables a previously disabled host account and lifts its machine link lock (host must sign in via relay to reactivate receipt). */
export async function enableHostAccount(
  store: Store,
  accountId: string,
  deviceId: string,
  now = new Date(),
): Promise<{ ok: true; enabledAt: string; linksUpdated: number; audit: HostAccountAuditEntry[] } | { ok: false; status: 404 }> {
  const at = now.toISOString();
  const updated = await mutate<AccountRecord | null, AccountRecord | null>(store, `accounts/${accountId}`, async (cur) => {
    if (!cur || cur.deletedAt) return { keep: null };
    const next: AccountRecord = { ...cur, disabledAt: null };
    return { next, result: next };
  });
  if (!updated) return { ok: false, status: 404 };

  const machines = await collectOwnedMachines(store, accountId);
  let linksUpdated = 0;
  for (const machine of machines) {
    const unlocked = await mutate<HostLinkRecord | null, boolean>(store, `${HOST_LINK_PREFIX}${machine}`, async (cur) => {
      if (!cur || cur.accountId !== accountId || !cur.disabled) return { keep: false };
      return {
        next: {
          ...cur,
          disabled: false,
          active: false,
          updatedAt: at,
        },
        result: true,
      };
    });
    if (unlocked) linksUpdated++;
  }

  const audit = await appendHostAccountAudit(store, {
    timestamp: at,
    deviceId: deviceId || 'unknown',
    action: 'enable',
    accountId,
    revokedLinks: linksUpdated,
  });
  return { ok: true, enabledAt: at, linksUpdated, audit };
}

/**
 * Permanently clears PII and links for a host account (same cleanup as `/api/account/me` DELETE) and logs audit.
 * `host-agreements/` stays on purpose: it is the evidence that the host accepted the agreement and holds only the
 * account's number, never the address or name erased here.
 */
export async function deleteHostAccount(
  store: Store,
  accountId: string,
  deviceId: string,
  now = new Date(),
): Promise<{ ok: true; deletedAt: string; revokedLinks: number; audit: HostAccountAuditEntry[] } | { ok: false; status: 404 }> {
  const account = (await store.get(`accounts/${accountId}`, { type: 'json' })) as AccountRecord | null;
  if (!account || account.deletedAt) return { ok: false, status: 404 };

  const at = now.toISOString();
  await wipeAccountHostIps(store, account.id);
  await deleteAccountDownloads(store, account.id);
  await store.delete(`accounts-by-email/${account.emailHash}`);
  if (account.googleSubHash) await store.delete(`accounts-by-google/${account.googleSubHash}`);

  const deleted: AccountRecord = {
    ...account,
    emailSealed: null,
    displayName: null,
    signInHistory: [],
    deletedAt: at,
    disabledAt: account.disabledAt ?? at,
  };
  await store.setJSON(`accounts/${account.id}`, deleted);

  const revokedLinks = await revokeLinksForAccount(store, account.id, at, true);
  const { blobs } = await store.list({ prefix: 'account-sessions/' });
  for (const blob of blobs) {
    const s = (await store.get(blob.key, { type: 'json' })) as AccountSession | null;
    if (s?.accountId === account.id) await store.delete(blob.key);
  }

  const audit = await appendHostAccountAudit(store, {
    timestamp: at,
    deviceId: deviceId || 'unknown',
    action: 'delete',
    accountId: account.id,
    revokedLinks,
  });
  return { ok: true, deletedAt: at, revokedLinks, audit };
}
