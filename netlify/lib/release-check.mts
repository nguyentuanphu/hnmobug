// Before the newest release changes, everything that release needs is checked on the update storage itself:
// Windows + Linux + portable archives (`REQUIRED_ARCHIVES`), manifest.json(.sig), a sample of files/<sha256>, and any
// non-macOS per-OS manifests (`win-x64`, `linux-x64`, `linux-arm64`). macOS (`HNMO-macos.zip`, `manifest-macos.json(.sig)`)
// may ship later for the same tag: when macOS assets are missing, incomplete, unsigned, or fail signature/digest/platform
// verification, `verifyRelease` returns `hasMacos: false` (never promoting `macosTag`, while never blocking Windows/Linux).
import type { Store } from './hub.mts';
import { compareTags, isLegacyPreMacosRecord, LEGACY_MACOS_CUTOFF_TAG, TAG } from './latest-state.mts';
import {
  readBounded,
  MAX_MANIFEST_BYTES,
  parseManifest,
  readTrustedReleaseKeys,
  sampleHashes,
  validateTargetManifest,
  verifyManifestSignatureBytes,
  type ManifestFile,
} from './release-files.mts';
import { releaseStorage, VALID_OS_TARGETS, type LatestRelease, type MacosHistoryEntry } from './updates.mts';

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

export type VerificationReason =
  | 'archive-missing'
  | 'manifest-missing'
  | 'invalid-manifest'
  | 'version-mismatch'
  | 'files-missing'
  | 'signature-missing'
  | 'invalid-signature'
  | 'wrong-key-id'
  | 'digest-mismatch'
  | 'cross-platform-manifest'
  | 'manifest-mismatch';

export type Verification =
  | {
      ok: true;
      manifestSha256: string;
      files: number;
      hasMacos: boolean;
      macosReason?: VerificationReason;
      macosManifestSha256?: string;
      macosKeyId?: string;
      targetManifestSha256?: Record<string, string>;
    }
  | { ok: false; kind: 'storage' }
  | { ok: false; kind: 'missing'; reason: VerificationReason; missing?: string[]; missingFiles?: number };

type Probe = 'present' | 'absent' | 'invalid' | 'error';
type FileProbe = 'present' | 'absent' | 'digest-mismatch' | 'error';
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

function makeHttpProbes(signal: () => AbortSignal) {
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

  const headFile = async (url: string, expectedSha: string, expectedSize?: number): Promise<FileProbe> => {
    try {
      const res = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: signal() });
      if (res.status === 200) {
        const metaSha = res.headers.get('x-amz-meta-sha256');
        if (metaSha && metaSha.trim().toLowerCase() !== expectedSha.toLowerCase()) {
          return 'digest-mismatch';
        }
        const encoding = res.headers.get('content-encoding');
        const rawLength = res.headers.get('content-length');
        if (!encoding && expectedSize !== undefined && rawLength !== null) {
          const length = Number(rawLength);
          if (!Number.isFinite(length) || length !== expectedSize) {
            return 'digest-mismatch';
          }
        }
        return 'present';
      }
      if (res.status === 404 || res.status === 410) return 'absent';
      return res.status >= 500 || res.status === 429 || res.status === 408 ? 'error' : 'absent';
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

  return { head, headFile, getBounded };
}

function expectedSizeBySha(files: readonly ManifestFile[]): Map<string, number | undefined> {
  const sizes = new Map<string, number | undefined>();
  for (const f of files) {
    const prev = sizes.get(f.sha256);
    if (prev === undefined) {
      sizes.set(f.sha256, f.size);
    } else if (f.size !== undefined && prev !== f.size) {
      // Distinct sizes for the same sha cannot both hold; mark NaN so probe rejects mismatch.
      sizes.set(f.sha256, Number.NaN);
    }
  }
  return sizes;
}

type VerifiedMacosAssets =
  | { ok: true; macosManifestSha256?: string; macosKeyId?: string }
  | { ok: false; kind: 'storage' }
  | { ok: false; kind: 'rejected'; reason: VerificationReason };

