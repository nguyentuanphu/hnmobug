// The developer's console is on /c/<CONSOLE_SLUG>/. Any other /c/… path shows the public 404 page.
// Sign-in always requires the password. An untrusted browser also needs an authenticator code. Every successful sign-in
// starts a new trust period. The first visit uses the hub key to set the password and create the authenticator key.
// API under /c/<slug>/api/: status, setup, login, logout, state, make-key, make-release-key, issue, decline, revoke,
// forget-device, mark (a test machine or a real host), latest (the newest release HNMO servers are told about). Every change needs the session cookie and the X-Console header (no cross-site requests).
import { accountEmail, isCrossSiteMutation, linkLicenceToAccount, type AccountRecord } from '../lib/accounts.mts';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign as cryptoSign, timingSafeEqual } from 'node:crypto';
import { ABSOLUTE_SESSION_DAYS, base32Encode, checkPassword, checkTotp, cookie, cookies, hashPassword, MAX_CLOCK_SKEW_MS, OWNER_CONSOLE_AUDIENCE, sign, unsign, SESSION_DAYS, TRUST_DAYS } from '../lib/auth.mts';
import { keyIdOf, makeLicenceKey, mergeFeatureIds, normalizeFeatureIds, privatePem, signLicence, VALID_SEASONS, type LicenceBody } from '../lib/keys.mts';
import { sydneyDay } from '../lib/day.mts';
import {
  appendClientKeyResetAudit,
  appendIpViewAudit,
  clientIp,
  consoleCredentials,
  countOnce,
  ensureLicenceKey,
  hub,
  ipHash,
  json,
  licenceKey,
  listIpViewAuditSafe,
  listJson,
  type CloneRecord,
  type ConsoleCredentials,
  type Device,
  type HostRecord,
  type LicenceRecord,
  type MachineMark,
  type RequestRecord,
  type SeenRecord,
  type SetupRecord,
  type Store,
  isTestMachine,
} from '../lib/hub.mts';
import { consolePage, notFoundPage } from '../lib/console-page.mts';
import { makeReleaseKey, publicReleaseKey, releaseKey, signNotes } from '../lib/release-sign.mts';
import { purge } from '../lib/cdn.mts';
import { changesServers, markServers } from '../lib/host-mark.mts';
import {
  GUIDES_MANIFEST_PREVIOUS_KEY,
  readGuidesManifest,
  readGuidesManifestAudit,
  undoGuidesManifestOverrideWithAudit,
  updateGuideYouTubeLinksWithAudit,
  type GuideLinkUpdate,
} from '../lib/guides-manifest.mts';
import { DOWNLOAD_POLICY_FIELDS, purgeDownloadPolicy, readDownloadPolicyAuditSafe, readDownloadPolicySafe, readLatestSafe, resolveDownloadStatus, saveDownloadPolicyWithAudit, type DownloadPolicy, type DownloadPolicyAuditEntry, type DownloadPolicyPatch } from '../lib/download-policy.mts';
import { releaseTestToEveryone } from '../lib/publish-release.mts';
import {
  promotePilotToLatest,
  readCanaryAudit,
  readPilotRelease,
  setPilotTestMachineIds,
  stagePilotRelease,
  startPilotRelease,
  withdrawPilotRelease,
} from '../lib/canary-rollout.mts';
import { consumeStepUpToken, issueConsoleCanaryStepUpToken } from '../lib/step-up.mts';
import { exportHubBackup, readBackupAudit, restoreHubBackup, verifyHubBackup } from '../lib/hub-backup.mts';
import { verifyAllHubAuditChains } from '../lib/audit-chain.mts';
import { readConsoleDiagnostics } from '../lib/diagnostics.mts';
import { readAbuseMetricsSummary } from '../lib/abuse-metrics.mts';
import { readMaintenanceMode, saveMaintenanceMode } from '../lib/maintenance-mode.mts';
import { defaultSloTracker } from '../lib/slo-budget.mts';
import { heldForTest, readTestRelease, setTester, testReleaseView, withdrawTestRelease } from '../lib/test-release.mts';
import { compareTags, computeNextMacosState, executePurgesWithPending, normalizeLatest, purgeLatest, readLatest, shouldPurgeDownloadPolicy, TAG, updateLatest } from '../lib/latest-state.mts';
import { resolveLegacyPriorMacos, verifyRelease } from '../lib/release-check.mts';
import { publicHvrReleaseKey, purgeHvrLatest, readHvrLatest, resolveHvrSigningKey, updateHvrLatest, verifyHvrRelease, type HvrManifestDoc } from '../lib/hvr-latest.mts';
import { retireHnmoHmacKey } from '../lib/github-oidc.mts';
import {
  appendManagedKeyAudit,
  isManagedPurpose,
  listManagedKeyAuditSafe,
  listManagedKeysStatus,
  ManagedKeyError,
  publicHubLinkKey,
  resolveHubLinkKey,
  rotateManagedEd25519Key,
} from '../lib/hub-keys.mts';
import { buildKeysAndSecretsInventory } from '../lib/keys-secrets.mts';
import {
  appendHostAccountAudit,
  buildConsoleHostsEnrichment,
  deleteHostAccount,
  disableHostAccount,
  enableHostAccount,
  listHostAccountAuditSafe,
} from '../lib/host-links.mts';
import { hostAgreementsCsv } from '../lib/host-agreement.mts';
import { hvrStorage, offeredVersion, releaseStorage, type LatestRelease } from '../lib/updates.mts';
import { deleteLicence, deleteMachine, listLimitFlags, readLimits, saveLimits, setFlagAside } from '../lib/limits.mts';
import { PaymentPolicyError, readPaymentPolicy, readPaymentPolicyAudit, savePaymentPolicyWithAudit } from '../lib/payment-policy.mts';
import { cleanShortCode, resolveDirectoryVerification, validatePublicServerUrl, type DirectoryEntry } from '../lib/directory.mts';
import {
  defaultOwnerSwitchRegistryState,
  OWNER_SWITCH_REGISTRY,
  updateOwnerSwitchRegistryCas,
  type OwnerSwitchRegistryState,
} from '../lib/owner-switch-registry.mts';
import { DEV_QA_CONFIG_KEY, readDevQaConfig } from '../lib/dev-qa-lease.mts';
import {
  buildConsoleSeasonView,
  buildHmbSwitchMap,
  DEFAULT_OFF_FEATURE_CATALOG,
  evaluateHostFeatures,
  FEATURE_CATALOG,
  HMB_SWITCH_KEYS,
  listActiveHostGrants,
  readFeaturePolicy,
  readSeasonSwitchAuditWithStatus,
  saveFeaturePolicy,
  saveSeasonSwitchWithAudit,
  validateSeasonSwitchInput,
} from '../lib/features.mts';
import { HOST_FUNCTION_GROUPS, HOST_LIMIT_DEFAULTS, parseHostSwitches } from '../lib/host-rules.mts';
import { consoleConfirmView, decideComputer, saveOwnerOnly } from '../lib/computer-confirm.mts';
import { cleanMachine } from '../lib/report.mts';
import { readReportSettings, saveReportSettings } from '../lib/report-settings.mts';
import { readNotifySettings, saveNotifySettings } from '../lib/notify.mts';
import { deletePushSubscription, listPushSubscriptions, savePushSubscription, resolveVapid, sendPushToAll } from '../lib/push.mts';
import { computeHubStats } from '../lib/stats.mts';
import { amountText, bankSettings, cancelTransfer, clearLedgerClientPubKey, grantLicences, listOrders, markTransferPaid, paymentStatus, providers, readCatalogue, readGrant, saveBankSettings, saveCatalogue, savePayos, setWithdrawal, ShopError } from '../lib/shop.mts';
import { cancelDonationTransfer, donationAmountText, listDonations, markDonationPaid, readDonateSettings, removeDonationFromIndex, saveDonateSettings } from '../lib/donate.mts';
import { mutate } from '../lib/ledger.mts';
import {
  countAllowedConcurrentBootsFromList,
  EXACT_MACHINE_RE,
  readLegacyCutoverUtc,
  saveLegacyCutoverUtc,
  toPublicBoots,
  type LicenceBootsRecord,
} from '../lib/licence-concurrency.mts';
import { licenceOrdersCsv, listLicenceOrders, parseLicenceOrderFilters } from '../lib/licence-orders.mts';
import {
  ALLOWED_REFERRAL_GIFTS,
  REFERRAL_STEPS_STORE_KEY,
  addReferralStep,
  defaultReferralStepsConfig,
  clearCorruptEarnedAlert,
  editReferralStep,
  readCorruptEarnedAlerts,
  readEarnedAccountGifts,
  removeReferralStep,
  type ReferralStepsConfig,
} from '../lib/referral-steps.mts';
import {
  readReferralTimeGateState,
  REFERRAL_TIMEGATE_CONFIG_KEY,
  toggleReferralProgramSwitch,
} from '../lib/referral-timegate-entitlement.mts';
import {
  buildPublicCommunityLinksPayload,
  defaultCommunityLinksConfig,
  updateCommunityLinksConfig,
  type CommunityLinksConfig,
} from '../lib/community-links-guard.mts';
import {
  recordStudioSignerAudit,
  resolveStudioPackSigningKey,
  signCustomModulePack,
  signMapOverridePack,
  STUDIO_PACK_STORAGE_PREFIX,
  type CustomPackInput,
  type MapOverrideInput,
} from '../lib/studio-signer.mts';
import { getDownloadAnalyticsCard } from '../lib/download-analytics-and-owner-alerts.mts';
import { aggregateWorldHeatmap, type HostTelemetrySample, type HeatmapWindow } from '../lib/world-heatmap.mts';
import { PLAYER_PROFILE_CONFIG_KEY } from '../lib/player-profile.mts';

const bilingualError = (code: string, en: string, vi: string, status: number) =>
  json({ error: code, errorEn: en, errorVi: vi }, status);

interface Session { exp: number; d: string; aud?: string; sid?: unknown; aid?: unknown; sv?: number; iat?: number; absExp?: number }
interface Trust { exp: number; d: string; aud?: string; sid?: unknown; aid?: unknown }
type StoredDevice = Device & { sessionVersion?: number };

const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' } });

async function signedIn(req: Request, store: Store, now = Date.now()): Promise<Session | null> {
  const session = unsign<Session>(cookies(req).hnmo_session);
  if (!session || session.exp < now || typeof session.d !== 'string' || !session.d) return null;
  if (session.sid !== undefined || session.aid !== undefined) return null;
  if (session.aud !== undefined && session.aud !== OWNER_CONSOLE_AUDIENCE) return null;
  if (typeof session.absExp === 'number' && session.absExp <= now) return null;
  if (typeof session.iat === 'number' && session.iat > now + MAX_CLOCK_SKEW_MS) return null;
  const dev = (await store.get(`devices/${session.d}`, { type: 'json' })) as StoredDevice | null;
  if (!dev) return null;
  if (typeof dev.sessionVersion === 'number' && session.sv !== dev.sessionVersion) return null;
  return session;
}

async function trustedDevice(req: Request, store: Store): Promise<string | null> {
  const trust = unsign<Trust>(cookies(req).hnmo_device);
  if (!trust || trust.exp < Date.now() || typeof trust.d !== 'string' || !trust.d) return null;
  if (trust.sid !== undefined || trust.aid !== undefined) return null;
  if (trust.aud !== undefined && trust.aud !== OWNER_CONSOLE_AUDIENCE) return null;
  return (await store.get(`devices/${trust.d}`)) ? trust.d : null;
}

async function requireTrustedDevice(req: Request, store: Store, session: Session): Promise<string | Response> {
  const trusted = await trustedDevice(req, store);
  if (!trusted || trusted !== session.d) return json({ error: 'untrusted-device' }, 403);
  return trusted;
}

const cleanText = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

const requireConsoleHeader = (req: Request): Response | null =>
  req.headers.get('x-console') === '1' ? null : json({ error: 'header' }, 403);

const stripSeasonSwitches = <T extends { seasonSwitches?: unknown }>(policy: T): Omit<T, 'seasonSwitches'> => {
  const { seasonSwitches: _omitted, ...rest } = policy;
  return rest;
};

async function consoleDownloadPolicy(
  store: Store,
  preloadedPolicy?: DownloadPolicy,
  preloadedLatest?: LatestRelease | null,
  preloadedAudit?: DownloadPolicyAuditEntry[],
) {
  const policy = preloadedPolicy ?? (await readDownloadPolicySafe(store)).policy;
  const latest = preloadedLatest !== undefined ? preloadedLatest : (await readLatestSafe(store)).latest;
  const audit = preloadedAudit ?? (await readDownloadPolicyAuditSafe(store, 20));
  const status = resolveDownloadStatus(policy, latest);
  return {
    ...policy,
    macosComingSoon: status.macosComingSoon,
    macosMessage: status.macosMessage,
    macosTag: status.macosTag,
    latestTag: status.latestTag,
    macosEffective: status.macos,
    macosClientComingSoon: status.macosClientComingSoon,
    macosClientMessage: status.macosClientMessage,
    iosComingSoon: status.iosComingSoon,
    iosMessage: status.iosMessage,
    androidComingSoon: status.androidComingSoon,
    androidMessage: status.androidMessage,
    audit,
  };
}

/** After a change that concerns servers their mark moves, so that they fetch it without asking all day. */
export default async (req: Request, context: { ip?: string }) => {
  const parts = new URL(req.url).pathname.split('/').filter(Boolean);
  const marks = req.method === 'POST' && parts[2] === 'api' && changesServers(parts[3] ?? '');
  const copy = marks ? req.clone() : null;
  const answer = await handle(req, context);
  if (!copy || !answer.ok) return answer;
  try {
    const body = (await copy.json().catch(() => null)) as { machine?: unknown; machines?: unknown; preview?: unknown } | null;
    if (body?.preview === true) return answer;
    const named = [body?.machine, ...(Array.isArray(body?.machines) ? body.machines : [])];
    await markServers(hub(), named.map((m) => cleanMachine(m)).filter((m): m is string => !!m));
  } catch (err) {
    // The change is saved; the servers learn it with their daily question.
    console.error('host-mark', err);
  }
  return answer;
};

