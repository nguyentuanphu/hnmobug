// Owner-locked Hub remote feature switch, emergency global kill-switch, per-host overrides, and Ed25519 signed policy.
// Exact state semantics (owner, 16 Dec 2026):
//   - Commercial switch `enforceFeatureGates` defaults OFF (`false`): all catalog features default ON, AND all shop add-ons
//     (`addon: 'feature'`) tied to them are hidden/rejected so nobody pays for free features.
//   - Independent Emergency Kill-Switch (`globalDisable`) & per-host overrides (`hostOverrides[machine]`) ALWAYS apply
//     even while `enforceFeatureGates` is OFF; killing a feature globally also hides any shop add-on tied to it.
import { buildHostLoginClaim, type HostLoginClaim, type PresentedLicence } from './host-login.mts';
import { ensureLicenceKey, type Store } from './hub.mts';
import { mergeFeatureIds, normalizeFeatureIds, privatePem, signPayload } from './keys.mts';
import { mutate } from './ledger.mts';
import { verifyWithPems } from './license.mts';
import { cleanMachine } from './report.mts';

export const FEATURE_POLICY_DOMAIN = 'HNMO-FEATURE-POLICY-V1\n';
export const FEATURE_POLICY_TTL_DAYS = 14;
const FEATURES_CONFIG_KEY = 'config/features';
const DAY_MS = 24 * 3600 * 1000;

export interface FeatureMeta {
  id: string;
  name: { en: string; vi: string };
  summary: { en: string; vi: string };
}

export const FEATURE_CATALOG: readonly FeatureMeta[] = [
  {
    id: 'payments-vip',
    name: { en: 'Commercial Payment & VIP Pack', vi: 'Thanh toán & VIP thương mại' },
    summary: { en: 'Real-money VietQR / PayOS / Stripe top-ups, milestones, VIP packages', vi: 'Nạp tiền VietQR / PayOS / Stripe thật, mốc nạp, gói VIP' },
  },
  {
    id: 'ultimate-autoplay',
    name: { en: 'Ultimate Autoplay Pro (Alt+Z)', vi: 'Tự đánh nâng cao Pro (Alt+Z)' },
    summary: { en: 'Advanced recovery, return-to-spot, party rejoin, boss alerts, VIP gates', vi: 'Hồi phục an toàn, quay lại bãi, vào lại party, cảnh báo boss, khóa VIP' },
  },
  {
    id: 'studio-content',
    name: { en: 'Studio Custom Content Pack', vi: 'Studio tùy chỉnh nội dung' },
    summary: { en: '3D World Editor, 2D Spawn Editor, Terrain Editor, Item Glow, Import Server', vi: 'Sửa bản đồ 3D/2D, địa hình, hào quang vật phẩm, nhập server cũ' },
  },
  {
    id: 'scale-bots',
    name: { en: 'Scale Bots & Ecosystem AI', vi: 'Hệ sinh thái Bot quy mô lớn' },
    summary: { en: '20–200+ concurrent AI bots, automated progression, event simulation', vi: '20–200+ bot cùng lúc, tự cày cấp, mô phỏng sự kiện & kinh tế' },
  },
  {
    id: 'enterprise-security',
    name: { en: 'Enterprise Anti-Dupe & Shield Ops', vi: 'Chống dupe, DDoS Shield & Vận hành' },
    summary: { en: 'Item Trace, Duplicate Freeze, strict Anti-Cheat, HNMO Shield, RBAC, Multi-World, HA', vi: 'Truy vết vật phẩm, khóa dupe, Anti-Cheat chặt, Shield, phân quyền GM, HA' },
  },
  {
    id: 'whitelabel-classic',
    name: { en: 'White-Label Clients & Classic 0.97d', vi: 'Client riêng & Classic 0.97d' },
    summary: { en: 'Branded PC/Android/iOS apps, Auto-Tunnel, standalone Classic 0.97d realm', vi: 'App Android/iOS/PC thương hiệu riêng, Auto-Tunnel, máy chủ Classic 0.97d' },
  },
  {
    id: 'directory',
    name: { en: 'Public Server Directory & /j Links', vi: 'Danh sách server công khai & /j' },
    summary: { en: 'Opt-in hnmo.au/directory listing and hnmo.au/j/... join redirects', vi: 'Đăng ký danh sách công khai hnmo.au/directory và link rút gọn hnmo.au/j/...' },
  },
];

