// GET /api/hvr/latest & GET /download/hvr: serves verified HVR (HNMO VPS Remote) release metadata
// for auto-updates and redirects package downloads to the dedicated HVR Cloudflare R2 bucket (`hnmo-hvr`, HVR_UPDATES_URL).
import { CDN_HEADERS } from '../lib/cdn.mts';
import { hub, json } from '../lib/hub.mts';
import { HVR_ASSETS, readHvrLatest, resolveHvrKeyForId } from '../lib/hvr-latest.mts';
import { hvrStorage } from '../lib/updates.mts';

const DOWNLOAD_FILES: Record<string, string> = {
  exe: HVR_ASSETS.windowsExe,
  zip: HVR_ASSETS.windowsZip,
  linux: HVR_ASSETS.linuxTar,
  manifest: 'hvr-manifest.json',
  sig: 'hvr-manifest.json.sig',
};

const unavailable = (head: boolean) =>
  new Response(
    head
      ? null
      : 'Gói HNMO VPS Remote (HVR) tạm thời chưa sẵn sàng trên bộ nhớ cập nhật.\nHNMO VPS Remote (HVR) package is temporarily unavailable on release storage.',
    {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    },
  );

async function objectReady(url: string, requireLength: boolean): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(6000) });
    if (res.status !== 200) return false;
    if (!requireLength) return true;
    const length = Number(res.headers.get('content-length'));
    return Number.isFinite(length) && length > 0;
  } catch {
    return false;
  }
}

export default async (req: Request) => {
  const url = new URL(req.url);
  const isDownload = url.pathname === '/download/hvr';
  if (req.method !== 'GET' && !(isDownload && req.method === 'HEAD')) {
    return json({ error: 'GET only' }, 405);
  }

  const store = hub();
  const latest = await readHvrLatest(store);
  const base = hvrStorage();

  if (isDownload) {
    if (!latest?.tag || !base) return unavailable(req.method === 'HEAD');
    const assetKey = (url.searchParams.get('asset') || 'zip').toLowerCase();
    const file = Object.hasOwn(DOWNLOAD_FILES, assetKey) ? DOWNLOAD_FILES[assetKey] : HVR_ASSETS.windowsZip;
    const target = `${base}/hvr/releases/${encodeURIComponent(latest.tag)}/${file}`;
    const ready = await objectReady(target, file.endsWith('.exe') || file.endsWith('.zip') || file.endsWith('.tar.gz'));
    if (!ready) return unavailable(req.method === 'HEAD');
    return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'no-store' } });
  }

  if (!latest?.tag) return json({ error: 'none' }, 404, CDN_HEADERS('hvr-latest'));
  const { active, matched } = await resolveHvrKeyForId(store, latest.keyId);
  if (latest.keyId && !matched) {
    // Key rotation safety: never pair a stored release key_id with a different rotated public_pem.
    return json({ error: 'key-mismatch' }, 503, { 'Cache-Control': 'no-store' });
  }
  const key = matched ?? (active ? { keyId: active.keyId, publicPem: active.publicPem } : null);
  const releaseBase = base ? `${base}/hvr/releases/${encodeURIComponent(latest.tag)}` : '';

  return json(
    {
      product: 'HNMO VPS Remote (HVR)',
      tag_name: latest.tag,
      published_at: latest.published,
      commit: latest.commit ?? null,
      notes: latest.notes,
      notes_vi: latest.notesVi ?? '',
      key_id: key?.keyId ?? null,
      public_pem: key?.publicPem ?? null,
      manifest_sha256: latest.manifestSha256 ?? null,
      manifest_url: releaseBase ? `${releaseBase}/hvr-manifest.json` : '',
      signature_url: releaseBase ? `${releaseBase}/hvr-manifest.json.sig` : '',
      downloads: {
        windows_exe: releaseBase ? `${releaseBase}/${HVR_ASSETS.windowsExe}` : `${url.origin}/download/hvr?asset=exe`,
        windows_zip: releaseBase ? `${releaseBase}/${HVR_ASSETS.windowsZip}` : `${url.origin}/download/hvr?asset=zip`,
        linux_tar: releaseBase ? `${releaseBase}/${HVR_ASSETS.linuxTar}` : `${url.origin}/download/hvr?asset=linux`,
      },
      hub_downloads: {
        windows_exe: `${url.origin}/download/hvr?asset=exe`,
        windows_zip: `${url.origin}/download/hvr?asset=zip`,
        linux_tar: `${url.origin}/download/hvr?asset=linux`,
      },
      assets: latest.assets ?? null,
    },
    200,
    CDN_HEADERS('hvr-latest'),
  );
};

export const config = { path: ['/api/hvr/latest', '/download/hvr'] };