async function handle(req: Request, context: { ip?: string }): Promise<Response> {
  const url = new URL(req.url);
  const slug = process.env.CONSOLE_SLUG || '';
  const parts = url.pathname.split('/').filter(Boolean); // c, slug, …
  if (slug.length < 12 || parts[1] !== slug) return html(notFoundPage(), 404);
  const base = `/c/${slug}`;
  if (parts[2] === 'manifest.webmanifest' && req.method === 'GET') {
    return new Response(JSON.stringify({
      name: 'HNMO Console',
      short_name: 'HNMO',
      start_url: `${base}/`,
      scope: `${base}/`,
      display: 'standalone',
      background_color: '#111411',
      theme_color: '#111411',
      icons: [{ src: `${base}/icon.svg`, sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
    }), { headers: { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
  }
  if (parts[2] === 'icon.svg' && req.method === 'GET') {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect width="192" height="192" rx="36" fill="#111411"/><text x="96" y="128" text-anchor="middle" font-family="system-ui,sans-serif" font-size="108" font-weight="700" fill="#e6efe6">H</text></svg>';
    return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400', 'X-Robots-Tag': 'noindex' } });
  }
  if (parts[2] === 'sw.js' && req.method === 'GET') {
    const sw = `self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {}
  const title = typeof data.title === 'string' && data.title ? data.title : 'HNMO Console';
  const body = typeof data.body === 'string' ? data.body : '';
  const url = typeof data.url === 'string' && data.url.startsWith(${JSON.stringify(base)}) ? data.url : ${JSON.stringify(base + '/')};
  const tag = typeof data.tag === 'string' ? data.tag : 'hnmo';
  event.waitUntil(self.registration.showNotification(title, { body, tag, icon: ${JSON.stringify(base + '/icon.svg')}, data: { url } }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || ${JSON.stringify(base + '/')};
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (c.url.includes(${JSON.stringify(base)}) && 'focus' in c) {
        if ('navigate' in c) c.navigate(target);
        return c.focus();
      }
    }
    return clients.openWindow(target);
  }));
});
`;
    return new Response(sw, {
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'Service-Worker-Allowed': `${base}/`,
        'X-Robots-Tag': 'noindex',
      },
    });
  }
  const action = parts[2] === 'api' ? parts[3] ?? '' : '';
  const store = hub();
  if (!action) {
    const pageHtml = consolePage(base, (await consoleCredentials(store)) !== null);
    const extraScripts = '<script src="/console/dev-qa.js" defer></script>\n<script src="/console/canary.js" defer></script>\n<script src="/console/incidents.js" defer></script>\n<script src="/console/switches.js" defer></script>\n<script src="/console/host-picker-grants.js" defer></script>\n<script src="/console/referral-steps.js" defer></script>';
    const withScripts = pageHtml.includes('</body>')
      ? pageHtml.replace('</body>', `${extraScripts}\n</body>`)
      : `${pageHtml}\n${extraScripts}`;
    return html(withScripts);
  }
  if ((req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') && isCrossSiteMutation(req)) {
    return json({ error: 'csrf_origin_rejected' }, 403);
  }
  if (req.method === 'POST' && req.headers.get('x-console') !== '1') return json({ error: 'header' }, 403);

  const who = ipHash(clientIp(req, context) || 'unknown');
  const failKey = `auth/fail/${who}/${new Date().toISOString().slice(0, 13)}`;
  const tooMany = async () => Number((await store.get(failKey)) ?? 0) >= 10;
  const fail = async () => {
    await countOnce(store, failKey, 1000);
    return json({ error: 'wrong' }, 401);
  };

  // Whether the sign-in was set yet (the page shows the first-use form when not).
  if (action === 'status' && req.method === 'GET') {
    return json({ configured: (await consoleCredentials(store)) !== null });
  }

  // First use: the hub key (which only the developer has) proves it's them; the password is set and an authenticator
  // key is made, shown once to add to the app. Refused once a sign-in exists.
  if (action === 'setup' && req.method === 'POST') {
    if (await tooMany()) return json({ error: 'wait' }, 429, { 'Retry-After': '3600' });
    if (await consoleCredentials(store)) return json({ error: 'already set' }, 409);
    const body = (await req.json().catch(() => ({}))) as { hubKey?: string; password?: string };
    const expected = Buffer.from(process.env.HUB_KEY || '');
    const given = Buffer.from(typeof body.hubKey === 'string' ? body.hubKey.trim() : '');
    if (expected.length < 20 || given.length !== expected.length || !timingSafeEqual(given, expected)) return fail();
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 12 || password.length > 200) return json({ error: 'The password needs 12 characters or more.' }, 400);
    const credentials: ConsoleCredentials = { passwordHash: hashPassword(password), totpSecret: base32Encode(randomBytes(20)), made: new Date().toISOString() };
    await store.setJSON('config/console', credentials);
    return json({ ok: true, totpSecret: credentials.totpSecret, otpauth: `otpauth://totp/HNMO%20console?secret=${credentials.totpSecret}&issuer=HNMO` });
  }

  if (action === 'login' && req.method === 'POST') {
    if (await tooMany()) return json({ error: 'wait', message: 'Too many tries; wait an hour.' }, 429, { 'Retry-After': '3600' });
    const credentials = await consoleCredentials(store);
    if (!credentials) return json({ error: 'not set' }, 409);
    const body = (await req.json().catch(() => ({}))) as { password?: string; code?: string };
    if (!checkPassword(body.password ?? '', credentials.passwordHash)) return fail();
    let device = await trustedDevice(req, store);
    const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    let sessionVersion = 1;
    if (!device) {
      if (!body.code) return json({ needCode: true });
      if (!checkTotp(body.code, Date.now(), credentials.totpSecret)) return fail();
      device = randomUUID();
      const now = new Date().toISOString();
      const record: StoredDevice = { id: device, name: cleanText(req.headers.get('user-agent'), 160) || 'browser', added: now, lastSeen: now, sessionVersion };
      await store.setJSON(`devices/${device}`, record);
    } else {
      const record = (await store.get(`devices/${device}`, { type: 'json' })) as StoredDevice | null;
      sessionVersion = (record?.sessionVersion ?? 0) + 1;
      if (record) await store.setJSON(`devices/${device}`, { ...record, lastSeen: new Date().toISOString(), sessionVersion });
    }
    const now = Date.now();
    const trustSeconds = TRUST_DAYS * 86400;
    const sessionSeconds = SESSION_DAYS * 86400;
    const absExp = now + ABSOLUTE_SESSION_DAYS * 86400 * 1000;
    headers.append('Set-Cookie', cookie('hnmo_device', sign({ exp: now + trustSeconds * 1000, d: device }), base, trustSeconds));
    headers.append('Set-Cookie', cookie('hnmo_session', sign({ exp: now + sessionSeconds * 1000, d: device, aud: OWNER_CONSOLE_AUDIENCE, sv: sessionVersion, iat: now, absExp }), base, sessionSeconds));
    return new Response(JSON.stringify({ ok: true }), { headers });
  }

  const session = await signedIn(req, store);
  if (!session) return json({ error: 'sign in' }, 401);

  if (action === 'logout') {
    const dev = (await store.get(`devices/${session.d}`, { type: 'json' })) as StoredDevice | null;
    if (dev) {
      await store.setJSON(`devices/${session.d}`, { ...dev, sessionVersion: (dev.sessionVersion ?? 0) + 1 });
    }
    return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json', 'Set-Cookie': cookie('hnmo_session', '', base, 0) } });
  }

  // The folder limits, remote feature switch / emergency kill-switch, download policy, and public server directory.
  if (req.method === 'GET' && action === 'limits') {
    if (req.headers.get('x-console') !== '1') return json({ error: 'header' }, 403);
    if (!(await trustedDevice(req, store))) return json({ error: 'device' }, 403);
    const flags = await listLimitFlags(store);
    await appendIpViewAudit(store, { timestamp: new Date().toISOString(), deviceId: session.d, action: 'limits', count: flags.length });
    return json({ ...(await readLimits(store)), flags });
  }
  if (req.method === 'GET' && action === 'ip-audit') {
    if (req.headers.get('x-console') !== '1') return json({ error: 'header' }, 403);
    if (!(await trustedDevice(req, store))) return json({ error: 'device' }, 403);
    return json({ audit: await listIpViewAuditSafe(store, 50) });
  }
  if (req.method === 'GET' && action === 'verify-audit') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const report = await verifyAllHubAuditChains(store);
    return json({ ok: true, ...report });
  }
  if (req.method === 'GET' && action === 'diagnostics') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const diagnostics = await readConsoleDiagnostics(store);
    return json({ ok: true, diagnostics });
  }
  if (req.method === 'GET' && action === 'abuse-metrics') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const summary = await readAbuseMetricsSummary(store);
    return json({ ok: true, ...summary });
  }
  if (req.method === 'GET' && action === 'slo-budget') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    return json({ ok: true, ...defaultSloTracker.summary() });
  }
  if (req.method === 'GET' && action === 'features') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const [policy, tgState] = await Promise.all([
      readFeaturePolicy(store),
      readReferralTimeGateState(store),
    ]);
    return json({
      ...stripSeasonSwitches(policy),
      catalog: FEATURE_CATALOG,
      switches: buildHmbSwitchMap(policy),
      grants: listActiveHostGrants(policy, new Date()),
      referralProgram: {
        enabled: tgState.config.enabled,
        qualifiedCount: tgState.records.filter((r) => r.stage === 'Qualified').length,
      },
    });
  }
  if (req.method === 'GET' && action === 'seasons') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const now = new Date();
    const [policy, auditRes] = await Promise.all([
      readFeaturePolicy(store),
      readSeasonSwitchAuditWithStatus(store, 50),
    ]);
    const warnings: string[] = [];
    if (auditRes.auditPending) warnings.push('audit-pending');
    if (auditRes.auditError && !auditRes.auditPending) warnings.push('audit-read-failed');
    return json({
      seasons: VALID_SEASONS,
      rules: buildConsoleSeasonView(policy, now),
      revision: policy.revision,
      updatedAt: policy.updatedAt,
      now: now.toISOString(),
      audit: auditRes.audit,
      auditPending: auditRes.auditPending,
      auditError: auditRes.auditError,
      ...(warnings.length ? { warnings } : {}),
    });
  }
  if (req.method === 'GET' && action === 'download-policy') return json(await consoleDownloadPolicy(store));
  if (req.method === 'GET' && action === 'guides-manifest') {
    const [manifest, audit, prev] = await Promise.all([
      readGuidesManifest(store),
      readGuidesManifestAudit(store, 30),
      store.get(GUIDES_MANIFEST_PREVIOUS_KEY, { type: 'json' }).catch(() => null),
    ]);
    return json({ manifest, audit, canUndo: prev !== null });
  }
  if (req.method === 'GET' && action === 'directory') {
    const entries = (await listJson<DirectoryEntry>(store, 'directory-codes/')).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return json({ entries });
  }
  if (req.method === 'GET' && action === 'managed-keys') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const [keys, audit] = await Promise.all([
      listManagedKeysStatus(store),
      listManagedKeyAuditSafe(store, 20),
    ]);
    return json({ keys, audit });
  }
  if (req.method === 'GET' && action === 'keys-secrets') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    await appendManagedKeyAudit(store, {
      timestamp: new Date().toISOString(),
      deviceId: trusted,
      purpose: 'keys-secrets',
      action: 'view-secrets',
    });
    return json(await buildKeysAndSecretsInventory(store));
  }
  if (req.method === 'GET' && action === 'hosts') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const today = sydneyDay();
    const nowIso = new Date().toISOString();
    const enriched = await buildConsoleHostsEnrichment(store, today);
    const [audit] = await Promise.all([
      appendHostAccountAudit(store, {
        timestamp: nowIso,
        deviceId: trusted,
        action: 'view',
        serversViewed: enriched.summary.total,
      }),
      appendIpViewAudit(store, {
        timestamp: nowIso,
        deviceId: trusted,
        action: 'hosts',
        count: enriched.summary.total,
      }),
    ]);
    return json({
      summary: enriched.summary,
      byMachine: enriched.byMachine,
      audit: audit.slice(0, 30),
    });
  }
  // A plain link downloads it, so there is no X-Console header; it holds addresses, so it needs the trusted device.
  if (req.method === 'GET' && action === 'host-agreements.csv') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const { csv, count } = await hostAgreementsCsv(store);
    await appendHostAccountAudit(store, { timestamp: new Date().toISOString(), deviceId: trusted, action: 'view', serversViewed: count });
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="hnmo-host-agreements-${sydneyDay()}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    });
  }
  if (req.method === 'GET' && action === 'host-accounts-audit') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    return json({ audit: await listHostAccountAuditSafe(store, 30) });
  }
  if (req.method === 'GET' && action === 'reports') return json(await readReportSettings(store));
  if (req.method === 'GET' && action === 'stats') return json(await computeHubStats(store));
  if (req.method === 'GET' && action === 'push-status') {
    const vapid = await resolveVapid(store);
    return json({
      configured: true,
      publicKey: vapid.publicKey,
      subscriptions: await listPushSubscriptions(store),
      settings: await readNotifySettings(store),
    });
  }

  if (req.method === 'GET' && (action === 'licence-commerce' || action === 'licence-orders' || action === 'licence-orders.csv')) {
    const filters = parseLicenceOrderFilters(url.searchParams);
    const pageText = url.searchParams.get('page') ?? '1';
    if (!filters || !/^[1-9]\d{0,5}$/.test(pageText)) return json({ error: 'filters' }, 400);
    if (action === 'licence-orders.csv') {
      const { orders } = await listLicenceOrders(store, filters);
      return new Response(licenceOrdersCsv(orders), {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="hnmo-test-licence-orders-${sydneyDay()}.csv"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        },
      });
    }
    const results = listLicenceOrders(store, filters, Number(pageText));
    if (action === 'licence-orders') return json(await results);
    const [packages, orderPage, shopOrders, bank, payWith, payStatus, donate, donationRows] = await Promise.all([
      readCatalogue(store), results, listOrders(store), bankSettings(store), providers(store), paymentStatus(store), readDonateSettings(store), listDonations(store),
    ]);
    const shop = shopOrders.slice(0, 200).map(o => ({
      id: o.id, at: o.at, package: o.package.id, name: o.package.name, machine: o.machine, toMachine: o.toMachine, provider: o.provider,
      amount: amountText(o.amount, o.currency), status: o.status, transferCode: o.transferCode ?? null, licenceId: o.licenceId ?? null,
      review: o.reviews?.at(-1)?.reason ?? null, paidAt: o.paidAt ?? null, issuedAt: o.issuedAt ?? null, refundedAt: o.refundedAt ?? null, note: o.note ?? null,
    }));
    const donations = donationRows.slice(0, 200).map(d => ({
      id: d.id, at: d.at, machine: d.machine, request: d.request ?? null, provider: d.provider,
      amount: donationAmountText(d), status: d.status, transferCode: d.transferCode ?? null,
      orderCode: d.orderCode ?? null, paidAt: d.paidAt ?? null, refundedAt: d.refundedAt ?? null, note: d.note ?? null,
    }));
    const extra = { shopOrders: shop, bank, providers: payWith, payStatus, donate, donations };
    return url.searchParams.has('page') ? json({ packages, ...orderPage, ...extra }) : json({ packages, orders: orderPage.orders, ...extra });
  }

  if (req.method === 'GET' && action === 'dev-qa') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    return json(await readDevQaConsoleState(store));
  }

  if (req.method === 'GET' && action === 'canary-state') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    return json(await readCanaryConsoleState(store));
  }

  if (req.method === 'GET' && action === 'incidents') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    return json(await readIncidentTelemetryState(store));
  }

  if (req.method === 'GET' && action === 'community-links') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const cur =
      ((await store.get('config/community-links-v1', { type: 'json' }).catch(() => null)) as CommunityLinksConfig | null) ??
      defaultCommunityLinksConfig();
    return json({ ok: true, config: cur, publicPayload: buildPublicCommunityLinksPayload(cur) });
  }

  if (req.method === 'GET' && action === 'download-analytics') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    return json(await getDownloadAnalyticsCard(store));
  }

  if (req.method === 'GET' && action === 'world-heatmap') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const rawWin = url.searchParams.get('window');
    const window: HeatmapWindow = rawWin === '7d' ? '7d' : '48h';
    const [hosts, dirEntries] = await Promise.all([
      listJson<HostRecord>(store, 'hosts/'),
      listJson<DirectoryEntry>(store, 'directory-codes/'),
    ]);
    const dirByMachine = new Map(dirEntries.map((d) => [d.machine.toLowerCase(), d]));
    const samples: HostTelemetrySample[] = hosts.map((h) => {
      const dir = dirByMachine.get(h.machine.toLowerCase());
      return {
        countryCode: dir?.region || 'ZZ',
        activePlayers: h.latest?.players?.online ?? 0,
        lastSeenIso: h.lastSeen,
      };
    });
    return json({ ok: true, window, report: aggregateWorldHeatmap(samples, { window }) });
  }

  if (action === 'state' && req.method === 'GET') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    // The session is renewed while the console is in use, clamped to its absolute max lifetime.
    const nowMs = Date.now();
    const absCap = session.absExp ?? (nowMs + ABSOLUTE_SESSION_DAYS * 86400_000);
    const nextExp = Math.min(nowMs + SESSION_DAYS * 86400_000, absCap);
    const nextMaxAge = Math.max(0, Math.floor((nextExp - nowMs) / 1000));
    const renewal: Record<string, string> = session.exp - nowMs < (SESSION_DAYS - 1) * 86400_000 && nextExp > session.exp && nextMaxAge > 0
      ? { 'Set-Cookie': cookie('hnmo_session', sign({ exp: nextExp, d: session.d, ...(session.sv !== undefined ? { sv: session.sv } : {}), ...(session.iat !== undefined ? { iat: session.iat } : {}), absExp: absCap }), base, nextMaxAge) }
      : {};
    const key = await licenceKey(store);
    const [relKey, releaseSigns, hvrKey, hubLinkKey, managedKeys, managedKeyAudit] = await Promise.all([
      releaseKey(store),
      signNotes(store, 20),
      resolveHvrSigningKey(store),
      resolveHubLinkKey(store),
      listManagedKeysStatus(store),
      listManagedKeyAuditSafe(store, 20),
    ]);
    const [hosts, requests, licences, devices, setups, seen, marks, clones, bootsRecords, legacyCutover, featurePolicy, downloadPolicyRes] = await Promise.all([
      listJson<HostRecord>(store, 'hosts/'),
      listJson<RequestRecord>(store, 'requests/'),
      listJson<LicenceRecord>(store, 'licences/'),
      listJson<Device>(store, 'devices/'),
      listJson<SetupRecord>(store, 'setups/'),
      listJson<SeenRecord>(store, 'seen/'),
      listJson<MachineMark>(store, 'marks/'),
      listJson<CloneRecord>(store, 'clones/'),
      listJson<LicenceBootsRecord>(store, 'licence-boots/'),
      readLegacyCutoverUtc(store),
      readFeaturePolicy(store),
      readDownloadPolicySafe(store),
    ]);
    const now = new Date();
    const today = sydneyDay(now);
    const bootsByLicence = new Map(bootsRecords.map((b) => [b.licenceId, b]));
    const stripCloneIps = (c: CloneRecord | undefined): CloneRecord | null => {
      if (!c) return null;
      const cleanSighting = ({ ip: _ip, ipHash: _ih, netHash: _nh, ...rest }: CloneRecord['firstRun']) => rest;
      return {
        ...c,
        firstRun: cleanSighting(c.firstRun),
        sightings: (c.sightings ?? []).map(cleanSighting),
      };
    };
    const computerConfirm = await consoleConfirmView(store);
    const askers = new Map(await Promise.all([...new Set([...requests.flatMap((r) => r.accountId ?? []), ...computerConfirm.open.map((o) => o.accountId)])].map(async (id) =>
      [id, accountEmail((await store.get(`accounts/${id}`, { type: 'json' })) as AccountRecord | null) || id] as const)));
    const markOf = (machine: string) => marks.find((m) => m.machine === machine);
    const { blobs } = await store.list({ prefix: 'pending/' });

    type StateLicence = LicenceRecord & { features?: string[]; bonusFeatures?: string[] };
    const verifiedLegacyByMachine = new Map<string, string>();
    const restrictLegacyByMachine = new Map<string, string>();
    for (const s of setups) {
      if (!s.legacyMachine) continue;
      restrictLegacyByMachine.set(s.machine, s.legacyMachine);
      if (s.legacyMachineVerified === true) verifiedLegacyByMachine.set(s.machine, s.legacyMachine);
    }
    const hostByMachine = new Map(hosts.map((h) => [h.machine, h]));
    const licenceById = new Map(licences.map((l) => [l.id, l as StateLicence]));
    const allMachines = new Set<string>([...hosts.map((h) => h.machine), ...setups.map((s) => s.machine)]);
    const hostFeatures: Record<string, { licensedFeatures: string[]; enabledFeatures: string[]; disabledFeatures: string[] }> = {};
    const isActiveLicence = (l: StateLicence | undefined): l is StateLicence =>
      Boolean(l && !l.revoked && (!l.expires || l.expires >= today));

    for (const m of allMachines) {
      const h = hostByMachine.get(m);
      const grantLegacy = verifiedLegacyByMachine.get(m) ?? null;
      const restrictLegacy = restrictLegacyByMachine.get(m) ?? null;
      const matched: StateLicence[] = [];
      if (h?.licenceId) {
        const rep = licenceById.get(h.licenceId);
        if (isActiveLicence(rep)) matched.push(rep);
      }
      for (const l of licences as StateLicence[]) {
        if (!isActiveLicence(l)) continue;
        if (l.machine === m || (grantLegacy && l.machine === grantLegacy)) matched.push(l);
      }
      const licensedFeatures = mergeFeatureIds(...matched.flatMap((l) => [l.features, l.bonusFeatures]));
      const evaluated = evaluateHostFeatures(
        featurePolicy,
        m,
        licensedFeatures,
        { grant: grantLegacy, restrict: restrictLegacy },
      );
      hostFeatures[m] = {
        licensedFeatures,
        enabledFeatures: evaluated.enabledFeatures,
        disabledFeatures: evaluated.disabledFeatures,
      };
    }

    const latestRaw = await store.get('config/latest', { type: 'json' });
    const downloadPolicy = await consoleDownloadPolicy(store, downloadPolicyRes.policy, normalizeLatest(latestRaw));
    const ipAudit = await appendIpViewAudit(store, {
      timestamp: new Date().toISOString(),
      deviceId: session.d,
      action: 'state',
      count: setups.length + clones.length + hosts.filter((h) => Boolean(h.lastIp)).length,
    });

    return json({
      today,
      legacyCutoverUtc: legacyCutover.legacyCutoverUtc,
      legacyCutoverSource: legacyCutover.source,
      licenceKey: key ? { publicPem: key.publicPem, made: key.made } : null,
      releaseKey: relKey ? publicReleaseKey(relKey) : null,
      releaseSigns,
      hosts: hosts.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)).map((h) => ({ ...h, test: isTestMachine(h.latest.test, markOf(h.machine)), marked: !!markOf(h.machine), developer: markOf(h.machine)?.developer === true })),
      requests: requests.map(({ tokenHash: _hidden, ...r }) => ({ ...r, ...(r.accountId ? { accountEmail: askers.get(r.accountId) } : {}) })).sort((a, b) => b.at.localeCompare(a.at)),
      licences: licences.sort((a, b) => b.issued.localeCompare(a.issued)).map(({ file, clientPubKeySpki, ...l }) => {
        const allowedConcurrentBoots = countAllowedConcurrentBootsFromList(l.id, licences, today);
        const boots = toPublicBoots(bootsByLicence.get(l.id)?.boots ?? [], now);
        return {
          ...l,
          file,
          computers: seen.find((s) => s.licenceId === l.id)?.computers ?? [],
          clone: stripCloneIps(clones.find((c) => c.licenceId === l.id)),
          allowedConcurrentBoots,
          observedConcurrentBoots: boots.length,
          concurrentFlag: boots.length > allowedConcurrentBoots,
          boots,
          pinnedKeyMachines: Object.keys(clientPubKeySpki ?? {}),
        };
      }),
      computerConfirm: { ...computerConfirm, open: computerConfirm.open.map((o) => ({ ...o, accountEmail: askers.get(o.accountId) })) },
      clones: clones.filter((c) => c.flagged).map((c) => stripCloneIps(c)!),
      setups: setups.sort((a, b) => b.at.localeCompare(a.at)).map((s) => ({
        ...s,
        test: isTestMachine(s.test, markOf(s.machine)),
        marked: !!markOf(s.machine),
        developer: markOf(s.machine)?.developer === true,
      })),
      devices: devices.map((d) => ({ ...d, current: d.id === session.d })),
      pendingBugs: blobs.length,
      issuesUrl: process.env.ISSUES_URL || '',
      latest: latestRaw ?? null,
      testRelease: await testReleaseView(store, normalizeLatest(latestRaw)),
      pilotRelease: await readPilotRelease(store),
      pilotAudit: await readCanaryAudit(store),
      paymentPolicy: await readPaymentPolicy(store),
      paymentPolicyAudit: await readPaymentPolicyAudit(store),
      downloadPolicy,
      hvrLatest: await readHvrLatest(store),
      hvrReleaseKey: hvrKey ? publicHvrReleaseKey(hvrKey) : null,
      hubLinkKey: hubLinkKey ? publicHubLinkKey(hubLinkKey) : null,
      managedKeys,
      managedKeyAudit,
      hvrStorageUrl: hvrStorage(),
      featurePolicy: stripSeasonSwitches(featurePolicy),
      featureCatalog: FEATURE_CATALOG,
      hostFunctions: HOST_FUNCTION_GROUPS,
      hostLimits: HOST_LIMIT_DEFAULTS,
      hostFeatures,
      ipAudit: ipAudit.slice(0, 20),
      plans: (await readCatalogue(store)).filter((p) => p.kind !== 'addon').sort((a, b) => a.order - b.order),
    }, 200, renewal);
  }

  // After "Release to everyone" a job is started by hand (owner, 23 Dec 2026): the console says so until it has run.
  if (action === 'release-step' && req.method === 'GET') {
    const released = (await readLatest(store))?.tag ?? '';
    if (!released) return json({ state: 'none', released: '', offered: '' });
    const offered = await offeredVersion();
    return json({ state: offered === null ? 'unknown' : offered === released ? 'done' : offered && compareTags(offered, released) > 0 ? 'newer' : 'left', released, offered: offered ?? '' });
  }

  if (req.method !== 'POST') return json({ error: 'unknown' }, 404);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  if (action === 'licence-commerce') {
    if (!(await saveCatalogue(store, body?.packages))) return json({ error: 'packages' }, 400);
    await purge('licence-packages');
    return json({ ok: true });
  }

  if (action === 'limits-enforce') {
    if (typeof body?.enforce !== 'boolean') return json({ error: 'enforce' }, 400);
    return json({ ok: true, ...(await saveLimits(store, body.enforce)) });
  }
  if (action === 'guides-manifest') {
    if (body?.undo === true) {
      const undone = await undoGuidesManifestOverrideWithAudit(store, session.d);
      await purge('guides-manifest');
      return json(undone);
    }
    const updates = Array.isArray(body?.updates) ? (body.updates as GuideLinkUpdate[]) : [];
    const updated = await updateGuideYouTubeLinksWithAudit(store, updates, session.d);
    if (!updated.ok) return json({ error: updated.error }, 400);
    await purge('guides-manifest');
    return json(updated);
  }
  if (action === 'download-policy') {
    const patch: DownloadPolicyPatch = {};
    let hasField = false;
    const aliases: Record<string, keyof DownloadPolicyPatch> = {
      windows_server_available: 'windows',
      windows_client_available: 'client',
      linux_server_available: 'linux',
      macos_server_available: 'macos',
      macos_client_available: 'macosClient',
      ios_available: 'ios',
      android_available: 'android',
    };
    for (const [aliasKey, field] of Object.entries(aliases)) {
      if (body?.[aliasKey] === undefined) continue;
      if (typeof body[aliasKey] !== 'boolean') return json({ error: aliasKey }, 400);
      patch[field] = body[aliasKey] as boolean;
      hasField = true;
    }
    for (const field of DOWNLOAD_POLICY_FIELDS) {
      if (body?.[field] === undefined) continue;
      if (typeof body[field] !== 'boolean') return json({ error: field }, 400);
      patch[field] = body[field] as boolean;
      hasField = true;
    }
    if (!hasField) return json({ error: 'download-policy' }, 400);
    const { policy: saved, audit } = await saveDownloadPolicyWithAudit(store, patch, session.d);
    const [enriched, purgedLatest, purgedPolicy] = await Promise.all([
      consoleDownloadPolicy(store, saved, undefined, audit.slice(0, 20)),
      purgeLatest(),
      purgeDownloadPolicy(),
    ]);
    return json({ ok: true, ...enriched, ...(purgedLatest && purgedPolicy ? {} : { warnings: ['cdn-purge-failed'] }) });
  }
  if (action === 'features-policy') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    if (body?.switchKey !== undefined) {
      const switchKey = typeof body.switchKey === 'string' ? body.switchKey.trim() : '';
      const allowedKeys = new Set<string>([
        ...HMB_SWITCH_KEYS,
        ...DEFAULT_OFF_FEATURE_CATALOG.map((f) => f.id),
        ...OWNER_SWITCH_REGISTRY.map((s) => s.key),
      ]);
      if (!allowedKeys.has(switchKey) || typeof body.enabled !== 'boolean') {
        return bilingualError('switchKey', 'Unknown or invalid feature switch key.', 'Khóa công tắc tính năng không hợp lệ.', 400);
      }
      try {
        let registry: OwnerSwitchRegistryState | undefined;
        if (OWNER_SWITCH_REGISTRY.some((s) => s.key === switchKey)) {
          const curReg =
            ((await store.get('config/owner-switch-registry-v1', { type: 'json' })) as OwnerSwitchRegistryState | null) ??
            defaultOwnerSwitchRegistryState();
          const casRes = updateOwnerSwitchRegistryCas({
            current: curReg,
            expectedRevision: curReg.revision,
            updates: { [switchKey]: body.enabled },
          });
          if (!casRes.ok) return json({ error: casRes.error }, casRes.status);
          await store.setJSON('config/owner-switch-registry-v1', casRes.state);
          registry = casRes.state;
        }
        const featureSet = new Set<string>([...HMB_SWITCH_KEYS, ...DEFAULT_OFF_FEATURE_CATALOG.map((f) => f.id)]);
        const saved = featureSet.has(switchKey)
          ? await saveFeaturePolicy(store, { globalToggle: { featureId: switchKey, enabled: body.enabled } })
          : await readFeaturePolicy(store);
        if (switchKey === 'referral:host-program') {
          const tgState = await readReferralTimeGateState(store);
          const nextCfg = toggleReferralProgramSwitch(tgState.config, body.enabled);
          await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, nextCfg);
        }
        await Promise.all([purge('licence-packages'), purge('directory')]);
        return json({ ok: true, ...stripSeasonSwitches(saved), catalog: FEATURE_CATALOG, switches: buildHmbSwitchMap(saved), ...(registry ? { registry } : {}) });
      } catch {
        return bilingualError('save_failed', 'Could not save feature switch changes. Please try again.', 'Không thể lưu thay đổi công tắc tính năng. Vui lòng thử lại.', 500);
      }
    }
    if (body?.enforceFeatureGates !== undefined && typeof body.enforceFeatureGates !== 'boolean') {
      return bilingualError('enforceFeatureGates', 'enforceFeatureGates must be true or false.', 'enforceFeatureGates phải là đúng hoặc sai.', 400);
    }
    if (body?.globalDisable !== undefined && !Array.isArray(body.globalDisable)) {
      return bilingualError('globalDisable', 'globalDisable must be a list of feature IDs.', 'globalDisable phải là danh sách mã tính năng.', 400);
    }
    if (body?.globalEnable !== undefined && !Array.isArray(body.globalEnable)) {
      return bilingualError('globalEnable', 'globalEnable must be a list of feature IDs.', 'globalEnable phải là danh sách mã tính năng.', 400);
    }
    try {
      const saved = await saveFeaturePolicy(store, {
        ...(typeof body?.enforceFeatureGates === 'boolean' ? { enforceFeatureGates: body.enforceFeatureGates } : {}),
        ...(Array.isArray(body?.globalDisable) ? { globalDisable: normalizeFeatureIds(body.globalDisable) } : {}),
        ...(Array.isArray(body?.globalEnable) ? { globalEnable: normalizeFeatureIds(body.globalEnable) } : {}),
      });
      await Promise.all([purge('licence-packages'), purge('directory')]);
      return json({ ok: true, ...stripSeasonSwitches(saved), catalog: FEATURE_CATALOG, switches: buildHmbSwitchMap(saved) });
    } catch {
      return bilingualError('save_failed', 'Could not save feature policy. Please try again.', 'Không thể lưu chính sách tính năng. Vui lòng thử lại.', 500);
    }
  }
  if (action === 'referral-program') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const now = new Date();
    const loadSteps = async (): Promise<ReferralStepsConfig> => {
      const saved = await store.getJSON<ReferralStepsConfig>(REFERRAL_STEPS_STORE_KEY);
      if (saved && Array.isArray(saved.steps)) return saved;
      return defaultReferralStepsConfig(now);
    };
    if (body?.op === 'toggle') {
      if (typeof body.enabled !== 'boolean') {
        return bilingualError('enabled', 'Enabled flag must be true or false.', 'Trạng thái bật/tắt phải là đúng hoặc sai.', 400);
      }
      try {
        const tgState = await readReferralTimeGateState(store);
        const nextCfg = toggleReferralProgramSwitch(tgState.config, body.enabled, now);
        await store.setJSON(REFERRAL_TIMEGATE_CONFIG_KEY, nextCfg);
        await saveFeaturePolicy(store, { globalToggle: { featureId: 'referral:host-program', enabled: body.enabled } }, now);
        await Promise.all([purge('licence-packages'), purge('directory')]);
        return json({ ok: true, config: nextCfg });
      } catch {
        return bilingualError('save_failed', 'Could not save referral program setting. Please try again.', 'Không thể lưu cài đặt chương trình giới thiệu. Vui lòng thử lại.', 500);
      }
    }
    if (body?.op === 'steps-list') {
      const [stepsCfg, rawAlerts] = await Promise.all([loadSteps(), readCorruptEarnedAlerts(store)]);
      const corruptAlerts = [];
      for (const a of rawAlerts) {
        const check = await readEarnedAccountGifts(store, a.accountKey);
        if (check.ok) {
          await clearCorruptEarnedAlert(store, a.accountKey);
        } else {
          corruptAlerts.push(a);
        }
      }
      return json({ ok: true, steps: stepsCfg.steps, history: stepsCfg.history, allowedGifts: ALLOWED_REFERRAL_GIFTS, corruptAlerts });
    }
    if (body?.op === 'step-add' || body?.op === 'step-edit' || body?.op === 'step-remove') {
      const by = typeof trusted?.name === 'string' && trusted.name.trim() ? trusted.name.trim() : 'owner';
      try {
        const outcome = await mutate<
          ReferralStepsConfig,
          | { ok: true; config: ReferralStepsConfig }
          | { ok: false; code: string; errorEn: string; errorVi: string }
        >(store, REFERRAL_STEPS_STORE_KEY, async (saved) => {
          const current = saved && Array.isArray(saved.steps) ? saved : defaultReferralStepsConfig(now);
          const result =
            body.op === 'step-add'
              ? addReferralStep(current, body, now, by)
              : body.op === 'step-edit'
                ? editReferralStep(current, String(body.id ?? ''), body, now, by)
                : removeReferralStep(current, String(body.id ?? ''), now, by);
          if (!result.ok) {
            return { keep: result };
          }
          return { next: result.config, result: { ok: true, config: result.config } };
        });
        if (!outcome.ok) {
          return bilingualError(outcome.code, outcome.errorEn, outcome.errorVi, outcome.code === 'not_found' ? 404 : 400);
        }
        await Promise.all([purge('licence-packages'), purge('directory')]);
        return json({ ok: true, steps: outcome.config.steps, history: outcome.config.history, allowedGifts: ALLOWED_REFERRAL_GIFTS });
      } catch {
        return bilingualError('save_failed', 'Could not save referral steps. Please try again.', 'Không thể lưu bậc thưởng giới thiệu. Vui lòng thử lại.', 500);
      }
    }
    const [tgState, stepsCfg] = await Promise.all([readReferralTimeGateState(store), loadSteps()]);
    return json({ ok: true, config: tgState.config, records: tgState.records, steps: stepsCfg.steps, history: stepsCfg.history, allowedGifts: ALLOWED_REFERRAL_GIFTS });
  }
  if (action === 'host-features') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const now = new Date();
    if (body?.op === 'grant' || body?.op === 'revoke') {
      const machine = cleanMachine(body?.hostId ?? body?.machine);
      if (!machine) {
        return bilingualError('hostId', 'Please select or enter a valid 16-character Host ID.', 'Vui lòng chọn hoặc nhập Host ID hợp lệ gồm 16 ký tự.', 400);
      }
      if (body.op === 'revoke') {
        const featureKey = typeof body?.featureKey === 'string' ? body.featureKey.trim() : undefined;
        const featureKeys = Array.isArray(body?.featureKeys) ? normalizeFeatureIds(body.featureKeys) : undefined;
        try {
          const saved = await saveFeaturePolicy(store, { hostGrant: { op: 'revoke', machine, featureKey, featureKeys } }, now);
          await Promise.all([purge('licence-packages'), purge('directory')]);
          return json({ ok: true, policy: stripSeasonSwitches(saved), grants: listActiveHostGrants(saved, now) });
        } catch {
          return bilingualError('save_failed', 'Could not revoke host grant. Please try again.', 'Không thể thu hồi quyền của host. Vui lòng thử lại.', 500);
        }
      }
      const featureKeys = Array.isArray(body?.featureKeys) ? normalizeFeatureIds(body.featureKeys) : [];
      if (featureKeys.length === 0) {
        return bilingualError('featureKeys', 'Please select at least one feature to grant.', 'Vui lòng chọn ít nhất một tính năng để cấp quyền.', 400);
      }
      const ttl = typeof body?.ttl === 'string' ? body.ttl : (body?.permanent === true ? 'permanent' : '7d');
      const permanent = body?.permanent === true || ttl === 'permanent';
      const ttlDays = ttl === '30d' ? 30 : ttl === '7d' ? 7 : null;
      if (!permanent && ttlDays === null) {
        return bilingualError('ttl', 'Please choose a valid grant duration (7 days, 30 days, or permanent).', 'Vui lòng chọn thời hạn hợp lệ (7 ngày, 30 ngày, hoặc vĩnh viễn).', 400);
      }
      const expiresAtUtc = permanent ? null : new Date(now.getTime() + ttlDays! * 86_400_000).toISOString();
      try {
        const saved = await saveFeaturePolicy(store, {
          hostGrant: { op: 'grant', machine, featureKeys, permanent, expiresAtUtc },
        }, now);
        await Promise.all([purge('licence-packages'), purge('directory')]);
        return json({ ok: true, policy: stripSeasonSwitches(saved), grants: listActiveHostGrants(saved, now) });
      } catch {
        return bilingualError('save_failed', 'Could not save per-host grant. Please try again.', 'Không thể lưu quyền cấp cho host. Vui lòng thử lại.', 500);
      }
    }
    const machine = cleanMachine(body?.machine);
    if (!machine) return json({ error: 'machine' }, 400);
    if (body?.enable !== undefined && !Array.isArray(body.enable)) return json({ error: 'enable' }, 400);
    if (body?.disable !== undefined && !Array.isArray(body.disable)) return json({ error: 'disable' }, 400);
    const saved = await saveFeaturePolicy(store, {
      hostOverride: {
        machine,
        enable: normalizeFeatureIds(body?.enable ?? []),
        disable: normalizeFeatureIds(body?.disable ?? []),
        note: typeof body?.note === 'string' ? body.note : undefined,
      },
    });
    await Promise.all([purge('licence-packages'), purge('directory')]);
    return json({ ok: true, policy: stripSeasonSwitches(saved) });
  }
  if (action === 'host-rules') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    let saved;
    if (body?.machine !== undefined) {
      const machine = cleanMachine(body.machine);
      if (!machine) return json({ error: 'machine' }, 400);
      const switches = parseHostSwitches(body.host);
      if (!switches) return json({ error: 'host-rules' }, 400);
      saved = await saveFeaturePolicy(store, { hostRules: { host: { machine, switches } } });
    } else {
      const offline = parseHostSwitches(body?.offline, 'offline');
      const linked = parseHostSwitches(body?.linked, 'linked');
      if (!offline || !linked) return json({ error: 'host-rules' }, 400);
      saved = await saveFeaturePolicy(store, { hostRules: { offline, linked } });
    }
    return json({ ok: true, policy: stripSeasonSwitches(saved) });
  }
  if (action === 'seasons') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const now = new Date();
    const validated = validateSeasonSwitchInput(body, now);
    if (!validated.ok) return json({ error: validated.error }, 400);
    if (validated.input.action === 'emergency-stop' && body?.confirmEmergencyStop !== true) {
      return json({ error: 'confirm-required' }, 400);
    }
    const saved = await saveSeasonSwitchWithAudit(store, validated.input, trusted, now);
    return json({
      ok: true,
      seasons: VALID_SEASONS,
      rules: buildConsoleSeasonView(saved.policy, now),
      revision: saved.policy.revision,
      updatedAt: saved.policy.updatedAt,
      now: now.toISOString(),
      entry: saved.entry,
      audit: saved.audit.slice(0, 50),
      auditPending: saved.auditPending,
      ...(saved.auditPending ? { warnings: ['audit-pending'] } : {}),
    });
  }
  if (action === 'directory-manage') {
    const code = cleanShortCode(body?.code);
    if (!code) return json({ error: 'code' }, 400);
    const entry = (await store.get(`directory-codes/${code}`, { type: 'json' })) as DirectoryEntry | null;
    if (!entry) return json({ error: 'not-found' }, 404);
    if (body?.remove === true) {
      await store.delete(`directory-codes/${code}`);
      const mapped = await store.get(`directory-machine/${entry.machine}`, { type: 'text' });
      if (mapped === code) await store.delete(`directory-machine/${entry.machine}`);
      await purge('directory');
      return json({ ok: true, removed: true });
    }
    const next: DirectoryEntry = { ...entry, blocked: body?.blocked === true };
    if (body?.blocked === true) {
      next.verificationTier = 'unverified';
      next.verifiedBy = null;
      next.revocationReason = typeof body?.reasonCode === 'string' && body.reasonCode.trim() ? body.reasonCode.trim().slice(0, 64) : 'blocked';
    } else if (body?.verify === true) {
      const safeUrl = validatePublicServerUrl(entry.connectUrl);
      if (!safeUrl) return json({ error: 'invalid-connect-url' }, 400);
      const current = await resolveDirectoryVerification(store, entry, new Date());
      if (current.verificationTier === 'unverified') return json({ error: 'account-link-required' }, 409);
      next.verificationTier = 'owner-verified';
      next.verifiedBy = 'owner-manual';
      next.revocationReason = null;
      next.ownerVerifiedOrigin = new URL(safeUrl).origin;
      next.ownerVerifiedAt = new Date().toISOString();
    } else if (body?.verify === false) {
      const current = await resolveDirectoryVerification(store, { ...entry, verificationTier: 'account-linked', verifiedBy: 'automatic-host-link' }, new Date());
      next.verificationTier = current.verificationTier;
      next.verifiedBy = current.verifiedBy;
      next.revocationReason = typeof body?.reasonCode === 'string' && body.reasonCode.trim() ? body.reasonCode.trim().slice(0, 64) : 'owner-revoked';
      delete next.ownerVerifiedOrigin;
      delete next.ownerVerifiedAt;
    }
    if (body?.verify !== undefined || body?.blocked !== undefined) {
      const audit = ((await store.get('audit/directory-verify', { type: 'json' })) as unknown[] | null) ?? [];
      audit.unshift({
        timestamp: new Date().toISOString(),
        code,
        action: body?.blocked === true ? 'block' : body?.verify === true ? 'owner-verify' : body?.verify === false ? 'owner-revoke' : 'unblock',
        reasonCode: next.revocationReason ?? null,
      });
      await store.setJSON('audit/directory-verify', audit.slice(0, 100));
    }
    await store.setJSON(`directory-codes/${code}`, next);
    await purge('directory');
    return json({ ok: true, entry: next });
  }
  if (action === 'reports') {
    const saved = await saveReportSettings(store, body);
    return saved ? json({ ok: true, ...saved }) : json({ error: 'reports' }, 400);
  }
  if (action === 'limits-aside') {
    if (typeof body?.key !== 'string' || typeof body.fingerprint !== 'string') return json({ error: 'flag' }, 400);
    if (!(await setFlagAside(store, body.key, new Date(), body.fingerprint))) return json({ error: 'flag changed' }, 409);
    return json({ ok: true });
  }

  if (action === 'payment-policy') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const enabledInput = typeof body?.enabled === 'boolean' ? body.enabled : body?.stripeEnabled;
    if (typeof enabledInput !== 'boolean') return json({ error: 'stripeEnabled' }, 400);
    if (body?.mode !== undefined && body.mode !== 'test' && body.mode !== 'live') {
      return json({ error: 'invalid_mode' }, 400);
    }
    if (body?.expectedRevision !== undefined && (!Number.isInteger(body.expectedRevision) || (body.expectedRevision as number) < 0)) {
      return json({ error: 'invalid_expected_revision' }, 400);
    }
    try {
      const saved = await savePaymentPolicyWithAudit(store, enabledInput, trusted, new Date(), {
        mode: body?.mode as 'test' | 'live' | undefined,
        expectedRevision: body?.expectedRevision as number | undefined,
        confirmModeSwitch: typeof body?.confirmModeSwitch === 'string' ? body.confirmModeSwitch : null,
        webhookReplayWindowSeconds: body?.webhookReplayWindowSeconds as number | undefined,
      });
      await purge('licence-packages');
      return json({ ok: true, paymentPolicy: saved.policy, audit: saved.audit.slice(0, 20) });
    } catch (err) {
      if (err instanceof PaymentPolicyError) {
        return json({ error: err.code }, err.status);
      }
      throw err;
    }
  }

  // PayOS keys typed in the console (null clears them); the answer never repeats the keys.
  if (action === 'shop-payos') {
    if (!(await savePayos(store, body?.payos ?? null))) return json({ error: 'payos' }, 400);
    await purge('licence-packages');
    return json({ ok: true, payStatus: await paymentStatus(store) });
  }

  // The owner's bank for transfers from a VietQR code (null clears it).
  if (action === 'shop-bank') {
    if (!(await saveBankSettings(store, body?.bank ?? null))) return json({ error: 'bank' }, 400);
    await purge('licence-packages');
    return json({ ok: true, bank: await bankSettings(store) });
  }

  // Host donation strip settings (master toggle, methods, amounts, EN/VI texts).
  if (action === 'shop-donate') {
    const saved = await saveDonateSettings(store, body?.donate);
    if (!saved) return json({ error: 'donate' }, 400);
    await purge('licence-packages');
    return json({ ok: true, donate: saved });
  }

  // A bank transfer donation seen on the statement or cancelled (never issues a licence).
  if (action === 'shop-donation-paid' || action === 'shop-donation-cancel') {
    try {
      const donation = action === 'shop-donation-paid'
        ? await markDonationPaid(store, body.donation, new Date(), { amount: body.amount, note: body.note })
        : await cancelDonationTransfer(store, body.donation);
      return json({ ok: true, status: donation.status });
    } catch (error) {
      if (error instanceof ShopError) return json({ error: error.code }, error.status);
      throw error;
    }
  }

  // A bank transfer seen on the statement: the licence is signed and goes to the server like after a webhook.
  if (action === 'shop-order-paid' || action === 'shop-order-cancel') {
    try {
      const order = action === 'shop-order-paid' ? await markTransferPaid(store, body.order, new Date(), { amount: body.amount, note: body.note }) : await cancelTransfer(store, body.order);
      return json({ ok: true, status: order.status, licenceId: order.licenceId ?? null });
    } catch (error) {
      if (error instanceof ShopError) return json({ error: error.code }, error.status);
      throw error;
    }
  }

  if (action === 'make-key') {
    const existing = await licenceKey(store);
    if (existing) return json({ publicPem: existing.publicPem, made: existing.made });
    const key = makeLicenceKey();
    await store.setJSON('keys/licence', key);
    return json({ publicPem: key.publicPem, made: key.made });
  }

  // The release key (lib/release-sign.mts): made once; replacing it needs {replace: true}.
  if (action === 'make-release-key') {
    const outcome = await makeReleaseKey(store, body.replace === true);
    if (!outcome.made) return json({ error: 'exists', ...outcome.key }, 409);
    await purge('release-key');
    return json(outcome.key);
  }

  // Console-managed signing keys ('hvr', 'admin-auth', 'hub-link'): auto-generated on first use, rotated on demand.
  if (action === 'managed-key') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const purpose = body.purpose;
    const keyAction = body.action;
    if (!isManagedPurpose(purpose)) return json({ error: 'purpose' }, 400);
    if (keyAction !== 'rotate') return json({ error: 'action' }, 400);
    try {
      const out = await rotateManagedEd25519Key(store, purpose, trusted);
      const [keys, purged] = await Promise.all([
        listManagedKeysStatus(store),
        purpose === 'hvr'
          ? Promise.all([purgeHvrLatest(), purge('hvr-release-key')]).then(([a, b]) => a && b)
          : purpose === 'hub-link'
            ? purge('hub-link-key')
            : Promise.resolve(true),
      ]);
      return json({
        ok: true,
        purpose,
        action: keyAction,
        key: out.key,
        keys,
        audit: out.audit.slice(0, 20),
        ...(purged ? {} : { warnings: ['cdn-purge-failed'] }),
      });
    } catch (error) {
      if (error instanceof ManagedKeyError) {
        const safeMessage =
          error.code === 'config'
            ? 'Signing key configuration unavailable.'
            : 'Managed key operation failed.';
        return json({ error: error.code, message: safeMessage }, error.status);
      }
      throw error;
    }
  }

  // Permanently retires legacy HNMO RELEASE_PUBLISH_KEY HMAC once GitHub OIDC on main has succeeded at least once.
  if (action === 'retire-release-publish-key') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const outcome = await retireHnmoHmacKey(store, trusted);
    if (!outcome.ok) return json({ error: outcome.reason }, outcome.status);
    return json({ ok: true, ...(await buildKeysAndSecretsInventory(store)), audit: outcome.audit.slice(0, 30) });
  }

  // Owner-only Host Accounts actions: disable (revokes link receipts/host-links), enable, or delete (same PII cleanup as /api/account/me).
  // Testers for a new release (i366): "Release to everyone", "Withdraw", and which linked hosts get it first.
  if (action === 'test-release') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const tag = cleanText(body.tag, 40);
    if (!TAG.test(tag)) return json({ error: 'tag' }, 400);
    if (body.action === 'release') return releaseTestToEveryone(store, tag, trusted);
    if (body.action !== 'withdraw') return json({ error: 'action' }, 400);
    return await withdrawTestRelease(store, tag, await readLatest(store), trusted) ? json({ ok: true, tag }) : json({ error: 'not-waiting' }, 409);
  }

  if (action === 'tester') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const machine = cleanText(body.machine, 80).toLowerCase();
    if (!/^[0-9a-f]{8,32}$/.test(machine) || typeof body.on !== 'boolean') return json({ error: 'machine' }, 400);
    return await setTester(store, machine, body.on, trusted) === 'ok' ? json({ ok: true, machine, on: body.on }) : json({ error: 'not-linked' }, 409);
  }

  if (action === 'verify-audit') {
    const headerErr = requireConsoleHeader(req);
    if (headerErr) return headerErr;
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const report = await verifyAllHubAuditChains(store);
    return json({ ok: true, ...report });
  }

  if (action === 'maintenance-step-up') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const target = body.enabled === true ? 'enable' : 'disable';
    const issued = await issueConsoleCanaryStepUpToken(store, trusted, 'maintenance-toggle', target);
    return json({ ok: true, stepUpToken: issued.stepUpToken, expiresAt: issued.expiresAt });
  }

  if (action === 'maintenance-mode') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    if (typeof body.enabled !== 'boolean') return json({ error: 'enabled' }, 400);
    const target = body.enabled ? 'enable' : 'disable';
    const stepUp = await consumeStepUpToken(store, trusted, body.stepUpToken, target, new Date(), process.env, 'maintenance-toggle');
    if (!stepUp.ok) {
      return json({ error: stepUp.reason === 'step-up-required' ? 'step-up-required' : 'step-up-invalid', reason: stepUp.reason }, 403);
    }
    const res = await saveMaintenanceMode(store, {
      enabled: body.enabled,
      retryAfterSeconds: typeof body.retryAfterSeconds === 'number' ? body.retryAfterSeconds : undefined,
      expectedRevision: typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined,
    }, trusted);
    return res.ok ? json({ ok: true, maintenance: res.policy }) : json({ error: res.error, currentRevision: res.currentRevision }, 409);
  }

  if (action === 'backup-step-up') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const manifestSha256 = cleanText(body.manifestSha256, 80).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(manifestSha256)) return json({ error: 'manifestSha256' }, 400);
    const issued = await issueConsoleCanaryStepUpToken(store, trusted, 'backup-restore', manifestSha256);
    return json({ ok: true, stepUpToken: issued.stepUpToken, expiresAt: issued.expiresAt });
  }

  if (action === 'hub-backup') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const subAction = body.action;
    if (subAction === 'export') {
      const manifest = await exportHubBackup(store, trusted);
      return json({ ok: true, manifest });
    }
    if (subAction === 'verify') {
      const res = verifyHubBackup(body.manifest);
      return res.ok ? json({ ok: true, manifestSha256: res.manifest.manifestSha256, entryCount: res.manifest.entryCount }) : json({ error: res.error }, 400);
    }
    if (subAction === 'restore') {
      const dryRun = body.dryRun === true;
      if (!dryRun) {
        const targetSha = typeof (body.manifest as { manifestSha256?: unknown } | undefined)?.manifestSha256 === 'string'
          ? (body.manifest as { manifestSha256: string }).manifestSha256
          : '';
        const stepUp = await consumeStepUpToken(store, trusted, body.stepUpToken, targetSha, new Date(), process.env, 'backup-restore');
        if (!stepUp.ok) {
          return json({ error: stepUp.reason === 'step-up-required' ? 'step-up-required' : 'step-up-invalid', reason: stepUp.reason }, 403);
        }
      }
      const res = await restoreHubBackup(store, body.manifest, trusted, { dryRun });
      return res.ok ? json({ ...res, audit: (await readBackupAudit(store)).slice(0, 10) }) : json({ error: res.error }, 400);
    }
    return json({ error: 'action' }, 400);
  }

  if (action === 'canary-step-up') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const purpose = body.purpose;
    if (purpose !== 'canary-promote' && purpose !== 'canary-withdraw') return json({ error: 'purpose' }, 400);
    const tag = cleanText(body.tag, 40);
    if (!TAG.test(tag)) return json({ error: 'tag' }, 400);
    const issued = await issueConsoleCanaryStepUpToken(store, trusted, purpose, tag);
    return json({ ok: true, stepUpToken: issued.stepUpToken, expiresAt: issued.expiresAt });
  }

  if (action === 'pilot-release') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const subAction = body.action;
    const expectedRevision = typeof body.expectedRevision === 'number' && Number.isInteger(body.expectedRevision)
      ? body.expectedRevision
      : undefined;
    if (subAction === 'stage') {
      const res = await stagePilotRelease(store, {
        tag: cleanText(body.tag, 40),
        manifestSha256: cleanText(body.manifestSha256, 80),
        targetManifestSha256: body.targetManifestSha256 as Record<string, string> | undefined,
        signatureVerified: body.signatureVerified === true,
        signatureKeyId: typeof body.signatureKeyId === 'string' ? body.signatureKeyId : null,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        notesVi: typeof body.notesVi === 'string' ? body.notesVi : undefined,
        testMachineIds: body.testMachineIds,
        expectedRevision,
        by: trusted,
      });
      return res.ok ? json({ ok: true, pilot: res.pilot }) : json({ error: res.error, currentRevision: res.currentRevision, currentStatus: res.currentStatus }, res.status);
    }
    if (subAction === 'allowlist' || subAction === 'set-testers') {
      const res = await setPilotTestMachineIds(store, body.testMachineIds, trusted, new Date(), expectedRevision);
      return res.ok ? json({ ok: true, pilot: res.pilot }) : json({ error: res.error, currentRevision: res.currentRevision, currentStatus: res.currentStatus }, res.status);
    }
    if (subAction === 'start-pilot') {
      const res = await startPilotRelease(store, cleanText(body.tag, 40), trusted, new Date(), expectedRevision);
      return res.ok ? json({ ok: true, pilot: res.pilot }) : json({ error: res.error, currentRevision: res.currentRevision, currentStatus: res.currentStatus }, res.status);
    }
    if (subAction === 'promote') {
      const tag = cleanText(body.tag, 40);
      const stepUp = await consumeStepUpToken(store, trusted, body.stepUpToken, tag, new Date(), process.env, 'canary-promote');
      if (!stepUp.ok) {
        return json({ error: stepUp.reason === 'step-up-required' ? 'step-up-required' : 'step-up-invalid', reason: stepUp.reason }, 403);
      }
      const res = await promotePilotToLatest(store, tag, trusted, new Date(), expectedRevision);
      return res.ok
        ? json({ ok: true, latest: res.latest, pilot: res.pilot })
        : json({ error: res.error, currentRevision: res.currentRevision, currentStatus: res.currentStatus }, res.status);
    }
    if (subAction === 'withdraw') {
      const currentPilot = await readPilotRelease(store);
      const tag = cleanText(body.tag, 40) || currentPilot?.tag || '';
      const stepUp = await consumeStepUpToken(store, trusted, body.stepUpToken, tag, new Date(), process.env, 'canary-withdraw');
      if (!stepUp.ok) {
        return json({ error: stepUp.reason === 'step-up-required' ? 'step-up-required' : 'step-up-invalid', reason: stepUp.reason }, 403);
      }
      const res = await withdrawPilotRelease(store, trusted, new Date(), expectedRevision, typeof body.reason === 'string' ? body.reason : undefined);
      return res.ok
        ? json({ ok: true, tag: res.tag, pilot: res.pilot })
        : json({ error: res.error, currentRevision: res.currentRevision, currentStatus: res.currentStatus }, res.status);
    }
    return json({ error: 'action' }, 400);
  }

  if (action === 'host-account-action') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const accountId = cleanText(body.accountId, 80);
    const acctAction = body.action;
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(accountId)) return json({ error: 'accountId' }, 400);
    if (acctAction !== 'disable' && acctAction !== 'enable' && acctAction !== 'delete') return json({ error: 'action' }, 400);
    const outcome = acctAction === 'disable'
      ? await disableHostAccount(store, accountId, trusted)
      : acctAction === 'enable'
        ? await enableHostAccount(store, accountId, trusted)
        : await deleteHostAccount(store, accountId, trusted);
    if (!outcome.ok) return json({ error: 'not-found' }, outcome.status);
    const { ok: _ok, ...rest } = outcome;
    return json({ ok: true, action: acctAction, accountId, ...rest });
  }

  if (action === 'legacy-cutover') {
    const rawIso = typeof body.legacyCutoverUtc === 'string' ? body.legacyCutoverUtc : '';
    const saved = await saveLegacyCutoverUtc(store, rawIso);
    if (!saved) return json({ error: 'Enter a valid ISO UTC timestamp (e.g. 2026-12-20T00:00:00Z).' }, 400);
    return json({ ok: true, legacyCutoverUtc: saved.legacyCutoverUtc, legacyCutoverSource: saved.source });
  }

  if (action === 'issue') {
    const key = await licenceKey(store);
    if (!key) return json({ error: 'Make the licence key first (Security).' }, 400);
    const requestId = cleanText(body.request, 60) || null;
    const request = requestId ? (await store.get(`requests/${requestId}`, { type: 'json' })) as RequestRecord | null : null;
    const licensee = cleanText(body.licensee, 100);
    const maxPlayers = typeof body.maxPlayers === 'number' ? Math.round(body.maxPlayers) : 0;
    const expires = cleanText(body.expires, 10) || null;
    const machine = cleanText(body.machine, 32);
    if (!licensee || maxPlayers < 1 || maxPlayers > 100000) return json({ error: 'A name and 1 or more players are needed.' }, 400);
    if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) return json({ error: 'The end date is YYYY-MM-DD.' }, 400);
    if (!EXACT_MACHINE_RE.test(machine)) return json({ error: 'The computer id must be exactly 16 lowercase hex characters.' }, 400);
    const id = `L-${sydneyDay()}-${randomUUID().slice(0, 6)}`;
    const features = normalizeFeatureIds(body.features);
    const licence: LicenceBody = {
      licensee,
      maxPlayers,
      expires,
      machine,
      issued: new Date().toISOString(),
      id,
      legacyAllowed: false,
      ...(features.length ? { features } : {}),
    };
    const file = signLicence(licence, privatePem(key));
    const accountId = request?.accountId && request.machine === machine ? request.accountId : null;
    const record: LicenceRecord = { ...licence, requestId, revoked: null, allowedConcurrentBoots: 1, file, ...(accountId ? { accountId } : {}) };
    await store.setJSON(`licences/${id}`, record);
    if (accountId) await linkLicenceToAccount(store, accountId, id);
    if (request) await store.setJSON(`requests/${request.id}`, { ...request, status: 'issued', licenceId: id, licence: file, decidedAt: new Date().toISOString() });
    return json({ ok: true, licence: record });
  }

  // The owner gives one or several computers a licence at once; with preview it only tells what would change.
  if (action === 'grant-licences') {
    const list = Array.isArray(body.machines) ? body.machines : [];
    const machines = [...new Set(list.map((m) => cleanText(m, 32).toLowerCase()))];
    if (!machines.length || machines.length > 100 || machines.some((m) => !/^[0-9a-f]{8,32}$/.test(m))) return json({ error: 'machines' }, 400);
    const grant = readGrant(body.grant);
    if (!grant) return json({ error: 'grant' }, 400);
    const batch = cleanText(body.batch, 60);
    if (body.preview !== true && !/^[A-Za-z0-9-]{8,60}$/.test(batch)) return json({ error: 'batch' }, 400);
    if (body.preview !== true && !(await licenceKey(store))) return json({ error: 'Make the licence key first (Security).' }, 400);
    const hosts = await Promise.all(machines.map(async (machine) => {
      const [host, setup] = await Promise.all([
        store.get(`hosts/${machine}`, { type: 'json' }) as Promise<HostRecord | null>,
        store.get(`setups/${machine}`, { type: 'json' }) as Promise<SetupRecord | null>,
      ]);
      const was = (body.seen as Record<string, unknown> | undefined)?.[machine];
      const account = (body.accounts as Record<string, unknown> | undefined)?.[machine];
      return { machine, name: cleanText(host?.latest?.game?.name ?? setup?.game?.name, 100), ...(typeof was === 'string' ? { seen: was.slice(0, 80) } : {}), ...(typeof account === 'string' ? { account: account.slice(0, 80) } : {}) };
    }));
    // The audit entry is there before the first change, so a press that stops half-way still shows; the results follow.
    const at = new Date().toISOString();
    const audit = { at, action: 'grant', deviceId: session.d, grant, machines };
    const auditKey = `audit/grant-${at}-${batch}`;
    if (body.preview !== true) await store.setJSON(auditKey, { ...audit, results: null });
    const results = await grantLicences(store, hosts, grant, { batch, preview: body.preview === true });
    if (body.preview !== true) {
      await store.setJSON(auditKey, { ...audit, results: results.map(({ now: _now, ...r }) => r) });
    }
    return json({ ok: true, results });
  }

  if (action === 'decline') {
    const id = cleanText(body.request, 60);
    const request = (await store.get(`requests/${id}`, { type: 'json' })) as RequestRecord | null;
    if (!request) return json({ error: 'unknown request' }, 404);
    await store.setJSON(`requests/${id}`, { ...request, status: 'declined', decidedAt: new Date().toISOString() });
    return json({ ok: true });
  }

  if (action === 'revoke') {
    const id = cleanText(body.licence, 60);
    const updated = await setWithdrawal(store, id, body.undo === true ? 'back' : body.scope === 'extras' ? 'extras' : 'full');
    if (!updated) return json({ error: 'unknown licence' }, 404);
    return json({ ok: true, revoked: updated.revoked, revokedScope: updated.revokedScope ?? null, revokedReason: updated.revokedReason ?? null });
  }

  // Owner-only: clears the TOFU-pinned heartbeat Ed25519 key for a machine when a legitimate host loses its beat key file.
  if (action === 'reset-client-key') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const id = cleanText(body.licence, 80);
    if (!/^[A-Za-z0-9_-]{3,80}$/.test(id)) return json({ error: 'licence' }, 400);
    const machine = cleanMachine(body.machine);
    if (!machine) return json({ error: 'machine' }, 400);
    const result = await mutate<LicenceRecord, { found: boolean; removed: boolean }>(store, `licences/${id}`, async (cur) => {
      if (!cur) return { keep: { found: false, removed: false } };
      if (!cur.clientPubKeySpki || !(machine in cur.clientPubKeySpki)) {
        return { keep: { found: true, removed: false } };
      }
      const { [machine]: _gone, ...rest } = cur.clientPubKeySpki;
      const { clientPubKeySpki: _drop, ...withoutPins } = cur;
      const next: LicenceRecord = Object.keys(rest).length > 0
        ? { ...withoutPins, clientPubKeySpki: rest }
        : withoutPins;
      return { next, result: { found: true, removed: true } };
    });
    if (!result.found) return json({ error: 'unknown licence' }, 404);
    await clearLedgerClientPubKey(store, id, machine);
    await appendClientKeyResetAudit(store, {
      timestamp: new Date().toISOString(),
      deviceId: trusted,
      licenceId: id,
      machine,
      removed: result.removed,
    });
    return json({ ok: true, licence: id, machine, removed: result.removed });
  }

  // A host's new computer (/account?confirm=computer): the owner's answer, and the switch that every one needs it.
  if (action === 'confirm-computer') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const licenceId = cleanText(body.licence, 80);
    const id = cleanText(body.id, 60);
    if (!/^[A-Za-z0-9_-]{3,80}$/.test(licenceId) || !id || (body.decision !== 'approve' && body.decision !== 'refuse')) return json({ error: 'confirm-computer' }, 400);
    const result = await decideComputer(store, { licenceId, id, approve: body.decision === 'approve', deviceId: trusted });
    return result === 'gone' ? json({ error: 'gone' }, 409) : json({ ok: true, result });
  }

  if (action === 'confirm-computer-switch') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    if (typeof body.ownerOnly !== 'boolean') return json({ error: 'ownerOnly' }, 400);
    await saveOwnerOnly(store, body.ownerOnly, trusted);
    return json({ ok: true, ownerOnly: body.ownerOnly });
  }

  // The developer marks computers as test machines or real hosts (one, or several at once).
  if (action === 'mark') {
    const list = Array.isArray(body.machines) ? body.machines : [body.machine];
    const machines = list.map((m) => cleanText(m, 32).toLowerCase()).filter((m) => /^[0-9a-f]{8,32}$/.test(m)).slice(0, 500);
    if (!machines.length || typeof body.test !== 'boolean') return json({ error: 'machine and test' }, 400);
    const at = new Date().toISOString();
    for (const machine of machines) {
      const developer = ((await store.get(`marks/${machine}`, { type: 'json' })) as MachineMark | null)?.developer === true;
      await store.setJSON(`marks/${machine}`, { machine, test: body.test, at, ...(developer ? { developer } : {}) } satisfies MachineMark);
    }
    return json({ ok: true, marked: machines.length });
  }

  // One of the developer's own computers: as many HNMO folders at once as he likes. It also counts as a test machine.
  if (action === 'developer-machine') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const machine = cleanText(body.machine, 32).toLowerCase();
    if (!EXACT_MACHINE_RE.test(machine) || typeof body.on !== 'boolean') return json({ error: 'machine' }, 400);
    await store.setJSON(`marks/${machine}`, { machine, test: true, at: new Date().toISOString(), ...(body.on ? { developer: true } : {}) } satisfies MachineMark);
    return json({ ok: true, machine, on: body.on });
  }

  // The newest HNMO release: what servers' update check and their website's download link get (/api/latest).
  if (action === 'latest') {
    const tag = cleanText(body.tag, 40);
    const url = cleanText(body.url, 500);
    if (url && !/^https:\/\/[^\s]+$/.test(url)) return json({ error: 'The link starts with https://.' }, 400);
    if (tag && !/^\d+\.\d+\.\d+$/.test(tag)) return json({ error: 'The version is like 1.0.0.' }, 400);
    if (tag && heldForTest(await readTestRelease(store), tag, (await readLatestSafe(store)).latest)) {
      return json({ error: `HNMO ${tag} is a test version. Use "Release to everyone" in "Test a new release first"; a withdrawn version is not released.` }, 409);
    }
    let manifestSha256: string | undefined;
    let hasMacos: boolean | undefined;
    let macosManifestSha256: string | undefined;
    let targetManifestSha256: Record<string, string> | undefined;
    let priorLegacy: { tag: string; published: string; manifestSha256?: string } | null = null;
    if (tag && releaseStorage()) {
      const verified = await verifyRelease(tag, store);
      if (!verified.ok) {
        if (verified.kind === 'storage') {
          return json({ error: 'Could not reach release storage to verify files.' }, 502);
        }
        return json({
          error: `Release ${tag} files are missing or invalid in storage (${verified.reason}).`,
          reason: verified.reason,
          ...(verified.missing ? { missing: verified.missing } : {}),
        }, 409);
      }
      manifestSha256 = verified.manifestSha256;
      hasMacos = verified.hasMacos;
      macosManifestSha256 = verified.macosManifestSha256;
      targetManifestSha256 = verified.targetManifestSha256;
      if (!hasMacos) {
        const before = (await readLatestSafe(store)).latest;
        const legacyRes = await resolveLegacyPriorMacos(before, tag, store);
        if (!legacyRes.ok) {
          return json({ error: 'Could not reach release storage to verify files.' }, 502);
        }
        priorLegacy = legacyRes.entry;
      }
    }
    const published = new Date().toISOString();
    // Same record and same compare-and-set as the package workflow's publish (lib/latest-state.mts). Going below the
    // highest version ever offered, or unpublishing, freezes the workflow's endpoint until the owner resumes it.
    const outcome = await updateLatest<{ held: boolean }>(store, (current) => {
      if (!tag) {
        if (!current || (!current.tag && current.frozen)) return { result: { held: Boolean(current?.frozen) } };
        return {
          next: {
            tag: '',
            url: '',
            notes: '',
            published,
            frozen: true,
            macosTag: '',
            ...(current.macosHistory?.length ? { macosHistory: current.macosHistory } : {}),
          },
          result: { held: true },
        };
      }
      // The download link may stay empty: the release's own HNMO.zip on the update storage is used then.
      const back = Boolean(current?.highWaterTag) && compareTags(tag, current!.highWaterTag!) < 0;
      const macState = computeNextMacosState({
        tag,
        published,
        hasMacos,
        macosManifestSha256,
        current,
        priorVerifiedLegacy: priorLegacy,
        clampToTarget: true,
      });
      return {
        next: {
          tag,
          url,
          notes: cleanText(body.notes, 4000),
          published,
          ...(manifestSha256 ? { manifestSha256 } : {}),
          ...(targetManifestSha256 ? { targetManifestSha256 } : {}),
          ...(back ? { frozen: true } : {}),
          ...macState,
        },
        result: { held: back },
      };
    });
    if (outcome.busy) return json({ error: 'The release record changed at the same moment. Try again.' }, 503);
    let purged = true;
    if (outcome.committed) {
      const purgeTags: ('latest' | 'download-policy')[] = ['latest'];
      if (shouldPurgeDownloadPolicy(outcome.previous, outcome.committed)) purgeTags.push('download-policy');
      purged = await executePurgesWithPending(store, purgeTags);
    }
    return json({ ok: true, latest: outcome.committed?.tag ? outcome.committed : null, held: outcome.result.held, ...(purged ? {} : { warnings: ['cdn-purge-failed'] }) });
  }

  // Lets the package workflow publish again after the owner went back or unpublished by hand (the record keeps its version).
  if (action === 'latest-resume') {
    const outcome = await updateLatest(store, (current) => current?.frozen
      ? {
          next: {
            tag: current.tag,
            url: current.url,
            notes: current.notes,
            published: current.published,
            ...(current.manifestSha256 ? { manifestSha256: current.manifestSha256 } : {}),
            ...(current.macosTag !== undefined ? { macosTag: current.macosTag } : {}),
            ...(current.macosPublished ? { macosPublished: current.macosPublished } : {}),
            ...(current.macosManifestSha256 ? { macosManifestSha256: current.macosManifestSha256 } : {}),
            ...(current.macosCommitSha ? { macosCommitSha: current.macosCommitSha } : {}),
            ...(current.macosHistory?.length ? { macosHistory: current.macosHistory } : {}),
            ...(current.targetManifestSha256 ? { targetManifestSha256: current.targetManifestSha256 } : {}),
          },
          result: true,
        }
      : { result: false });
    if (outcome.busy) return json({ error: 'The release record changed at the same moment. Try again.' }, 503);
    const purged = outcome.result ? await executePurgesWithPending(store, ['latest']) : true;
    return json({ ok: true, resumed: outcome.result, ...(purged ? {} : { warnings: ['cdn-purge-failed'] }) });
  }

  // HVR (HNMO VPS Remote) release management from the private hub console.
  if (action === 'hvr-latest') {
    const tag = cleanText(body.tag, 40);
    if (tag && !/^\d+\.\d+\.\d+$/.test(tag)) return json({ error: 'The version is like 0.2.0.' }, 400);
    let verifiedManifest: HvrManifestDoc | undefined;
    let manifestSha256: string | undefined;
    if (tag) {
      const verified = await verifyHvrRelease(tag, store);
      if (!verified.ok) {
        if (verified.kind === 'storage') {
          return json({ error: 'HVR storage (HVR_UPDATES_URL) is not configured or unreachable to verify HVR files.' }, 502);
        }
        return json({
          error: `HVR ${tag} files are missing or invalid in Cloudflare R2 (${verified.reason}).`,
          reason: verified.reason,
          ...(verified.missing ? { missing: verified.missing } : {}),
        }, 409);
      }
      verifiedManifest = verified.manifest;
      manifestSha256 = verified.manifestSha256;
    }
    const published = new Date().toISOString();
    const notesInput = cleanText(body.notes, 4000);
    const notesViInput = cleanText(body.notesVi, 4000);
    const outcome = await updateHvrLatest<{ held: boolean }>(store, (current) => {
      if (!tag) {
        if (!current || (!current.tag && current.frozen)) return { result: { held: Boolean(current?.frozen) } };
        return { next: { tag: '', notes: '', published, frozen: true }, result: { held: true } };
      }
      const back = Boolean(current?.highWaterTag) && compareTags(tag, current!.highWaterTag!) < 0;
      return {
        next: {
          tag,
          notes: notesInput || verifiedManifest?.notes?.en || '',
          ...(notesViInput || verifiedManifest?.notes?.vi ? { notesVi: notesViInput || verifiedManifest?.notes?.vi } : {}),
          published,
          ...(verifiedManifest?.commit ? { commit: verifiedManifest.commit } : current?.commit ? { commit: current.commit } : {}),
          ...(verifiedManifest?.keyId ? { keyId: verifiedManifest.keyId } : current?.keyId ? { keyId: current.keyId } : {}),
          ...(manifestSha256 ? { manifestSha256 } : {}),
          ...(verifiedManifest?.assets ? { assets: verifiedManifest.assets } : current?.assets ? { assets: current.assets } : {}),
          ...(back ? { frozen: true } : {}),
        },
        result: { held: back },
      };
    });
    if (outcome.busy) return json({ error: 'The HVR release record changed at the same moment. Try again.' }, 503);
    const purged = await purgeHvrLatest();
    return json({ ok: true, hvrLatest: outcome.committed?.tag ? outcome.committed : null, held: outcome.result.held, ...(purged ? {} : { warnings: ['cdn-purge-failed'] }) });
  }

  if (action === 'hvr-latest-resume') {
    const outcome = await updateHvrLatest(store, (current) => current?.frozen
      ? {
          next: {
            tag: current.tag,
            notes: current.notes,
            ...(current.notesVi ? { notesVi: current.notesVi } : {}),
            published: current.published,
            ...(current.commit ? { commit: current.commit } : {}),
            ...(current.keyId ? { keyId: current.keyId } : {}),
            ...(current.manifestSha256 ? { manifestSha256: current.manifestSha256 } : {}),
            ...(current.assets ? { assets: current.assets } : {}),
          },
          result: true,
        }
      : { result: false });
    if (outcome.busy) return json({ error: 'The HVR release record changed at the same moment. Try again.' }, 503);
    const purged = outcome.result ? await purgeHvrLatest() : true;
    return json({ ok: true, resumed: outcome.result, ...(purged ? {} : { warnings: ['cdn-purge-failed'] }) });
  }

  if (action === 'delete-licence') {
    if (!(await trustedDevice(req, store))) return json({ error: 'device' }, 403);
    const id = cleanText(body.licence, 80);
    if (!id) return json({ error: 'licence' }, 400);
    const removed = await deleteLicence(store, id);
    return removed ? json({ ok: true, deleted: id }) : json({ error: 'unknown licence' }, 404);
  }

  if (action === 'delete-machine') {
    if (!(await trustedDevice(req, store))) return json({ error: 'device' }, 403);
    const id = cleanText(body.machine, 80);
    if (!/^[0-9a-f]{8,32}$/i.test(id)) return json({ error: 'machine' }, 400);
    const machine = id.toLowerCase();
    await deleteMachine(store, machine);
    return json({ ok: true, deleted: machine });
  }

  // Removes an entry the owner no longer wants. Money records stay: only orders that were never paid can go, and a
  // licence is withdrawn, not deleted via forget (use delete-licence to erase licence + IPs). A computer that reports again shows up again.
  if (action === 'forget') {
    const id = cleanText(body.id, 80);
    if (body.kind === 'machine') {
      if (!(await trustedDevice(req, store))) return json({ error: 'device' }, 403);
      if (!/^[0-9a-f]{8,32}$/i.test(id)) return json({ error: 'machine' }, 400);
      const machine = id.toLowerCase();
      await deleteMachine(store, machine);
      return json({ ok: true });
    }
    if (body.kind === 'request') {
      if (!/^[A-Za-z0-9_-]{1,60}$/.test(id) || !(await store.get(`requests/${id}`))) return json({ error: 'request' }, 404);
      await store.delete(`requests/${id}`);
      return json({ ok: true });
    }
    if (body.kind === 'order') {
      const order = /^[A-Za-z0-9_-]{1,60}$/.test(id) ? (await store.get(`shop-orders/${id}`, { type: 'json' })) as { status?: string } | null : null;
      if (!order) return json({ error: 'order' }, 404);
      if (!['pending', 'awaiting-transfer'].includes(order.status ?? '')) return json({ error: 'paid orders stay' }, 409);
      await store.delete(`shop-orders/${id}`);
      return json({ ok: true });
    }
    if (body.kind === 'donation') {
      const donation = /^[A-Za-z0-9_-]{1,60}$/.test(id) ? (await store.get(`donations/${id}`, { type: 'json' })) as { status?: string } | null : null;
      if (!donation) return json({ error: 'donation' }, 404);
      if (!['pending', 'awaiting-transfer', 'cancelled', 'expired', 'failed'].includes(donation.status ?? '')) return json({ error: 'paid donations stay' }, 409);
      await store.delete(`donations/${id}`);
      await removeDonationFromIndex(store, id);
      return json({ ok: true });
    }
    return json({ error: 'kind' }, 400);
  }

  if (action === 'forget-device') {
    const id = cleanText(body.device, 60);
    await store.delete(`devices/${id}`);
    return json({ ok: true });
  }

  if (action === 'push-subscribe') {
    const label = cleanText(body.label, 120) || cleanText(req.headers.get('user-agent'), 120) || 'Browser';
    const sub = await savePushSubscription(store, body.subscription, label, new Date());
    if (!sub) return json({ error: 'subscription' }, 400);
    return json({ ok: true, subscription: sub });
  }

  if (action === 'push-unsubscribe') {
    const ok = await deletePushSubscription(store, cleanText(body.id, 40));
    return ok ? json({ ok: true }) : json({ error: 'subscription' }, 404);
  }

  if (action === 'push-test') {
    const result = await sendPushToAll(store, {
      title: 'HNMO console test',
      body: 'Push notifications are active on this device.',
      url: `${base}/#stats`,
      tag: 'hnmo-test',
    });
    return json({ ok: true, ...result });
  }

  if (action === 'notify-settings') {
    const saved = await saveNotifySettings(store, body);
    return saved ? json({ ok: true, ...saved }) : json({ error: 'settings' }, 400);
  }

  if (action === 'dev-qa-toggle') {
    const guard = await requireTrustedDevice(req, store, session);
    if (guard instanceof Response) return guard;
    if (typeof body.enabled !== 'boolean') return json({ error: 'invalid_enabled' }, 400);
    const policy = await saveDevQaPolicy(store, body.enabled);
    return json({ ok: true, ...policy });
  }

  if (action === 'dev-qa-issue') {
    const guard = await requireTrustedDevice(req, store, session);
    if (guard instanceof Response) return guard;
    const issued = await issueDevQaLease(store, body);
    if ('error' in issued) return json({ error: issued.error }, 400);
    return json({ ok: true, ...issued });
  }

  if (action === 'dev-qa-revoke') {
    const guard = await requireTrustedDevice(req, store, session);
    if (guard instanceof Response) return guard;
    const leaseId = cleanText(body.leaseId, 40);
    if (!/^dqb_[0-9a-f]{16}$/.test(leaseId)) return json({ error: 'invalid_lease_id' }, 400);
    const revoked = await revokeDevQaLease(store, leaseId);
    if (!revoked) return json({ error: 'lease_not_found' }, 404);
    return json({ ok: true, ...revoked });
  }

  if (action === 'canary-tester') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const machineId = cleanText(body.machineId, 32).toLowerCase();
    const op = cleanText(body.op, 20);
    if (!/^[0-9a-f]{16}$/.test(machineId)) return json({ error: 'invalid_machine_id' }, 400);
    if (op !== 'add' && op !== 'remove' && op !== 'revoke') return json({ error: 'invalid_op' }, 400);
    const res = await updateCanaryTester(store, trusted, machineId, op, cleanText(body.accountEmail, 160).toLowerCase());
    if ('error' in res) return json({ error: res.error }, res.status);
    return json({ ok: true, ...res });
  }

  if (action === 'canary-pilot-start') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const tag = cleanText(body.tag, 40);
    if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9._-]+)?$/.test(tag)) {
      return json({ error: 'invalid_tag' }, 400);
    }
    const testMachineIds = Array.isArray(body.testMachineIds)
      ? body.testMachineIds.map((m: unknown) => cleanMachine(m)).filter((m): m is string => Boolean(m))
      : [];
    const existing = await readPilotRelease(store);
    const pilotRecord = {
      tag,
      status: 'pilot' as const,
      testMachineIds,
      revision: (existing?.revision ?? 0) + 1,
      startedAtUtc: new Date().toISOString(),
    };
    await store.setJSON('canary/pilot-release', pilotRecord);
    return json({ ok: true, pilot: pilotRecord });
  }

  if (action === 'canary-promote') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    if (body.confirmPromote !== true) return json({ error: 'confirm_promote_required' }, 400);
    const pilot = await readPilotRelease(store);
    if (!pilot) return json({ error: 'no_pilot_release' }, 404);
    const stepUpToken = typeof body.stepUpToken === 'string' ? body.stepUpToken : '';
    const stepUp = await consumeStepUpToken(store, trusted, stepUpToken, pilot.tag, new Date(), process.env, 'canary-promote');
    if (!stepUp.ok) return json({ error: stepUp.reason }, stepUp.reason === 'step-up-required' ? 403 : 400);
    const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : pilot.revision;
    const promoted = await promotePilotToLatest(store, pilot.tag, trusted, new Date(), expectedRevision);
    if (!promoted.ok) return json({ error: promoted.error }, promoted.status);
    return json({ ok: true, pilot: promoted.pilot, latest: promoted.latest });
  }

  if (action === 'incidents-action') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const fingerprint = cleanText(body.errorFingerprint, 64).toLowerCase();
    const op = cleanText(body.op, 16);
    if (!/^[0-9a-f]{64}$/.test(fingerprint)) return json({ error: 'invalid_fingerprint' }, 400);
    if (op !== 'resolve' && op !== 'mute' && op !== 'reopen') return json({ error: 'invalid_op' }, 400);
    const updated = await updateIncidentStatus(store, fingerprint, op === 'resolve' ? 'resolved' : op === 'mute' ? 'muted' : 'open', trusted);
    if (!updated) return json({ error: 'incident_not_found' }, 404);
    return json({ ok: true, incident: updated });
  }

  if (action === 'community-links') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const cur =
      ((await store.get('config/community-links-v1', { type: 'json' }).catch(() => null)) as CommunityLinksConfig | null) ??
      defaultCommunityLinksConfig();
    const updated = updateCommunityLinksConfig({
      actorRole: 'owner_superadmin',
      isOwnerTrustedDevice: true,
      next: {
        discordEnabled: typeof body.discordEnabled === 'boolean' ? body.discordEnabled : undefined,
        discordUrl: typeof body.discordUrl === 'string' ? body.discordUrl : undefined,
        zaloEnabled: typeof body.zaloEnabled === 'boolean' ? body.zaloEnabled : undefined,
        zaloUrl: typeof body.zaloUrl === 'string' ? body.zaloUrl : undefined,
      },
      current: cur,
    });
    if (!updated.ok) return json({ error: updated.error }, updated.status);
    await store.setJSON('config/community-links-v1', updated.config);
    await Promise.all([purge('latest'), purge('community-links')]);
    return json({ ok: true, config: updated.config, publicPayload: buildPublicCommunityLinksPayload(updated.config) });
  }

  if (action === 'studio-signed-pack') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    const kind = typeof body.kind === 'string' ? body.kind.trim().toLowerCase() : '';
    const input = body.input as Record<string, unknown> | undefined;
    if ((kind !== 'map' && kind !== 'custom') || !input || typeof input !== 'object') {
      return json({ error: 'invalid_pack_request' }, 400);
    }
    const key = await resolveStudioPackSigningKey(store);
    const now = new Date();
    if (kind === 'map') {
      const signed = signMapOverridePack({
        input: input as unknown as MapOverrideInput,
        privateKeyPem: privatePem(key),
        publicKeyPem: key.publicPem,
        now,
      });
      if (!signed.ok) return json({ error: signed.error }, 400);
      const hostId = String(input.hostId ?? '').trim().toLowerCase();
      await store.setJSON(`${STUDIO_PACK_STORAGE_PREFIX}${hostId}/map`, signed.envelope);
      await recordStudioSignerAudit(store, {
        atUtc: now.toISOString(),
        actorHash: ipHash(trusted),
        hostId,
        realmKey: String(input.realmKey ?? ''),
        domain: 'HNMO-MAP-OVERRIDE-V1',
        kid: signed.envelope.kid,
        revision: Number(input.revision ?? 1),
        byteSize: signed.byteSize,
        expiresAtUtc: String(input.expiresAtUtc ?? ''),
        nonce: String((signed.envelope.payload as { nonce?: string }).nonce ?? ''),
      }).catch(() => null);
      return json({ ok: true, envelope: signed.envelope, byteSize: signed.byteSize });
    }
    const signed = signCustomModulePack({
      input: input as unknown as CustomPackInput,
      privateKeyPem: privatePem(key),
      publicKeyPem: key.publicPem,
      now,
    });
    if (!signed.ok) return json({ error: signed.error }, 400);
    const hostId = String(input.hostId ?? '').trim().toLowerCase();
    await store.setJSON(`${STUDIO_PACK_STORAGE_PREFIX}${hostId}/custom`, signed.envelope);
    await recordStudioSignerAudit(store, {
      atUtc: now.toISOString(),
      actorHash: ipHash(trusted),
      hostId,
      realmKey: String(input.realmKey ?? ''),
      domain: 'HNMO-CUSTOM-PACK-V1',
      kid: signed.envelope.kid,
      revision: Number(input.revision ?? 1),
      byteSize: signed.totalBytes,
      expiresAtUtc: String(input.expiresAtUtc ?? ''),
      nonce: String((signed.envelope.payload as { nonce?: string }).nonce ?? ''),
    }).catch(() => null);
    return json({ ok: true, envelope: signed.envelope, totalBytes: signed.totalBytes });
  }

  if (action === 'player-profile-toggle') {
    const trusted = await requireTrustedDevice(req, store, session);
    if (trusted instanceof Response) return trusted;
    if (typeof body.enabled !== 'boolean') return json({ error: 'enabled' }, 400);
    const nextCfg = { enabled: body.enabled, updatedAtUtc: new Date().toISOString() };
    await store.setJSON(PLAYER_PROFILE_CONFIG_KEY, nextCfg);
    return json({ ok: true, config: nextCfg });
  }

  return json({ error: 'unknown' }, 404);
}

