// HUB-110-12: Opt-in HNMO Player Showcase Profile (/p/<handle>, DEFAULT OFF).
// Part (c) privacy contract: email & IP are stored privately to protect the profile/prevent abuse/contact,
// NEVER returned in any public response, and permanently deleted with the profile & history (within 7 days; immediate on delete).
import type { Store } from './hub.mts';

export const PLAYER_PROFILE_CONFIG_KEY = 'config/player-profile-v1';
export const PLAYER_PROFILE_PREFIX = 'player-profiles/';
export const PLAYER_PROFILE_ACCOUNT_PREFIX = 'player-profile-accounts/';

const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{2,23}$/;
const VALID_SEASONS = new Set(['s6', 's9', 'arena', 'classic'] as const);
const VALID_VISIBILITY = new Set(['public', 'unlisted', 'hidden'] as const);

export type ProfileSeason = 's6' | 's9' | 'arena' | 'classic';
export type ProfileVisibility = 'public' | 'unlisted' | 'hidden';

export interface PlayerProfileConfig {
  enabled: boolean;
  updatedAtUtc: string | null;
}

export interface ProfileMilestone {
  badge: string;
  achievedAtUtc: string;
}

export interface PlayerProfileRecord {
  schemaVersion: 1;
  handle: string;
  accountId: string;
  visibility: ProfileVisibility;
  serverName: string;
  serverCode: string;
  season: ProfileSeason;
  badges: string[];
  milestones: ProfileMilestone[];
  email: string;
  ip: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface PublicPlayerProfile {
  schemaVersion: 1;
  handle: string;
  visibility: 'public' | 'unlisted';
  serverName: string;
  serverCode: string;
  season: ProfileSeason;
  badges: string[];
  milestones: ProfileMilestone[];
  updatedAtUtc: string;
  noticeEn: string;
  noticeVi: string;
  privacyEn: string;
  privacyVi: string;
}

export function defaultPlayerProfileConfig(): PlayerProfileConfig {
  return { enabled: false, updatedAtUtc: null };
}

export function normalizeHandle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase();
  return HANDLE_RE.test(clean) ? clean : null;
}

export function toPublicPlayerProfile(record: PlayerProfileRecord | null | undefined): PublicPlayerProfile | null {
  if (!record || record.visibility === 'hidden') return null;
  return {
    schemaVersion: 1,
    handle: record.handle,
    visibility: record.visibility,
    serverName: record.serverName,
    serverCode: record.serverCode,
    season: record.season,
    badges: [...record.badges],
    milestones: [...record.milestones],
    updatedAtUtc: record.updatedAtUtc,
    noticeEn: 'Cosmetic showcase only — no in-game items or power.',
    noticeVi: 'Chỉ để trưng bày — không có vật phẩm hay sức mạnh trong game.',
    privacyEn: 'Your email and IP address are kept privately until you delete this profile. Deleting your profile permanently deletes them immediately.',
    privacyVi: 'Email và địa chỉ IP của bạn được giữ riêng tư cho đến khi bạn xóa hồ sơ này. Khi xóa, mọi dữ liệu đó bị xóa vĩnh viễn ngay lập tức.',
  };
}

export async function readPlayerProfileConfig(store: Store): Promise<PlayerProfileConfig> {
  const raw = (await store.get(PLAYER_PROFILE_CONFIG_KEY, { type: 'json' }).catch(() => null)) as Partial<PlayerProfileConfig> | null;
  return {
    enabled: raw?.enabled === true,
    updatedAtUtc: typeof raw?.updatedAtUtc === 'string' ? raw.updatedAtUtc : null,
  };
}

