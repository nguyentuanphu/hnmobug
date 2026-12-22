// Host sign-in renewal for the free plan (Community): every sign-in of a host to an HNMO account gives a number of days;
// after that the server reminds, then limits new things, and later waits for a new sign-in before the next start.
// The hub holds the settings (a global switch, the four day steps and a per-host exemption) and sends the result inside
// the signed feature policy (lib/features.mts). Paid plans follow their licence and are never affected.
import { type HostRecord, type LicenceRecord, type SetupRecord, type Store } from './hub.mts';
import { HOST_LINK_PREFIX, type HostLinkRecord } from './host-links.mts';
import { mutate } from './ledger.mts';
import type { Licence } from './license.mts';
import { cleanMachine } from './report.mts';

const CONFIG_KEY = 'config/host-login';
const FIRST_SEEN_PREFIX = 'host-login-first/';
const DAY_MS = 24 * 3600 * 1000;
/** Every step is at least this many days after the one before it (and the first one after the sign-in). */
export const MIN_STEP_DAYS = 7;
export const MAX_DAYS = 3650;
const MAX_EXEMPTIONS = 500;
/** The players a server has without a licence. */
const FREE_PLAYERS = 10;

export interface HostLoginDays { early: number; remind: number; restrict: number; lock: number }
export const DEFAULT_HOST_LOGIN_DAYS: Readonly<HostLoginDays> = { early: 23, remind: 30, restrict: 44, lock: 51 };

export interface HostLoginExemption {
  exempt: boolean;
  note?: string;
  /** When it was given or taken back; the count of a host starts again when its exemption ends. */
  at: string;
}

export interface HostLoginConfig {
  enabled: boolean;
  /** When the switch was last turned on; no day before it counts. */
  enabledAt: string | null;
  days: HostLoginDays;
  exemptions: Record<string, HostLoginExemption>;
  updatedAt: string | null;
}

/** The claim inside the signed feature policy. It is only sent while the switch is on. */
export interface HostLoginClaim {
  enabled: true;
  exempt: boolean;
  paid: boolean;
  /** The day count starts here. */
  countFrom: string;
  /** The last sign-in of the host the hub knows, or null when it never signed in. */
  signedInAt: string | null;
  days: HostLoginDays;
}

const cleanIso = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

const latest = (...values: Array<string | null | undefined>): string | null =>
  values.map(cleanIso).filter((v): v is string => v !== null).sort().at(-1) ?? null;

/** The day steps, or null when they are not whole numbers, out of order or closer together than the minimum. */
export function cleanHostLoginDays(raw: unknown): HostLoginDays | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { early, remind, restrict, lock } = raw as Record<string, unknown>;
  const steps = [early, remind, restrict, lock];
  if (!steps.every((v): v is number => typeof v === 'number' && Number.isInteger(v) && v <= MAX_DAYS)) return null;
  if (!steps.every((v, i) => v - (i === 0 ? 0 : steps[i - 1]) >= MIN_STEP_DAYS)) return null;
  return { early: steps[0], remind: steps[1], restrict: steps[2], lock: steps[3] };
}

/** Reads the stored settings. Whatever is missing or unreadable gives the safe value: the switch off, the default days. */
export function normalizeHostLoginConfig(raw: unknown): HostLoginConfig {
  const obj = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const exemptions: Record<string, HostLoginExemption> = {};
  if (obj.exemptions && typeof obj.exemptions === 'object' && !Array.isArray(obj.exemptions)) {
    for (const [key, value] of Object.entries(obj.exemptions as Record<string, unknown>)) {
      const machine = cleanMachine(key);
      const entry = value as Partial<HostLoginExemption> | null;
      const at = cleanIso(entry?.at);
      if (!machine || !entry || typeof entry.exempt !== 'boolean' || !at) continue;
      const note = typeof entry.note === 'string' ? entry.note.trim().slice(0, 160) : '';
      exemptions[machine] = { exempt: entry.exempt, ...(note ? { note } : {}), at };
    }
  }
  const enabledAt = cleanIso(obj.enabledAt);
  return {
    enabled: obj.enabled === true && enabledAt !== null,
    enabledAt,
    days: cleanHostLoginDays(obj.days) ?? { ...DEFAULT_HOST_LOGIN_DAYS },
    exemptions,
    updatedAt: cleanIso(obj.updatedAt),
  };
}

