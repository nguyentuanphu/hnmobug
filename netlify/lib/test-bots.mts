// Test bot run reports (POST /api/test-bots): 1 request per finished run, never while running.
// Stores totals/findings only (no player names or IPs), deduplicated by (machine, runId),
// in a single prepared list `test-bots/recent` for O(1) console reads.
import { cleanFolder } from './limits.mts';
import { cleanMachine } from './report.mts';
import { type Store } from './hub.mts';
import { mutate } from './ledger.mts';
import { MAX_STATISTICS_BYTES, normalizeSeason, type SeasonKey } from './statistics.mts';

export const MAX_BOT_RUNS_STORED = 100;
export const MAX_BOT_FINDINGS = 50;

export interface BotFinding {
  message: string;
  count: number;
  firstAt: string;
  lastAt: string;
}

export interface TestBotRunInput {
  machine: string;
  folder: string;
  runId: string;
  season: SeasonKey;
  mode: string;
  characterClass: string;
  levelReached: number;
  durationSeconds: number;
  at: string;
  findings: BotFinding[];
  autoErrorKey?: unknown;
  receipt?: unknown;
}

export interface StoredTestBotRun {
  machine: string;
  folder: string;
  runId: string;
  season: SeasonKey;
  mode: string;
  characterClass: string;
  levelReached: number;
  durationSeconds: number;
  at: string;
  findings: BotFinding[];
}

const ALLOWED_TOP_KEYS = new Set([
  'machine',
  'folder',
  'runId',
  'season',
  'mode',
  'characterClass',
  'levelReached',
  'durationSeconds',
  'at',
  'findings',
  'autoErrorKey',
  'receipt',
  'version',
  'test',
]);

const ALLOWED_FINDING_KEYS = new Set(['message', 'count', 'firstAt', 'lastAt']);
const RUN_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

function asIso(v: unknown): string | null {
  if (typeof v !== 'string' || v.length < 10 || v.length > 40) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function asNonNegInt(v: unknown, max: number): number | null {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max) return null;
  return v;
}

export type ParseBotRunResult =
  | { ok: true; run: TestBotRunInput }
  | { ok: false; status: number; error: string; field?: string };

export function parseTestBotRunPayload(rawText: string): ParseBotRunResult {
  if (Buffer.byteLength(rawText, 'utf8') > MAX_STATISTICS_BYTES) {
    return { ok: false, status: 413, error: 'payload_too_large' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, status: 400, error: 'invalid_json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: 'invalid_body' };
  }
  const obj = parsed as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      return { ok: false, status: 400, error: 'unknown_field', field: key };
    }
  }

  const machine = cleanMachine(obj.machine);
  if (!machine) return { ok: false, status: 400, error: 'invalid_machine' };

  let folder = '';
  if (obj.folder !== undefined && obj.folder !== null && obj.folder !== '') {
    if (typeof obj.folder !== 'string') return { ok: false, status: 400, error: 'invalid_folder' };
    folder = cleanFolder(obj.folder);
    if (!folder) return { ok: false, status: 400, error: 'invalid_folder' };
  }

  if (typeof obj.runId !== 'string' || !RUN_ID_RE.test(obj.runId.trim())) {
    return { ok: false, status: 400, error: 'invalid_runId' };
  }
  const runId = obj.runId.trim();

  const season = normalizeSeason(obj.season);
  if (!season) return { ok: false, status: 400, error: 'invalid_season' };

  const mode = typeof obj.mode === 'string' ? obj.mode.trim().slice(0, 40) : 'levelling';
  if (typeof obj.characterClass !== 'string' || !obj.characterClass.trim() || obj.characterClass.length > 40) {
    return { ok: false, status: 400, error: 'invalid_characterClass' };
  }
  const characterClass = obj.characterClass.trim();

  const levelReached = asNonNegInt(obj.levelReached, 1000);
  if (levelReached === null) return { ok: false, status: 400, error: 'invalid_levelReached' };

  const durationSeconds = asNonNegInt(obj.durationSeconds, 864_000);
  if (durationSeconds === null) return { ok: false, status: 400, error: 'invalid_durationSeconds' };

  const at = asIso(obj.at);
  if (!at) return { ok: false, status: 400, error: 'invalid_at' };

  if (!Array.isArray(obj.findings) || obj.findings.length > MAX_BOT_FINDINGS) {
    return { ok: false, status: 400, error: 'invalid_findings' };
  }

  const findings: BotFinding[] = [];
  for (let i = 0; i < obj.findings.length; i++) {
    const f = obj.findings[i];
    if (!f || typeof f !== 'object' || Array.isArray(f)) {
      return { ok: false, status: 400, error: 'invalid_finding', field: `findings[${i}]` };
    }
    const fObj = f as Record<string, unknown>;
    for (const k of Object.keys(fObj)) {
      if (!ALLOWED_FINDING_KEYS.has(k)) {
        return { ok: false, status: 400, error: 'unknown_field', field: `findings[${i}].${k}` };
      }
    }
    if (typeof fObj.message !== 'string' || !fObj.message.trim() || fObj.message.length > 200) {
      return { ok: false, status: 400, error: 'invalid_finding_message', field: `findings[${i}]` };
    }
    const count = asNonNegInt(fObj.count, 1_000_000);
    const firstAt = asIso(fObj.firstAt);
    const lastAt = asIso(fObj.lastAt);
    if (count === null || count < 1 || !firstAt || !lastAt) {
      return { ok: false, status: 400, error: 'invalid_finding_fields', field: `findings[${i}]` };
    }
    findings.push({
      message: fObj.message.trim(),
      count,
      firstAt,
      lastAt,
    });
  }

  return {
    ok: true,
    run: {
      machine,
      folder,
      runId,
      season,
      mode: mode || 'levelling',
      characterClass,
      levelReached,
      durationSeconds,
      at,
      findings,
      autoErrorKey: obj.autoErrorKey,
      receipt: obj.receipt,
    },
  };
}

export async function recordTestBotRun(
  store: Store,
  run: TestBotRunInput,
): Promise<{ duplicate: boolean }> {
  return mutate<StoredTestBotRun[], { duplicate: boolean }>(
    store,
    'test-bots/recent',
    async (existing) => {
      const list = Array.isArray(existing) ? existing : [];
      if (list.some((r) => r.machine === run.machine && (r.folder || '') === run.folder && r.runId === run.runId)) {
        return { keep: { duplicate: true } };
      }
      const entry: StoredTestBotRun = {
        machine: run.machine,
        folder: run.folder,
        runId: run.runId,
        season: run.season,
        mode: run.mode,
        characterClass: run.characterClass,
        levelReached: run.levelReached,
        durationSeconds: run.durationSeconds,
        at: run.at,
        findings: run.findings,
      };
      const next = [entry, ...list]
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, MAX_BOT_RUNS_STORED);
      return { next, result: { duplicate: false } };
    },
  );
}