const INCIDENT_TELEMETRY_PREFIX = 'telemetry/incidents/';
const FORBIDDEN_TELEMETRY_KEY_RE = /(?:giftcode|referral|cashshop|cash_shop|revenue|payment|stripe|payos|password|token|ticket|cookie|email)/i;
const INCIDENT_CATEGORIES = new Set(['crash', 'network_protocol', 'gameplay_bug', 'security_anomaly']);

function sanitizeIncidentContext(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_TELEMETRY_KEY_RE.test(k)) continue;
    if (typeof v === 'string') {
      out[k] = scrubReportText(v, 200).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[redacted-ip]');
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      out[k] = v;
    }
  }
  return out;
}

function normalizeIncidentRecord(raw: Record<string, unknown>) {
  const ctx = sanitizeIncidentContext(raw.contextRedacted);
  const category = typeof raw.category === 'string' && INCIDENT_CATEGORIES.has(raw.category) ? raw.category : 'gameplay_bug';
  const severity = raw.severity === 'P0' || raw.severity === 'P1' || raw.severity === 'P2' ? raw.severity : 'P2';
  const status = raw.status === 'resolved' || raw.status === 'muted' ? raw.status : 'open';
  const gpu = cleanText(raw.gpu ?? ctx.gpu, 80) || 'unknown';
  return {
    errorFingerprint: cleanText(raw.errorFingerprint, 64).toLowerCase(),
    category,
    severity,
    component: cleanText(raw.component, 64),
    version: cleanText(raw.version, 40),
    channel: cleanText(raw.channel, 24) || 'ga',
    season: cleanText(raw.season, 24),
    platform: cleanText(raw.platform, 48) || 'unknown',
    gpu,
    code: scrubReportText(raw.code, 80),
    occurrenceCount: typeof raw.occurrenceCount === 'number' && raw.occurrenceCount >= 1 ? Math.floor(raw.occurrenceCount) : 1,
    firstSeenUtc: cleanText(raw.firstSeenUtc ?? raw.occurredAtUtc, 40),
    lastSeenUtc: cleanText(raw.lastSeenUtc ?? raw.occurredAtUtc, 40),
    status,
    summaryRedacted: scrubReportText(raw.summaryRedacted, 400).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[redacted-ip]'),
    contextRedacted: ctx,
  };
}

