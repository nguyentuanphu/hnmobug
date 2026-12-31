// GET /api/latest: the newest HNMO release as the developer published it in the console (Security): its version,
// date, notes, the whole folder's download link, and where the updater finds its files (owner, 2026-11-21: updates by
// file on Cloudflare R2, UPDATES_URL = the bucket's public address). HNMO servers' "Update" and the "Download HNMO"
// link of their website read it, so no HNMO folder points at where HNMO is built. 404 while none is published. Both
// answers stay on the CDN (tag `latest`, purged when the console publishes a release): one function call a day, not one
// per visitor.
import {
  ACCOUNT_COOKIE,
  ACCOUNT_SESSION_DAYS,
  ACCOUNT_SIGNED_IN_COOKIE,
  accountSignedInHintCookie,
  appendAccountCookies,
  hubSiteOrigin,
  readAuthenticatedAccount,
  sanitizeNextPath,
  type AccountRecord,
  type AccountSession,
} from '../lib/accounts.mts';
import { cookies } from '../lib/auth.mts';
import { CDN_HEADERS } from '../lib/cdn.mts';
import { sydneyDay } from '../lib/day.mts';
import {
  DOWNLOAD_POLICY_TAG,
  MACOS_COMING_SOON_MESSAGE,
  isDownloadAllowed,
  readDownloadPolicySafe,
  readLatestSafe,
  resolveDownloadStatus,
} from '../lib/download-policy.mts';
import { recordAccountDownload, recordGatedDownloadDayCount } from '../lib/gated-downloads.mts';
import { recordDownloadAnalytics } from '../lib/download-analytics-and-owner-alerts.mts';
import { hub, json } from '../lib/hub.mts';
import { effectiveMacosMetadata } from '../lib/latest-state.mts';
import { isHttpsUrlNoCredentials } from '../lib/manifest-integrity.mts';
import { cleanSource, recordDownloadSource } from '../lib/source.mts';
import {
  attachCommunityLinksToLatest,
  defaultCommunityLinksConfig,
  type CommunityLinksConfig,
} from '../lib/community-links-guard.mts';
import { releaseStorage, updatesUrl, type LatestRelease } from '../lib/updates.mts';

export type { LatestRelease };

/** /download?os=…: per-OS first-download packages (Windows x64, macOS, Linux x64/arm64 .deb & .tar.gz) and legacy portable alias. */
const ARCHIVES: Record<string, string> = {
  windows: 'HNMO-windows-x64.zip',
  all: 'HNMO.zip',
  macos: 'HNMO-macos.zip',
  mac: 'HNMO-macos.zip',
  linux: 'HNMO-linux-x64.deb',
  deb: 'HNMO-linux-x64.deb',
  'linux-tar': 'HNMO-linux-x64.tar.gz',
  'linux-arm64': 'HNMO-linux-arm64.deb',
  'linux-arm64-tar': 'HNMO-linux-arm64.tar.gz',
};
/**
 * /download?os=client: the desktop game client for players (Windows, HNMO-client.zip; owner, 2026-12-09). Releases
 * before HNMO 1.0.6 have none, so the storage is asked first; the answer stays on the CDN like the others.
 */
const CLIENT = 'HNMO-client.zip';
/**
 * The client's signed manifest and its Ed25519 signature (J8, 2026-12-10): /download?os=client-manifest and
 * os=client-signature. The launcher and the servers' download pages check the zip against them before offering it.
 */
const CLIENT_FILES: Record<string, string> = {
  client: CLIENT,
  'client-manifest': 'HNMO-client.manifest.json',
  'client-signature': 'HNMO-client.manifest.json.sig',
};
const CLIENT_CHECK_MS = 6000;
/**
 * Releases before the per-OS packages (1.0.6 and older) hold only HNMO.zip, HNMO-macos.zip and HNMO-linux.deb. When the
 * latest release answers 404 for a per-OS name, Windows and Linux x64 fall back to those; arm64 and .tar.gz have no
 * older equivalent and are never swapped for another architecture (#569, 14 Dec 2026).
 */
