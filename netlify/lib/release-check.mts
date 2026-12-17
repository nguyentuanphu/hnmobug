// Before the newest release changes, everything that release needs is checked on the update storage itself:
// Windows + Linux + portable archives (`REQUIRED_ARCHIVES`), manifest.json, a sample of files/<sha256>, and any
// non-macOS per-OS manifests (`win-x64`, `linux-x64`, `linux-arm64`). macOS (`HNMO-macos.zip`, `manifest-macos.json(.sig)`)
// may ship later for the same tag: when ALL macOS objects return 404/410, verification succeeds with `hasMacos: false`;
// when ANY macOS object is present or broken/incomplete, all macOS assets + files are strictly verified so half-uploaded
// macOS builds are always rejected.
import { readBounded, MAX_MANIFEST_BYTES, parseManifest, sampleHashes } from './release-files.mts';
import { releaseStorage, VALID_OS_TARGETS } from './updates.mts';

export const REQUIRED_ARCHIVES = [
  'HNMO.zip',
  'HNMO-windows-x64.zip',
  'HNMO-linux.deb',
  'HNMO-linux-x64.deb',
  'HNMO-linux-x64.tar.gz',
  'HNMO-linux-arm64.deb',
  'HNMO-linux-arm64.tar.gz',
] as const;

export const MACOS_ARCHIVE = 'HNMO-macos.zip' as const;

export const ARCHIVES = [
  'HNMO.zip',
  'HNMO-windows-x64.zip',
  'HNMO-macos.zip',
  'HNMO-linux.deb',
  'HNMO-linux-x64.deb',
  'HNMO-linux-x64.tar.gz',
  'HNMO-linux-arm64.deb',
  'HNMO-linux-arm64.tar.gz',
] as const;

const REQUEST_MS = 6000;
const TOTAL_MS = 25000;
const PARALLEL = 16;
const MAX_SIG_BYTES = 4096;

export type Verification =
  | { ok: true; manifestSha256: string; files: number; hasMacos: boolean }
  | { ok: false; kind: 'storage' }
  | { ok: false; kind: 'missing'; reason: 'archive-missing' | 'manifest-missing' | 'invalid-manifest' | 'version-mismatch' | 'files-missing'; missing?: string[]; missingFiles?: number };

type Probe = 'present' | 'absent' | 'invalid' | 'error';
type FetchedObj =
  | { kind: 'bytes'; bytes: Uint8Array }
  | { kind: 'absent' | 'invalid' | 'error' };

async function run<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  }));
  return out;
}

function isValidSignatureJson(bytes: Uint8Array): boolean {
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Record<string, unknown>;
    return Boolean(
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && parsed.schemaVersion === 1 && parsed.algorithm === 'Ed25519'
      && typeof parsed.keyId === 'string' && typeof parsed.signature === 'string' && parsed.signature.length > 0,
    );
  } catch {
    return false;
  }
}

/**
 * Checks whether a published release `tag` currently has a valid `HNMO-macos.zip` (and `manifest-macos.json` if
 * per-OS manifests exist) on release storage. Used to resolve legacy `config/latest` records lacking `macosTag`.
 */
export async function hasMacosReleaseAssets(tag: string): Promise<'present' | 'absent' | 'error'> {
  const base = releaseStorage();
  if (!base) return 'error';
  const release = `${base}/releases/${encodeURIComponent(tag)}`;
  const signal = () => AbortSignal.timeout(REQUEST_MS);
  try {
    const [zipRes, winRes, macManRes] = await Promise.all([
      fetch(`${release}/${MACOS_ARCHIVE}`, { method: 'HEAD', redirect: 'manual', signal: signal() }),
      fetch(`${release}/manifest-win-x64.json`, { method: 'HEAD', redirect: 'manual', signal: signal() }),
      fetch(`${release}/manifest-macos.json`, { method: 'HEAD', redirect: 'manual', signal: signal() }),
    ]);
    for (const r of [zipRes, winRes, macManRes]) {
      if (r.status >= 500 || r.status === 429 || r.status === 408) return 'error';
    }
    const zipLen = Number(zipRes.headers.get('content-length'));
    const zipOk = zipRes.status === 200 && Number.isFinite(zipLen) && zipLen > 0;
    if (!zipOk) return 'absent';
    if (winRes.status === 200 && macManRes.status !== 200) return 'absent';
    return 'present';
  } catch {
    return 'error';
  }
}

