// HUB-110-06: Player ratings & votes with 30-day rotating salt window, sanitized <=280 char comments, and CDN-cached summaries.
import { createHash, randomBytes } from 'node:crypto';
import { purge } from './cdn.mts';
import { cleanShortCode, type DirectoryEntry } from './directory.mts';
import type { Store } from './hub.mts';

export const VOTE_WINDOW_DAYS = 30;
export const VOTE_WINDOW_MS = VOTE_WINDOW_DAYS * 24 * 3600_000;
export const VOTE_SALT_PREFIX = 'vote-salts/';
export const VOTE_PREFIX = 'votes/';
export const VOTE_SUMMARY_PREFIX = 'vote-summaries/';

export interface StoredVoteRecord {
  voteId: string;
  serverCode: string;
  windowId: string;
  voterHash: string;
  stars: 1 | 2 | 3 | 4 | 5;
  comment: string;
  hidden?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ServerRatingSummary {
  serverCode: string;
  averageStars: number;
  totalVotes: number;
  recentVotes30d: number;
  comments: Array<{ voteId: string; stars: number; comment: string; updatedAt: string }>;
  updatedAt: string;
}

export function currentVoteWindowId(now = new Date()): string {
  const idx = Math.floor(now.getTime() / VOTE_WINDOW_MS);
  return `w-${idx}`;
}

export async function getOrCreateWindowSalt(store: Store, windowId: string): Promise<string> {
  const key = `${VOTE_SALT_PREFIX}${windowId}`;
  const existing = (await store.get(key, { type: 'text' })) as string | null;
  if (existing && /^[a-f0-9]{64}$/.test(existing.trim())) return existing.trim();
  const salt = randomBytes(32).toString('hex');
  await store.set(key, salt);
  return salt;
}

export function computeVoterHash(salt: string, serverCode: string, voterIdentity: string): string {
  return createHash('sha256')
    .update(`vote:${salt}:${serverCode.toLowerCase()}:${voterIdentity}`)
    .digest('hex');
}

export function sanitizeVoteComment(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 280);
}

export async function recomputeRatingSummary(
  store: Store,
  serverCode: string,
  now = new Date(),
): Promise<ServerRatingSummary> {
  const { blobs } = await store.list({ prefix: `${VOTE_PREFIX}${serverCode}/` });
  const currentWin = currentVoteWindowId(now);
  let sum = 0;
  let total = 0;
  let recent30d = 0;
  const comments: Array<{ voteId: string; stars: number; comment: string; updatedAt: string }> = [];

  for (const blob of blobs.slice(0, 2000)) {
    const rec = (await store.get(blob.key, { type: 'json' })) as StoredVoteRecord | null;
    if (!rec || rec.hidden) continue;
    sum += rec.stars;
    total += 1;
    if (rec.windowId === currentWin) recent30d += 1;
    if (rec.comment) {
      comments.push({
        voteId: rec.voteId,
        stars: rec.stars,
        comment: rec.comment,
        updatedAt: rec.updatedAt,
      });
    }
  }

  comments.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const summary: ServerRatingSummary = {
    serverCode,
    averageStars: total > 0 ? Math.round((sum / total) * 100) / 100 : 0,
    totalVotes: total,
    recentVotes30d: recent30d,
    comments: comments.slice(0, 25),
    updatedAt: now.toISOString(),
  };
  await store.setJSON(`${VOTE_SUMMARY_PREFIX}${serverCode}`, summary);
  await purge(`votes-${serverCode}`);
  return summary;
}

export async function submitServerVote(
  store: Store,
  opts: {
    serverCode: unknown;
    stars: unknown;
    comment?: unknown;
    voterIdentity: string;
  },
  now = new Date(),
): Promise<{ ok: true; vote: StoredVoteRecord; summary: ServerRatingSummary; edited: boolean } | { ok: false; error: string; status: number }> {
  const code = cleanShortCode(opts.serverCode);
  if (!code) return { ok: false, error: 'invalid-server-code', status: 400 };
  const entry = (await store.get(`directory-codes/${code}`, { type: 'json' })) as DirectoryEntry | null;
  if (!entry || !entry.listed || entry.blocked) {
    return { ok: false, error: 'server-not-listed', status: 404 };
  }

  const stars = opts.stars;
  if (typeof stars !== 'number' || !Number.isInteger(stars) || stars < 1 || stars > 5) {
    return { ok: false, error: 'invalid-stars', status: 400 };
  }

  const comment = sanitizeVoteComment(opts.comment);
  const windowId = currentVoteWindowId(now);
  const salt = await getOrCreateWindowSalt(store, windowId);
  const voterHash = computeVoterHash(salt, code, opts.voterIdentity);
  const voteKey = `${VOTE_PREFIX}${code}/${windowId}/${voterHash}`;
  const existing = (await store.get(voteKey, { type: 'json' })) as StoredVoteRecord | null;
  const nowIso = now.toISOString();

  const record: StoredVoteRecord = {
    voteId: existing?.voteId ?? `${windowId}-${voterHash.slice(0, 16)}`,
    serverCode: code,
    windowId,
    voterHash,
    stars: stars as 1 | 2 | 3 | 4 | 5,
    comment,
    hidden: existing?.hidden ?? false,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };
  await store.setJSON(voteKey, record);
  const summary = await recomputeRatingSummary(store, code, now);
  return { ok: true, vote: record, summary, edited: Boolean(existing) };
}
