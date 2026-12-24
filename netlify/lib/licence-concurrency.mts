// Licence concurrency (1.0.9 Task L): legacy machine ID cutover config, per-install Ed25519 proof verification,
// canonical bootId concurrency tracking (TTL 2.5h, flag-only, zero IPs), and signed heartbeat leases.
import { createHash, createPublicKey, timingSafeEqual, verify as edVerify } from 'node:crypto';
import type { LicenceRecord, Store } from './hub.mts';
import { verifyWithPems } from './license.mts';
import { privatePem, signPayload, type StoredKey } from './keys.mts';
import { mutate } from './ledger.mts';

export const LEGACY_CUTOVER_KEY = 'config/licence-legacy-cutover';
export const HEARTBEAT_LEASE_DOMAIN = 'HNMO-LICENCE-HEARTBEAT-V1\n';
export const HEARTBEAT_PROOF_DOMAIN = 'HNMO-LICENCE-HEARTBEAT-PROOF-V1\n';
export const BOOT_TTL_MS = 2.5 * 60 * 60 * 1000;
export const HEARTBEAT_CLOCK_SKEW_MS = 15 * 60 * 1000;
export const MAX_REPLAY_ENTRIES = 512;
export const GRACE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_ACTIVE_BOOTS_STORED = 50;

export const EXACT_MACHINE_RE = /^[0-9a-f]{16}$/;
export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeStrictBase64(value: unknown, maxLen: number): Buffer | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > maxLen) return null;
  if (!STRICT_BASE64_RE.test(value)) return null;
  const buf = Buffer.from(value, 'base64');
  return buf.toString('base64') === value ? buf : null;
}

export function isSentAtFresh(sentAtUtc: string, now: Date): boolean {
  const sentAtMs = Date.parse(sentAtUtc);
  return Number.isFinite(sentAtMs) && Math.abs(now.getTime() - sentAtMs) <= HEARTBEAT_CLOCK_SKEW_MS;
}

interface ReplayEntry {
  t: string;
  exp: number;
}

/**
 * Atomically records `(licenceId, machine, bootId, sentAtUtc)` for anti-replay within the ±15 min window.
 * Returns `false` if this exact tuple was already accepted and has not expired.
 */