export const ALL_CATALOG_FEATURE_IDS = FEATURE_CATALOG.map((f) => f.id);

export interface HostFeatureOverride {
  disable?: string[];
  enable?: string[];
  note?: string;
  updatedAt?: string;
}

export interface FeaturePolicyConfig {
  enforceFeatureGates: boolean;
  globalDisable: string[];
  hostOverrides: Record<string, HostFeatureOverride>;
  revision: number;
  updatedAt: string | null;
}

export interface FeatureEvaluation {
  enforceFeatureGates: boolean;
  globalDisable: string[];
  enabledFeatures: string[];
  disabledFeatures: string[];
}

export interface SignedFeaturePolicy extends FeatureEvaluation {
  version: 1;
  machine: string;
  revision: number;
  issuedAt: string;
  expiresAt: string;
  /** Host sign-in renewal of the free plan (lib/host-login.mts); absent while its switch is off. */
  hostLogin?: HostLoginClaim;
  /** Base64 UTF-8 JSON of the signed claims above (omitted only if no hub licence key exists yet). */
  payload?: string;
  /** Base64 Ed25519 signature over `HNMO-FEATURE-POLICY-V1\n` + payload UTF-8 bytes. */
  signature?: string;
}

export const DEFAULT_FEATURE_POLICY: FeaturePolicyConfig = {
  enforceFeatureGates: false,
  globalDisable: [],
  hostOverrides: {},
  revision: 0,
  updatedAt: null,
};

const cleanNote = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, 160);
  return trimmed || undefined;
};

export function normalizeFeatureConfig(raw: unknown): FeaturePolicyConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_FEATURE_POLICY };
  const obj = raw as Record<string, unknown>;
  const hostOverrides: Record<string, HostFeatureOverride> = {};
  if (obj.hostOverrides && typeof obj.hostOverrides === 'object' && !Array.isArray(obj.hostOverrides)) {
    for (const [k, v] of Object.entries(obj.hostOverrides as Record<string, unknown>)) {
      if (Object.keys(hostOverrides).length >= 500) break;
      const m = cleanMachine(k);
      if (!m || !v || typeof v !== 'object' || Array.isArray(v)) continue;
      const entry = v as Record<string, unknown>;
      const disable = normalizeFeatureIds(entry.disable);
      const enable = normalizeFeatureIds(entry.enable);
      const note = cleanNote(entry.note);
      if (disable.length === 0 && enable.length === 0 && !note) continue;
      hostOverrides[m] = {
        ...(disable.length ? { disable } : {}),
        ...(enable.length ? { enable } : {}),
        ...(note ? { note } : {}),
        ...(typeof entry.updatedAt === 'string' ? { updatedAt: entry.updatedAt.slice(0, 40) } : {}),
      };
    }
  }
  return {
    enforceFeatureGates: obj.enforceFeatureGates === true,
    globalDisable: normalizeFeatureIds(obj.globalDisable),
    hostOverrides,
    revision: typeof obj.revision === 'number' && Number.isInteger(obj.revision) && obj.revision >= 0 ? obj.revision : 0,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt.slice(0, 40) : null,
  };
}

export async function readFeaturePolicy(store: Store): Promise<FeaturePolicyConfig> {
  return normalizeFeatureConfig(await store.get(FEATURES_CONFIG_KEY, { type: 'json' }));
}

export interface FeaturePolicyPatch {
  enforceFeatureGates?: boolean;
  globalDisable?: string[];
  hostOverride?: {
    machine: string;
    disable?: string[];
    enable?: string[];
    note?: string;
  };
}

