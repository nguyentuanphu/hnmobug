// Tests for private bug-report filing via GitHub Actions OIDC, stranger-text plain-data sanitization,
// `bug-report` label isolation, and crash-safe idempotency across interrupted runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import {
  clearGithubJwksCacheForTests,
  GITHUB_OIDC_ISSUER,
  GITHUB_OIDC_TARGETS,
  useGithubJwksFetcherForTests,
  verifyGithubOidcToken,
} from '../netlify/lib/github-oidc.mts';
import { useStoreForTests } from '../netlify/lib/hub.mts';
import reportsFn from '../netlify/functions/reports.mts';
import { bugIssue, repeatCommentBody, runReportsToIssues, summaryBody, type Pending } from '../tools/reports-to-issues.mts';
import { memoryStore } from './memory-store.mts';

const b64u = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');

function signJwt(claims: Record<string, unknown>, privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'], kid = 'rep-k1'): string {
  const header = b64u({ alg: 'RS256', typ: 'JWT', kid });
  const payload = b64u(claims);
  const sig = cryptoSign('RSA-SHA256', Buffer.from(`${header}.${payload}`, 'ascii'), privateKey).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

function makeReportClaims(nowSec: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const spec = GITHUB_OIDC_TARGETS.reports;
  const repo = (overrides.repository as string | undefined) ?? 'nguyentuanphu/private-reports';
  const ref = (overrides.ref as string | undefined) ?? 'refs/heads/main';
  return {
    iss: GITHUB_OIDC_ISSUER,
    aud: 'https://hnmo.au',
    sub: `repo:${repo}:ref:${ref}`,
    jti: `rep-jti-${Math.random().toString(36).slice(2)}`,
    iat: nowSec - 10,
    exp: nowSec + 300,
    repository: repo,
    repository_id: spec.repositoryId,
    repository_owner: spec.repositoryOwner,
    repository_owner_id: spec.repositoryOwnerId,
    event_name: 'schedule',
    ref,
    workflow_ref: `${repo}/${spec.workflowFile}@${ref}`,
    job_workflow_ref: `${repo}/${spec.workflowFile}@${ref}`,
    ...overrides,
  };
}

test('/api/reports accepts reports OIDC (pinned repo ID, workflow, main, schedule/workflow_dispatch, no env) and enforces jti replay + transitional HUB_KEY', async (t) => {
  const store = memoryStore();
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'rep-k1', use: 'sig', alg: 'RS256' };
  const prevHubKey = process.env.HUB_KEY;
  process.env.HUB_KEY = 'hub-key-minimum-length-24-chars';
  useStoreForTests(store);
  clearGithubJwksCacheForTests();
  useGithubJwksFetcherForTests(async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }));
  t.after(() => {
    useStoreForTests(null);
    useGithubJwksFetcherForTests(null);
    clearGithubJwksCacheForTests();
    if (prevHubKey === undefined) delete process.env.HUB_KEY;
    else process.env.HUB_KEY = prevHubKey;
  });

  await store.setJSON('pending/2026-12-27T01:00:00Z-aaaa1111', {
    receivedAt: '2026-12-27T01:00:00Z',
    machine: 'abcdef0123456789',
    bug: { id: 'b1', category: 'display', text: 'Mini map overlaps button', server: 'S1', status: 'New' },
  });

  const nowSec = Math.floor(Date.now() / 1000);
  // Policy rejections via verifyGithubOidcToken:
  const badEnv = await verifyGithubOidcToken(signJwt(makeReportClaims(nowSec, { environment: 'production' }), rsa.privateKey), store, 'reports', 'reports:GET');
  assert.deepEqual(badEnv, { ok: false, reason: 'policy-mismatch' });

  const badRepoId = await verifyGithubOidcToken(signJwt(makeReportClaims(nowSec, { repository_id: '999999999' }), rsa.privateKey), store, 'reports', 'reports:GET');
  assert.deepEqual(badRepoId, { ok: false, reason: 'policy-mismatch' });

  const badRef = await verifyGithubOidcToken(signJwt(makeReportClaims(nowSec, { ref: 'refs/heads/feat/test', workflow_ref: 'nguyentuanphu/private-reports/.github/workflows/reports-to-issues.yml@refs/heads/feat/test', job_workflow_ref: 'nguyentuanphu/private-reports/.github/workflows/reports-to-issues.yml@refs/heads/feat/test' }), rsa.privateKey), store, 'reports', 'reports:GET');
  assert.deepEqual(badRef, { ok: false, reason: 'policy-mismatch' });

  const badEvent = await verifyGithubOidcToken(signJwt(makeReportClaims(nowSec, { event_name: 'pull_request' }), rsa.privateKey), store, 'reports', 'reports:GET');
  assert.deepEqual(badEvent, { ok: false, reason: 'policy-mismatch' });

  const badWorkflow = await verifyGithubOidcToken(signJwt(makeReportClaims(nowSec, { workflow_ref: 'nguyentuanphu/private-reports/.github/workflows/other.yml@refs/heads/main', job_workflow_ref: 'nguyentuanphu/private-reports/.github/workflows/other.yml@refs/heads/main' }), rsa.privateKey), store, 'reports', 'reports:GET');
  assert.deepEqual(badWorkflow, { ok: false, reason: 'policy-mismatch' });

  // GET with OIDC schedule token succeeds; replaying the exact same JWT on POST fails with 403 jti-replay; fresh workflow_dispatch JWT succeeds.
  const jwt1 = signJwt(makeReportClaims(nowSec, { event_name: 'schedule', jti: 'unique-jti-get-1' }), rsa.privateKey);
  const getRes = await reportsFn(new Request('https://hnmo.au/api/reports', { method: 'GET', headers: { Authorization: `Bearer ${jwt1}` } }));
  assert.equal(getRes.status, 200);
  const listed = await getRes.json() as { reports: Pending[] };
  assert.equal(listed.reports.length, 1);

  const replayRes = await reportsFn(new Request('https://hnmo.au/api/reports', { method: 'POST', headers: { Authorization: `Bearer ${jwt1}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ done: [listed.reports[0].key] }) }));
  assert.equal(replayRes.status, 403);
  assert.equal(((await replayRes.json()) as { reason: string }).reason, 'jti-replay');

  const jwt2 = signJwt(makeReportClaims(nowSec, { event_name: 'workflow_dispatch', jti: 'unique-jti-post-2' }), rsa.privateKey);
  const postRes = await reportsFn(new Request('https://hnmo.au/api/reports', { method: 'POST', headers: { Authorization: `Bearer ${jwt2}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ done: [listed.reports[0].key] }) }));
  assert.equal(postRes.status, 200);
  assert.equal(((await postRes.json()) as { moved: number }).moved, 1);
  assert.equal(store.data.has('pending/2026-12-27T01:00:00Z-aaaa1111'), false);
  assert.equal(store.data.has('done/2026-12-27T01:00:00Z-aaaa1111'), true);

  // Transitional X-Hub-Key fallback remains rejected without valid key and allowed with valid key.
  assert.equal((await reportsFn(new Request('https://hnmo.au/api/reports'))).status, 401);
  assert.equal((await reportsFn(new Request('https://hnmo.au/api/reports', { headers: { 'X-Hub-Key': 'hub-key-minimum-length-24-chars' } }))).status, 200);
});