async function readIncidentTelemetryState(store: Store) {
  const rows = await listJson<Record<string, unknown>>(store, INCIDENT_TELEMETRY_PREFIX);
  const incidents = rows
    .filter((r) => r && typeof r === 'object' && typeof r.errorFingerprint === 'string' && /^[0-9a-f]{64}$/i.test(r.errorFingerprint))
    .map((r) => normalizeIncidentRecord(r))
    .sort((a, b) => String(b.lastSeenUtc || '').localeCompare(String(a.lastSeenUtc || '')));

  const categoryCounts = { crash: 0, network_protocol: 0, gameplay_bug: 0, security_anomaly: 0 };
  const versions = new Set<string>();
  const platforms = new Set<string>();
  const gpus = new Set<string>();
  for (const inc of incidents) {
    if (inc.category in categoryCounts) {
      categoryCounts[inc.category as keyof typeof categoryCounts] += inc.occurrenceCount;
    }
    if (inc.version) versions.add(inc.version);
    if (inc.platform) platforms.add(inc.platform);
    if (inc.gpu) gpus.add(inc.gpu);
  }
  return {
    ok: true,
    incidents,
    categoryCounts,
    facets: {
      versions: [...versions].sort(),
      platforms: [...platforms].sort(),
      gpus: [...gpus].sort(),
    },
  };
}