async function verifyMacosAssets(options: {
  base: string;
  tag: string;
  macArchiveProbe: Probe;
  macManifest: FetchedObj;
  macSig: FetchedObj;
  hasPerOsNonMacos: boolean;
  trustedKeys: ReadonlyMap<string, string>;
  probedFiles: Map<string, { status: FileProbe; checkedSize?: number }>;
  headFile: (url: string, sha: string, size?: number) => Promise<FileProbe>;
  legacyFallback?: { manifest: FetchedObj; sig: FetchedObj; manifestSha256: string; files: ManifestFile[] };
}): Promise<VerifiedMacosAssets> {
  const {
    base,
    tag,
    macArchiveProbe,
    macManifest,
    macSig,
    hasPerOsNonMacos,
    trustedKeys,
    probedFiles,
    headFile,
    legacyFallback,
  } = options;

  if (macArchiveProbe === 'error' || macManifest.kind === 'error' || macSig.kind === 'error') {
    return { ok: false, kind: 'storage' };
  }
  if (macArchiveProbe !== 'present') {
    return { ok: false, kind: 'rejected', reason: 'archive-missing' };
  }

  const isLegacyTag = TAG.test(tag) && compareTags(tag, LEGACY_MACOS_CUTOFF_TAG) <= 0;

  if (macManifest.kind === 'absent') {
    // Stray signature without manifest is invalid.
    if (macSig.kind !== 'absent') {
      return { ok: false, kind: 'rejected', reason: 'manifest-missing' };
    }
    // Only <= 1.0.7 non-per-OS legacy releases may use portable manifest.json when manifest-macos.json is absent.
    if (!isLegacyTag || hasPerOsNonMacos || !legacyFallback) {
      return { ok: false, kind: 'rejected', reason: 'manifest-missing' };
    }
    if (legacyFallback.sig.kind === 'error') return { ok: false, kind: 'storage' };
    if (legacyFallback.sig.kind === 'invalid') return { ok: false, kind: 'rejected', reason: 'invalid-signature' };
    if (legacyFallback.sig.kind === 'bytes' && legacyFallback.manifest.kind === 'bytes') {
      const sigRes = verifyManifestSignatureBytes(legacyFallback.manifest.bytes, legacyFallback.sig.bytes, trustedKeys);
      if (!sigRes.ok) {
        return {
          ok: false,
          kind: 'rejected',
          reason: sigRes.reason === 'wrong-key-id' ? 'wrong-key-id' : 'invalid-signature',
        };
      }
      return { ok: true, macosKeyId: sigRes.keyId };
    }
    return { ok: true };
  }

  if (macManifest.kind !== 'bytes') {
    return { ok: false, kind: 'rejected', reason: 'invalid-manifest' };
  }

  // Require and cryptographically verify manifest-macos.json.sig before checking/promoting macOS.
  if (macSig.kind === 'absent') {
    return { ok: false, kind: 'rejected', reason: 'signature-missing' };
  }
  if (macSig.kind !== 'bytes') {
    return { ok: false, kind: 'rejected', reason: 'invalid-signature' };
  }
  const sigRes = verifyManifestSignatureBytes(macManifest.bytes, macSig.bytes, trustedKeys);
  if (!sigRes.ok) {
    return {
      ok: false,
      kind: 'rejected',
      reason: sigRes.reason === 'wrong-key-id' ? 'wrong-key-id' : 'invalid-signature',
    };
  }

  const parsedMac = validateTargetManifest(macManifest.bytes, tag, 'macos');
  if (!parsedMac.ok) {
    return { ok: false, kind: 'rejected', reason: parsedMac.reason };
  }

  const macSample = sampleHashes(parsedMac.files);
  const sizesBySha = expectedSizeBySha(parsedMac.files);
  const toProbe = macSample.filter((sha) => {
    const prev = probedFiles.get(sha);
    if (!prev) return true;
    const wantSize = sizesBySha.get(sha);
    return wantSize !== undefined && prev.checkedSize !== wantSize;
  });

  if (toProbe.length > 0) {
    const results = await run(toProbe, async (sha) => ({
      sha,
      size: sizesBySha.get(sha),
      status: await headFile(`${base}/files/${sha}`, sha, sizesBySha.get(sha)),
    }));
    if (results.some((r) => r.status === 'error')) return { ok: false, kind: 'storage' };
    for (const r of results) {
      probedFiles.set(r.sha, { status: r.status, checkedSize: r.size });
    }
    const mismatched = results.some((r) => r.status === 'digest-mismatch');
    if (mismatched) return { ok: false, kind: 'rejected', reason: 'digest-mismatch' };
    const missing = results.some((r) => r.status !== 'present');
    if (missing) return { ok: false, kind: 'rejected', reason: 'files-missing' };
  }

  for (const sha of macSample) {
    const entry = probedFiles.get(sha);
    if (!entry || entry.status !== 'present') {
      return {
        ok: false,
        kind: 'rejected',
        reason: entry?.status === 'digest-mismatch' ? 'digest-mismatch' : 'files-missing',
      };
    }
  }

  return {
    ok: true,
    macosManifestSha256: parsedMac.sha256,
    macosKeyId: sigRes.keyId,
  };
}

