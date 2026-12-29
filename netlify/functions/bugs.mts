// POST /api/bugs: the bug reports a host forwarded, on their own instead of waiting for the weekly report (owner,
// 10 Dec 2026). One send per server folder every few hours and a cap a day per computer, both set by the developer in
// the console; bugs over the cap are left for the next day (the answer says how many were taken). They wait for the
// daily GitHub Action like the weekly report's bugs. Never player accounts, e-mails or IPs.
import { randomUUID } from 'node:crypto';
import { checkLicence } from '../lib/license.mts';
import { cleanBug, cleanMachine, type Bug, type Stored } from '../lib/report.mts';
import { lastSentKey, readReportSettings } from '../lib/report-settings.mts';
import { sydneyDay } from '../lib/day.mts';
import { cleanFolder } from '../lib/limits.mts';
import { clientIp, countOnce, hub, ipHash, json, licenceKeys, methodNotAllowed, requireJsonContentType, type HostRecord } from '../lib/hub.mts';

const HOUR = 3600 * 1000;

export default async (req: Request, context: { ip?: string }) => {
  if (req.method !== 'POST') return methodNotAllowed('POST', 'POST only');
  const ctErr = requireJsonContentType(req);
  if (ctErr) return ctErr;
  const raw = await req.text();
  if (raw.length > 300_000) return json({ error: 'too big' }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: 'not JSON' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'not a bug report' }, 400);
  const machine = cleanMachine(body.machine);
  if (!machine || !Array.isArray(body.bugs)) return json({ error: 'not a bug report' }, 400);

  const store = hub();
  const reports = await readReportSettings(store);
  const now = new Date();
  const today = sydneyDay(now);
  const folder = cleanFolder(body.folder);
  const sentKey = lastSentKey('bugs', machine, folder);
  // A 1.0.6 server's folder id no longer hashes the path; its gap goes on from the id it had up to 1.0.5 (legacyFolder).
  const legacyFolder = folder ? cleanFolder(body.legacyFolder) : '';
  const legacySentKey = legacyFolder && legacyFolder !== folder ? lastSentKey('bugs', machine, legacyFolder) : '';
  const lastSent = ((await store.get(sentKey, { type: 'text' })) as string | null)
    ?? (legacySentKey ? (await store.get(legacySentKey, { type: 'text' })) as string | null : null);
  if (lastSent && now.getTime() - Date.parse(lastSent) < reports.bugHours * HOUR) {
    return json({ error: 'too soon', next: new Date(Date.parse(lastSent) + reports.bugHours * HOUR).toISOString(), reports }, 429);
  }
  // Many servers behind one connection are fine; a flood from one is not.
  if (!(await countOnce(store, `limits/${today}/bugs/ip-${ipHash(clientIp(req, context) || 'unknown')}`, 50))) return json({ error: 'limit', reports }, 429);

  const dayKey = `limits/${today}/bugs/m-${machine}`;
  const usedToday = Number((await store.get(dayKey)) ?? 0);
  const room = Math.max(0, reports.bugsPerDay - usedToday);
  const bugs = body.bugs.slice(0, 200).map(cleanBug).filter((x): x is Bug => x !== null).slice(0, room);
  const version = typeof body.version === 'string' ? body.version.slice(0, 40) : '';
  const keys = await licenceKeys(store);
  const licence = checkLicence(body.licence ?? null, today, keys);
  const host = (await store.get(`hosts/${machine}`, { type: 'json' })) as HostRecord | null;
  for (const bug of bugs) {
    const stored: Stored = { kind: 'bug', receivedAt: now.toISOString(), machine, version, licensee: licence.valid ? licence.licensee : null, licenceProblem: host?.licenceProblem ?? null, bug };
    await store.setJSON(`pending/${now.toISOString()}-${randomUUID().slice(0, 8)}`, stored);
  }
  if (bugs.length) await store.set(dayKey, String(usedToday + bugs.length));
  if (host && bugs.length) await store.setJSON(`hosts/${machine}`, { ...host, bugsSent: (host.bugsSent ?? 0) + bugs.length });
  await store.set(sentKey, now.toISOString());
  if (legacySentKey) await store.delete(legacySentKey);
  return json({ ok: true, bugs: bugs.length, left: Math.max(0, reports.bugsPerDay - usedToday - bugs.length), reports, next: new Date(now.getTime() + reports.bugHours * HOUR).toISOString() });
};

export const config = { path: '/api/bugs' };