async function updateIncidentStatus(
  store: Store,
  fingerprint: string,
  status: 'open' | 'resolved' | 'muted',
  actor: string,
) {
  const key = `${INCIDENT_TELEMETRY_PREFIX}${fingerprint}`;
  const existing = (await store.get(key, { type: 'json' })) as Record<string, unknown> | null;
  if (!existing) return null;
  const updated = {
    ...existing,
    status,
    updatedBy: actor,
    updatedAtUtc: new Date().toISOString(),
  };
  await store.setJSON(key, updated);
  return normalizeIncidentRecord(updated);
}

const DEV_QA_LEASE_DOMAIN = 'HNMO-DEV-QA-LEASE-V1';
const DEV_QA_POLICY_KEY = 'dev-qa/policy';
const DEV_QA_KEY_BLOB = 'dev-qa/signing-key';
const DEV_QA_REVOKED_KEY = 'dev-qa/revoked';
const DEV_QA_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEV_QA_HOST_ID_RE = /^[0-9a-f]{16}$/i;
const DEV_QA_IP_CIDR_RE = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?$/;

interface DevQaPolicyRecord {
  featureSwitchEnabled: boolean;
  policyRevision: number;
  updatedAtUtc: string;
}

interface DevQaSigningKeyRecord {
  kid: string;
  privateKeyPem: string;
  publicKeyPem: string;
  createdAtUtc: string;
}