export async function saveFeaturePolicy(
  store: Store,
  patch: FeaturePolicyPatch,
  now = new Date(),
): Promise<FeaturePolicyConfig> {
  const at = now.toISOString();
  return mutate<FeaturePolicyConfig, FeaturePolicyConfig>(store, FEATURES_CONFIG_KEY, async (stored) => {
    const current = normalizeFeatureConfig(stored);
    const nextOverrides = { ...current.hostOverrides };
    if (patch.hostOverride) {
      const m = cleanMachine(patch.hostOverride.machine);
      if (!m) throw new Error('invalid machine');
      const disable = normalizeFeatureIds(patch.hostOverride.disable ?? []);
      const enable = normalizeFeatureIds(patch.hostOverride.enable ?? []);
      const note = cleanNote(patch.hostOverride.note);
      if (disable.length === 0 && enable.length === 0 && !note) {
        delete nextOverrides[m];
      } else {
        nextOverrides[m] = {
          ...(disable.length ? { disable } : {}),
          ...(enable.length ? { enable } : {}),
          ...(note ? { note } : {}),
          updatedAt: at,
        };
      }
    }
    const next: FeaturePolicyConfig = {
      enforceFeatureGates: typeof patch.enforceFeatureGates === 'boolean' ? patch.enforceFeatureGates : current.enforceFeatureGates,
      globalDisable: patch.globalDisable !== undefined ? normalizeFeatureIds(patch.globalDisable) : current.globalDisable,
      hostOverrides: nextOverrides,
      revision: current.revision + 1,
      updatedAt: at,
    };
    return { next, result: next };
  });
}

export function isFeatureDisabledInSet(featureId: string, disabled: ReadonlySet<string>): boolean {
  if (disabled.has(featureId)) return true;
  const sep = featureId.indexOf(':');
  return sep > 0 && disabled.has(featureId.slice(0, sep));
}

export function isKillSwitchActive(config: Pick<FeaturePolicyConfig, 'globalDisable'>, featureId: string): boolean {
  return isFeatureDisabledInSet(featureId, new Set(config.globalDisable));
}

function distinctLegacyMachine(machine: string | null | undefined, legacyMachine?: string | null): string | null {
  const cleanM = cleanMachine(machine);
  const cleanL = cleanMachine(legacyMachine);
  return cleanL && cleanL !== cleanM ? cleanL : null;
}

export interface LegacyMachineScope {
  /** Legacy machine ID whose ownership was cryptographically verified (eligible for enable/licence inheritance). */
  grant?: string | null;
  /** Caller-supplied legacy machine ID checked restrictively for disable overrides only. */
  restrict?: string | null;
}

/**
 * Returns `legacyMachine` only when a verified, non-revoked/non-expired signed licence explicitly proves binding to
 * that legacy machine ID (never trusts an unauthenticated caller-supplied legacyMachine claim).
 */
export function verifiedLegacyMachine(
  machine: string | null | undefined,
  legacyMachine: string | null | undefined,
  parsed: { valid: boolean; machine?: string | null; id?: string | null } | null,
  stored?: { machine?: string | null; revoked?: string | null; expires?: string | null } | null,
  today?: string,
): string | null {
  const cleanM = cleanMachine(machine);
  const cleanL = distinctLegacyMachine(cleanM, legacyMachine);
  if (!cleanM || !cleanL || !parsed?.valid) return null;
  if (stored?.revoked) return null;
  if (stored?.expires && today && stored.expires < today) return null;
  const storedBound = cleanMachine(stored?.machine);
  if (storedBound && storedBound !== cleanL && storedBound !== cleanM) return null;
  const parsedBound = cleanMachine(parsed.machine);
  if (parsedBound) {
    return parsedBound === cleanL ? cleanL : null;
  }
  return storedBound === cleanL ? cleanL : null;
}

/** Returns normalized disabled feature IDs for a host (global kill-switch + per-host disable on machine or legacyMachine). */
export function hostDisabledFeatures(
  config: Pick<FeaturePolicyConfig, 'globalDisable'> & { hostOverrides?: FeaturePolicyConfig['hostOverrides'] },
  machine?: string | null,
  legacyMachine?: string | null,
): string[] {
  const cleanM = cleanMachine(machine);
  const cleanL = distinctLegacyMachine(cleanM, legacyMachine);
  const primaryOverride = cleanM ? config.hostOverrides?.[cleanM] : undefined;
  const legacyOverride = cleanL ? config.hostOverrides?.[cleanL] : undefined;
  return mergeFeatureIds(config.globalDisable, primaryOverride?.disable, legacyOverride?.disable);
}

