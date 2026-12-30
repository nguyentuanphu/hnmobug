// HUB-110-03: Dedicated server page (/s/<slug>), snapshot sanitization, and sticky self-service ranking opt-out.
import { createHash } from 'node:crypto';
import { escapeAttr, escapeHtml } from './account-pages.mts';
import { purge } from './cdn.mts';
import {
  cleanShortCode,
  resolveDirectoryVerification,
  validatePublicServerUrl,
  type DirectoryEntry,
  type ServerVerificationTier,
} from './directory.mts';
import type { Store } from './hub.mts';
import { normalizeSeasons, type Season } from './keys.mts';
import { cleanSlug, SUBDOMAIN_PREFIX, type ServerSubdomainRecord } from './subdomains.mts';

export const SERVER_PAGE_PREFIX = 'server-pages/';
export const RANKING_OPT_OUT_PREFIX = 'ranking-opt-out/';
export const MAX_NEWS_ITEMS = 10;
export const MAX_EVENT_SLOTS = 24;
export const MAX_RANKINGS_PER_REALM = 50;

export interface LocalizedText {
  en: string;
  vi: string;
}

export interface ServerPageNewsItem {
  id: string;
  title: LocalizedText;
  summary: LocalizedText;
  publishedAt: string;
}

export interface ServerPageEventSlot {
  eventKey: string;
  label: LocalizedText;
  realm: Season;
  scheduleUtc: string;
}

export interface ServerPageRankingRow {
  rank: number;
  displayName: string;
  realm: Season;
  level: number;
  resets: number;
  classCode: string;
}

export interface ServerPageSnapshotV1 {
  slug: string;
  code: string;
  name: string;
  description: LocalizedText;
  seasons: Season[];
  region: string;
  playUrl: string;
  news: ServerPageNewsItem[];
  eventSchedule: ServerPageEventSlot[];
  topRankings: ServerPageRankingRow[];
  playerOptOutUrl: string;
  publishedAt: string;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\s+/g, ' ').slice(0, maxLen);
}

function cleanLocalized(raw: unknown, maxLen: number): LocalizedText {
  if (typeof raw === 'string') {
    const t = cleanText(raw, maxLen);
    return { en: t, vi: t };
  }
  if (!raw || typeof raw !== 'object') return { en: '', vi: '' };
  const obj = raw as Record<string, unknown>;
  const en = cleanText(obj.en ?? obj.vi, maxLen);
  const vi = cleanText(obj.vi ?? obj.en, maxLen);
  return { en, vi };
}

function cleanSeason(raw: unknown): Season {
  const list = normalizeSeasons([raw]);
  return list[0] ?? 's6';
}

export function normalizeCharacterName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function rankingOptOutHash(serverCode: string, realm: Season, displayName: string): string {
  const norm = normalizeCharacterName(displayName);
  return createHash('sha256')
    .update(`rank-optout:${serverCode.toLowerCase()}:${realm}:${norm}`)
    .digest('hex');
}

export async function readOptOutHashes(store: Store, serverCode: string): Promise<Set<string>> {
  const raw = (await store.get(`${RANKING_OPT_OUT_PREFIX}${serverCode}`, { type: 'json' })) as string[] | null;
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((x): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)));
}

export function applyRankingFilter(
  serverCode: string,
  rows: ServerPageRankingRow[],
  suppressedHashes: Set<string>,
): ServerPageRankingRow[] {
  const perRealmCount = new Map<Season, number>();
  const out: ServerPageRankingRow[] = [];
  for (const row of rows) {
    const h = rankingOptOutHash(serverCode, row.realm, row.displayName);
    if (suppressedHashes.has(h)) continue;
    const prevCount = perRealmCount.get(row.realm) ?? 0;
    if (prevCount >= MAX_RANKINGS_PER_REALM) continue;
    const nextRank = prevCount + 1;
    perRealmCount.set(row.realm, nextRank);
    out.push({ ...row, rank: nextRank });
  }
  return out;
}