interface DevQaLeasePayload {
  leaseId: string;
  featureSwitch: 'dev-qa:bot-studio';
  devGoogleIdHash: string;
  targetHostId?: string;
  targetOriginHash?: string;
  ttlSeconds: 86400 | 604800;
  revision: number;
  issuedAtUtc: string;
  expiresAtUtc: string;
  nonce: string;
  maxVisibleBots: number;
  maxSwarmBots: number;
  allowIsolatedTestSpeedMultiplier: boolean;
  revoked: boolean;
}

interface DevQaLeaseEnvelope {
  schemaVersion: 1;
  domain: 'HNMO-DEV-QA-LEASE-V1';
  kid: string;
  signatureBase64Url: string;
  payload: DevQaLeasePayload;
}

interface DevQaStoredLease {
  envelope: DevQaLeaseEnvelope;
  devGoogleMasked: string;
  targetOriginLabel: string;
  createdAtUtc: string;
  revokedAtUtc?: string;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function maskEmailAddress(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${local[0]}***@${domain}`;
}

function scrubReportText(input: unknown, maxLen = 400): string {
  const text = cleanText(input, maxLen);
  return text
    .replace(/https?:\/\/(?:www\.)?github\.com[^\s)"']*/gi, '[redacted-link]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]');
}

async function readDevQaPolicy(store: Store): Promise<DevQaPolicyRecord> {
  const existing = (await store.get(DEV_QA_POLICY_KEY, { type: 'json' })) as Partial<DevQaPolicyRecord> | null;
  return {
    featureSwitchEnabled: existing?.featureSwitchEnabled === true,
    policyRevision: typeof existing?.policyRevision === 'number' && existing.policyRevision >= 0 ? existing.policyRevision : 0,
    updatedAtUtc: typeof existing?.updatedAtUtc === 'string' ? existing.updatedAtUtc : new Date(0).toISOString(),
  };
}

async function saveDevQaPolicy(store: Store, enabled: boolean): Promise<DevQaPolicyRecord> {
  const current = await readDevQaPolicy(store);
  const nowIso = new Date().toISOString();
  const next: DevQaPolicyRecord = {
    featureSwitchEnabled: enabled,
    policyRevision: current.policyRevision + 1,
    updatedAtUtc: nowIso,
  };
  await store.setJSON(DEV_QA_POLICY_KEY, next);
  const unified = await readDevQaConfig(store);
  await store.setJSON(DEV_QA_CONFIG_KEY, {
    ...unified,
    enabled,
    revision: next.policyRevision,
    updatedAt: nowIso,
  });
  return next;
}

async function ensureDevQaSigningKey(store: Store): Promise<DevQaSigningKeyRecord> {
  // Align Bot Studio leases with the shared documents signing key (`doc-*`) used by canary-lease / SignedHubDocument.
  const key = await ensureLicenceKey(store);
  return {
    kid: keyIdOf(key.publicPem),
    privateKeyPem: privatePem(key),
    publicKeyPem: key.publicPem,
    createdAtUtc: new Date().toISOString(),
  };
}

function normalizeDevQaTargetOrigin(raw: string): { normalized: string; label: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (DEV_QA_IP_CIDR_RE.test(trimmed)) return { normalized: trimmed, label: trimmed };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    const origin = parsed.origin.toLowerCase();
    return { normalized: origin, label: origin };
  } catch {
    return null;
  }
}

async function issueDevQaLease(
  store: Store,
  body: Record<string, unknown>,
): Promise<{ lease: DevQaStoredLease; envelope: DevQaLeaseEnvelope; policyRevision: number } | { error: string }> {
  const rawEmail = cleanText(body.devGoogleEmail, 160).toLowerCase();
  if (!DEV_QA_EMAIL_RE.test(rawEmail)) return { error: 'invalid_dev_google_email' };

  const rawHostId = cleanText(body.targetHostId, 32);
  let targetHostId: string | undefined;
  if (rawHostId) {
    if (!DEV_QA_HOST_ID_RE.test(rawHostId)) return { error: 'invalid_target_host_id' };
    targetHostId = rawHostId.toLowerCase();
  }

  const rawOrigin = cleanText(body.targetOrigin, 240);
  let targetOriginHash: string | undefined;
  let targetOriginLabel = '';
  if (rawOrigin) {
    const norm = normalizeDevQaTargetOrigin(rawOrigin);
    if (!norm) return { error: 'invalid_target_origin' };
    targetOriginHash = sha256Hex(norm.normalized);
    targetOriginLabel = norm.label;
  }

  if (!targetHostId && !targetOriginHash) return { error: 'missing_target_binding' };

  const ttlRaw = body.ttl ?? body.ttlSeconds;
  const ttlSeconds: 86400 | 604800 | null =
    ttlRaw === '24h' || ttlRaw === 86400 ? 86400 : ttlRaw === '7d' || ttlRaw === 604800 ? 604800 : null;
  if (!ttlSeconds) return { error: 'invalid_ttl' };

  const maxVisibleRaw = body.maxVisibleBots === undefined ? 5 : Number(body.maxVisibleBots);
  if (!Number.isInteger(maxVisibleRaw) || maxVisibleRaw < 1 || maxVisibleRaw > 5) {
    return { error: 'invalid_max_visible_bots' };
  }

  const maxSwarmRaw = body.maxSwarmBots === undefined ? 50 : Number(body.maxSwarmBots);
  if (!Number.isInteger(maxSwarmRaw) || maxSwarmRaw < 10 || maxSwarmRaw > 50) {
    return { error: 'invalid_max_swarm_bots' };
  }

  const allowSpeed = body.allowIsolatedTestSpeedMultiplier === true;
  const policy = await readDevQaPolicy(store);
  const nextRevision = policy.policyRevision + 1;
  const now = new Date();
  const expires = new Date(now.getTime() + ttlSeconds * 1000);
  const leaseId = `dqb_${randomBytes(8).toString('hex')}`;
  const nonce = `q_${randomBytes(8).toString('hex')}`;

  const payload: DevQaLeasePayload = {
    leaseId,
    featureSwitch: 'dev-qa:bot-studio',
    devGoogleIdHash: sha256Hex(rawEmail),
    ...(targetHostId ? { targetHostId } : {}),
    ...(targetOriginHash ? { targetOriginHash } : {}),
    ttlSeconds,
    revision: nextRevision,
    issuedAtUtc: now.toISOString(),
    expiresAtUtc: expires.toISOString(),
    nonce,
    maxVisibleBots: maxVisibleRaw,
    maxSwarmBots: maxSwarmRaw,
    allowIsolatedTestSpeedMultiplier: allowSpeed,
    revoked: false,
  };

  const keyRec = await ensureDevQaSigningKey(store);
  const signingBytes = Buffer.from(`${DEV_QA_LEASE_DOMAIN}\n${canonicalJson(payload)}`, 'utf8');
  const signatureBase64Url = cryptoSign(null, signingBytes, createPrivateKey(keyRec.privateKeyPem)).toString('base64url');
  const envelope: DevQaLeaseEnvelope = {
    schemaVersion: 1,
    domain: DEV_QA_LEASE_DOMAIN,
    kid: keyRec.kid,
    signatureBase64Url,
    payload,
  };

  const stored: DevQaStoredLease = {
    envelope,
    devGoogleMasked: maskEmailAddress(rawEmail),
    targetOriginLabel,
    createdAtUtc: payload.issuedAtUtc,
  };

  await store.setJSON(`dev-qa/leases/${leaseId}`, stored);
  await store.setJSON(DEV_QA_POLICY_KEY, {
    ...policy,
    policyRevision: nextRevision,
    updatedAtUtc: payload.issuedAtUtc,
  });

  return { lease: stored, envelope, policyRevision: nextRevision };
}

async function revokeDevQaLease(store: Store, leaseId: string): Promise<{ leaseId: string; policyRevision: number } | null> {
  const existing = (await store.get(`dev-qa/leases/${leaseId}`, { type: 'json' })) as DevQaStoredLease | null;
  if (!existing) return null;
  const nowIso = new Date().toISOString();
  const updated: DevQaStoredLease = {
    ...existing,
    revokedAtUtc: existing.revokedAtUtc ?? nowIso,
    envelope: {
      ...existing.envelope,
      payload: {
        ...existing.envelope.payload,
        revoked: true,
      },
    },
  };
  await store.setJSON(`dev-qa/leases/${leaseId}`, updated);

  const revokedRec = ((await store.get(DEV_QA_REVOKED_KEY, { type: 'json' })) as { leaseIds?: string[] } | null) ?? {};
  const set = new Set(Array.isArray(revokedRec.leaseIds) ? revokedRec.leaseIds : []);
  set.add(leaseId);
  await store.setJSON(DEV_QA_REVOKED_KEY, { leaseIds: [...set], updatedAtUtc: nowIso });

  const policy = await readDevQaPolicy(store);
  const nextRevision = policy.policyRevision + 1;
  await store.setJSON(DEV_QA_POLICY_KEY, { ...policy, policyRevision: nextRevision, updatedAtUtc: nowIso });
  const unified = await readDevQaConfig(store);
  const unifiedRevoked = Array.from(new Set([leaseId, ...unified.revokedLeaseIds])).slice(0, 500);
  await store.setJSON(DEV_QA_CONFIG_KEY, {
    ...unified,
    revokedLeaseIds: unifiedRevoked,
    revision: nextRevision,
    updatedAt: nowIso,
  });
  return { leaseId, policyRevision: nextRevision };
}

function sanitizeDevQaReport(raw: Record<string, unknown>): Record<string, unknown> {
  const rawFindings = Array.isArray(raw.findings) ? raw.findings : [];
  const findings = rawFindings.slice(0, 100).map((item) => {
    const f = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const sev = f.severity === 'P0' || f.severity === 'P1' || f.severity === 'P2' ? f.severity : 'P2';
    const packets = Array.isArray(f.lastPacketsRedacted) ? f.lastPacketsRedacted.slice(0, 10) : [];
    const screenshotRef = typeof f.screenshotRef === 'string' && !/github\.com/i.test(f.screenshotRef)
      ? f.screenshotRef.slice(0, 512)
      : undefined;
    return {
      severity: sev,
      code: scrubReportText(f.code, 80),
      messageEn: scrubReportText(f.messageEn, 300),
      messageVi: scrubReportText(f.messageVi, 300),
      mapId: typeof f.mapId === 'number' ? f.mapId : 0,
      coords: f.coords && typeof f.coords === 'object' ? f.coords : { x: 0, y: 0 },
      ...(screenshotRef ? { screenshotRef } : {}),
      lastPacketsRedacted: packets,
    };
  });
  return {
    reportId: cleanText(raw.reportId, 80),
    leaseId: cleanText(raw.leaseId, 40),
    scenarioId: cleanText(raw.scenarioId, 80),
    clientKind: raw.clientKind === 'desktop' ? 'desktop' : 'web',
    seasonCode: cleanText(raw.seasonCode, 32),
    buildVersion: cleanText(raw.buildVersion, 40),
    startedAtUtc: cleanText(raw.startedAtUtc, 40),
    endedAtUtc: cleanText(raw.endedAtUtc, 40),
    status: raw.status === 'FAIL' ? 'FAIL' : 'PASS',
    counts: raw.counts && typeof raw.counts === 'object' ? raw.counts : { total: 0, passed: 0, failed: 0, p0: 0, p1: 0, p2: 0 },
    findings,
  };
}

async function readDevQaConsoleState(store: Store) {
  const [policy, keyRec, revokedRec, leaseRows, reportRowsA, reportRowsB] = await Promise.all([
    readDevQaPolicy(store),
    ensureDevQaSigningKey(store),
    store.get(DEV_QA_REVOKED_KEY, { type: 'json' }) as Promise<{ leaseIds?: string[] } | null>,
    listJson<DevQaStoredLease>(store, 'dev-qa/leases/'),
    listJson<Record<string, unknown>>(store, 'dev-qa/reports/'),
    listJson<Record<string, unknown>>(store, 'qa-reports/'),
  ]);
  const leases = [...leaseRows]
    .sort((a, b) => String(b.createdAtUtc ?? '').localeCompare(String(a.createdAtUtc ?? '')));
  const reports = [...reportRowsA, ...reportRowsB]
    .map((r) => sanitizeDevQaReport(r))
    .sort((a, b) => String(b.endedAtUtc ?? b.startedAtUtc ?? '').localeCompare(String(a.endedAtUtc ?? a.startedAtUtc ?? '')));
  const publicKeyDer = createPublicKey(keyRec.publicKeyPem).export({ type: 'spki', format: 'der' });
  return {
    ok: true,
    featureSwitchEnabled: policy.featureSwitchEnabled,
    policyRevision: policy.policyRevision,
    updatedAtUtc: policy.updatedAtUtc,
    keyInfo: {
      kid: keyRec.kid,
      publicKeyPem: keyRec.publicKeyPem,
      publicKeyBase64Url: Buffer.from(publicKeyDer).toString('base64url'),
    },
    leases,
    revokedLeaseIds: Array.isArray(revokedRec?.leaseIds) ? revokedRec.leaseIds : [],
    reports,
  };
}

const CANARY_LEASE_CFG_KEY = 'config/canary-leases';
const CANARY_DL_AUDIT_KEY = 'audit/canary-downloads';

function hashMachineHex(machineId: string): string {
  return createHash('sha256').update(machineId.trim().toLowerCase(), 'utf8').digest('hex');
}

function maskTesterEmail(raw: string): string {
  const at = raw.indexOf('@');
  if (at <= 0) return raw ? `${raw[0]}***` : 'linked';
  return `${raw[0]}***@${raw.slice(at + 1)}`;
}

async function readCanaryLeaseCfg(store: Store) {
  const raw = (await store.get(CANARY_LEASE_CFG_KEY, { type: 'json' })) as {
    revision?: number;
    revokedLeaseIds?: string[];
    revokedMachineHashes?: string[];
    updatedAt?: string | null;
  } | null;
  return {
    revision: typeof raw?.revision === 'number' && raw.revision >= 1 ? raw.revision : 1,
    revokedLeaseIds: Array.isArray(raw?.revokedLeaseIds) ? raw.revokedLeaseIds : [],
    revokedMachineHashes: Array.isArray(raw?.revokedMachineHashes) ? raw.revokedMachineHashes : [],
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

async function readCanaryConsoleState(store: Store) {
  const [pilot, latest, leaseCfg, downloadAudit, pilotAudit, linkRows, accountRows] = await Promise.all([
    readPilotRelease(store),
    readLatest(store),
    readCanaryLeaseCfg(store),
    store.get(CANARY_DL_AUDIT_KEY, { type: 'json' }) as Promise<unknown[] | null>,
    readCanaryAudit(store),
    listJson<{ machine?: string; accountId?: string; revokedAt?: string | null; linkedAt?: string }>(store, 'host-links/'),
    listJson<AccountRecord>(store, 'accounts/'),
  ]);
  const accountById = new Map<string, AccountRecord>();
  for (const acc of accountRows) {
    if (acc && typeof acc.id === 'string') accountById.set(acc.id, acc);
  }
  const activeLinks = new Map<string, { accountId: string; maskedAccount: string; linkedAt: string }>();
  for (const link of linkRows) {
    if (!link?.machine || !link.accountId || link.revokedAt) continue;
    const acc = accountById.get(link.accountId);
    const email = acc ? accountEmail(acc) : '';
    activeLinks.set(link.machine.toLowerCase(), {
      accountId: link.accountId,
      maskedAccount: email ? maskTesterEmail(email) : link.accountId.slice(0, 8),
      linkedAt: link.linkedAt ?? '',
    });
  }
  const allowlist = Array.isArray(pilot?.testMachineIds) ? pilot.testMachineIds : [];
  const revokedSet = new Set(leaseCfg.revokedMachineHashes);
  const testers = allowlist.map((machineId) => {
    const mHash = hashMachineHex(machineId);
    const link = activeLinks.get(machineId.toLowerCase());
    return {
      machineId,
      machineIdHash: mHash,
      linkedAccount: link?.maskedAccount ?? null,
      googleLinked: Boolean(link),
      leaseRevoked: revokedSet.has(mHash),
    };
  });
  return {
    ok: true,
    pilot,
    latestTag: latest?.tag ?? null,
    testers,
    leaseConfig: leaseCfg,
    downloadAudit: Array.isArray(downloadAudit) ? downloadAudit.slice(0, 100) : [],
    pilotAudit: Array.isArray(pilotAudit) ? pilotAudit.slice(0, 30) : [],
  };
}

async function updateCanaryTester(
  store: Store,
  actor: string,
  machineId: string,
  op: 'add' | 'remove' | 'revoke',
  accountEmailFilter: string,
): Promise<{ testMachineIds: string[]; revision: number; leaseRevision: number } | { error: string; status: number }> {
  const pilot = await readPilotRelease(store);
  const currentIds = Array.isArray(pilot?.testMachineIds) ? [...pilot.testMachineIds] : [];
  const leaseCfg = await readCanaryLeaseCfg(store);
  const mHash = hashMachineHex(machineId);

  if (op === 'add') {
    const link = (await store.get(`host-links/${machineId}`, { type: 'json' })) as { accountId?: string; revokedAt?: string | null } | null;
    if (!link?.accountId || link.revokedAt) {
      return { error: 'host_not_google_linked', status: 409 };
    }
    if (accountEmailFilter) {
      const acc = (await store.get(`accounts/${link.accountId}`, { type: 'json' })) as AccountRecord | null;
      const email = acc ? accountEmail(acc).toLowerCase() : '';
      if (!email || email !== accountEmailFilter) {
        return { error: 'google_account_mismatch', status: 409 };
      }
    }
    const nextIds = currentIds.includes(machineId) ? currentIds : [...currentIds, machineId];
    const updated = await setPilotTestMachineIds(store, nextIds, actor, new Date(), pilot?.revision);
    if (!updated.ok) return { error: updated.error, status: updated.status };
    // Clear any prior revocation hash on explicit re-add
    const nextRevoked = leaseCfg.revokedMachineHashes.filter((h) => h !== mHash);
    if (nextRevoked.length !== leaseCfg.revokedMachineHashes.length) {
      await store.setJSON(CANARY_LEASE_CFG_KEY, {
        ...leaseCfg,
        revision: leaseCfg.revision + 1,
        revokedMachineHashes: nextRevoked,
        updatedAt: new Date().toISOString(),
      });
    }
    return { testMachineIds: updated.pilot.testMachineIds, revision: updated.pilot.revision, leaseRevision: leaseCfg.revision };
  }

  const nextIds = currentIds.filter((id) => id !== machineId);
  let pilotRev = pilot?.revision ?? 0;
  if (pilot && nextIds.length !== currentIds.length) {
    const updated = await setPilotTestMachineIds(store, nextIds, actor, new Date(), pilot.revision);
    if (!updated.ok) return { error: updated.error, status: updated.status };
    pilotRev = updated.pilot.revision;
  }

  let leaseRev = leaseCfg.revision;
  if (op === 'revoke') {
    const nextRevoked = leaseCfg.revokedMachineHashes.includes(mHash)
      ? leaseCfg.revokedMachineHashes
      : [...leaseCfg.revokedMachineHashes, mHash];
    leaseRev = leaseCfg.revision + 1;
    await store.setJSON(CANARY_LEASE_CFG_KEY, {
      ...leaseCfg,
      revision: leaseRev,
      revokedMachineHashes: nextRevoked,
      updatedAt: new Date().toISOString(),
    });
  }

  return { testMachineIds: nextIds, revision: pilotRev, leaseRevision: leaseRev };
}

export const config = { path: '/c/*' };
