// Per-Server Encyclopedia of Items, Monsters, and Maps (EN + VI, display-only).
import type { Store } from './hub.mts';

export const ENCYCLOPEDIA_PREFIX = 'encyclopedia/';
const VALID_SEASONS = new Set(['s6', 's9', 'arena', 'classic'] as const);
export type EncyclopediaSeason = 's6' | 's9' | 'arena' | 'classic';

export interface EncyclopediaItemEntry {
  id: string;
  nameEn: string;
  nameVi: string;
  category: string;
  levelReq?: number;
  dropFrom?: string;
}

export interface EncyclopediaMonsterEntry {
  id: number;
  nameEn: string;
  nameVi: string;
  level: number;
  hp: number;
  mapId: number;
  drops?: string[];
}

export interface EncyclopediaMapEntry {
  id: number;
  nameEn: string;
  nameVi: string;
  minLevel: number;
  safezone?: boolean;
}

export interface ServerEncyclopediaRecord {
  schemaVersion: 1;
  serverCode: string;
  serverName: string;
  season: EncyclopediaSeason;
  items: EncyclopediaItemEntry[];
  monsters: EncyclopediaMonsterEntry[];
  maps: EncyclopediaMapEntry[];
  updatedAtUtc: string;
}

const cleanStr = (v: unknown, max: number) =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';

const cleanNum = (v: unknown, min = 0, max = 10_000_000): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.floor(v))) : min;

export function normalizeEncyclopediaPayload(
  serverCode: string,
  body: Record<string, unknown>,
  now = new Date(),
): { ok: true; record: ServerEncyclopediaRecord } | { ok: false; error: string } {
  const season = typeof body.season === 'string' && VALID_SEASONS.has(body.season as EncyclopediaSeason)
    ? (body.season as EncyclopediaSeason)
    : null;
  if (!season) return { ok: false, error: 'invalid_season' };

  const serverName = cleanStr(body.serverName, 64) || serverCode;
  const rawItems = Array.isArray(body.items) ? body.items.slice(0, 500) : [];
  const rawMonsters = Array.isArray(body.monsters) ? body.monsters.slice(0, 500) : [];
  const rawMaps = Array.isArray(body.maps) ? body.maps.slice(0, 200) : [];

  const items: EncyclopediaItemEntry[] = [];
  for (const r of rawItems) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const id = cleanStr(o.id, 32);
    const nameEn = cleanStr(o.nameEn, 64);
    const nameVi = cleanStr(o.nameVi, 64) || nameEn;
    if (!id || !nameEn) continue;
    items.push({
      id,
      nameEn,
      nameVi,
      category: cleanStr(o.category, 32) || 'general',
      ...(o.levelReq !== undefined ? { levelReq: cleanNum(o.levelReq, 0, 1000) } : {}),
      ...(o.dropFrom !== undefined ? { dropFrom: cleanStr(o.dropFrom, 64) } : {}),
    });
  }

  const monsters: EncyclopediaMonsterEntry[] = [];
  for (const r of rawMonsters) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const nameEn = cleanStr(o.nameEn, 64);
    const nameVi = cleanStr(o.nameVi, 64) || nameEn;
    if (!nameEn) continue;
    monsters.push({
      id: cleanNum(o.id, 0, 65535),
      nameEn,
      nameVi,
      level: cleanNum(o.level, 1, 1000),
      hp: cleanNum(o.hp, 1),
      mapId: cleanNum(o.mapId, 0, 255),
      ...(Array.isArray(o.drops)
        ? { drops: o.drops.filter((d): d is string => typeof d === 'string').map((d) => cleanStr(d, 48)).filter(Boolean).slice(0, 16) }
        : {}),
    });
  }

  const maps: EncyclopediaMapEntry[] = [];
  for (const r of rawMaps) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const nameEn = cleanStr(o.nameEn, 64);
    const nameVi = cleanStr(o.nameVi, 64) || nameEn;
    if (!nameEn) continue;
    maps.push({
      id: cleanNum(o.id, 0, 255),
      nameEn,
      nameVi,
      minLevel: cleanNum(o.minLevel, 0, 1000),
      ...(typeof o.safezone === 'boolean' ? { safezone: o.safezone } : {}),
    });
  }

  return {
    ok: true,
    record: {
      schemaVersion: 1,
      serverCode,
      serverName,
      season,
      items,
      monsters,
      maps,
      updatedAtUtc: now.toISOString(),
    },
  };
}

export async function readServerEncyclopedia(store: Store, serverCode: string): Promise<ServerEncyclopediaRecord | null> {
  return (await store.get(`${ENCYCLOPEDIA_PREFIX}${serverCode}`, { type: 'json' }).catch(() => null)) as ServerEncyclopediaRecord | null;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderEncyclopediaHtml(rec: ServerEncyclopediaRecord): string {
  const mapRows = rec.maps.map((m) => `<li>#${m.id} ${esc(m.nameEn)} / ${esc(m.nameVi)} (Lv ${m.minLevel})</li>`).join('');
  const monsterRows = rec.monsters.map((m) => `<li>#${m.id} ${esc(m.nameEn)} / ${esc(m.nameVi)} (Lv ${m.level}, HP ${m.hp})</li>`).join('');
  const itemRows = rec.items.map((i) => `<li>${esc(i.nameEn)} / ${esc(i.nameVi)} [${esc(i.category)}]</li>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(rec.serverName)} — Encyclopedia / Bách khoa</title>
</head>
<body>
  <main style="max-width:760px;margin:24px auto;padding:16px;font-family:system-ui,sans-serif">
    <h1>${esc(rec.serverName)} (${esc(rec.season)})</h1>
    <section><h2>Maps / Bản đồ (${rec.maps.length})</h2><ul>${mapRows}</ul></section>
    <section><h2>Monsters / Quái vật (${rec.monsters.length})</h2><ul>${monsterRows}</ul></section>
    <section><h2>Items / Vật phẩm (${rec.items.length})</h2><ul>${itemRows}</ul></section>
  </main>
</body>
</html>`;
}
