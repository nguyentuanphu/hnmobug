// How often HNMO servers may send to the hub, set by the developer in the console (owner, 10 Dec 2026): bug reports
// go on their own every few hours with a cap a day per computer, and the weekly report keeps a minimum gap per
// server folder. Every answer to a server carries these numbers so it can follow them.
import type { Store } from './hub.mts';

const settingsKey = 'config/reports';

export interface ReportSettings {
  /** Hours between two bug sends from one server folder. */
  bugHours: number;
  /** Bug reports one computer may send a day (Sydney day). */
  bugsPerDay: number;
  /** Days between two weekly reports from one server folder. */
  weeklyMinDays: number;
}

export const REPORT_DEFAULTS: ReportSettings = { bugHours: 24, bugsPerDay: 20, weeklyMinDays: 6 };
const RANGES: Record<keyof ReportSettings, [number, number]> = { bugHours: [1, 168], bugsPerDay: [1, 200], weeklyMinDays: [1, 30] };

/** A whole number in range, or null. */
const whole = (value: unknown, [min, max]: [number, number]): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null;

export const readReportSettings = async (store: Store): Promise<ReportSettings> => {
  const stored = (await store.get(settingsKey, { type: 'json' })) as Partial<ReportSettings> | null;
  const out = { ...REPORT_DEFAULTS };
  for (const name of Object.keys(RANGES) as (keyof ReportSettings)[]) {
    const value = whole(stored?.[name], RANGES[name]);
    if (value !== null) out[name] = value;
  }
  return out;
};

/** Saves the developer's numbers; null when one is missing or out of range. */
export const saveReportSettings = async (store: Store, body: unknown): Promise<ReportSettings | null> => {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const out = {} as ReportSettings;
  for (const name of Object.keys(RANGES) as (keyof ReportSettings)[]) {
    const value = whole(b[name], RANGES[name]);
    if (value === null) return null;
    out[name] = value;
  }
  await store.setJSON(settingsKey, out);
  return out;
};

/** The key that remembers when one server folder last sent something; '' folder means an older server (one per computer). */
export const lastSentKey = (kind: 'weekly' | 'bugs', machine: string, folder: string): string =>
  `last-sent/${kind}/${machine}${folder ? '-' + folder : ''}`;