export async function upsertPlayerProfile(
  store: Store,
  params: {
    accountId: string;
    email: string;
    ip: string;
    handle: string;
    visibility: unknown;
    serverName: unknown;
    serverCode: unknown;
    season: unknown;
    badges?: unknown;
    milestones?: unknown;
    now?: Date;
  },
): Promise<{ ok: true; record: PlayerProfileRecord } | { ok: false; error: string; status: number }> {
  const handle = normalizeHandle(params.handle);
  if (!handle) return { ok: false, error: 'invalid_handle', status: 400 };
  const visibility = typeof params.visibility === 'string' && VALID_VISIBILITY.has(params.visibility as ProfileVisibility)
    ? (params.visibility as ProfileVisibility)
    : 'public';
  const season = typeof params.season === 'string' && VALID_SEASONS.has(params.season as ProfileSeason)
    ? (params.season as ProfileSeason)
    : null;
  if (!season) return { ok: false, error: 'invalid_season', status: 400 };
  const serverName = typeof params.serverName === 'string' ? params.serverName.trim().slice(0, 64) : '';
  const serverCode = typeof params.serverCode === 'string' ? params.serverCode.trim().toLowerCase().slice(0, 24) : '';
  if (!serverName) return { ok: false, error: 'invalid_server_name', status: 400 };

  const existing = (await store.get(`${PLAYER_PROFILE_PREFIX}${handle}`, { type: 'json' })) as PlayerProfileRecord | null;
  if (existing && existing.accountId !== params.accountId) {
    return { ok: false, error: 'handle_taken', status: 409 };
  }

  const prevHandle = (await store.get(`${PLAYER_PROFILE_ACCOUNT_PREFIX}${params.accountId}`, { type: 'text' })) as string | null;
  if (prevHandle && prevHandle !== handle) {
    await store.delete(`${PLAYER_PROFILE_PREFIX}${prevHandle}`);
  }

  const badges = Array.isArray(params.badges)
    ? params.badges.filter((b): b is string => typeof b === 'string' && b.trim().length > 0).map((b) => b.trim().slice(0, 48)).slice(0, 32)
    : (existing?.badges ?? []);
  const milestones: ProfileMilestone[] = Array.isArray(params.milestones)
    ? params.milestones
        .filter((m): m is { badge?: unknown; achievedAtUtc?: unknown } => Boolean(m && typeof m === 'object'))
        .map((m) => ({
          badge: typeof m.badge === 'string' ? m.badge.trim().slice(0, 48) : '',
          achievedAtUtc: typeof m.achievedAtUtc === 'string' ? m.achievedAtUtc.trim().slice(0, 40) : '',
        }))
        .filter((m) => m.badge && m.achievedAtUtc)
        .slice(0, 32)
    : (existing?.milestones ?? []);

  const nowIso = (params.now ?? new Date()).toISOString();
  const record: PlayerProfileRecord = {
    schemaVersion: 1,
    handle,
    accountId: params.accountId,
    visibility,
    serverName,
    serverCode,
    season,
    badges,
    milestones,
    email: params.email,
    ip: params.ip,
    createdAtUtc: existing?.createdAtUtc ?? nowIso,
    updatedAtUtc: nowIso,
  };
  await Promise.all([
    store.setJSON(`${PLAYER_PROFILE_PREFIX}${handle}`, record),
    store.set(`${PLAYER_PROFILE_ACCOUNT_PREFIX}${params.accountId}`, handle),
  ]);
  return { ok: true, record };
}

export async function erasePlayerProfile(store: Store, accountId: string): Promise<boolean> {
  const handle = (await store.get(`${PLAYER_PROFILE_ACCOUNT_PREFIX}${accountId}`, { type: 'text' })) as string | null;
  if (!handle) return false;
  await Promise.all([
    store.delete(`${PLAYER_PROFILE_PREFIX}${handle}`),
    store.delete(`${PLAYER_PROFILE_ACCOUNT_PREFIX}${accountId}`),
  ]);
  return true;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderPlayerProfileHtml(profile: PublicPlayerProfile): string {
  const badgesHtml = profile.badges.length
    ? profile.badges.map((b) => `<li style="display:inline-flex;align-items:center;padding:5px 12px;border-radius:999px;background:#0ea5e922;border:1px solid #38bdf866;color:#7dd3fc;font-size:13px;font-weight:600">${esc(b)}</li>`).join('')
    : '<li data-vi="Chưa có huy hiệu" style="color:#9aa7c2">No badges yet</li>';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(profile.handle)} — HNMO Profile</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; padding: 32px 16px; background: radial-gradient(circle at top, #13223f 0%, #0b1220 60%); color: #e6ecf8; font: 15px/1.6 system-ui, -apple-system, Segoe UI, sans-serif; }
    .profile-card { max-width: 680px; margin: 0 auto; background: #131c31; border: 1px solid #273452; border-radius: 14px; padding: 28px; box-shadow: 0 18px 40px rgba(0, 0, 0, .35); }
    .profile-brand { font-size: 12px; letter-spacing: .12em; text-transform: uppercase; color: #38bdf8; font-weight: 700; margin-bottom: 12px; }
    h1 { margin: 0 0 6px; font-size: 32px; color: #f8fafc; }
    .profile-meta { margin: 0 0 18px; color: #9aa7c2; font-size: 14px; }
    .profile-season { display: inline-block; margin-left: 8px; padding: 2px 8px; border-radius: 6px; background: #1e293b; border: 1px solid #334155; color: #e2e8f0; font-size: 12px; text-transform: uppercase; }
    .profile-badges { list-style: none; padding: 0; margin: 0 0 22px; display: flex; flex-wrap: wrap; gap: 8px; }
    .profile-divider { border: 0; border-top: 1px solid #273452; margin: 18px 0; }
    .profile-note { margin: 0 0 10px; font-size: 13px; color: #9aa7c2; }
  </style>
</head>
<body>
  <main class="profile-card">
    <div class="profile-brand">HNMO · Player Profile</div>
    <h1>${esc(profile.handle)}</h1>
    <p class="profile-meta">${esc(profile.serverName)}<span class="profile-season">${esc(profile.season)}</span></p>
    <ul class="profile-badges">${badgesHtml}</ul>
    <hr class="profile-divider">
    <p class="profile-note"><small>${esc(profile.noticeEn)} · ${esc(profile.noticeVi)}</small></p>
    <p class="profile-note" id="profile-privacy-notice"><small>${esc(profile.privacyEn)} · ${esc(profile.privacyVi)}</small></p>
  </main>
</body>
</html>`;
}
