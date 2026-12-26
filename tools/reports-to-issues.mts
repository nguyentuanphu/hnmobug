// Reports -> GitHub issues, run once a day from the private repository via GitHub Actions OIDC.
// Reads pending reports on the hub (HUB_URL/api/reports) and files one issue per bug under the `bug-report` label:
//   - a new bug creates an issue (labels `bug-report`, `bug`, `area:<kind>`, `licensed` or `no-licence`);
//   - another report of the same bug adds a comment, updates the "seen" count, and reopens the issue if closed;
//   - each run (or --summary) updates "Daily summary" (`bug-report`, `hnmo-summary`).
// Stranger-supplied text is rendered strictly as plain data with @mentions neutralized and zero shell execution.
// Tracks per-report id markers inside both issue bodies and comments so interrupted runs never double-file.
import { createHash } from 'node:crypto';
import { sydneyDay, sydneyTime } from '../netlify/lib/day.mts';
import type { Stored } from '../netlify/lib/report.mts';

export type Pending = Stored & { key: string };
export interface Seen { n: number; servers: string[]; versions: string[]; last: string }
interface Issue { number: number; title: string; body: string | null; state: string; labels: { name: string }[]; updated_at: string; pull_request?: unknown }
interface IssueComment { id?: number; body?: string | null }

const REPORT_LABEL = 'bug-report';
const MAX_TRACKED_REPORT_IDS = 200;
const CONTROL_AND_BIDI_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069]/g;

export const stripUnsafe = (s: string): string => String(s ?? '').replace(/\r/g, '').replace(CONTROL_AND_BIDI_RE, '');
// Defuse every @ (including @user, @org/team) with a zero-width space after control/bidi stripping so nobody is notified.
export const noMention = (s: string): string => stripUnsafe(s).replace(/@/g, '@\u200b');
export const inlinePlain = (s: string, max = 300): string =>
  noMention(s)
    .replace(/\s+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/`/g, "'")
    .replace(/\[/g, '\\[')
    .replace(/]/g, '\\]')
    .trim()
    .slice(0, max);
export const fencePlain = (s: string): string => noMention(s).replace(/```/g, "'''");

export const normalize = (text: string): string => stripUnsafe(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 300);
export const bugKey = (category: string, text: string): string => createHash('sha1').update(`${category}|${normalize(text)}`).digest('hex').slice(0, 16);
export const reportMarkerId = (pendingKey: string): string => createHash('sha256').update(pendingKey, 'utf8').digest('hex').slice(0, 24);
export const serverName = (r: Stored): string => r.licensee ? inlinePlain(r.licensee, 80) : `unlicensed ${inlinePlain(r.machine.slice(0, 6), 12)}`;

export function readSeen(body: string | null): Seen | null {
  const m = /<!-- hnmo-seen:(.*?) -->/.exec(body ?? '');
  try { return m ? JSON.parse(m[1]) as Seen : null; } catch { return null; }
}