/**
 * Verifies whether a legacy `<= 1.0.7` release `tag` currently has verified macOS assets (archive, valid manifest,
 * signature when present or required, and file objects) on release storage.
 */
export async function verifyLegacyMacosRelease(
  tag: string,
  store?: Pick<Store, 'get'>,
): Promise<{ status: 'present'; macosManifestSha256?: string } | { status: 'absent' | 'error' }> {
  if (!TAG.test(tag)) return { status: 'absent' };
  const base = releaseStorage();
  if (!base) return { status: 'error' };
  const trustedRes = store ? await readTrustedReleaseKeys(store) : { ok: true as const, keys: new Map<string, string>() };
  if (!trustedRes.ok) return { status: 'error' };

  const total = AbortSignal.timeout(TOTAL_MS);
  const { head, headFile, getBounded } = makeHttpProbes(() => AbortSignal.any([total, AbortSignal.timeout(REQUEST_MS)]));
  const release = `${base}/releases/${encodeURIComponent(tag)}`;

  const [macArchiveProbe, winRes, macManifest, macSig, portableManifest, portableSig] = await Promise.all([
    head(`${release}/${MACOS_ARCHIVE}`, true),
    head(`${release}/manifest-win-x64.json`, false),
    getBounded(`${release}/manifest-macos.json`, MAX_MANIFEST_BYTES),
    getBounded(`${release}/manifest-macos.json.sig`, MAX_SIG_BYTES),
    getBounded(`${release}/manifest.json`, MAX_MANIFEST_BYTES),
    getBounded(`${release}/manifest.json.sig`, MAX_SIG_BYTES),
  ]);

  if (winRes === 'error' || portableManifest.kind === 'error' || portableSig.kind === 'error') {
    return { status: 'error' };
  }

  let legacyFallback: { manifest: FetchedObj; sig: FetchedObj; manifestSha256: string; files: ManifestFile[] } | undefined;
  const probedFiles = new Map<string, { status: FileProbe; checkedSize?: number }>();
  if (macManifest.kind === 'absent' && winRes !== 'present') {
    if (portableManifest.kind !== 'bytes') return { status: 'absent' };
    const parsedPortable = parseManifest(portableManifest.bytes, tag);
    if (!parsedPortable.ok) return { status: 'absent' };
    const sample = sampleHashes(parsedPortable.files);
    const sizesBySha = expectedSizeBySha(parsedPortable.files);
    const results = await run(sample, async (sha) => ({
      sha,
      size: sizesBySha.get(sha),
      status: await headFile(`${base}/files/${sha}`, sha, sizesBySha.get(sha)),
    }));
    if (results.some((r) => r.status === 'error')) return { status: 'error' };
    if (results.some((r) => r.status !== 'present')) return { status: 'absent' };
    for (const r of results) probedFiles.set(r.sha, { status: r.status, checkedSize: r.size });
    legacyFallback = {
      manifest: portableManifest,
      sig: portableSig,
      manifestSha256: parsedPortable.sha256,
      files: parsedPortable.files,
    };
  }

  const verified = await verifyMacosAssets({
    base,
    tag,
    macArchiveProbe,
    macManifest,
    macSig,
    hasPerOsNonMacos: winRes === 'present',
    trustedKeys: trustedRes.keys,
    probedFiles,
    headFile,
    legacyFallback,
  });
  if (!verified.ok) {
    return verified.kind === 'storage' ? { status: 'error' } : { status: 'absent' };
  }
  return {
    status: 'present',
    ...(verified.macosManifestSha256 ? { macosManifestSha256: verified.macosManifestSha256 } : {}),
  };
}