export async function claimHeartbeatReplay(
  store: Store,
  input: { licenceId: string; machine: string; bootId: string; sentAtUtc: string; now: Date },
): Promise<boolean> {
  const key = `licence-hb-replays/${input.licenceId}`;
  const token = createHash('sha256')
    .update(`${input.licenceId}\n${input.machine}\n${input.bootId}\n${input.sentAtUtc}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  const nowMs = input.now.getTime();
  const sentAtMs = Date.parse(input.sentAtUtc);
  const expiresAtMs = sentAtMs + HEARTBEAT_CLOCK_SKEW_MS;
  return mutate<ReplayEntry[], boolean>(store, key, async (cur) => {
    const alive = (Array.isArray(cur) ? cur : []).filter(
      (e) => e && typeof e.t === 'string' && typeof e.exp === 'number' && e.exp >= nowMs,
    );
    if (alive.some((e) => e.t === token)) {
      return { keep: false };
    }
    const next = [...alive, { t: token, exp: expiresAtMs }]
      .sort((a, b) => b.exp - a.exp)
      .slice(0, MAX_REPLAY_ENTRIES);
    return { next, result: true };
  });
}

export type HeartbeatStatus = 'active' | 'concurrent-flagged' | 'withdrawn-extras' | 'legacy-rejected';

export interface LegacyCutoverConfig {
  legacyCutoverUtc: string;
  setAt: string;
  source?: 'init' | 'console';
}

export interface LegacyCutoverState {
  legacyCutoverUtc: string | null;
  source: 'blob' | 'env' | 'unset';
}

export interface BootEntry {
  bootId: string;
  machine: string;
  firstSeenUtc: string;
  lastSeenUtc: string;
}

export interface LicenceBootsRecord {
  licenceId: string;
  boots: BootEntry[];
  concurrentFlag: boolean;
  concurrentFlaggedAt: string | null;
  allowedConcurrentBoots: number;
  observedConcurrentBoots: number;
  updatedAt: string;
}

export interface PublicBootView {
  bootId: string;
  bootIdShort: string;
  machine: string;
  lastSeenUtc: string;
}

export interface HeartbeatLeaseClaims {
  version: 1;
  licenceId: string;
  machine: string;
  bootId: string;
  hubUtc: string;
  graceExpiresUtc: string;
  status: HeartbeatStatus;
  withdrawnExtras: boolean;
  allowedConcurrentBoots: number;
  observedConcurrentBoots: number;
  concurrentFlag: boolean;
  legacyMoved: boolean;
  legacyRetired: boolean;
  noticeEn: string;
  noticeVi: string;
  revision: number;
  migratedLicence?: string;
}

export interface SignedHeartbeatLease extends HeartbeatLeaseClaims {
  payload: string;
  signature: string;
}

export function parseIsoUtc(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!ISO_UTC_RE.test(trimmed)) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export async function readLegacyCutoverUtc(store: Store, env: NodeJS.ProcessEnv = process.env): Promise<LegacyCutoverState> {
  const saved = (await store.get(LEGACY_CUTOVER_KEY, { type: 'json' })) as Partial<LegacyCutoverConfig> | null;
  const fromBlob = parseIsoUtc(saved?.legacyCutoverUtc);
  if (fromBlob) return { legacyCutoverUtc: fromBlob, source: 'blob' };
  const fromEnv = parseIsoUtc(env.HNMO_LEGACY_CUTOVER_UTC);
  if (fromEnv) return { legacyCutoverUtc: fromEnv, source: 'env' };
  return { legacyCutoverUtc: null, source: 'unset' };
}

export async function ensureLegacyCutoverUtc(store: Store, now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const current = await readLegacyCutoverUtc(store, env);
  if (current.legacyCutoverUtc) return current.legacyCutoverUtc;
  const nowIso = now.toISOString();
  const created: LegacyCutoverConfig = { legacyCutoverUtc: nowIso, setAt: nowIso, source: 'init' };
  const saved = await store.setJSON(LEGACY_CUTOVER_KEY, created, { onlyIfNew: true });
  if (saved.modified === false) {
    const reread = await readLegacyCutoverUtc(store, env);
    if (reread.legacyCutoverUtc) return reread.legacyCutoverUtc;
  }
  return nowIso;
}

export async function saveLegacyCutoverUtc(store: Store, isoUtc: string, now = new Date()): Promise<LegacyCutoverState | null> {
  const parsed = parseIsoUtc(isoUtc);
  if (!parsed) return null;
  const config: LegacyCutoverConfig = { legacyCutoverUtc: parsed, setAt: now.toISOString(), source: 'console' };
  await store.setJSON(LEGACY_CUTOVER_KEY, config);
  return { legacyCutoverUtc: parsed, source: 'blob' };
}

/**
 * Whether a licence may still use a legacy (computer-name) ID until its first verified move.
 * Never allows retired or explicitly disallowed licences (`legacyAllowed: false`).
 */
export function isLegacyEligible(
  issued: Pick<LicenceRecord, 'issued' | 'legacyAllowed' | 'legacyRetired'>,
  parsedIssued: string | null | undefined,
  legacyCutoverUtc: string | null,
): boolean {
  if (issued.legacyRetired === true) return false;
  if (issued.legacyAllowed === false) return false;
  if (issued.legacyAllowed === true) return true;
  if (!legacyCutoverUtc) return false;
  const issuedMs = Date.parse(issued.issued || parsedIssued || '');
  const cutoverMs = Date.parse(legacyCutoverUtc);
  return Number.isFinite(issuedMs) && Number.isFinite(cutoverMs) && issuedMs < cutoverMs;
}

export function buildHeartbeatProofMessage(input: {
  licenceId: string;
  machine: string;
  legacyMachine: string | null;
  bootId: string;
  sentAtUtc: string;
  hasRealMachineId: boolean;
}): Buffer {
  return Buffer.from(
    `${HEARTBEAT_PROOF_DOMAIN}${input.licenceId}\n${input.machine}\n${input.legacyMachine ?? ''}\n${input.bootId}\n${input.sentAtUtc}\n${input.hasRealMachineId ? '1' : '0'}`,
    'utf8',
  );
}

export function parseEd25519SpkiBase64(value: unknown): { canonicalB64: string; key: ReturnType<typeof createPublicKey> } | null {
  const der = decodeStrictBase64(value, 512);
  if (!der || der.length === 0 || der.length > 128) return null;
  try {
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519') return null;
    const canonicalDer = key.export({ type: 'spki', format: 'der' });
    return { canonicalB64: canonicalDer.toString('base64'), key };
  } catch {
    return null;
  }
}

export function verifyHeartbeatProof(
  message: Buffer,
  proof: unknown,
): { ok: true; canonicalPubKeyB64: string } | { ok: false; reason: 'broken' | 'bad-proof' } {
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) return { ok: false, reason: 'broken' };
  const p = proof as Record<string, unknown>;
  const parsedKey = parseEd25519SpkiBase64(p.pubKeySpki);
  if (!parsedKey) return { ok: false, reason: 'broken' };
  const sig = decodeStrictBase64(p.signature, 128);
  if (!sig) return { ok: false, reason: 'broken' };
  if (sig.length !== 64) return { ok: false, reason: 'bad-proof' };
  try {
    if (!edVerify(null, message, parsedKey.key, sig)) return { ok: false, reason: 'bad-proof' };
  } catch {
    return { ok: false, reason: 'bad-proof' };
  }
  return { ok: true, canonicalPubKeyB64: parsedKey.canonicalB64 };
}

export function pubKeysEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Counts active linked `second-machine` add-on licences for a parent licence (`1 + active children`). */
export function countAllowedConcurrentBootsFromList(
  parentLicenceId: string,
  allLicences: readonly Pick<LicenceRecord, 'id' | 'parentLicenceId' | 'revoked' | 'expires'>[],
  today: string,
): number {
  let activeChildren = 0;
  for (const lic of allLicences) {
    if (lic.parentLicenceId !== parentLicenceId) continue;
    if (lic.revoked) continue;
    if (lic.expires && lic.expires < today) continue;
    activeChildren++;
  }
  return 1 + activeChildren;
}

export function filterActiveBoots(boots: readonly BootEntry[] | undefined, now: Date): BootEntry[] {
  if (!Array.isArray(boots)) return [];
  const nowMs = now.getTime();
  return boots.filter((b) => {
    const lastMs = Date.parse(b.lastSeenUtc);
    return Number.isFinite(lastMs) && nowMs - lastMs < BOOT_TTL_MS;
  });
}

export function toPublicBoots(boots: readonly BootEntry[], now: Date): PublicBootView[] {
  return filterActiveBoots(boots, now)
    .sort((a, b) => b.lastSeenUtc.localeCompare(a.lastSeenUtc))
    .map((b) => ({
      bootId: b.bootId,
      bootIdShort: b.bootId.slice(0, 8),
      machine: b.machine,
      lastSeenUtc: b.lastSeenUtc,
    }));
}

export async function recordLicenceBoot(
  store: Store,
  input: {
    licenceId: string;
    machine: string;
    bootId: string;
    allowedConcurrentBoots: number;
    pruneMachine?: string | null;
    now: Date;
  },
): Promise<LicenceBootsRecord> {
  const nowIso = input.now.toISOString();
  const key = `licence-boots/${input.licenceId}`;
  return mutate<LicenceBootsRecord, LicenceBootsRecord>(store, key, async (current) => {
    let active = filterActiveBoots(current?.boots, input.now);
    if (input.pruneMachine) {
      active = active.filter((b) => b.machine !== input.pruneMachine);
    }
    const existing = active.find((b) => b.machine === input.machine && b.bootId === input.bootId);
    const others = active.filter((b) => !(b.machine === input.machine && b.bootId === input.bootId));
    const entry: BootEntry = {
      bootId: input.bootId,
      machine: input.machine,
      firstSeenUtc: existing?.firstSeenUtc ?? nowIso,
      lastSeenUtc: nowIso,
    };
    const merged = [...others, entry]
      .sort((a, b) => b.lastSeenUtc.localeCompare(a.lastSeenUtc))
      .slice(0, MAX_ACTIVE_BOOTS_STORED);
    const observed = merged.length;
    const concurrentFlag = observed > input.allowedConcurrentBoots;
    const next: LicenceBootsRecord = {
      licenceId: input.licenceId,
      boots: merged,
      concurrentFlag,
      concurrentFlaggedAt: concurrentFlag ? (current?.concurrentFlaggedAt ?? nowIso) : null,
      allowedConcurrentBoots: input.allowedConcurrentBoots,
      observedConcurrentBoots: observed,
      updatedAt: nowIso,
    };
    return { next, result: next };
  });
}

export const HEARTBEAT_NOTICES = {
  concurrent: {
    en: 'This licence appears to be running in more than one place at the same time. Nothing has been stopped; please stop extra copies or add a second-computer add-on.',
    vi: 'Giấy phép này có vẻ đang chạy ở nhiều nơi cùng lúc. Không có gì bị dừng; vui lòng tắt bản dư hoặc mua thêm gói Máy thứ hai.',
  },
  withdrawnExtras: {
    en: 'Paid extras on this licence have been withdrawn. Your server continues running with the Free 10-player limit and all features.',
    vi: 'Các quyền lợi trả phí của giấy phép này đã bị thu hồi. Máy chủ vẫn chạy bình thường ở gói Miễn phí 10 người chơi với đầy đủ tính năng.',
  },
  otherComputer: {
    en: 'This licence was confirmed for another computer by its owner, so it no longer applies here. Your server continues running with the Free 10-player limit and all features.',
    vi: 'Chủ giấy phép đã xác nhận dùng giấy phép này trên máy khác nên máy này không còn dùng được nữa. Máy chủ vẫn chạy bình thường ở gói Miễn phí 10 người chơi với đầy đủ tính năng.',
  },
  legacyRejected: {
    en: 'This licence can no longer be used with the old computer name ID. Switch to your current machine ID or contact support to move it.',
    vi: 'Giấy phép này không còn dùng được với mã tên máy cũ. Hãy chuyển sang mã máy thực tế hoặc liên hệ hỗ trợ để di chuyển.',
  },
} as const;

export function signHeartbeatLease(claims: HeartbeatLeaseClaims, key: StoredKey): SignedHeartbeatLease {
  const payloadBytes = Buffer.from(JSON.stringify(claims), 'utf8');
  const signature = signPayload(HEARTBEAT_LEASE_DOMAIN, payloadBytes, privatePem(key));
  return {
    ...claims,
    payload: payloadBytes.toString('base64'),
    signature,
  };
}

export function verifyHeartbeatLease(
  lease: SignedHeartbeatLease,
  publicPems: string | string[],
): boolean {
  if (!lease) return false;
  const payloadBytes = decodeStrictBase64(lease.payload, 16_384);
  const sigBytes = decodeStrictBase64(lease.signature, 128);
  if (!payloadBytes || !sigBytes || sigBytes.length !== 64) return false;
  const pems = Array.isArray(publicPems) ? publicPems : [publicPems];
  const message = Buffer.concat([Buffer.from(HEARTBEAT_LEASE_DOMAIN, 'utf8'), payloadBytes]);
  if (!verifyWithPems(pems, message, lease.signature)) return false;
  try {
    const claims = JSON.parse(payloadBytes.toString('utf8')) as Partial<HeartbeatLeaseClaims>;
    return claims.version === 1
      && claims.licenceId === lease.licenceId
      && claims.machine === lease.machine
      && claims.bootId === lease.bootId
      && claims.hubUtc === lease.hubUtc
      && claims.graceExpiresUtc === lease.graceExpiresUtc
      && claims.status === lease.status
      && claims.withdrawnExtras === lease.withdrawnExtras
      && claims.allowedConcurrentBoots === lease.allowedConcurrentBoots
      && claims.observedConcurrentBoots === lease.observedConcurrentBoots
      && claims.concurrentFlag === lease.concurrentFlag
      && claims.legacyMoved === lease.legacyMoved
      && claims.legacyRetired === lease.legacyRetired
      && claims.noticeEn === lease.noticeEn
      && claims.noticeVi === lease.noticeVi
      && claims.revision === lease.revision
      && claims.migratedLicence === lease.migratedLicence;
  } catch {
    return false;
  }
}
