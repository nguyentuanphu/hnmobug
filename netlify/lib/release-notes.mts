// HUB-110-RELEASE-NOTES: Localized EN/VI release-notes feed with strict HTML/XSS stripping,
// internal-term hygiene check, EN/VI parity validation, and deterministic semver ordering.
import { compareSemver, parseStrictSemver } from './version-compat.mts';

export interface ReleaseNoteEntry {
  version: string;
  releasedAt: string;
  highlightsEn: string[];
  highlightsVi: string[];
  breakingChanges: string[];
}

export interface ReleaseNoteInput {
  version: string;
  releasedAt: string;
  highlightsEn: readonly string[];
  highlightsVi: readonly string[];
  breakingChanges?: readonly string[];
}

export interface ReleaseNotesValidationError {
  index: number;
  version: string;
  reason:
    | 'invalid_semver'
    | 'invalid_released_at'
    | 'empty_highlights'
    | 'en_vi_parity_mismatch'
    | 'internal_term_detected';
}

export type ReleaseNotesFeedResult =
  | {
      ok: true;
      entries: ReleaseNoteEntry[];
    }
  | {
      ok: false;
      errors: ReleaseNotesValidationError[];
    };

const DANGEROUS_BLOCK_RE = /<\s*(script|style|iframe|object|embed|svg|math)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const HTML_TAG_RE = /<[^>]*>/g;
const DANGEROUS_URI_RE = /\b(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/gi;
const EVENT_HANDLER_RE = /\bon[a-z]+\s*=/gi;
const INTERNAL_TERM_RE = /\b(?:github\.com|hnmspare|nguyentuanphu|dktx|acting\s+main|tailnet|18443|internal-only|worktree)\b/i;

export const DEFAULT_RELEASE_NOTES: readonly ReleaseNoteEntry[] = [
  {
    version: '1.1.0',
    releasedAt: '2026-12-29T00:00:00.000Z',
    highlightsEn: [
      'Added owner-only health diagnostics, SLO budget tracking, and maintenance-mode controls.',
      'Hardened release manifest integrity, key rotation grace windows, and webhook retry safety.',
    ],
    highlightsVi: [
      'Bổ sung chẩn đoán hệ thống, theo dõi ngân sách SLO và chế độ bảo trì chỉ dành cho chủ sở hữu.',
      'Tăng cường kiểm tra toàn vẹn gói phát hành, xoay khóa an toàn và thử lại webhook có giới hạn.',
    ],
    breakingChanges: [],
  },
  {
    version: '1.0.9',
    releasedAt: '2026-12-20T00:00:00.000Z',
    highlightsEn: [
      'Improved game server setup flow, account portal responsiveness, and licence verification.',
      'Updated download policy checks and multi-platform package manifest support.',
    ],
    highlightsVi: [
      'Cải thiện quy trình thiết lập máy chủ, tốc độ cổng tài khoản và xác thực giấy phép.',
      'Cập nhật kiểm tra chính sách tải xuống và hỗ trợ gói cài đặt đa nền tảng.',
    ],
    breakingChanges: [],
  },
];

/** Strip HTML tags, script/style blocks, dangerous URI schemes, and residual angle brackets. */
export function sanitizeReleaseNoteText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(DANGEROUS_BLOCK_RE, ' ');
  text = text.replace(HTML_TAG_RE, ' ');
  text = text.replace(DANGEROUS_URI_RE, '');
  text = text.replace(EVENT_HANDLER_RE, '');
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '')
    .replace(/&gt;/gi, '')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  text = text.replace(/[<>]/g, '');
  return text.replace(/\s+/g, ' ').trim();
}

export function containsInternalTerm(text: string): boolean {
  return INTERNAL_TERM_RE.test(text);
}

function sanitizeLineList(lines: readonly string[] | undefined): string[] {
  if (!Array.isArray(lines)) return [];
  const cleaned: string[] = [];
  for (const line of lines) {
    const normalized = sanitizeReleaseNoteText(line);
    if (normalized.length > 0) {
      cleaned.push(normalized);
    }
  }
  return cleaned;
}

/** Validate, sanitize, and sort release-note entries newest-first by strict semver. */
export function buildReleaseNotesFeed(
  inputs: readonly ReleaseNoteInput[],
  opts: { limit?: number } = {},
): ReleaseNotesFeedResult {
  const errors: ReleaseNotesValidationError[] = [];
  const validEntries: Array<{ entry: ReleaseNoteEntry; parsedVersion: NonNullable<ReturnType<typeof parseStrictSemver>>; releasedMs: number }> = [];

  for (let i = 0; i < inputs.length; i += 1) {
    const item = inputs[i];
    const version = typeof item?.version === 'string' ? item.version.trim() : '';
    const parsedVersion = parseStrictSemver(version);
    if (!parsedVersion) {
      errors.push({ index: i, version, reason: 'invalid_semver' });
      continue;
    }

    const releasedAt = typeof item.releasedAt === 'string' ? item.releasedAt.trim() : '';
    const releasedMs = Date.parse(releasedAt);
    if (!releasedAt || !Number.isFinite(releasedMs)) {
      errors.push({ index: i, version, reason: 'invalid_released_at' });
      continue;
    }

    const highlightsEn = sanitizeLineList(item.highlightsEn);
    const highlightsVi = sanitizeLineList(item.highlightsVi);
    const breakingChanges = sanitizeLineList(item.breakingChanges);

    if (highlightsEn.length === 0 || highlightsVi.length === 0) {
      errors.push({ index: i, version, reason: 'empty_highlights' });
      continue;
    }

    if (highlightsEn.length !== highlightsVi.length) {
      errors.push({ index: i, version, reason: 'en_vi_parity_mismatch' });
      continue;
    }

    const allLines = [...highlightsEn, ...highlightsVi, ...breakingChanges];
    if (allLines.some(containsInternalTerm)) {
      errors.push({ index: i, version, reason: 'internal_term_detected' });
      continue;
    }

    validEntries.push({
      entry: {
        version,
        releasedAt: new Date(releasedMs).toISOString(),
        highlightsEn,
        highlightsVi,
        breakingChanges,
      },
      parsedVersion,
      releasedMs,
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  validEntries.sort((a, b) => {
    const semverCmp = compareSemver(b.parsedVersion, a.parsedVersion);
    if (semverCmp !== 0) return semverCmp;
    return b.releasedMs - a.releasedMs;
  });

  const limit = typeof opts.limit === 'number' && opts.limit > 0 ? Math.floor(opts.limit) : validEntries.length;
  return {
    ok: true,
    entries: validEntries.slice(0, limit).map((item) => item.entry),
  };
}