export async function readHostLoginConfig(store: Store): Promise<HostLoginConfig> {
  return normalizeHostLoginConfig(await store.get(CONFIG_KEY, { type: 'json' }));
}

export interface HostLoginPatch {
  enabled?: boolean;
  days?: HostLoginDays;
  exemption?: { machine: string; exempt: boolean; note?: string };
}

/** Checks what the console sent; the error names the field. */
export function checkHostLoginPatch(body: unknown): { ok: true; patch: HostLoginPatch } | { ok: false; error: string } {
  const obj = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const patch: HostLoginPatch = {};
  if (obj.enabled !== undefined) {
    if (typeof obj.enabled !== 'boolean') return { ok: false, error: 'enabled' };
    patch.enabled = obj.enabled;
  }
  if (obj.days !== undefined) {
    const days = cleanHostLoginDays(obj.days);
    if (!days) return { ok: false, error: 'days' };
    patch.days = days;
  }
  if (obj.exemption !== undefined) {
    const raw = (obj.exemption ?? {}) as Record<string, unknown>;
    const machine = cleanMachine(raw.machine);
    if (!machine) return { ok: false, error: 'machine' };
    if (typeof raw.exempt !== 'boolean') return { ok: false, error: 'exempt' };
    patch.exemption = { machine, exempt: raw.exempt, ...(typeof raw.note === 'string' ? { note: raw.note } : {}) };
  }
  return Object.keys(patch).length ? { ok: true, patch } : { ok: false, error: 'empty' };
}

/** Saves a checked change; null when there is no room for one more exemption. */
export async function saveHostLoginConfig(store: Store, patch: HostLoginPatch, now = new Date()): Promise<HostLoginConfig | null> {
  const at = now.toISOString();
  return mutate<HostLoginConfig, HostLoginConfig | null>(store, CONFIG_KEY, async (stored) => {
    const current = normalizeHostLoginConfig(stored);
    const enabled = patch.enabled ?? current.enabled;
    const days = patch.days ?? current.days;
    const exemptions = { ...current.exemptions };
    if (patch.exemption) {
      const { machine, exempt } = patch.exemption;
      const before = exemptions[machine];
      const note = (patch.exemption.note ?? '').trim().slice(0, 160);
      if (exempt) {
        exemptions[machine] = { exempt: true, ...(note ? { note } : {}), at: before?.exempt ? before.at : at };
      } else if (before?.exempt) {
        exemptions[machine] = { exempt: false, at };
      }
      // An ended exemption only matters until its own count is over.
      for (const [key, value] of Object.entries(exemptions)) {
        if (!value.exempt && now.getTime() - Date.parse(value.at) > 2 * days.lock * DAY_MS) delete exemptions[key];
      }
      if (Object.keys(exemptions).length > MAX_EXEMPTIONS) return { keep: null };
    }
    const next: HostLoginConfig = {
      enabled,
      enabledAt: enabled && !current.enabled ? at : current.enabledAt,
      days,
      exemptions,
      updatedAt: at,
    };
    return { next, result: next };
  });
}

export interface PresentedLicence {
  /** The licence file the server sent, already checked (lib/license.mts), or null. */
  licence: Licence | null;
  /** The hub's record of it, when it has one. */
  issued: LicenceRecord | null;
}

type StoredLicence = LicenceRecord & { featureAddonOnly?: boolean };