/**
 * Evaluates effective enabled and disabled feature sets for a machine and its valid signed licence features.
 * Unverified `legacy.restrict` IDs may only disable features; `legacy.grant` must only be passed after verifying ownership.
 */
export function evaluateHostFeatures(
  config: Pick<FeaturePolicyConfig, 'enforceFeatureGates' | 'globalDisable'> & { hostOverrides?: FeaturePolicyConfig['hostOverrides'] },
  machine: string,
  licenceFeatures: readonly string[] = [],
  legacy?: LegacyMachineScope | null,
): FeatureEvaluation {
  const cleanM = cleanMachine(machine);
  const grantL = distinctLegacyMachine(cleanM, legacy?.grant);
  const restrictL = distinctLegacyMachine(cleanM, legacy?.restrict);
  const primaryOverride = cleanM ? config.hostOverrides?.[cleanM] : undefined;
  const grantOverride = grantL ? config.hostOverrides?.[grantL] : undefined;
  const globalDisable = normalizeFeatureIds(config.globalDisable);
  const disabledFeatures = mergeFeatureIds(
    hostDisabledFeatures(config, cleanM, grantL),
    restrictL && restrictL !== grantL ? config.hostOverrides?.[restrictL]?.disable : undefined,
  );
  const disabledSet = new Set(disabledFeatures);

  const licensed = normalizeFeatureIds(licenceFeatures);
  const hostEnable = mergeFeatureIds(primaryOverride?.enable, grantOverride?.enable);
  const candidates = config.enforceFeatureGates
    ? mergeFeatureIds(licensed, hostEnable)
    : mergeFeatureIds(ALL_CATALOG_FEATURE_IDS, licensed, hostEnable);

  const enabledFeatures = candidates.filter((id) => !isFeatureDisabledInSet(id, disabledSet));
  return {
    enforceFeatureGates: config.enforceFeatureGates,
    globalDisable,
    enabledFeatures,
    disabledFeatures,
  };
}

export async function buildSignedFeaturePolicy(
  store: Store,
  machine: string,
  licenceFeatures: readonly string[] = [],
  now = new Date(),
  preloadedConfig?: FeaturePolicyConfig,
  legacy?: LegacyMachineScope | null,
  presentedLicence?: PresentedLicence | null,
): Promise<SignedFeaturePolicy> {
  const config = preloadedConfig ?? await readFeaturePolicy(store);
  const cleanM = cleanMachine(machine) ?? '0'.repeat(16);
  const evaluated = evaluateHostFeatures(config, cleanM, licenceFeatures, legacy);
  const hostLogin = await buildHostLoginClaim(store, cleanM, presentedLicence ?? null, now, distinctLegacyMachine(cleanM, legacy?.grant));
  const issuedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + FEATURE_POLICY_TTL_DAYS * DAY_MS).toISOString();
  const claims = {
    version: 1 as const,
    machine: cleanM,
    enforceFeatureGates: evaluated.enforceFeatureGates,
    globalDisable: evaluated.globalDisable,
    enabledFeatures: evaluated.enabledFeatures,
    disabledFeatures: evaluated.disabledFeatures,
    revision: config.revision,
    issuedAt,
    expiresAt,
    ...(hostLogin ? { hostLogin } : {}),
  };

  const hasWrapSecret = typeof process.env.LICENCE_KEY_SECRET === 'string' && process.env.LICENCE_KEY_SECRET.length >= 32;
  if (!hasWrapSecret) {
    return claims;
  }
  const key = await ensureLicenceKey(store);
  const payloadBytes = Buffer.from(JSON.stringify(claims), 'utf8');
  const signature = signPayload(FEATURE_POLICY_DOMAIN, payloadBytes, privatePem(key));
  return {
    ...claims,
    payload: payloadBytes.toString('base64'),
    signature,
  };
}

const listsEqual = (a: unknown, b: readonly string[]): boolean =>
  Array.isArray(a) && a.length === b.length && a.every((v, idx) => v === b[idx]);