const LEGACY: Record<string, string> = {
  'HNMO-windows-x64.zip': 'HNMO.zip',
  'HNMO-linux-x64.deb': 'HNMO-linux.deb',
};

const unavailable = (head: boolean, client: boolean, paused = false, macosComingSoon = false) => new Response(head ? null : macosComingSoon
  ? `Phiên bản macOS sẽ sớm ra mắt. Vui lòng thử lại sau.\n${MACOS_COMING_SOON_MESSAGE}. Please try again later.`
  : client
  ? (paused
    ? 'Bản game cho máy tính (Windows) tạm thời đang tạm dừng tải xuống. Vui lòng thử lại sau hoặc chơi ngay trên trình duyệt ở trang web của server.\nThe desktop game client download is temporarily unavailable. Please try again later or play in the browser on your server\'s website.'
    : 'Bản game cho máy tính (Windows) sẽ có từ phiên bản HNMO tiếp theo. Hiện bạn có thể chơi ngay trên trình duyệt ở trang web của server.\nThe desktop game client (Windows) comes with the next HNMO release. Meanwhile, play in the browser on your server\'s website.')
  : 'Tệp tải xuống tạm thời chưa có. Vui lòng thử lại sau.\nThe download is temporarily unavailable. Please try again later.', {
  status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
});

// The zip must declare a length; the JSON manifest (and anything else the CDN compresses: Cloudflare brotli in front of
// download.hnmo.au) is answered without one, so for those a 200 is enough.
/** 'missing' only for a real 404/410 from the storage; a timeout or network error is 'unknown'. */
async function probe(url: string): Promise<'present' | 'missing' | 'unknown'> {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(CLIENT_CHECK_MS) });
    if (res.status === 200) return 'present';
    return res.status === 404 || res.status === 410 ? 'missing' : 'unknown';
  } catch {
    return 'unknown';
  }
}
async function stored(url: string, needLength: boolean): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(CLIENT_CHECK_MS) });
    return res.status === 200 && (!needLength || Number(res.headers.get('content-length')) > 0);
  } catch {
    return false;
  }
}