/**
 * Checks whether a published release `tag` currently has verified macOS assets on release storage.
 * Used to resolve legacy `config/latest` records lacking `macosTag`.
 */
export async function hasMacosReleaseAssets(tag: string, store?: Pick<Store, 'get'>): Promise<'present' | 'absent' | 'error'> {
  const res = await verifyLegacyMacosRelease(tag, store);
  return res.status;
}

/** Resolves a verified legacy <= 1.0.7 prior macOS entry when transitioning from a legacy pre-macosTag record. */
export async function resolveLegacyPriorMacos(
  beforeRecord: LatestRelease | null,
  targetTag: string,
  store: Pick<Store, 'get'>,
): Promise<{ ok: true; entry: MacosHistoryEntry | null } | { ok: false }> {
  if (!beforeRecord || !isLegacyPreMacosRecord(beforeRecord) || beforeRecord.tag === targetTag) {
    return { ok: true, entry: null };
  }
  const check = await verifyLegacyMacosRelease(beforeRecord.tag, store);
  if (check.status === 'error') return { ok: false };
  if (check.status !== 'present') return { ok: true, entry: null };
  return {
    ok: true,
    entry: {
      tag: beforeRecord.tag,
      published: beforeRecord.published,
      ...(check.macosManifestSha256 ? { manifestSha256: check.macosManifestSha256 } : {}),
    },
  };
}

