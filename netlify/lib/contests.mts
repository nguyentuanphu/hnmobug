// HUB-110-09: Inter-server contests & rankings (display-only, zero game power, mandatory "Results reported by hosts" disclaimer, 1y archive).
import { purge } from './cdn.mts';
import { cleanShortCode, type DirectoryEntry } from './directory.mts';
import type { Store } from './hub.mts';
import type { Season } from './keys.mts';

export const CONTEST_PREFIX = 'contests/';
export const CONTEST_ARCHIVE_MS = 365 * 24 * 3600_000;

export interface LocalizedText {
  en: string;
  vi: string;
}

export interface ContestStandingEntry {
  rank: number;
  serverCode: string;
  serverName: string;
  metricLabel: LocalizedText;
  displayScore: number;
  badgeId: string | null;
  updatedAt: string;
}

export interface CrossServerContestSummary {
  contestId: string;
  title: LocalizedText;
  realmScope: Season | 'all';
  startsAtUtc: string;
  endsAtUtc: string;
  standings: ContestStandingEntry[];
  displayOnly: true;
  resultsReportedByHostsDisclaimer: true;
  disclaimerText: LocalizedText;
}

export const DEFAULT_CONTEST_DISCLAIMER: LocalizedText = {
  en: 'Results reported by hosts. Display-only; no in-game items or power.',
  vi: 'Kết quả do chủ server báo cáo. Chỉ để hiển thị; không tặng vật phẩm hay sức mạnh trong game.',
};

const cleanText = (raw: unknown, maxLen: number): string =>
  typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').slice(0, maxLen) : '';

export function isContestWithinArchiveWindow(contest: CrossServerContestSummary, now = new Date()): boolean {
  const endMs = Date.parse(contest.endsAtUtc);
  if (!Number.isFinite(endMs)) return false;
  return now.getTime() - endMs <= CONTEST_ARCHIVE_MS;
}

export async function upsertContestDefinition(
  store: Store,
  input: {
    contestId: string;
    title: LocalizedText;
    realmScope: Season | 'all';
    startsAtUtc: string;
    endsAtUtc: string;
  },
): Promise<CrossServerContestSummary | null> {
  if (!/^[a-z0-9][a-z0-9_-]{3,47}$/.test(input.contestId)) return null;
  const existing = (await store.get(`${CONTEST_PREFIX}${input.contestId}`, { type: 'json' })) as CrossServerContestSummary | null;
  const next: CrossServerContestSummary = {
    contestId: input.contestId,
    title: {
      en: cleanText(input.title.en, 80),
      vi: cleanText(input.title.vi, 80),
    },
    realmScope: input.realmScope,
    startsAtUtc: input.startsAtUtc,
    endsAtUtc: input.endsAtUtc,
    standings: existing?.standings ?? [],
    displayOnly: true,
    resultsReportedByHostsDisclaimer: true,
    disclaimerText: DEFAULT_CONTEST_DISCLAIMER,
  };
  await store.setJSON(`${CONTEST_PREFIX}${input.contestId}`, next);
  await purge('contests');
  return next;
}

export async function submitContestStanding(
  store: Store,
  opts: {
    contestId: string;
    machine: string;
    serverCode: unknown;
    metricLabel: LocalizedText;
    displayScore: unknown;
    badgeId?: unknown;
  },
  now = new Date(),
): Promise<{ ok: true; contest: CrossServerContestSummary } | { ok: false; error: string; status: number }> {
  if (!/^[a-z0-9][a-z0-9_-]{3,47}$/.test(opts.contestId)) return { ok: false, error: 'invalid-contest', status: 400 };
  const code = cleanShortCode(opts.serverCode);
  if (!code) return { ok: false, error: 'invalid-server-code', status: 400 };

  const dirEntry = (await store.get(`directory-codes/${code}`, { type: 'json' })) as DirectoryEntry | null;
  if (!dirEntry || dirEntry.machine !== opts.machine || dirEntry.blocked) {
    return { ok: false, error: 'server-not-owned', status: 403 };
  }

  if (typeof opts.displayScore !== 'number' || !Number.isInteger(opts.displayScore) || opts.displayScore < 0 || opts.displayScore > 1_000_000_000) {
    return { ok: false, error: 'invalid-score', status: 400 };
  }

  const contest = (await store.get(`${CONTEST_PREFIX}${opts.contestId}`, { type: 'json' })) as CrossServerContestSummary | null;
  if (!contest) return { ok: false, error: 'contest-not-found', status: 404 };

  const nowMs = now.getTime();
  if (nowMs < Date.parse(contest.startsAtUtc) || nowMs > Date.parse(contest.endsAtUtc)) {
    return { ok: false, error: 'contest-closed', status: 409 };
  }

  const badgeId = typeof opts.badgeId === 'string' && /^[a-z0-9_-]{2,32}$/.test(opts.badgeId) ? opts.badgeId : null;
  const filtered = contest.standings.filter((s) => s.serverCode !== code);
  filtered.push({
    rank: 0,
    serverCode: code,
    serverName: dirEntry.name,
    metricLabel: {
      en: cleanText(opts.metricLabel?.en, 40) || 'Points',
      vi: cleanText(opts.metricLabel?.vi, 40) || 'Điểm',
    },
    displayScore: opts.displayScore,
    badgeId,
    updatedAt: now.toISOString(),
  });
  filtered.sort((a, b) => b.displayScore - a.displayScore || a.serverCode.localeCompare(b.serverCode));
  const ranked = filtered.slice(0, 100).map((s, idx) => ({ ...s, rank: idx + 1 }));

  const updated: CrossServerContestSummary = {
    ...contest,
    standings: ranked,
    displayOnly: true,
    resultsReportedByHostsDisclaimer: true,
    disclaimerText: DEFAULT_CONTEST_DISCLAIMER,
  };
  await store.setJSON(`${CONTEST_PREFIX}${opts.contestId}`, updated);
  await purge('contests');
  return { ok: true, contest: updated };
}

export async function listContests(store: Store, now = new Date()): Promise<CrossServerContestSummary[]> {
  const { blobs } = await store.list({ prefix: CONTEST_PREFIX });
  const out: CrossServerContestSummary[] = [];
  for (const blob of blobs.slice(0, 200)) {
    const c = (await store.get(blob.key, { type: 'json' })) as CrossServerContestSummary | null;
    if (c && isContestWithinArchiveWindow(c, now)) out.push(c);
  }
  return out.sort((a, b) => b.startsAtUtc.localeCompare(a.startsAtUtc));
}