export function readReportIds(body: string | null): string[] {
  const ids: string[] = [];
  const list = /<!-- hnmo-report-ids:([0-9a-f,]*) -->/.exec(body ?? '');
  if (list && list[1]) {
    for (const part of list[1].split(',')) if (/^[0-9a-f]{16,64}$/.test(part) && !ids.includes(part)) ids.push(part);
  }
  const single = /<!-- hnmo-report-id:([0-9a-f]{16,64}) -->/g;
  for (const m of (body ?? '').matchAll(single)) {
    if (!ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

export const hasReportId = (body: string | null | undefined, rid: string): boolean => readReportIds(body ?? null).includes(rid);

export function addSeen(seen: Seen | null, r: Stored): Seen {
  const next: Seen = seen ? { ...seen, servers: [...seen.servers], versions: [...seen.versions] } : { n: 0, servers: [], versions: [], last: '' };
  next.n += 1;
  const name = serverName(r);
  if (!next.servers.includes(name)) next.servers.push(name);
  const ver = inlinePlain(r.version || '', 40);
  if (ver && !next.versions.includes(ver)) next.versions.push(ver);
  next.last = r.receivedAt;
  return next;
}

export const seenLine = (s: Seen): string =>
  inlinePlain(`Seen ${s.n} time${s.n === 1 ? '' : 's'} on ${s.servers.length} server${s.servers.length === 1 ? '' : 's'} (${s.servers.join(', ')}); versions ${s.versions.join(', ') || 'unknown'}; last ${sydneyTime(new Date(s.last))}.`, 800);

export function reportDetails(r: Stored): string {
  const b = r.bug;
  const lines = [
    `- Server: ${serverName(r)}${r.licenceProblem ? ` (licence ${inlinePlain(r.licenceProblem, 40)})` : ''} · ${inlinePlain(b.server || '?', 80)} · version ${inlinePlain(r.version || '?', 40)}`,
    b.place ? `- Place: ${inlinePlain(b.place, 120)}` : '',
    b.character ? `- Character: ${inlinePlain(b.character, 80)}` : '',
    `- Report ${inlinePlain(b.id || '?', 64)} sent ${inlinePlain(b.created || '?', 64)}; received ${sydneyTime(new Date(r.receivedAt))}; owner's status: ${inlinePlain(b.status || 'New', 40)}`,
    b.reply ? `- Server owner's answer:\n\n\`\`\`text\n${fencePlain(b.reply)}\n\`\`\`` : '',
    b.info ? `\nDetails added automatically:\n\n\`\`\`text\n${fencePlain(b.info)}\n\`\`\`` : '',
  ].filter(Boolean);
  return lines.join('\n');
}

export function bugIssue(r: Stored, key: string, seen: Seen, rid = ''): { title: string; body: string; labels: string[] } {
  const b = r.bug;
  const cat = inlinePlain(b.category || 'other', 32) || 'other';
  const first = inlinePlain(b.text.split('\n')[0] ?? '', 80);
  return {
    title: `[${cat}] ${first}`,
    body: [
      `<!-- hnmo-key:${key} -->`,
      ...(rid ? [`<!-- hnmo-report-ids:${rid} -->`] : []),
      `<!-- hnmo-seen:${JSON.stringify(seen)} -->`,
      `**Bug report** (${cat})`, '', `<!-- count -->${seenLine(seen)}<!-- /count -->`, '',
      '```text',
      fencePlain(b.text),
      '```',
      '',
      reportDetails(r),
    ].join('\n'),
    labels: [REPORT_LABEL, 'bug', `area:${b.category}`, r.licensee ? 'licensed' : 'no-licence'],
  };
}

export function repeatCommentBody(r: Stored, reopened: boolean, rid: string): string {
  return [
    `<!-- hnmo-report-id:${rid} -->`,
    `Seen again${reopened ? ' (opened again)' : ''}:`,
    '',
    '```text',
    fencePlain(r.bug.text),
    '```',
    '',
    reportDetails(r),
  ].join('\n');
}

export function withSeen(body: string, seen: Seen, rid = ''): string {
  const ids = rid ? [...readReportIds(body).filter((id) => id !== rid), rid].slice(-MAX_TRACKED_REPORT_IDS) : readReportIds(body);
  const marker = ids.length ? `<!-- hnmo-report-ids:${ids.join(',')} -->` : '';
  let out = body
    .replace(/<!-- hnmo-seen:.*? -->/, `<!-- hnmo-seen:${JSON.stringify(seen)} -->`)
    .replace(/<!-- count -->.*?<!-- \/count -->/, `<!-- count -->${seenLine(seen)}<!-- /count -->`);
  if (marker) {
    if (/<!-- hnmo-report-ids:[0-9a-f,]* -->/.test(out)) {
      out = out.replace(/<!-- hnmo-report-ids:[0-9a-f,]* -->/, marker);
    } else {
      out = `${marker}\n${out}`;
    }
  }
  return out;
}

export function summaryBody(issues: Issue[], day: string, now: Date): string {
  const open = issues.filter((i) => i.state === 'open' && !i.pull_request && i.labels.some((l) => l.name === 'bug'));
  const areas = new Map<string, number>();
  for (const i of open) for (const l of i.labels) if (l.name.startsWith('area:')) areas.set(l.name.slice(5), (areas.get(l.name.slice(5)) ?? 0) + 1);
  const dayAgo = now.getTime() - 24 * 3600 * 1000;
  const recent = issues.filter((i) => !i.pull_request && Date.parse(i.updated_at) >= dayAgo && i.labels.some((l) => l.name === 'bug'));
  return [
    `<!-- hnmo-summary-day:${day} -->`, `**Daily summary** ${day} (updated ${sydneyTime(now)})`, '',
    `Open bugs: ${open.length}${areas.size ? ' (' + [...areas].map(([a, n]) => `${inlinePlain(a, 32)} ${n}`).join(', ') + ')' : ''}`, '',
    `New or seen again in the last 24 hours (${recent.length}):`,
    ...recent.slice(0, 50).map((i) => `- #${i.number} ${inlinePlain(i.title, 120)}`),
  ].join('\n');
}

export async function fetchGithubOidcToken(
  audience: string,
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch,
): Promise<string> {
  const reqUrl = (env.ACTIONS_ID_TOKEN_REQUEST_URL || '').trim();
  const reqToken = (env.ACTIONS_ID_TOKEN_REQUEST_TOKEN || '').trim();
  if (!reqUrl || !reqToken) throw new Error('OIDC token request env vars missing');
  const sep = reqUrl.includes('?') ? '&' : '?';
  const url = `${reqUrl}${sep}audience=${encodeURIComponent(audience)}`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${reqToken}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`OIDC request failed: ${res.status}`);
  const data = (await res.json()) as { value?: unknown };
  if (typeof data.value !== 'string' || !data.value) throw new Error('OIDC response missing token value');
  return data.value;
}

export interface RunDeps {
  env?: Record<string, string | undefined>;
  argv?: string[];
  fetchImpl?: typeof fetch;
  now?: () => Date;
  log?: (msg: string) => void;
}

export async function runReportsToIssues(deps: RunDeps = {}): Promise<{ filed: number; acked: number }> {
  const env = deps.env ?? process.env;
  const argv = deps.argv ?? process.argv;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowFn = deps.now ?? (() => new Date());
  const log = deps.log ?? ((m: string) => console.log(m));
  const DRY = argv.includes('--dry');

  const HUB = (env.HUB_URL || '').replace(/\/$/, '');
  const KEY = env.HUB_KEY || '';
  const hasOidc = Boolean((env.ACTIONS_ID_TOKEN_REQUEST_URL || '').trim() && (env.ACTIONS_ID_TOKEN_REQUEST_TOKEN || '').trim());
  const GH = env.GITHUB_TOKEN || '';
  const REPO = env.GITHUB_REPOSITORY || '';

  if (!HUB || (!hasOidc && !KEY) || !GH || !REPO) {
    log('HUB_URL, OIDC (or HUB_KEY), GITHUB_TOKEN and GITHUB_REPOSITORY are needed; nothing done.');
    return { filed: 0, acked: 0 };
  }

  const audience = new URL(HUB).origin;
  // Always request a fresh single-use OIDC JWT per Hub HTTP request to satisfy jti replay protection.
  const hubHeaders = async (extra: Record<string, string> = {}): Promise<Record<string, string>> => {
    if (hasOidc) {
      const jwt = await fetchGithubOidcToken(audience, env, fetchImpl);
      return { Authorization: `Bearer ${jwt}`, ...extra };
    }
    return { 'X-Hub-Key': KEY, ...extra };
  };

  const gh = async <T,>(path: string, method = 'GET', body?: unknown): Promise<T> => {
    if (DRY && method !== 'GET') {
      log(`[dry] ${method} ${path}`);
      return {} as T;
    }
    const r = await fetchImpl(`https://api.github.com/repos/${REPO}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${GH}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) throw new Error(`GitHub ${r.status} for ${method} ${path}: ${await r.text()}`);
    return (r.status === 204 ? {} : await r.json()) as T;
  };

  for (const [name, color] of [
    [REPORT_LABEL, '5319e7'],
    ['bug', 'd73a4a'],
    ['licensed', 'c5def5'],
    ['no-licence', 'fef2c0'],
    ['hnmo-summary', 'bfdadc'],
    ...['display', 'skill', 'item', 'quest', 'connection', 'other'].map((a) => [`area:${a}`, 'ededed'] as [string, string]),
  ]) {
    await gh(`labels/${encodeURIComponent(name)}`).catch(() => gh('labels', 'POST', { name, color }).catch(() => undefined));
  }

  const issues: Issue[] = [];
  for (let page = 1; ; page++) {
    const batch = await gh<Issue[]>(`issues?labels=${REPORT_LABEL}&state=all&per_page=100&page=${page}`);
    issues.push(...batch);
    if (batch.length < 100) break;
  }
  const byKey = new Map<string, Issue>();
  for (const i of issues) {
    const m = /<!-- hnmo-key:([0-9a-f]+) -->/.exec(i.body ?? '');
    if (m) byKey.set(m[1], i);
  }

  const commentsByIssue = new Map<number, IssueComment[]>();
  const getIssueComments = async (issueNumber: number): Promise<IssueComment[]> => {
    const cached = commentsByIssue.get(issueNumber);
    if (cached) return cached;
    const all: IssueComment[] = [];
    for (let page = 1; ; page++) {
      const batch = await gh<IssueComment[]>(`issues/${issueNumber}/comments?per_page=100&page=${page}`);
      all.push(...batch);
      if (batch.length < 100) break;
    }
    commentsByIssue.set(issueNumber, all);
    return all;
  };

  const hub = await fetchImpl(`${HUB}/api/reports`, { headers: await hubHeaders() });
  if (!hub.ok) throw new Error(`hub ${hub.status}`);
  const { reports } = await hub.json() as { reports: Pending[] };
  const done: string[] = [];

  for (const r of reports) {
    const rid = reportMarkerId(r.key);
    if (r.bug) {
      const key = bugKey(r.bug.category, r.bug.text);
      const existing = byKey.get(key);
      if (existing) {
        if (hasReportId(existing.body, rid)) {
          // Already filed and recorded on this issue (e.g. previous run crashed before POST /api/reports).
          done.push(r.key);
          continue;
        }
        const comments = existing.number > 0 ? await getIssueComments(existing.number) : [];
        const commentExists = comments.some((c) => hasReportId(c.body, rid));
        const reopened = existing.state === 'closed';
        if (!commentExists) {
          const commentBody = repeatCommentBody(r, reopened, rid);
          await gh(`issues/${existing.number}/comments`, 'POST', { body: commentBody });
          comments.push({ body: commentBody });
        }
        const seen = addSeen(readSeen(existing.body), r);
        const nextBody = withSeen(existing.body ?? '', seen, rid);
        await gh(`issues/${existing.number}`, 'PATCH', {
          body: nextBody,
          ...(reopened ? { state: 'open' } : {}),
        });
        existing.body = nextBody;
        existing.state = 'open';
        existing.updated_at = nowFn().toISOString();
      } else {
        const issue = bugIssue(r, key, addSeen(null, r), rid);
        const made = await gh<Issue>('issues', 'POST', issue);
        const created: Issue = {
          number: made.number ?? 0,
          title: issue.title,
          body: issue.body,
          state: 'open',
          labels: issue.labels.map((name) => ({ name })),
          updated_at: nowFn().toISOString(),
        };
        byKey.set(key, created);
        issues.push(created);
      }
    }
    done.push(r.key);
  }

  let acked = 0;
  if (done.length && !DRY) {
    const ack = await fetchImpl(`${HUB}/api/reports`, {
      method: 'POST',
      headers: await hubHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ done }),
    });
    if (!ack.ok) throw new Error(`hub ${ack.status} marking done`);
    acked = done.length;
  }
  log(`${reports.length} reports filed.`);

  const now = nowFn();
  const summary = issues.find((i) => i.labels.some((l) => l.name === 'hnmo-summary'));
  const body = summaryBody(issues, sydneyDay(now), now);
  if (summary) await gh(`issues/${summary.number}`, 'PATCH', { body, state: 'open' });
  else await gh('issues', 'POST', { title: 'Daily summary', body, labels: [REPORT_LABEL, 'hnmo-summary'] });
  log('Daily summary updated.');

  return { filed: reports.length, acked };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runReportsToIssues().catch((error) => { console.error(error); process.exit(1); });
}
