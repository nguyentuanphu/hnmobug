// HUB-110-CROSS-HOST-WEEKLY (DRAFT): Display-only weekly server standings for /cross-host-arena.
// Zero player names, zero items, zero coins, zero origin DB write-back. Capped at 200 servers per week.

export const CROSS_HOST_WEEKLY_PREFIX = 'cross-host-arena/weekly/';
export const MAX_WEEKLY_SERVERS = 200;

const WEEK_KEY_RE = /^\d{4}-W\d{2}$/;
const SERVER_CODE_RE = /^[a-z0-9][a-z0-9_-]{1,23}$/;
const ALLOWED_SEASONS = new Set(['s6', 's9', 'classic', 'arena']);
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

export interface CrossHostWeeklyStanding {
  weekKey: string;
  serverCode: string;
  serverName: string;
  season: string;
  matches: number;
  wins: number;
  draws: number;
  score: number;
  updatedAtUtc: string;
}

export interface CrossHostWeeklyBlob {
  weekKey: string;
  standings: CrossHostWeeklyStanding[];
}

export interface CrossHostWeeklyStoreLike {
  get(key: string, opts: { type: 'json' }): Promise<unknown>;
  setJSON(key: string, value: unknown): Promise<unknown>;
}

export function getSydneyWeekKey(now: Date): string {
  const sydneyMs = now.getTime() + 11 * 3600_000;
  const d = new Date(sydneyMs);
  const utcDate = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utcDate.getUTCDay() || 7;
  utcDate.setUTCDate(utcDate.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utcDate.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utcDate.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${utcDate.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function validateWeeklySubmission(
  raw: unknown,
  now: Date,
): { ok: true; standing: CrossHostWeeklyStanding } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'invalid_body' };
  }

  const body = raw as Record<string, unknown>;
  if ('players' in body || 'playerNames' in body || 'items' in body || 'coins' in body || 'accountName' in body) {
    return { ok: false, error: 'forbidden_private_fields' };
  }

  if (body.displayOnly !== true) {
    return { ok: false, error: 'display_only_required' };
  }

  const weekKey = typeof body.weekKey === 'string' ? body.weekKey.trim() : '';
  if (!WEEK_KEY_RE.test(weekKey)) {
    return { ok: false, error: 'invalid_week_key' };
  }

  const serverCode = typeof body.serverCode === 'string' ? body.serverCode.trim().toLowerCase() : '';
  if (!SERVER_CODE_RE.test(serverCode)) {
    return { ok: false, error: 'invalid_server_code' };
  }

  const serverName = typeof body.serverName === 'string' ? body.serverName.trim() : '';
  if (!serverName || serverName.length > 48 || EMAIL_RE.test(serverName)) {
    return { ok: false, error: 'invalid_server_name' };
  }

  const season = typeof body.season === 'string' ? body.season.trim().toLowerCase() : '';
  if (!ALLOWED_SEASONS.has(season)) {
    return { ok: false, error: 'invalid_season' };
  }

  const matches = Number(body.matches);
  const wins = Number(body.wins);
  const draws = Number(body.draws);
  const score = Number(body.score);
  if (
    !Number.isInteger(matches) || matches < 0 ||
    !Number.isInteger(wins) || wins < 0 ||
    !Number.isInteger(draws) || draws < 0 ||
    wins + draws > matches ||
    !Number.isInteger(score) || score < 0
  ) {
    return { ok: false, error: 'invalid_counts' };
  }

  return {
    ok: true,
    standing: {
      weekKey,
      serverCode,
      serverName,
      season,
      matches,
      wins,
      draws,
      score,
      updatedAtUtc: now.toISOString(),
    },
  };
}

export async function handleCrossHostWeeklyRequest(
  req: Request,
  store: CrossHostWeeklyStoreLike,
  now = new Date(),
): Promise<Response> {
  const url = new URL(req.url);
  const weekParam = url.searchParams.get('weekKey');
  const activeWeek = weekParam && WEEK_KEY_RE.test(weekParam) ? weekParam : getSydneyWeekKey(now);

  if (req.method === 'GET') {
    const blob = (await store.get(`${CROSS_HOST_WEEKLY_PREFIX}${activeWeek}.json`, { type: 'json' })) as CrossHostWeeklyBlob | null;
    const payload: CrossHostWeeklyBlob = {
      weekKey: activeWeek,
      standings: Array.isArray(blob?.standings) ? blob.standings : [],
    };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  if (req.method === 'POST') {
    let parsed: unknown;
    try {
      parsed = await req.json();
    } catch {
      return new Response(JSON.stringify({ error: 'invalid_json' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }

    const validated = validateWeeklySubmission(parsed, now);
    if (!validated.ok) {
      return new Response(JSON.stringify({ error: validated.error }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }

    const key = `${CROSS_HOST_WEEKLY_PREFIX}${validated.standing.weekKey}.json`;
    const existing = (await store.get(key, { type: 'json' })) as CrossHostWeeklyBlob | null;
    const list = Array.isArray(existing?.standings) ? [...existing.standings] : [];
    const idx = list.findIndex((row) => row.serverCode === validated.standing.serverCode);
    if (idx >= 0) {
      list[idx] = validated.standing;
    } else {
      list.push(validated.standing);
    }

    list.sort((a, b) => b.score - a.score || b.wins - a.wins || a.serverCode.localeCompare(b.serverCode));
    const capped = list.slice(0, MAX_WEEKLY_SERVERS);
    await store.setJSON(key, { weekKey: validated.standing.weekKey, standings: capped });

    return new Response(JSON.stringify({ ok: true, weekKey: validated.standing.weekKey }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }

  return new Response(JSON.stringify({ error: 'method-not-allowed' }), {
    status: 405,
    headers: { 'Content-Type': 'application/json', Allow: 'GET, POST' },
  });
}
