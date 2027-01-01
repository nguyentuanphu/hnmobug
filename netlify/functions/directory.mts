// Opt-in Public Server Directory & hnmo.au/j/:code short join redirects (A5 Phone Reach).
// Routes: GET /api/directory, GET /api/directory/:code, POST|DELETE /api/directory, GET /j/:code.
import { hubSiteOrigin } from '../lib/accounts.mts';
import { escapeAttr, escapeHtml } from '../lib/account-pages.mts';
import { purge } from '../lib/cdn.mts';
import { sydneyDay } from '../lib/day.mts';
import {
  CDN_HEADERS,
  cleanDirectoryInput,
  cleanShortCode,
  listPublicDirectory,
  resolveDirectoryVerification,
  upsertDirectoryEntry,
  validatePublicServerUrl,
  type DirectoryEntry,
} from '../lib/directory.mts';
import { linearTextMatches, normalizeSearchQuery, parsePagination, parseSortField } from '../lib/pagination.mts';
import { evaluateHostFeatures, isFeatureDisabledInSet, isKillSwitchActive, readFeaturePolicy, type FeaturePolicyConfig } from '../lib/features.mts';
import { authenticRequest, clientIp, hub, ipHash, json, requireJsonContentType } from '../lib/hub.mts';
import { notFoundPage } from '../lib/console-page.mts';
import { consumeRateLimit } from '../lib/rate-limit.mts';
import { cleanMachine } from '../lib/report.mts';
import { recordReferralHeartbeatUptime } from '../lib/referral-timegate-entitlement.mts';
import { publicDirectoryServerId } from '../lib/directory-servers.mts';
import { notifyOwnerFirstServerOnline, resolveOwnerAlertsConfig } from '../lib/download-analytics-and-owner-alerts.mts';

const html = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
    },
  });