/** Verifies an Ed25519-signed feature policy envelope against trusted hub public keys. */
export function verifySignedFeaturePolicy(
  policy: SignedFeaturePolicy,
  publicPems: string | string[],
  now = new Date(),
): boolean {
  if (!policy || typeof policy.payload !== 'string' || typeof policy.signature !== 'string') return false;
  const pems = Array.isArray(publicPems) ? publicPems : [publicPems];
  const payloadBytes = Buffer.from(policy.payload, 'base64');
  const message = Buffer.concat([Buffer.from(FEATURE_POLICY_DOMAIN, 'utf8'), payloadBytes]);
  if (!verifyWithPems(pems, message, policy.signature)) return false;
  try {
    const claims = JSON.parse(payloadBytes.toString('utf8')) as Record<string, unknown>;
    if (claims.version !== 1 || claims.machine !== policy.machine) return false;
    if (claims.enforceFeatureGates !== policy.enforceFeatureGates) return false;
    if (claims.revision !== policy.revision) return false;
    if (claims.issuedAt !== policy.issuedAt || claims.expiresAt !== policy.expiresAt) return false;
    if (!listsEqual(claims.globalDisable, policy.globalDisable)) return false;
    if (!listsEqual(claims.enabledFeatures, policy.enabledFeatures)) return false;
    if (!listsEqual(claims.disabledFeatures, policy.disabledFeatures)) return false;
    if (JSON.stringify(claims.hostLogin ?? null) !== JSON.stringify(policy.hostLogin ?? null)) return false;
    const exp = Date.parse(String(claims.expiresAt ?? ''));
    if (!Number.isFinite(exp) || exp <= now.getTime()) return false;
    return true;
  } catch {
    return false;
  }
}

interface StoredLicenceLike {
  id?: string;
  machine?: string | null;
  revoked?: string | null;
  expires?: string | null;
  features?: string[];
  bonusFeatures?: string[];
}

/**
 * Resolves effective active signed/bonus licence features for a machine (plus an optional cryptographically verified
 * `authenticatedLegacyMachine` ID) from decoded licence + store ledger record.
 */
export async function activeMachineLicenceFeatures(
  store: Store,
  machine: string,
  today: string,
  parsed: { valid: boolean; reason?: string; id?: string | null; machine?: string | null; features?: string[]; expires?: string | null } | null,
  stored?: StoredLicenceLike | null,
  authenticatedLegacyMachine?: string | null,
): Promise<string[]> {
  const cleanM = cleanMachine(machine);
  if (!cleanM) return [];
  const cleanL = distinctLegacyMachine(cleanM, authenticatedLegacyMachine);
  const candidates = cleanL ? [cleanM, cleanL] : [cleanM];

  if (parsed?.valid && parsed.machine) {
    const bound = cleanMachine(parsed.machine);
    if (!bound || !candidates.includes(bound)) return [];
  }

  let rec = stored ?? null;
  const licenceId = parsed?.valid ? (parsed.id ?? null) : null;
  if (!rec && licenceId) {
    rec = (await store.get(`licences/${licenceId}`, { type: 'json' })) as StoredLicenceLike | null;
  }
  const noPresentedLicence = !parsed || (!parsed.valid && parsed.reason === 'none');
  if (!rec && noPresentedLicence) {
    for (const candidate of candidates) {
      const mappedId = await store.get(`machine-licences/${candidate}`, { type: 'text' });
      if (typeof mappedId === 'string' && mappedId) {
        rec = (await store.get(`licences/${mappedId}`, { type: 'json' })) as StoredLicenceLike | null;
        if (rec) break;
      }
    }
  }
  if (rec?.revoked) return [];
  if (rec?.expires && rec.expires < today) return [];
  if (rec?.machine) {
    const recBound = cleanMachine(rec.machine);
    if (!recBound || !candidates.includes(recBound)) return [];
  }
  if (parsed && !parsed.valid && parsed.reason !== 'none') return [];
  return mergeFeatureIds(parsed?.valid ? parsed.features : undefined, rec?.features, rec?.bonusFeatures);
}
