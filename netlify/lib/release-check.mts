// Before the newest release changes, everything that release needs is checked on the update storage itself (not only its
// HNMO.zip): the three archives, manifest.json (its version, its files list) and a sample of the files/<sha256> objects
// the manifest names. A half-uploaded release is refused (409 not-uploaded); a storage that fails or does not answer is
// told apart (502 storage), so the workflow retries only that.
import { readBounded, MAX_MANIFEST_BYTES, parseManifest, sampleHashes } from './release-files.mts';
import { releaseStorage, VALID_OS_TARGETS } from './updates.mts';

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

export type Verification =
  | { ok: true; manifestSha256: string; files: number }
  | { ok: false; kind: 'storage' }
  | { ok: false; kind: 'missing'; reason: 'archive-missing' | 'manifest-missing' | 'invalid-manifest' | 'version-mismatch' | 'files-missing'; missing?: string[]; missingFiles?: number };

type Probe = 'present' | 'missing' | 'error';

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

export async function verifyRelease(tag: string): Promise<Verification> {
  const base = releaseStorage();
  if (!base) return { ok: false, kind: 'storage' };
  const total = AbortSignal.timeout(TOTAL_MS);
  const signal = () => AbortSignal.any([total, AbortSignal.timeout(REQUEST_MS)]);
  const release = `${base}/releases/${encodeURIComponent(tag)}`;

  // HEAD with no redirects: 200, and for the release's own objects a length above zero.
  const head = async (url: string, needLength: boolean): Promise<Probe> => {
    try {
      const res = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: signal() });
      if (res.status === 200) {
        if (!needLength) return 'present';
        const length = Number(res.headers.get('content-length'));
        return Number.isFinite(length) && length > 0 ? 'present' : 'missing';
      }
      return res.status >= 500 || res.status === 429 || res.status === 408 ? 'error' : 'missing';
    } catch {
      return 'error';
    }
  };

  const names = [...ARCHIVES, 'manifest.json'];
  const [probes, manifest] = await Promise.all([
    // The archives must declare a length; manifest.json is read in full below, and a CDN that compresses JSON (Cloudflare
    // brotli in front of download.hnmo.au) answers its HEAD without one, so only its status counts here.
    run(names, (name) => head(`${release}/${name}`, name !== "manifest.json")),
    (async (): Promise<{ kind: 'bytes'; bytes: Uint8Array } | { kind: 'missing' | 'error' }> => {
      try {
        const res = await fetch(`${release}/manifest.json`, { method: 'GET', redirect: 'manual', headers: { Accept: 'application/json' }, signal: signal() });
        if (res.status !== 200) return { kind: res.status >= 500 || res.status === 429 || res.status === 408 ? 'error' : 'missing' };
        const bytes = await readBounded(res, MAX_MANIFEST_BYTES);
        return bytes ? { kind: 'bytes', bytes } : { kind: 'missing' };
      } catch {
        return { kind: 'error' };
      }
    })(),
  ]);

  const gone = names.filter((_, i) => probes[i] === 'missing');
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
  const absent = results.filter((r) => r === 'missing').length;
  if (absent) return { ok: false, kind: 'missing', reason: 'files-missing', missingFiles: absent };
  if (results.includes('error')) return { ok: false, kind: 'storage' };

  // When per-OS manifests (manifest-<target>.json) are published alongside manifest.json,
  // verify that all targets are present, valid, and have their referenced file objects in storage.
  const targets = [...VALID_OS_TARGETS];
  const targetManifests = await run(targets, async (target) => {
    const fileName = `manifest-${target}.json`;
    try {
      const res = await fetch(`${release}/${fileName}`, { method: 'GET', redirect: 'manual', headers: { Accept: 'application/json' }, signal: signal() });
      if (res.status !== 200) return { target, fileName, kind: (res.status >= 500 || res.status === 429 || res.status === 408 ? 'error' : 'missing') as 'error' | 'missing' };
      const bytes = await readBounded(res, MAX_MANIFEST_BYTES);
      return bytes ? { target, fileName, kind: 'bytes' as const, bytes } : { target, fileName, kind: 'missing' as const };
    } catch {
      return { target, fileName, kind: 'error' as const };
    }
  });

  if (targetManifests.some((m) => m.kind === 'error')) return { ok: false, kind: 'storage' };
  const presentTargets = targetManifests.filter((m): m is { target: string; fileName: string; kind: 'bytes'; bytes: Uint8Array } => m.kind === 'bytes');
  if (presentTargets.length > 0) {
    const missingTargets = targetManifests.filter((m) => m.kind === 'missing').map((m) => m.fileName);
    if (missingTargets.length > 0) {
      return { ok: false, kind: 'missing', reason: 'manifest-missing', missing: missingTargets };
    }

    const extraHashes: string[] = [];
    for (const tm of presentTargets) {
      const parsedTarget = parseManifest(tm.bytes, tag);
      if (!parsedTarget.ok) return { ok: false, kind: 'missing', reason: parsedTarget.reason };
      for (const sha of sampleHashes(parsedTarget.files)) {
        if (!checkedHashes.has(sha)) {
          checkedHashes.add(sha);
          extraHashes.push(sha);
        }
      }
    }

    if (extraHashes.length > 0) {
      const extraResults = await run(extraHashes, (sha) => head(`${base}/files/${sha}`, false));
      const extraAbsent = extraResults.filter((r) => r === 'missing').length;
      if (extraAbsent) return { ok: false, kind: 'missing', reason: 'files-missing', missingFiles: extraAbsent };
      if (extraResults.includes('error')) return { ok: false, kind: 'storage' };
    }
  }

  return { ok: true, manifestSha256: parsed.sha256, files: parsed.files.length };
}