export default async (req: Request) => {
  const url = new URL(req.url);
  const download = url.pathname === '/download';
  const status = url.pathname === '/api/download-status';
  if (req.method !== 'GET' && !((download || status) && req.method === 'HEAD')) return json({ error: 'GET only' }, 405);
  const store = hub();
  const [{ policy, degraded: policyDegraded }, latestSafe] = await Promise.all([
    readDownloadPolicySafe(store),
    readLatestSafe(store),
  ]);
  const latest = latestSafe.latest;
  const degraded = policyDegraded || latestSafe.degraded;
  const statusView = resolveDownloadStatus(policy, latest);

  if (status) {
    return json({
      client: statusView.client,
      server: statusView.server,
      windows: statusView.windows,
      macos: statusView.macos,
      macosComingSoon: statusView.macosComingSoon,
      ...(statusView.macosMessage ? { macosMessage: statusView.macosMessage } : {}),
      macosTag: statusView.macosTag,
      linux: statusView.linux,
      autoUpdates: statusView.autoUpdates,
      updatedAt: statusView.updatedAt,
    }, 200, degraded ? { 'Cache-Control': 'no-store' } : CDN_HEADERS(DOWNLOAD_POLICY_TAG));
  }
  const base = updatesUrl();
  if (download) {
    const rawFrom = req.method === 'GET' ? url.searchParams.get('from') : null;
    const os = (url.searchParams.get('os') || '').trim().toLowerCase();
    const client = Object.hasOwn(CLIENT_FILES, os);
    const isMacRequest = os === 'macos' || os === 'mac';
    if (!isDownloadAllowed(policy, os)) {
      return unavailable(req.method === 'HEAD', os === 'client', true, isMacRequest && statusView.macosComingSoon);
    }
    if (isMacRequest && statusView.macosComingSoon) {
      return unavailable(req.method === 'HEAD', false, true, true);
    }

    if (latest?.tag && releaseStorage()) {
      let file = client ? CLIENT_FILES[os] : (Object.hasOwn(ARCHIVES, os) ? ARCHIVES[os] : 'HNMO-windows-x64.zip');
      const at = (name: string) => `${base}/releases/${encodeURIComponent(latest.tag)}/${name}`;
      let ok = true;
      if (client) ok = await stored(at(file), file.endsWith('.zip'));
      else if (isMacRequest) ok = await stored(at(file), true);
      else if (file !== 'HNMO.zip' && await probe(at(file)) === 'missing') {
        // An older release without per-OS packages: its own name for the same system, or nothing.
        const older = LEGACY[file];
        ok = Boolean(older) && await probe(at(older)) !== 'missing';
        if (ok) file = older;
      }
      const archive = at(file);
      if (ok) {
        // Host first-download archives require a verified hub account session; client files stay open without an account.
        let auth: { account: AccountRecord; session: AccountSession } | null = null;
        if (!client) {
          auth = await readAuthenticatedAccount(req, store);
          if (!auth) {
            const siteOrigin = hubSiteOrigin(req);
            const nextTarget = sanitizeNextPath(`${url.pathname}${url.search}`) || '/downloads/';
            const headers = new Headers({
              Location: `${siteOrigin}/account?next=${encodeURIComponent(nextTarget)}`,
              'Cache-Control': 'no-store',
            });
            const reqCookies = cookies(req);
            if (reqCookies[ACCOUNT_COOKIE] || reqCookies[ACCOUNT_SIGNED_IN_COOKIE] === '1') {
              appendAccountCookies(headers, '', 0, siteOrigin);
            }
            return new Response(null, { status: 302, headers });
          }
        }
        if (req.method === 'GET') {
          const now = new Date();
          const day = sydneyDay(now);
          if (rawFrom !== null && rawFrom.trim()) {
            try {
              await recordDownloadSource(store, day, rawFrom);
            } catch {
              // Source counting never blocks a download.
            }
          }
          if (!client && auth) {
            const osLabel = os || 'windows';
            await Promise.all([
              recordAccountDownload(store, {
                account: auth.account,
                day,
                at: now.toISOString(),
                os: osLabel,
                version: latest.tag,
                rawFrom: cleanSource(rawFrom),
              }),
              recordGatedDownloadDayCount(store, {
                day,
                os: osLabel,
                version: latest.tag,
                rawFrom: cleanSource(rawFrom),
              }),
            ]);
          }
        }
        const analyticsOs: 'windows' | 'macos' | 'linux' =
          os === 'macos' || os === 'mac' ? 'macos' : os.startsWith('linux') ? 'linux' : 'windows';
        await recordDownloadAnalytics(store, {
          artifact: client ? 'client' : 'server',
          os: analyticsOs,
          version: latest.tag,
          at: new Date(),
        }).catch(() => null);
        // Never cached at the edge (14 Dec 2026): the answer depends on ?os and on which files the release holds, and a
        // shared cache entry was seen sending Linux arm64 / .tar.gz visitors to another build's file.
        const headers = new Headers({ Location: archive, 'Cache-Control': 'no-store' });
        if (!client && auth && cookies(req)[ACCOUNT_SIGNED_IN_COOKIE] !== '1') {
          headers.append('Set-Cookie', accountSignedInHintCookie(true, ACCOUNT_SESSION_DAYS * 86400, hubSiteOrigin(req)));
        }
        return new Response(null, { status: 302, headers });
      }
    }
    return unavailable(req.method === 'HEAD', client);
  }
  const qTarget = (url.searchParams.get('target') || url.searchParams.get('os') || '').trim().toLowerCase();
  const isMacQuery = qTarget === 'macos' || qTarget === 'mac';
  const latestHeaders = (degraded || isMacQuery) ? { 'Cache-Control': 'no-store' } : CDN_HEADERS('latest');
  if (!latest || !latest.tag) return json({ error: 'none' }, 404, latestHeaders);
  const safeUrl = (candidate: string) => (candidate && isHttpsUrlNoCredentials(candidate) ? candidate : '');

  if (isMacQuery) {
    const macMeta = effectiveMacosMetadata(latest);
    const macTag = macMeta.tag;
    if (!macTag) {
      return json({
        error: 'none',
        macos_available: false,
        macos_coming_soon: statusView.macosComingSoon,
        macos_message: statusView.macosMessage ?? '',
      }, 404, latestHeaders);
    }
    const macRelease = base ? `${base}/releases/${encodeURIComponent(macTag)}` : '';
    const sameTag = macTag === latest.tag;
    return json({
      tag_name: macTag,
      published_at: sameTag ? latest.published : macMeta.published,
      body: sameTag ? latest.notes : '',
      html_url: (policy.server && policy.macos)
        ? safeUrl(sameTag && latest.url ? latest.url : (macRelease ? `${macRelease}/HNMO-macos.zip` : ''))
        : '',
      client_url: policy.client ? `${url.origin}/download?os=client` : '',
      client_manifest_url: `${url.origin}/download?os=client-manifest`,
      client_signature_url: `${url.origin}/download?os=client-signature`,
      manifest_url: '',
      files_url: '',
      macos_tag_name: macTag,
      macos_available: statusView.macos,
      macos_coming_soon: statusView.macosComingSoon,
      macos_message: statusView.macosMessage ?? '',
      windows_server_available: statusView.windowsServer,
      windows_client_available: statusView.windowsClient,
      linux_server_available: statusView.linuxServer,
      macos_server_available: statusView.macosServer,
      macos_client_available: statusView.macosClient,
      macos_client_coming_soon: statusView.macosClientComingSoon,
      macos_client_message: statusView.macosClientMessage ?? '',
      ios_available: statusView.ios,
      ios_coming_soon: statusView.iosComingSoon,
      ios_message: statusView.iosMessage ?? '',
      android_available: statusView.android,
      android_coming_soon: statusView.androidComingSoon,
      android_message: statusView.androidMessage ?? '',
    }, 200, latestHeaders);
  }

  const release = base ? `${base}/releases/${encodeURIComponent(latest.tag)}` : '';
  const communityLinksCfg =
    ((await store.get('config/community-links-v1', { type: 'json' }).catch(() => null)) as CommunityLinksConfig | null) ??
    defaultCommunityLinksConfig();

  // Public manifest_url and files_url are intentionally blank: file updates are gated through
  // POST /api/update-check -> GET /api/update-file with a valid licence + machine + token.
  return json(attachCommunityLinksToLatest({
    tag_name: latest.tag,
    published_at: latest.published,
    body: latest.notes,
    html_url: policy.server ? safeUrl(latest.url || (release ? `${release}/HNMO.zip` : '')) : '',
    // The desktop game client's link: /download?os=client on the hub, which sends to the release's HNMO-client.zip.
    client_url: policy.client ? `${url.origin}/download?os=client` : '',
    // Its signed manifest (SHA-256, version, key id) and the Ed25519 signature over "HNMO-CLIENT-MANIFEST-V1\n" + it.
    client_manifest_url: `${url.origin}/download?os=client-manifest`,
    client_signature_url: `${url.origin}/download?os=client-signature`,
    manifest_url: '',
    files_url: '',
    macos_tag_name: statusView.macosTag ?? '',
    macos_available: statusView.macos,
    macos_coming_soon: statusView.macosComingSoon,
    macos_message: statusView.macosMessage ?? '',
    windows_server_available: statusView.windowsServer,
    windows_client_available: statusView.windowsClient,
    linux_server_available: statusView.linuxServer,
    macos_server_available: statusView.macosServer,
    macos_client_available: statusView.macosClient,
    macos_client_coming_soon: statusView.macosClientComingSoon,
    macos_client_message: statusView.macosClientMessage ?? '',
    ios_available: statusView.ios,
    ios_coming_soon: statusView.iosComingSoon,
    ios_message: statusView.iosMessage ?? '',
    android_available: statusView.android,
    android_coming_soon: statusView.androidComingSoon,
    android_message: statusView.androidMessage ?? '',
  }, communityLinksCfg), 200, latestHeaders);
};

export const config = { path: ['/api/latest', '/download', '/api/download-status'] };