export async function verifyRelease(tag: string): Promise<Verification> {
  const base = releaseStorage();
  if (!base) return { ok: false, kind: 'storage' };
  const total = AbortSignal.timeout(TOTAL_MS);
  const signal = () => AbortSignal.any([total, AbortSignal.timeout(REQUEST_MS)]);
  const release = `${base}/releases/${encodeURIComponent(tag)}`;

  const head = async (url: string, needLength: boolean): Promise<Probe> => {
    try {
      const res = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: signal() });
      if (res.status === 200) {
        if (!needLength) return 'present';
        const length = Number(res.headers.get('content-length'));
        return Number.isFinite(length) && length > 0 ? 'present' : 'invalid';
      }
      if (res.status === 404 || res.status === 410) return 'absent';
      return res.status >= 500 || res.status === 429 || res.status === 408 ? 'error' : 'invalid';
    } catch {
      return 'error';
    }
  };

  const getBounded = async (url: string, limit: number): Promise<FetchedObj> => {
    try {
      const res = await fetch(url, { method: 'GET', redirect: 'manual', headers: { Accept: 'application/json' }, signal: signal() });
      if (res.status === 200) {
        const bytes = await readBounded(res, limit);
        return bytes ? { kind: 'bytes', bytes } : { kind: 'invalid' };
      }
      if (res.status === 404 || res.status === 410) return { kind: 'absent' };
      return { kind: res.status >= 500 || res.status === 429 || res.status === 408 ? 'error' : 'invalid' };
    } catch {
      return { kind: 'error' };
    }
  };

  const names = [...REQUIRED_ARCHIVES, 'manifest.json'];
  const [probes, manifest, macArchiveProbe] = await Promise.all([
    // The archives must declare a length; manifest.json is read in full below, and a CDN that compresses JSON (Cloudflare
    // brotli in front of download.hnmo.au) answers its HEAD without one, so only its status counts here.
    run(names, (name) => head(`${release}/${name}`, name !== 'manifest.json')),
    getBounded(`${release}/manifest.json`, MAX_MANIFEST_BYTES),
    head(`${release}/${MACOS_ARCHIVE}`, true),
  ]);

  const gone = names.filter((_, i) => probes[i] === 'absent' || probes[i] === 'invalid');
  if (gone.length) {
    return { ok: false, kind: 'missing', reason: gone.includes('manifest.json') && gone.length === 1 ? 'manifest-missing' : 'archive-missing', missing: gone };
  }
  if (probes.includes('error') || manifest.kind === 'error') return { ok: false, kind: 'storage' };
  if (manifest.kind !== 'bytes') return { ok: false, kind: 'missing', reason: 'manifest-missing', missing: ['manifest.json'] };

  const parsed = parseManifest(manifest.bytes, tag);
  if (!parsed.ok) return { ok: false, kind: 'missing', reason: parsed.reason };

  const sample = sampleHashes(parsed.files);
  const checkedHashes = new Set(sample);
  const results = await run(sample, (sha) => head(`${base}/files/${sha}`, false));
  const absent = results.filter((r) => r === 'absent' || r === 'invalid').length;
  if (absent) return { ok: false, kind: 'missing', reason: 'files-missing', missingFiles: absent };
  if (results.includes('error')) return { ok: false, kind: 'storage' };

  // When per-OS manifests (manifest-<target>.json) are published alongside manifest.json,
  // verify that all required non-macOS targets are present, valid, and have their referenced file objects in storage.
  const nonMacosTargets = [...VALID_OS_TARGETS].filter((t) => t !== 'macos');
  const [nonMacosManifests, macManifest, macSig] = await Promise.all([
    run(nonMacosTargets, async (target) => {
      const fileName = `manifest-${target}.json`;
      return { target, fileName, ...(await getBounded(`${release}/${fileName}`, MAX_MANIFEST_BYTES)) };
    }),
    getBounded(`${release}/manifest-macos.json`, MAX_MANIFEST_BYTES),
    getBounded(`${release}/manifest-macos.json.sig`, MAX_SIG_BYTES),
  ]);

  if (
    nonMacosManifests.some((m) => m.kind === 'error')
    || macArchiveProbe === 'error'
    || macManifest.kind === 'error'
    || macSig.kind === 'error'
  ) {
    return { ok: false, kind: 'storage' };
  }

  const presentNonMacos = nonMacosManifests.filter((m): m is { target: string; fileName: string; kind: 'bytes'; bytes: Uint8Array } => m.kind === 'bytes');
  const extraHashes: string[] = [];
  if (presentNonMacos.length > 0) {
    const missingTargets = nonMacosManifests.filter((m) => m.kind !== 'bytes').map((m) => m.fileName);
    if (missingTargets.length > 0) {
      return { ok: false, kind: 'missing', reason: 'manifest-missing', missing: missingTargets };
    }
    for (const tm of presentNonMacos) {
      const parsedTarget = parseManifest(tm.bytes, tag);
      if (!parsedTarget.ok) return { ok: false, kind: 'missing', reason: parsedTarget.reason };
      for (const sha of sampleHashes(parsedTarget.files)) {
        if (!checkedHashes.has(sha)) {
          checkedHashes.add(sha);
          extraHashes.push(sha);
        }
      }
    }
  }

  // macOS assets may ship with the release or later for the same tag.
  // Absent (404/410 on archive, manifest-macos.json, and manifest-macos.json.sig) => hasMacos: false.
  // Any present/broken macOS object => strictly verify complete macOS archive + manifest + optional signature + files.
  const anyMacosPresent = macArchiveProbe !== 'absent' || macManifest.kind !== 'absent' || macSig.kind !== 'absent';
  let hasMacos = false;
  if (anyMacosPresent) {
    if (macArchiveProbe !== 'present') {
      return { ok: false, kind: 'missing', reason: 'archive-missing', missing: [MACOS_ARCHIVE] };
    }
    if (presentNonMacos.length > 0 && macManifest.kind !== 'bytes') {
      return { ok: false, kind: 'missing', reason: 'manifest-missing', missing: ['manifest-macos.json'] };
    }
    if (macManifest.kind === 'invalid' || (macSig.kind === 'bytes' && macManifest.kind !== 'bytes')) {
      return { ok: false, kind: 'missing', reason: 'manifest-missing', missing: ['manifest-macos.json'] };
    }
    if (macSig.kind === 'invalid' || (macSig.kind === 'bytes' && !isValidSignatureJson(macSig.bytes))) {
      return { ok: false, kind: 'missing', reason: 'invalid-manifest' };
    }
    if (macManifest.kind === 'bytes') {
      const parsedMac = parseManifest(macManifest.bytes, tag);
      if (!parsedMac.ok) return { ok: false, kind: 'missing', reason: parsedMac.reason };
      for (const sha of sampleHashes(parsedMac.files)) {
        if (!checkedHashes.has(sha)) {
          checkedHashes.add(sha);
          extraHashes.push(sha);
        }
      }
    }
    hasMacos = true;
  }

  if (extraHashes.length > 0) {
    const extraResults = await run(extraHashes, (sha) => head(`${base}/files/${sha}`, false));
    const extraAbsent = extraResults.filter((r) => r === 'absent' || r === 'invalid').length;
    if (extraAbsent) return { ok: false, kind: 'missing', reason: 'files-missing', missingFiles: extraAbsent };
    if (extraResults.includes('error')) return { ok: false, kind: 'storage' };
  }

  return { ok: true, manifestSha256: parsed.sha256, files: parsed.files.length, hasMacos };
}
