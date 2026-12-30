// Tamper-evident Hub audit-log CSV/JSON exporter with formula-injection neutralization and PII/secret redaction.
import { createHash } from 'node:crypto';

export interface AuditExportEntry {
  timestamp: string;
  actor: string;
  action: string;
  target?: string;
  detail?: string;
}

const STRIPE_KEY_RE = /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|\bwhsec_[A-Za-z0-9]{10,}/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const SESSION_COOKIE_RE = /\b(hnmo_(?:session|account|console|relay|consent))=[^;\s,]+/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

/** Scrubs secrets, tokens, session cookies, and raw email addresses from audit text. */
export function redactAuditText(input: string): string {
  return input
    .replace(STRIPE_KEY_RE, '[REDACTED_STRIPE_KEY]')
    .replace(BEARER_RE, 'Bearer [REDACTED_TOKEN]')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(SESSION_COOKIE_RE, '$1=[REDACTED_COOKIE]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]');
}

function sanitizeEntry(entry: AuditExportEntry): Required<AuditExportEntry> {
  return {
    timestamp: redactAuditText(String(entry.timestamp ?? '')),
    actor: redactAuditText(String(entry.actor ?? '')),
    action: redactAuditText(String(entry.action ?? '')),
    target: redactAuditText(String(entry.target ?? '')),
    detail: redactAuditText(String(entry.detail ?? '')),
  };
}

/** Neutralizes CSV formula-injection prefixes (`=`, `+`, `-`, `@`, tab, CR) and quotes RFC-4180 style. */
export function csvSafeCell(value: unknown): string {
  const scrubbed = redactAuditText(String(value ?? '')).replace(/\r\n|\r|\n/g, ' ');
  const neutralized = FORMULA_PREFIX_RE.test(scrubbed) ? `'${scrubbed}` : scrubbed;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

/** Computes a deterministic SHA-256 hash chain over sanitized audit entries. */
export function computeAuditChainHash(entries: readonly AuditExportEntry[]): string {
  let prev = 'GENESIS';
  for (const raw of entries) {
    const e = sanitizeEntry(raw);
    prev = createHash('sha256')
      .update(`${prev}\n${e.timestamp}\t${e.actor}\t${e.action}\t${e.target}\t${e.detail}`, 'utf8')
      .digest('hex');
  }
  return prev === 'GENESIS' ? createHash('sha256').update('GENESIS', 'utf8').digest('hex') : prev;
}

export function exportAuditJson(entries: readonly AuditExportEntry[]): {
  count: number;
  headHash: string;
  entries: Required<AuditExportEntry>[];
} {
  const sanitized = entries.map(sanitizeEntry);
  return {
    count: sanitized.length,
    headHash: computeAuditChainHash(sanitized),
    entries: sanitized,
  };
}

export function exportAuditCsv(entries: readonly AuditExportEntry[]): string {
  const exported = exportAuditJson(entries);
  const lines = [
    `# headHash=${exported.headHash}`,
    'timestamp,actor,action,target,detail',
    ...exported.entries.map((e) =>
      [e.timestamp, e.actor, e.action, e.target, e.detail].map(csvSafeCell).join(','),
    ),
  ];
  return lines.join('\n');
}