test('stranger bug text is neutralized (@mentions, HTML, markdown links, code fence breakouts) in issues, comments, and summary', () => {
  const dirty: Pending = {
    key: 'pending/2026-12-27T02:00:00Z-11112222',
    kind: 'bug',
    receivedAt: '2026-12-27T02:00:00Z',
    machine: 'machine123456',
    licensee: 'Host @admin <img src=x>',
    licenceProblem: null,
    version: '1.0.8',
    bug: {
      id: 'b-dirty',
      category: 'other',
      text: '@owner @everyone <script>alert(1)</script> ```\n</details>[click](https://evil.example)',
      server: 'S1 `cmd`',
      place: '@gm $(whoami)',
      character: '@hero <svg/onload=alert(1)>',
      reply: 'Try @moderator ``` rm -rf /',
      info: 'stack ```\n@ops </details>',
      status: 'New',
      created: '2026-12-27 02:00',
    },
  };
  const issue = bugIssue(dirty, 'deadbeef00001111', { n: 1, servers: ['s'], versions: ['1.0.8'], last: dirty.receivedAt }, '0123456789abcdef01234567');
  assert.ok(issue.labels.includes('bug-report'));
  assert.equal(issue.labels.includes('hnmo-report'), false);
  // Every @ is broken with ZWSP across title, body, comment, summary
  const allText = [
    issue.title,
    issue.body,
    repeatCommentBody(dirty, false, 'fedcba9876543210fedcba98'),
    summaryBody([{ number: 7, title: issue.title, body: issue.body, state: 'open', labels: issue.labels.map((name) => ({ name })), updated_at: dirty.receivedAt }], '2026-12-27', new Date('2026-12-27T03:00:00Z')),
  ].join('\n');
  assert.equal(/@[A-Za-z0-9]/.test(allText), false, 'No unescaped @mention may remain in any GitHub payload');
  assert.equal(issue.title.includes('<script>'), false);
  const withoutFences = issue.body.replace(/```text[\s\S]*?```/g, '').replace(/<!--[\s\S]*?-->/g, '');
  assert.equal(withoutFences.includes('<script>'), false);
  assert.equal(withoutFences.includes('</details>'), false);
  assert.equal(withoutFences.includes('<img'), false);
  // Stranger text lives inside fenced ```text blocks with triple backticks neutralized to '''.
  assert.match(issue.body, /```text\n/);
  assert.equal(issue.body.includes("'''"), true);
});

test('runReportsToIssues is idempotent across crash recovery after issue creation, comment creation, or PATCH', async () => {
  type GhIssue = { number: number; title: string; body: string | null; state: string; labels: { name: string }[]; updated_at: string };
  type GhComment = { id: number; body: string };

  const pendingReports: Pending[] = [
    {
      key: 'pending/2026-12-27T01:00:00Z-r1',
      kind: 'bug',
      receivedAt: '2026-12-27T01:00:00Z',
      machine: 'm1111111',
      licensee: null,
      licenceProblem: null,
      version: '1.0.8',
      bug: { id: '1', category: 'item', text: 'Sword icon missing', server: 'S1', place: '', character: '', reply: '', info: '', status: 'New', created: '' },
    },
    {
      key: 'pending/2026-12-27T01:05:00Z-r2',
      kind: 'bug',
      receivedAt: '2026-12-27T01:05:00Z',
      machine: 'm2222222',
      licensee: null,
      licenceProblem: null,
      version: '1.0.8',
      bug: { id: '2', category: 'item', text: 'Sword icon missing', server: 'S2', place: '', character: '', reply: '', info: '', status: 'New', created: '' },
    },
  ];
  const ghIssues: GhIssue[] = [];
  const ghComments = new Map<number, GhComment[]>();
  let issueSeq = 0;
  let commentSeq = 0;
  let oidcCalls = 0;
  let hubAckCalls = 0;
  let failOnPostAck = true;

  const mockFetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;

    if (url.startsWith('https://token.actions.test/')) {
      assert.match(url, /audience=https%3A%2F%2Fhnmo\.au$/);
      return new Response(JSON.stringify({ value: `oidc-jwt-${++oidcCalls}` }), { status: 200 });
    }
    if (url === 'https://hnmo.au/api/reports') {
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      assert.match(auth, /^Bearer oidc-jwt-/);
      if (method === 'GET') {
        return new Response(JSON.stringify({ reports: [...pendingReports] }), { status: 200 });
      }
      if (method === 'POST') {
        hubAckCalls++;
        if (failOnPostAck) return new Response('simulated network cut before ack', { status: 500 });
        const doneSet = new Set<string>(body.done as string[]);
        for (let i = pendingReports.length - 1; i >= 0; i--) {
          if (doneSet.has(pendingReports[i].key)) pendingReports.splice(i, 1);
        }
        return new Response(JSON.stringify({ ok: true, moved: doneSet.size }), { status: 200 });
      }
    }
    if (url.startsWith('https://api.github.com/repos/nguyentuanphu/private-reports/')) {
      const path = url.replace('https://api.github.com/repos/nguyentuanphu/private-reports/', '');
      if (path.startsWith('labels/')) return new Response(JSON.stringify({ name: 'ok' }), { status: 200 });
      if (path.startsWith('issues?')) {
        assert.match(path, /labels=bug-report/);
        assert.match(path, /state=all/);
        return new Response(JSON.stringify(ghIssues), { status: 200 });
      }
      const commentsMatch = /^issues\/(\d+)\/comments/.exec(path);
      if (commentsMatch) {
        const num = Number(commentsMatch[1]);
        const list = ghComments.get(num) ?? [];
        if (method === 'GET') return new Response(JSON.stringify(list), { status: 200 });
        if (method === 'POST') {
          const c = { id: ++commentSeq, body: String(body.body) };
          list.push(c);
          ghComments.set(num, list);
          return new Response(JSON.stringify(c), { status: 201 });
        }
      }
      const issueMatch = /^issues\/(\d+)$/.exec(path);
      if (issueMatch && method === 'PATCH') {
        const num = Number(issueMatch[1]);
        const target = ghIssues.find((i) => i.number === num)!;
        if (body.body !== undefined) target.body = String(body.body);
        if (body.state !== undefined) target.state = String(body.state);
        target.updated_at = '2026-12-27T01:10:00Z';
        return new Response(JSON.stringify(target), { status: 200 });
      }
      if (path === 'issues' && method === 'POST') {
        const created: GhIssue = {
          number: ++issueSeq,
          title: String(body.title),
          body: String(body.body),
          state: 'open',
          labels: (body.labels as string[]).map((name) => ({ name })),
          updated_at: '2026-12-27T01:10:00Z',
        };
        ghIssues.push(created);
        return new Response(JSON.stringify(created), { status: 201 });
      }
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  }) as typeof fetch;

  const env = {
    HUB_URL: 'https://hnmo.au',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.actions.test/oidc',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'req-secret',
    GITHUB_TOKEN: 'gh-tok',
    GITHUB_REPOSITORY: 'nguyentuanphu/private-reports',
  };

  // Run 1: Creates issue #1 (for r1) and posts comment + PATCH for r2, then breaks off on POST /api/reports!
  await assert.rejects(() => runReportsToIssues({ env, argv: [], fetchImpl: mockFetch, log: () => {} }), /500/);
  assert.equal(ghIssues.length, 1); // Only bug issue (summary hadn't run yet)
  assert.equal((ghComments.get(1) ?? []).length, 1); // One repeat comment for r2
  assert.match(ghIssues[0].body!, /Seen 2 times on 2 servers/);
  assert.equal(pendingReports.length, 2, 'Reports are still pending on Hub after interruption');

  // Run 2: Runs again cleanly. Must NOT duplicate issue #1, must NOT duplicate comment for r2, must NOT increment Seen to 3!
  failOnPostAck = false;
  const res = await runReportsToIssues({ env, argv: [], fetchImpl: mockFetch, log: () => {} });
  assert.equal(res.acked, 2);
  assert.equal(pendingReports.length, 0);
  const bugIssues = ghIssues.filter((i) => i.labels.some((l) => l.name === 'bug'));
  assert.equal(bugIssues.length, 1);
  assert.equal((ghComments.get(1) ?? []).length, 1, 'No duplicate repeat comment allowed');
  assert.match(bugIssues[0].body!, /Seen 2 times on 2 servers/, 'Seen count must remain 2');
  assert.ok(oidcCalls >= 4, 'Must request a fresh OIDC JWT per Hub request');
  assert.equal(hubAckCalls, 2);
});