export function cleanServerPageSnapshot(
  raw: Record<string, unknown>,
  slug: string,
  code: string,
  origin: string,
  now = new Date(),
): ServerPageSnapshotV1 | null {
  const name = cleanText(raw.name, 60);
  if (name.length < 2) return null;
  const playUrl = validatePublicServerUrl(raw.playUrl) ?? `${origin}/j/${encodeURIComponent(code)}`;
  const region = cleanText(raw.region, 24) || 'Global';
  const seasons = normalizeSeasons(raw.seasons);
  const cleanSeasons: Season[] = seasons.length > 0 ? seasons : ['s6'];
  const description = cleanLocalized(raw.description, 200);

  const newsRaw = Array.isArray(raw.news) ? raw.news.slice(0, MAX_NEWS_ITEMS) : [];
  const news: ServerPageNewsItem[] = [];
  for (let i = 0; i < newsRaw.length; i++) {
    const item = newsRaw[i];
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const title = cleanLocalized(o.title, 100);
    if (!title.en && !title.vi) continue;
    news.push({
      id: cleanText(o.id, 32) || `n-${i + 1}`,
      title,
      summary: cleanLocalized(o.summary, 300),
      publishedAt: cleanText(o.publishedAt, 40) || now.toISOString(),
    });
  }

  const eventsRaw = Array.isArray(raw.eventSchedule) ? raw.eventSchedule.slice(0, MAX_EVENT_SLOTS) : [];
  const eventSchedule: ServerPageEventSlot[] = [];
  for (const item of eventsRaw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const label = cleanLocalized(o.label, 80);
    if (!label.en && !label.vi) continue;
    eventSchedule.push({
      eventKey: cleanText(o.eventKey, 40) || 'event',
      label,
      realm: cleanSeason(o.realm),
      scheduleUtc: cleanText(o.scheduleUtc, 64),
    });
  }

  const rankRaw = Array.isArray(raw.topRankings) ? raw.topRankings : [];
  const topRankings: ServerPageRankingRow[] = [];
  for (const item of rankRaw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const displayName = cleanText(o.displayName, 24);
    if (!displayName) continue;
    const level = Number.isInteger(o.level) ? Math.max(1, Math.min(10_000, o.level as number)) : 1;
    const resets = Number.isInteger(o.resets) ? Math.max(0, Math.min(100_000, o.resets as number)) : 0;
    const classCode = cleanText(o.classCode, 16) || 'DK';
    topRankings.push({
      rank: topRankings.length + 1,
      displayName,
      realm: cleanSeason(o.realm),
      level,
      resets,
      classCode,
    });
  }

  return {
    slug,
    code,
    name,
    description,
    seasons: cleanSeasons,
    region,
    playUrl,
    news,
    eventSchedule,
    topRankings,
    playerOptOutUrl: `${origin}/s/${encodeURIComponent(slug)}/ranking-opt-out`,
    publishedAt: now.toISOString(),
  };
}

export async function publishServerPageSnapshot(
  store: Store,
  machine: string,
  rawBody: Record<string, unknown>,
  origin: string,
  now = new Date(),
): Promise<{ ok: true; snapshot: ServerPageSnapshotV1 } | { ok: false; error: string; status: number }> {
  const slug = cleanSlug(rawBody.slug);
  const code = cleanShortCode(rawBody.code);
  if (!slug || !code) return { ok: false, error: 'invalid-slug-or-code', status: 400 };

  const sub = (await store.get(`${SUBDOMAIN_PREFIX}${slug}`, { type: 'json' })) as ServerSubdomainRecord | null;
  if (!sub || sub.machine !== machine || (sub.status !== 'active' && sub.status !== 'pending-review')) {
    return { ok: false, error: 'subdomain-not-owned', status: 403 };
  }

  const snapshot = cleanServerPageSnapshot(rawBody, slug, code, origin, now);
  if (!snapshot) return { ok: false, error: 'invalid-snapshot', status: 400 };

  const suppressed = await readOptOutHashes(store, code);
  snapshot.topRankings = applyRankingFilter(code, snapshot.topRankings, suppressed);

  await store.setJSON(`${SERVER_PAGE_PREFIX}${slug}`, snapshot);
  await purge(`server-page-${slug}`);
  return { ok: true, snapshot };
}

export async function setRankingOptOut(
  store: Store,
  opts: { serverCode: string; slug?: string | null; realm: Season; displayName: string; optOut: boolean },
): Promise<{ ok: boolean; hash: string }> {
  const hash = rankingOptOutHash(opts.serverCode, opts.realm, opts.displayName);
  const existing = await readOptOutHashes(store, opts.serverCode);
  if (opts.optOut) existing.add(hash);
  else existing.delete(hash);
  await store.setJSON(`${RANKING_OPT_OUT_PREFIX}${opts.serverCode}`, Array.from(existing));

  if (opts.slug) {
    const snap = (await store.get(`${SERVER_PAGE_PREFIX}${opts.slug}`, { type: 'json' })) as ServerPageSnapshotV1 | null;
    if (snap) {
      snap.topRankings = applyRankingFilter(opts.serverCode, snap.topRankings, existing);
      await store.setJSON(`${SERVER_PAGE_PREFIX}${opts.slug}`, snap);
      await purge(`server-page-${opts.slug}`);
    }
  }
  return { ok: true, hash };
}

export async function resolveServerPageVerification(
  store: Store,
  code: string,
  now = new Date(),
): Promise<{ tier: ServerVerificationTier; lastHeartbeatAt: string | null }> {
  const entry = (await store.get(`directory-codes/${code}`, { type: 'json' })) as DirectoryEntry | null;
  if (!entry) return { tier: 'unverified', lastHeartbeatAt: null };
  const ver = await resolveDirectoryVerification(store, entry, now);
  return { tier: ver.verificationTier, lastHeartbeatAt: ver.lastHeartbeatAt };
}