function joinPreviewPage(entry: DirectoryEntry, safeUrl: string): string {
  const safeName = escapeHtml(entry.name);
  const safeAttrName = escapeAttr(entry.name);
  const safeDesc = escapeHtml(entry.description || '');
  const safeHref = escapeAttr(safeUrl);
  const appHref = escapeAttr(`hnmo://join?${new URLSearchParams({ host: new URL(safeUrl).hostname, name: entry.name, url: safeUrl }).toString()}`);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Join ${safeAttrName} in your browser or the HNMO app." data-vi-content="Vào chơi ${safeAttrName} trên trình duyệt hoặc ứng dụng HNMO.">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#111411">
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
    <p class="eyebrow" data-vi="Liên kết vào server HNMO">HNMO Server Join Link</p>
    <h1>${safeName}</h1>
    ${safeDesc ? `<p class="section-lead">${safeDesc}</p>` : ''}
    <p class="tour-note">${escapeHtml(entry.seasons.join(' · ').toUpperCase())} · ${entry.onlinePlayers} / ${entry.maxPlayers} <span data-vi="người đang chơi">players</span> · ${escapeHtml(entry.region)}</p>
    <div class="actions" style="margin-top:1.5rem">
      <a class="button primary" href="${safeHref}" data-vi="Chơi trên trình duyệt">Play in browser</a>
      <a class="button secondary" href="${appHref}" data-vi="Mở trong ứng dụng HNMO">Open in HNMO app</a>
    </div>
  </main>
</body>
</html>`;
}

const isDirectoryDisabledForHost = (
  policy: FeaturePolicyConfig,
  machine: string,
  legacyMachine?: string | null,
): boolean => isFeatureDisabledInSet('directory', new Set(evaluateHostFeatures(policy, machine, [], { restrict: legacyMachine }).disabledFeatures));

export default async (req: Request, context: { ip?: string } = {}) => {
  const url = new URL(req.url);
  const path = url.pathname;
  const store = hub();
  const now = new Date();
  const origin = hubSiteOrigin(req);
  const ip = clientIp(req, context);
  const ipKey = ipHash(ip || 'unknown');
  const featurePolicy = await readFeaturePolicy(store);
  const directoryKilled = isKillSwitchActive(featurePolicy, 'directory');

  // 1. Short join link redirect: GET /j/:code
  if (path === '/j' || path === '/j/') return html(notFoundPage(), 404);
  if (path.startsWith('/j/')) {
    if (directoryKilled) return html(notFoundPage(), 404);
    if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'GET only' }, 405);
    const code = cleanShortCode(path.slice(3).replace(/\/+$/, ''));
    if (!code) return html(notFoundPage(), 404);
    const entry = (await store.get(`directory-codes/${code}`, { type: 'json' })) as DirectoryEntry | null;
    const hostDisabled = entry ? isDirectoryDisabledForHost(featurePolicy, entry.machine, entry.legacyMachine) : false;
    const safeUrl = entry && !entry.blocked && !hostDisabled ? validatePublicServerUrl(entry.connectUrl) : null;
    if (!entry || !safeUrl) return html(notFoundPage(), 404);

    if (url.searchParams.get('preview') === '1' && req.method === 'GET') {
      return html(joinPreviewPage(entry, safeUrl));
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: safeUrl,
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
        'Referrer-Policy': 'no-referrer',
      },
    });
  }

  // 2. Public directory listing & single-entry metadata (CDN-cached)
  if (path === '/api/directory' && req.method === 'GET') {
    if (directoryKilled) return json({ servers: [], disabled: true }, 200, CDN_HEADERS('directory'));
    const allServers = await listPublicDirectory(store, now, featurePolicy);
    const hasQueryControls =
      url.searchParams.has('limit') ||
      url.searchParams.has('offset') ||
      url.searchParams.has('sort') ||
      url.searchParams.has('q');
    if (!hasQueryControls) {
      return json({ servers: allServers }, 200, CDN_HEADERS('directory'));
    }
    const page = parsePagination(url.searchParams);
    if (!page.ok) return json({ error: page.error }, 400);
    const sort = parseSortField(url.searchParams.get('sort'), ['players', 'updated', 'name'] as const, 'players');
    if (!sort.ok) return json({ error: sort.error }, 400);
    const q = normalizeSearchQuery(url.searchParams.get('q'));
    const filtered = q
      ? allServers.filter((s) => linearTextMatches(`${s.code} ${s.name} ${s.description}`, q))
      : allServers;
    const sorted = [...filtered].sort((a, b) => {
      if (sort.field === 'name') return a.name.localeCompare(b.name);
      if (sort.field === 'updated') return b.updatedAt.localeCompare(a.updatedAt);
      return b.onlinePlayers - a.onlinePlayers || b.updatedAt.localeCompare(a.updatedAt);
    });
    const servers = sorted.slice(page.offset, page.offset + page.limit);
    return json({ servers, total: sorted.length, limit: page.limit, offset: page.offset }, 200, CDN_HEADERS('directory'));
  }

  if (path.startsWith('/api/directory/') && req.method === 'GET') {
    if (directoryKilled) return json({ error: 'feature-disabled', feature: 'directory' }, 403);
    const rawParam = decodeURIComponent(path.slice('/api/directory/'.length)).trim();
    const code = cleanShortCode(rawParam);
    const machineLookup = cleanMachine(rawParam);
    const srvLookup = /^srv-[0-9a-f]{12}$/i.test(rawParam) ? rawParam.toLowerCase() : null;
    if (!code && !machineLookup && !srvLookup) return json({ error: 'not-found' }, 404);
    let entry = code ? ((await store.get(`directory-codes/${code}`, { type: 'json' })) as DirectoryEntry | null) : null;
    if (!entry && machineLookup) {
      const mappedCode = (await store.get(`directory-machine/${machineLookup}`, { type: 'text' })) as string | null;
      if (mappedCode) {
        entry = (await store.get(`directory-codes/${mappedCode}`, { type: 'json' })) as DirectoryEntry | null;
      }
    }
    if (!entry && srvLookup) {
      const listed = await store.list({ prefix: 'directory-codes/' });
      for (const blob of listed.blobs) {
        const candidate = (await store.get(blob.key, { type: 'json' })) as DirectoryEntry | null;
        if (candidate && candidate.machine && publicDirectoryServerId(candidate.machine) === srvLookup) {
          entry = candidate;
          break;
        }
      }
    }
    if (entry && isDirectoryDisabledForHost(featurePolicy, entry.machine, entry.legacyMachine)) {
      return json({ error: 'feature-disabled', feature: 'directory' }, 403);
    }
    const safeUrl = entry && !entry.blocked ? validatePublicServerUrl(entry.connectUrl) : null;
    if (!entry || !safeUrl) return json({ error: 'not-found' }, 404);
    const verification = await resolveDirectoryVerification(store, entry, now);
    return json({
      code: entry.code,
      name: entry.name,
      description: entry.description,
      connectUrl: safeUrl,
      region: entry.region,
      seasons: entry.seasons,
      onlinePlayers: entry.onlinePlayers,
      maxPlayers: entry.maxPlayers,
      verificationTier: verification.verificationTier,
      verifiedBy: verification.verifiedBy,
      revocationReason: verification.revocationReason,
      lastHeartbeatAt: verification.lastHeartbeatAt,
      updatedAt: entry.updatedAt,
    }, 200, CDN_HEADERS('directory'));
  }

  // 3. Server register / heartbeat / delist
  if (path === '/api/directory' && (req.method === 'POST' || req.method === 'DELETE')) {
    if (directoryKilled) return json({ error: 'feature-disabled', feature: 'directory' }, 403);
    const ctErr = requireJsonContentType(req);
    if (ctErr) return ctErr;
    const raw = await req.text();
    if (raw.length > 8192) return json({ error: 'too-big' }, 413);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid-json' }, 400);
    }

    const machine = cleanMachine(body.machine);
    if (!machine) return json({ error: 'machine' }, 400);
    const legacy = cleanMachine(body.legacyMachine);
    const authReq = await authenticRequest(store, body, machine, legacy);
    if (!authReq) return json({ error: 'unknown-request' }, 404);

    if (req.method === 'DELETE' || body.listed === false && !body.connectUrl) {
      const code = (await store.get(`directory-machine/${machine}`, { type: 'text' })) as string | null;
      if (code) {
        await store.delete(`directory-codes/${code}`);
        await store.delete(`directory-machine/${machine}`);
        await purge('directory');
      }
      return json({ ok: true, listed: false });
    }

    let effectiveLegacy = legacy && legacy !== machine ? legacy : (authReq.machine !== machine ? authReq.machine : null);
    if (!effectiveLegacy) {
      const existingCode = (await store.get(`directory-machine/${machine}`, { type: 'text' })) as string | null;
      const existingEntry = existingCode ? (await store.get(`directory-codes/${existingCode}`, { type: 'json' })) as DirectoryEntry | null : null;
      if (existingEntry?.machine === machine && existingEntry.legacyMachine) effectiveLegacy = existingEntry.legacyMachine;
    }
    if (isDirectoryDisabledForHost(featurePolicy, machine, effectiveLegacy)) {
      return json({ error: 'feature-disabled', feature: 'directory' }, 403);
    }

    const hourIp = await consumeRateLimit(store, `dir-1h/ip-${ipKey}`, 12, 3600_000, now);
    if (!hourIp.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(hourIp.retryAfterSeconds) });
    const hourMachine = await consumeRateLimit(store, `dir-1h/m-${machine}`, 12, 3600_000, now);
    if (!hourMachine.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(hourMachine.retryAfterSeconds) });

    const input = cleanDirectoryInput(body, machine);
    if (!input) return json({ error: 'invalid-directory-entry' }, 400);

    const dayNew = await consumeRateLimit(store, `dir-day-${sydneyDay(now)}/m-${machine}`, 200, 24 * 3600_000, now);
    if (!dayNew.allowed) return json({ error: 'limit' }, 429, { 'Retry-After': String(dayNew.retryAfterSeconds) });

    const prevCode = (await store.get(`directory-machine/${machine}`, { type: 'text' })) as string | null;
    const prevEntry = prevCode ? (await store.get(`directory-codes/${prevCode}`, { type: 'json' })) as DirectoryEntry | null : null;
    const hadPriorDir = Boolean(prevCode);
    const saved = await upsertDirectoryEntry(store, machine, input, now, effectiveLegacy);
    if (!saved.ok) return json({ error: saved.error }, saved.status);

    let uptimeHoursDelta = 0;
    if (prevEntry?.lastHeartbeatAt) {
      const elapsedH = (now.getTime() - Date.parse(prevEntry.lastHeartbeatAt)) / 3600_000;
      if (Number.isFinite(elapsedH) && elapsedH > 0) uptimeHoursDelta = Math.min(6, elapsedH);
    }
    const prevPlayers = prevEntry?.onlinePlayers ?? 0;
    const playerIncrease = Math.max(0, input.onlinePlayers - prevPlayers);
    const realHumanLoginsDelta = prevEntry
      ? Math.min(5, playerIncrease)
      : (input.onlinePlayers > 0 ? 1 : 0);
    await recordReferralHeartbeatUptime(store, {
      machineId: machine,
      uptimeHoursDelta,
      realHumanLoginsDelta,
      isBotTraffic: false,
      now,
    }).catch(() => null);

    if (!hadPriorDir) {
      await notifyOwnerFirstServerOnline(resolveOwnerAlertsConfig(process.env), {
        serverName: input.name,
        version: typeof body.version === 'string' && body.version.trim() ? body.version.trim().slice(0, 32) : '1.1.0',
        region: input.region,
        hostId: machine,
        at: now.toISOString(),
      }).catch(() => null);
    }

    return json({
      ok: true,
      code: saved.entry.code,
      shortUrl: `${origin}/j/${saved.entry.code}`,
      listed: saved.entry.listed,
      verificationTier: saved.entry.verificationTier ?? 'unverified',
      verifiedBy: saved.entry.verifiedBy ?? null,
      revocationReason: saved.entry.revocationReason ?? null,
      lastHeartbeatAt: saved.entry.lastHeartbeatAt ?? saved.entry.updatedAt,
    });
  }

  return json({ error: 'not-found' }, 404);
};

export const config = { path: ['/j/*', '/api/directory', '/api/directory/*'] };
