// HBX-AF-03: Hub Smart Diagnostics + Server Health Score (0-100).
// On-demand redacted diagnostics (< 10 KB / 10,240 B), rejects unredacted PII/secrets/paths (422),
// maps findings to validated g01..g30 videoGuideId entries, and returns EN/VI fix advice.

import { DEFAULT_GUIDES_MANIFEST } from './guides-manifest.mts';

export const MAX_DIAGNOSTIC_PAYLOAD_BYTES = 10_240;

const VALID_GUIDE_IDS = new Set(DEFAULT_GUIDES_MANIFEST.guides.map((g) => g.guideId));

const UNREDACTED_PATTERNS: Array<{ code: string; re: RegExp }> = [
  { code: 'raw_email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { code: 'raw_ipv4', re: /\b(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b/ },
  { code: 'raw_secret_token', re: /(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{6,}|whsec_[A-Za-z0-9]{6,}|bot\d+:[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i },
  { code: 'raw_db_connection', re: /(?:Host|Server)=[^;]+;\s*(?:Password|Pwd)=[^;]+/i },
  { code: 'raw_windows_path', re: /[A-Za-z]:\\(?:[^\\\s"']+\\)+[^\\\s"']*/ },
  { code: 'raw_unc_path', re: /\\\\[A-Za-z0-9._-]+\\[^\s"']+/ },
];

export interface DiagnosticSubmission {
  schemaVersion: 1;
  seasonCode: string;
  flags: {
    uncOrClientFolderCollision?: boolean;
    fat32OrReadOnlySave?: boolean;
    blockedCookies?: boolean;
    lowDiskSpace?: boolean;
    portConflict?: boolean;
    officePcGpuFallback?: boolean;
  };
  notes?: string;
}

export interface DiagnosticFinding {
  findingCode: string;
  severity: 'critical' | 'warn' | 'info';
  videoGuideId: string;
  summary: { en: string; vi: string };
  fixAdvice: { en: string; vi: string };
}

export interface SmartDiagnosticResult {
  schemaVersion: 1;
  healthScore: number;
  checkedAtUtc: string;
  findings: DiagnosticFinding[];
}

export function detectUnredactedDiagnosticContent(rawJsonText: string): string | null {
  for (const p of UNREDACTED_PATTERNS) {
    if (p.re.test(rawJsonText)) return p.code;
  }
  return null;
}

function validatedGuideId(id: string): string {
  return VALID_GUIDE_IDS.has(id) ? id : 'g30-top-5-quick-fixes';
}

export function evaluateSmartDiagnostics(
  rawBodyText: string,
  now: Date = new Date(),
):
  | { ok: true; result: SmartDiagnosticResult }
  | { ok: false; status: 400 | 413 | 422; error: 'payload_too_large' | 'unredacted_payload_rejected' | 'invalid_payload' } {
  const bytes = Buffer.byteLength(rawBodyText, 'utf8');
  if (bytes > MAX_DIAGNOSTIC_PAYLOAD_BYTES) {
    return { ok: false, status: 413, error: 'payload_too_large' };
  }

  if (detectUnredactedDiagnosticContent(rawBodyText)) {
    return { ok: false, status: 422, error: 'unredacted_payload_rejected' };
  }

  let parsed: DiagnosticSubmission;
  try {
    parsed = JSON.parse(rawBodyText) as DiagnosticSubmission;
  } catch {
    return { ok: false, status: 400, error: 'invalid_payload' };
  }

  if (!parsed || parsed.schemaVersion !== 1 || !parsed.flags || typeof parsed.flags !== 'object') {
    return { ok: false, status: 400, error: 'invalid_payload' };
  }

  let score = 100;
  const findings: DiagnosticFinding[] = [];

  if (parsed.flags.uncOrClientFolderCollision) {
    score -= 28;
    findings.push({
      findingCode: 'DIAG_UNC_PATH_OR_COLLISION',
      severity: 'critical',
      videoGuideId: validatedGuideId('g30-top-5-quick-fixes'),
      summary: {
        en: 'Server data shares a folder with the Client install or uses a UNC network path.',
        vi: 'Dữ liệu Server đang nằm chung thư mục với Client hoặc dùng đường dẫn mạng UNC.',
      },
      fixAdvice: {
        en: 'Move HNMO Server to a dedicated local folder separate from HNMO-Client.',
        vi: 'Chuyển HNMO Server sang thư mục cục bộ riêng biệt, tách khỏi HNMO-Client.',
      },
    });
  }

  if (parsed.flags.fat32OrReadOnlySave) {
    score -= 25;
    findings.push({
      findingCode: 'DIAG_SAVE_STORAGE_BLOCKED',
      severity: 'critical',
      videoGuideId: validatedGuideId('g01-first-time-setup'),
      summary: {
        en: 'Save folder is on FAT32/exFAT or blocked by Read-Only / Controlled Folder Access.',
        vi: 'Thư mục lưu nằm trên FAT32/exFAT hoặc bị chặn bởi Read-Only / Controlled Folder Access.',
      },
      fixAdvice: {
        en: 'Move HNMO to an NTFS drive and allow HNMO Server.exe in Windows Security.',
        vi: 'Chuyển HNMO sang ổ NTFS và cấp quyền cho HNMO Server.exe trong Windows Security.',
      },
    });
  }

  if (parsed.flags.portConflict) {
    score -= 20;
    findings.push({
      findingCode: 'DIAG_PORT_CONFLICT',
      severity: 'critical',
      videoGuideId: validatedGuideId('g04-advanced-online-hosting'),
      summary: {
        en: 'One or more required server ports are occupied by another process.',
        vi: 'Một hoặc nhiều cổng server đang bị tiến trình khác chiếm dụng.',
      },
      fixAdvice: {
        en: 'Apply the suggested port offset or stop the conflicting service.',
        vi: 'Áp dụng offset cổng gợi ý hoặc tắt tiến trình đang chiếm cổng.',
      },
    });
  }

  if (parsed.flags.blockedCookies) {
    score -= 10;
    findings.push({
      findingCode: 'DIAG_COOKIE_BLOCKED_LOGIN',
      severity: 'warn',
      videoGuideId: validatedGuideId('g05-admin-login-and-gm'),
      summary: {
        en: 'Browser privacy settings are blocking Admin Panel login cookies.',
        vi: 'Trình duyệt đang chặn cookie đăng nhập bảng điều khiển Admin.',
      },
      fixAdvice: {
        en: 'Allow cookies for localhost or use the local Admin sign-in fallback.',
        vi: 'Cho phép cookie cho localhost hoặc dùng đăng nhập cục bộ dự phòng.',
      },
    });
  }

  if (parsed.flags.lowDiskSpace) {
    score -= 10;
    findings.push({
      findingCode: 'DIAG_LOW_DISK_SPACE',
      severity: 'warn',
      videoGuideId: validatedGuideId('g28-undo-restore-backups'),
      summary: {
        en: 'Available disk space is below the 512 MiB backup safety margin.',
        vi: 'Dung lượng trống ổ đĩa thấp hơn mức an toàn 512 MiB cho sao lưu.',
      },
      fixAdvice: {
        en: 'Free up disk space before creating backups or upgrading.',
        vi: 'Giải phóng thêm dung lượng trống trước khi sao lưu hoặc nâng cấp.',
      },
    });
  }

  if (parsed.flags.officePcGpuFallback) {
    score -= 5;
    findings.push({
      findingCode: 'DIAG_OFFICE_PC_COMPAT',
      severity: 'info',
      videoGuideId: validatedGuideId('g02-web-desktop-client-launch'),
      summary: {
        en: 'Client is running in Office PC compatibility mode.',
        vi: 'Client đang chạy ở chế độ tương thích máy văn phòng.',
      },
      fixAdvice: {
        en: 'Keep low-power VFX enabled for smooth performance on integrated GPUs.',
        vi: 'Giữ chế độ giảm hiệu ứng để chạy mượt trên GPU tích hợp.',
      },
    });
  }

  return {
    ok: true,
    result: {
      schemaVersion: 1,
      healthScore: Math.max(0, Math.min(100, score)),
      checkedAtUtc: now.toISOString(),
      findings,
    },
  };
}