export function renderServerPageHtml(
  snap: ServerPageSnapshotV1,
  verification: { tier: ServerVerificationTier; lastHeartbeatAt: string | null },
): string {
  const safeName = escapeHtml(snap.name);
  const safePlay = escapeAttr(snap.playUrl);
  const safeOptOut = escapeAttr(snap.playerOptOutUrl);
  const badgeEn = verification.tier === 'owner-verified' ? 'Verified host'
    : verification.tier === 'account-linked' ? 'Account linked' : 'Unverified';
  const badgeVi = verification.tier === 'owner-verified' ? 'Chủ server đã xác minh'
    : verification.tier === 'account-linked' ? 'Đã liên kết tài khoản' : 'Chưa xác minh';

  const newsHtml = snap.news.length
    ? snap.news.map((n) => `<li><strong>${escapeHtml(n.title.en)}</strong> — ${escapeHtml(n.summary.en)}</li>`).join('')
    : '<li data-vi="Chưa có tin tức.">No news yet.</li>';

  const eventsHtml = snap.eventSchedule.length
    ? snap.eventSchedule.map((e) => `<li>${escapeHtml(e.realm.toUpperCase())} · <strong>${escapeHtml(e.label.en)}</strong> · ${escapeHtml(e.scheduleUtc)}</li>`).join('')
    : '<li data-vi="Chưa có lịch sự kiện.">No event timetable yet.</li>';

  const rankHtml = snap.topRankings.length
    ? snap.topRankings.map((r) => `<tr><td>${r.rank}</td><td>${escapeHtml(r.displayName)}</td><td>${escapeHtml(r.realm.toUpperCase())}</td><td>${r.level}</td><td>${r.resets}</td><td>${escapeHtml(r.classCode)}</td></tr>`).join('')
    : '<tr><td colspan="6" data-vi="Chưa có bảng xếp hạng.">No rankings yet.</td></tr>';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeName} — HNMO</title>
  <link rel="stylesheet" href="/showcase.css">
  <script src="/showcase.js" defer></script>
</head>
<body>
  <header class="site-header">
    <div class="shell header-inner">
      <a class="wordmark" href="/" aria-label="HNMO home" data-vi-label="Trang chủ HNMO"><span aria-hidden="true">H</span> HNMO</a>
      <div class="header-actions">
        <button type="button" data-language lang="vi" hidden>Tiếng Việt</button>
      </div>
    </div>
  </header>
  <main id="main" class="shell section">
    <p class="eyebrow" data-vi="${escapeAttr(badgeVi)}">${escapeHtml(badgeEn)}</p>
    <h1>${safeName}</h1>
    <p class="section-lead">${escapeHtml(snap.description.en)}</p>
    <p class="tour-note">${escapeHtml(snap.seasons.join(' · ').toUpperCase())} · ${escapeHtml(snap.region)}${verification.lastHeartbeatAt ? ` · ${escapeHtml(verification.lastHeartbeatAt)}` : ''}</p>
    <div class="actions" style="margin:1.5rem 0">
      <a class="button primary" href="${safePlay}" data-vi="Vào chơi">Play</a>
      <a class="button secondary" href="${safeOptOut}" data-vi="Ẩn tên nhân vật khỏi bảng xếp hạng">Hide my character from rankings</a>
    </div>
    <section>
      <h2 data-vi="Tin tức">News</h2>
      <ul>${newsHtml}</ul>
    </section>
    <section>
      <h2 data-vi="Lịch sự kiện">Event timetable</h2>
      <ul>${eventsHtml}</ul>
    </section>
    <section>
      <h2 data-vi="Bảng xếp hạng">Top rankings</h2>
      <table>
        <thead><tr><th>#</th><th data-vi="Nhân vật">Character</th><th>Season</th><th data-vi="Cấp">Level</th><th>Resets</th><th data-vi="Hệ">Class</th></tr></thead>
        <tbody>${rankHtml}</tbody>
      </table>
    </section>
  </main>
</body>
</html>`;
}

export function renderRankingOptOutHtml(slug: string): string {
  const safeSlug = escapeHtml(slug);
  const safeAttrSlug = escapeAttr(slug);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Ranking Opt-Out — ${safeSlug} — HNMO</title>
  <link rel="stylesheet" href="/showcase.css">
  <script src="/showcase.js" defer></script>
</head>
<body>
  <main id="main" class="shell section">
    <h1 data-vi="Ẩn tên nhân vật khỏi bảng xếp hạng">Hide your character name from this public ranking page</h1>
    <p data-vi="Bạn không cần hỏi chủ server. Yêu cầu ẩn có hiệu lực ngay lập tức và được giữ nguyên ở các lần cập nhật sau.">Hide your character name from this public ranking page. You do not need to ask the server host.</p>
    <form method="post" action="/api/server-page/ranking-opt-out">
      <input type="hidden" name="slug" value="${safeAttrSlug}">
      <label>Season <input name="realm" value="s6" required></label>
      <label data-vi="Tên nhân vật">Character name <input name="displayName" required maxlength="24"></label>
      <button type="submit" class="button primary" data-vi="Ẩn nhân vật">Hide character</button>
    </form>
  </main>
</body>
</html>`;
}
