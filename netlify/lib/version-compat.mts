// HUB-110-VERSION-COMPAT: Deterministic client/server minimum-version compatibility evaluator
// supporting strict semver + pre-release tags and EN/VI update/deprecation notices (0 GitHub links).

const STRICT_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const NUMERIC_ID_RE = /^(0|[1-9]\d*)$/;

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export interface VersionCompatPolicy {
  minSupportedVersion: string;
  recommendedVersion: string;
  latestVersion: string;
}

export interface LocalizedNotice {
  en: string;
  vi: string;
}

export type VersionCompatStatus =
  | 'current'
  | 'update-available'
  | 'update-recommended'
  | 'unsupported'
  | 'invalid';

export type VersionCompatResult =
  | {
      ok: true;
      status: Exclude<VersionCompatStatus, 'invalid'>;
      clientVersion: string;
      updateRequired: boolean;
      updateRecommended: boolean;
      notice: LocalizedNotice;
      policy: VersionCompatPolicy;
    }
  | {
      ok: false;
      status: 'invalid';
      error: 'invalid_semver' | 'invalid_policy';
      updateRequired: false;
      updateRecommended: false;
      notice: LocalizedNotice;
    };

export const DEFAULT_110_COMPAT_POLICY: VersionCompatPolicy = {
  minSupportedVersion: '1.0.9',
  recommendedVersion: '1.0.9',
  latestVersion: '1.1.0',
};

export function parseStrictSemver(raw: unknown): ParsedSemver | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = STRICT_SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  const prerelease = match[4] ? match[4].split('.') : [];
  return { major, minor, patch, prerelease };
}

export function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = NUMERIC_ID_RE.test(x);
    const yNum = NUMERIC_ID_RE.test(y);
    if (xNum && yNum) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

export function evaluateVersionCompatibility(
  clientVersionRaw: unknown,
  policy: VersionCompatPolicy = DEFAULT_110_COMPAT_POLICY,
): VersionCompatResult {
  const minVer = parseStrictSemver(policy.minSupportedVersion);
  const recVer = parseStrictSemver(policy.recommendedVersion);
  const latestVer = parseStrictSemver(policy.latestVersion);
  if (
    !minVer ||
    !recVer ||
    !latestVer ||
    compareSemver(minVer, recVer) > 0 ||
    compareSemver(recVer, latestVer) > 0
  ) {
    return {
      ok: false,
      status: 'invalid',
      error: 'invalid_policy',
      updateRequired: false,
      updateRecommended: false,
      notice: {
        en: 'Version compatibility policy is invalid.',
        vi: 'Chính sách tương thích phiên bản không hợp lệ.',
      },
    };
  }

  const clientVer = parseStrictSemver(clientVersionRaw);
  if (!clientVer) {
    return {
      ok: false,
      status: 'invalid',
      error: 'invalid_semver',
      updateRequired: false,
      updateRecommended: false,
      notice: {
        en: 'Invalid version format. Expected semantic version (e.g. 1.0.9).',
        vi: 'Định dạng phiên bản không hợp lệ. Cần chuẩn semver (ví dụ 1.0.9).',
      },
    };
  }

  const clientVersion = (clientVersionRaw as string).trim();
  if (compareSemver(clientVer, minVer) < 0) {
    return {
      ok: true,
      status: 'unsupported',
      clientVersion,
      updateRequired: true,
      updateRecommended: true,
      notice: {
        en: `Version ${clientVersion} is no longer supported. Please update to ${policy.recommendedVersion} or ${policy.latestVersion}.`,
        vi: `Phiên bản ${clientVersion} đã ngừng hỗ trợ. Vui lòng cập nhật lên ${policy.recommendedVersion} hoặc ${policy.latestVersion}.`,
      },
      policy,
    };
  }

  if (compareSemver(clientVer, recVer) < 0) {
    return {
      ok: true,
      status: 'update-recommended',
      clientVersion,
      updateRequired: false,
      updateRecommended: true,
      notice: {
        en: `Update recommended: version ${policy.recommendedVersion} is available with stability and security fixes.`,
        vi: `Khuyến nghị cập nhật: phiên bản ${policy.recommendedVersion} đã sẵn sàng với các bản vá ổn định và bảo mật.`,
      },
      policy,
    };
  }

  if (compareSemver(clientVer, latestVer) < 0) {
    return {
      ok: true,
      status: 'update-available',
      clientVersion,
      updateRequired: false,
      updateRecommended: false,
      notice: {
        en: `Version ${policy.latestVersion} is available. Your version (${clientVersion}) remains supported.`,
        vi: `Đã có phiên bản mới ${policy.latestVersion}. Phiên bản hiện tại (${clientVersion}) vẫn được hỗ trợ bình thường.`,
      },
      policy,
    };
  }

  return {
    ok: true,
    status: 'current',
    clientVersion,
    updateRequired: false,
    updateRecommended: false,
    notice: {
      en: `You are running the latest supported version (${clientVersion}).`,
      vi: `Bạn đang dùng phiên bản mới nhất được hỗ trợ (${clientVersion}).`,
    },
    policy,
  };
}