export async function verifyRelease(tag: string, store?: Pick<Store, 'get'>): Promise<Verification> {
  const base = releaseStorage();
  if (!base) return { ok: false, kind: 'storage' };
  const trustedRes = store ? await readTrustedReleaseKeys(store) : { ok: true as const, keys: new Map<string, string>() };
  if (!trustedRes.ok) return { ok: false, kind: 'storage' };
  const trustedKeys = trustedRes.keys;

  const total = AbortSignal.timeout(TOTAL_MS);
  const { head, headFile, getBounded } = makeHttpProbes(() => AbortSignal.any([total, AbortSignal.timeout(REQUEST_MS)]));
  const release = `${base}/releases/${encodeURIComponent(tag)}`;

  const names = [...REQUIRED_ARCHIVES, 'manifest.json'];
  const [probes, manifest, manifestSig, macArchiveProbe] = await Promise.all([
    // The archives must declare a length; manifest.json is read in full below, and a CDN that compresses JSON (Cloudflare
    // brotli in front of download.hnmo.au) answers its HEAD without one, so only its status counts here.
    run(names, (name) => head(`${release}/${name}`, name !== 'manifest.json')),
    getBounded(`${release}/manifest.json`, MAX_MANIFEST_BYTES),
    getBounded(`${release}/manifest.json.sig`, MAX_SIG_BYTES),
    head(`${release}/${MACOS_ARCHIVE}`, true),
  ]);

  const gone = names.filter((_, i) => probes[i] === 'absent' || probes[i] === 'invalid');
  if (gone.length) {
    return { ok: false, kind: 'missing', reason: gone.includes('manifest.json') && gone.length === 1 ? 'manifest-missing' : 'archive-missing', missing: gone };
  }
  if (probes.includes('error') || manifest.kind === 'error' || manifestSig.kind === 'error') {
    return { ok: false, kind: 'storage' };
  }
  if (manifest.kind !== 'bytes') return { ok: false, kind: 'missing', reason: 'manifest-missing', missing: ['manifest.json'] };

  const parsed = parseManifest(manifest.bytes, tag);
  if (!parsed.ok) return { ok: false, kind: 'missing', reason: parsed.reason };

  const requireSigned = trustedKeys.size > 0 && TAG.test(tag) && compareTags(tag, LEGACY_MACOS_CUTOFF_TAG) > 0;
  if (manifestSig.kind === 'invalid') {
    return { ok: false, kind: 'missing', reason: 'invalid-signature' };
  }
  if (manifestSig.kind === 'absent' && requireSigned) {
    return { ok: false, kind: 'missing', reason: 'signature-missing', missing: ['manifest.json.sig'] };
  }
  if (manifestSig.kind === 'bytes') {
    const signatureResult = verifyManifestSignatureBytes(manifest.bytes, manifestSig.bytes, trustedKeys);
    if (!signatureResult.ok) {
      return {
        ok: false,
        kind: 'missing',
        reason: signatureResult.reason === 'wrong-key-id' ? 'wrong-key-id' : 'invalid-signature',
      };
    }
  }

  const sizesBySha = expectedSizeBySha(parsed.files);
  const sample = sampleHashes(parsed.files);
  const probedFiles = new Map<string, { status: FileProbe; checkedSize?: number }>();
  const results = await run(sample, async (sha) => ({
    sha,
    size: sizesBySha.get(sha),
    status: await headFile(`${base}/files/${sha}`, sha, sizesBySha.get(sha)),
  }));
  if (results.some((r) => r.status === 'error')) return { ok: false, kind: 'storage' };
  for (const r of results) probedFiles.set(r.sha, { status: r.status, checkedSize: r.size });
  const digestBad = results.filter((r) => r.status === 'digest-mismatch').length;
  if (digestBad) return { ok: false, kind: 'missing', reason: 'digest-mismatch', missingFiles: digestBad };
  const absent = results.filter((r) => r.status !== 'present').length;
  if (absent) return { ok: false, kind: 'missing', reason: 'files-missing', missingFiles: absent };

  // When per-OS manifests (manifest-<target>.json) are published alongside manifest.json,
  // verify that all required non-macOS targets are present, valid, signed, and have their file objects in storage.
  const nonMacosTargets = [...VALID_OS_TARGETS].filter((t) => t !== 'macos');
  const [nonMacosManifests, macManifest, macSig] = await Promise.all([
    run(nonMacosTargets, async (target) => {
      const fileName = `manifest-${target}.json`;
      const [manObj, sigObj] = await Promise.all([
        getBounded(`${release}/${fileName}`, MAX_MANIFEST_BYTES),
        getBounded(`${release}/${fileName}.sig`, MAX_SIG_BYTES),
      ]);
      return { target, fileName, ...manObj, sig: sigObj };
    }),
    getBounded(`${release}/manifest-macos.json`, MAX_MANIFEST_BYTES),
    getBounded(`${release}/manifest-macos.json.sig`, MAX_SIG_BYTES),
  ]);

  if (
    nonMacosManifests.some((m) => m.kind === 'error' || m.sig.kind === 'error')
    || macArchiveProbe === 'error'
    || macManifest.kind === 'error'
    || macSig.kind === 'error'
  ) {
    return { ok: false, kind: 'storage' };
  }

  const presentNonMacos = nonMacosManifests.filter(
    (m): m is { target: string; fileName: string; kind: 'bytes'; bytes: Uint8Array; sig: FetchedObj } => m.kind === 'bytes',
  );
  const extraProbes: Array<{ sha: string; size?: number }> = [];
  const targetManifestSha256: Record<string, string> = {};

  if (presentNonMacos.length > 0) {
    const missingTargets = nonMacosManifests.filter((m) => m.kind !== 'bytes').map((m) => m.fileName);
    if (missingTargets.length > 0) {
      return { ok: false, kind: 'missing', reason: 'manifest-missing', missing: missingTargets };
    }
    const mustSignTargets = manifestSig.kind === 'bytes' || requireSigned;
    for (const tm of presentNonMacos) {
      const parsedTarget = validateTargetManifest(tm.bytes, tag, tm.target);
      if (!parsedTarget.ok) return { ok: false, kind: 'missing', reason: parsedTarget.reason };
      if (tm.sig.kind === 'invalid') {
        return { ok: false, kind: 'missing', reason: 'invalid-signature' };
      }
      if (tm.sig.kind === 'absent' && mustSignTargets) {
        return { ok: false, kind: 'missing', reason: 'signature-missing', missing: [`${tm.fileName}.sig`] };
      }
      if (tm.sig.kind === 'bytes') {
        const signatureResult = verifyManifestSignatureBytes(tm.bytes, tm.sig.bytes, trustedKeys);
        if (!signatureResult.ok) {
          return {
            ok: false,
            kind: 'missing',
            reason: signatureResult.reason === 'wrong-key-id' ? 'wrong-key-id' : 'invalid-signature',
          };
        }
      }
      targetManifestSha256[tm.target] = parsedTarget.sha256;
      const tSizes = expectedSizeBySha(parsedTarget.files);
      for (const sha of sampleHashes(parsedTarget.files)) {
        const wantSize = tSizes.get(sha);
        const prev = probedFiles.get(sha);
        if (!prev || (wantSize !== undefined && prev.checkedSize !== wantSize)) {
          extraProbes.push({ sha, size: wantSize });
        }
      }
    }
  }

  if (extraProbes.length > 0) {
    const extraResults = await run(extraProbes, async (item) => ({
      sha: item.sha,
      size: item.size,
      status: await headFile(`${base}/files/${item.sha}`, item.sha, item.size),
    }));
    if (extraResults.some((r) => r.status === 'error')) return { ok: false, kind: 'storage' };
    for (const r of extraResults) probedFiles.set(r.sha, { status: r.status, checkedSize: r.size });
    const extraMismatch = extraResults.filter((r) => r.status === 'digest-mismatch').length;
    if (extraMismatch) return { ok: false, kind: 'missing', reason: 'digest-mismatch', missingFiles: extraMismatch };
    const extraAbsent = extraResults.filter((r) => r.status !== 'present').length;
    if (extraAbsent) return { ok: false, kind: 'missing', reason: 'files-missing', missingFiles: extraAbsent };
  }

  const macVerified = await verifyMacosAssets({
    base,
    tag,
    macArchiveProbe,
    macManifest,
    macSig,
    hasPerOsNonMacos: presentNonMacos.length > 0,
    trustedKeys,
    probedFiles,
    headFile,
    legacyFallback: {
      manifest,
      sig: manifestSig,
      manifestSha256: parsed.sha256,
      files: parsed.files,
    },
  });
  if (!macVerified.ok && macVerified.kind === 'storage') {
    return { ok: false, kind: 'storage' };
  }

  return {
    ok: true,
    manifestSha256: parsed.sha256,
    files: parsed.files.length,
    hasMacos: macVerified.ok,
    ...(!macVerified.ok ? { macosReason: macVerified.reason } : {}),
    ...(macVerified.ok && macVerified.macosManifestSha256 ? { macosManifestSha256: macVerified.macosManifestSha256 } : {}),
    ...(macVerified.ok && macVerified.macosKeyId ? { macosKeyId: macVerified.macosKeyId } : {}),
    ...(Object.keys(targetManifestSha256).length > 0 ? { targetManifestSha256 } : {}),
  };
}