/** Whether a licence plan is active for this computer, and when the last one it had ended. */
async function licencePlan(
  store: Store,
  machines: readonly string[],
  presented: PresentedLicence | null,
  now: Date,
): Promise<{ active: boolean; endedAt: string | null }> {
  let record = presented?.issued as StoredLicence | null | undefined;
  for (const machine of machines) {
    if (record) break;
    const id = await store.get(`machine-licences/${machine}`, { type: 'text' });
    if (id) record = (await store.get(`licences/${id}`, { type: 'json' })) as StoredLicence | null;
  }
  const bound = cleanMachine(record?.machine);
  if (record && (!bound || machines.includes(bound))) {
    if (record.featureAddonOnly === true) return { active: false, endedAt: null };
    if (record.revoked) return { active: false, endedAt: cleanIso(record.revoked) };
    // The last day of a licence is a valid day (Sydney); its end is taken generously as the end of that day in UTC.
    const end = record.expires ? Date.parse(`${record.expires}T00:00:00Z`) + DAY_MS : NaN;
    return Number.isFinite(end) && end <= now.getTime()
      ? { active: false, endedAt: new Date(end).toISOString() }
      : { active: true, endedAt: null };
  }
  const licence = presented?.licence;
  const licenceMachine = licence?.valid ? cleanMachine(licence.machine) : null;
  const active = Boolean(licence?.valid && licence.maxPlayers > FREE_PLAYERS && (!licenceMachine || machines.includes(licenceMachine)));
  return { active, endedAt: null };
}

/** When the hub first knew this computer; kept in a small record of its own when no report of it exists. */
async function firstSeen(store: Store, machine: string, now: Date): Promise<string> {
  const [host, setup] = await Promise.all([
    store.get(`hosts/${machine}`, { type: 'json' }) as Promise<HostRecord | null>,
    store.get(`setups/${machine}`, { type: 'json' }) as Promise<SetupRecord | null>,
  ]);
  const known = [cleanIso(host?.firstSeen), cleanIso(setup?.firstAt)].filter((v): v is string => v !== null).sort()[0];
  if (known) return known;
  const key = `${FIRST_SEEN_PREFIX}${machine}`;
  const kept = cleanIso(((await store.get(key, { type: 'json' })) as { at?: unknown } | null)?.at);
  if (kept) return kept;
  const at = now.toISOString();
  await store.setJSON(key, { at }, { onlyIfNew: true });
  return at;
}

/** The claim for one computer, or null while the switch is off (nothing is read or sent then). */
export async function buildHostLoginClaim(
  store: Store,
  machine: string,
  presented: PresentedLicence | null,
  now: Date,
  verifiedLegacy: string | null = null,
): Promise<HostLoginClaim | null> {
  const cleanM = cleanMachine(machine);
  if (!cleanM) return null;
  const config = await readHostLoginConfig(store);
  if (!config.enabled) return null;
  const machines = verifiedLegacy && verifiedLegacy !== cleanM ? [cleanM, verifiedLegacy] : [cleanM];
  const [plan, link] = await Promise.all([
    licencePlan(store, machines, presented, now),
    store.get(`${HOST_LINK_PREFIX}${cleanM}`, { type: 'json' }) as Promise<HostLinkRecord | null>,
  ]);
  // A link from before the hub kept the sign-in time counts from when it was made.
  const signedInAt = cleanIso(link?.lastSignInAt) ?? cleanIso(link?.createdAt);
  const exemptions = machines.map((m) => config.exemptions[m]).filter((e): e is HostLoginExemption => Boolean(e));
  const countFrom = latest(
    signedInAt ?? await firstSeen(store, cleanM, now),
    config.enabledAt,
    plan.endedAt,
    ...exemptions.filter((e) => !e.exempt).map((e) => e.at),
  ) ?? now.toISOString();
  return {
    enabled: true,
    exempt: exemptions.some((e) => e.exempt),
    paid: plan.active,
    countFrom: countFrom > now.toISOString() ? now.toISOString() : countFrom,
    signedInAt,
    days: config.days,
  };
}
