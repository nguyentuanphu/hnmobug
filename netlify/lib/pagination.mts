// HUB-110: Deterministic pagination clamping, sort-field allowlisting, and linear-time ReDoS-free query helpers.

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 100;
export const MAX_PAGE_OFFSET = 10_000;
export const MAX_SEARCH_QUERY_LEN = 64;

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/g;

export type PaginationResult =
  | { ok: true; limit: number; offset: number }
  | { ok: false; error: 'invalid_limit' | 'invalid_offset' };

export function parsePagination(
  params: URLSearchParams,
  defaults: { limit?: number; maxLimit?: number } = {},
): PaginationResult {
  const maxLimit = defaults.maxLimit ?? MAX_PAGE_LIMIT;
  const defaultLimit = Math.min(defaults.limit ?? DEFAULT_PAGE_LIMIT, maxLimit);

  let limit = defaultLimit;
  const rawLimit = params.get('limit');
  if (rawLimit !== null && rawLimit.trim() !== '') {
    if (!/^-?\d+$/.test(rawLimit.trim())) return { ok: false, error: 'invalid_limit' };
    const n = Number(rawLimit.trim());
    if (!Number.isSafeInteger(n) || n < 1) return { ok: false, error: 'invalid_limit' };
    limit = Math.min(n, maxLimit);
  }

  let offset = 0;
  const rawOffset = params.get('offset');
  if (rawOffset !== null && rawOffset.trim() !== '') {
    if (!/^-?\d+$/.test(rawOffset.trim())) return { ok: false, error: 'invalid_offset' };
    const n = Number(rawOffset.trim());
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_PAGE_OFFSET) return { ok: false, error: 'invalid_offset' };
    offset = n;
  }

  return { ok: true, limit, offset };
}

export type SortResult<T extends string> =
  | { ok: true; field: T }
  | { ok: false; error: 'invalid_sort' };

export function parseSortField<T extends string>(
  raw: string | null,
  allowed: readonly T[],
  defaultField: T,
): SortResult<T> {
  if (raw === null || raw.trim() === '') return { ok: true, field: defaultField };
  const clean = raw.trim().toLowerCase();
  if ((allowed as readonly string[]).includes(clean)) {
    return { ok: true, field: clean as T };
  }
  return { ok: false, error: 'invalid_sort' };
}

export function normalizeSearchQuery(raw: string | null, maxLen = MAX_SEARCH_QUERY_LEN): string {
  if (!raw) return '';
  return raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, maxLen).toLowerCase();
}

export function linearTextMatches(haystack: string, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  return haystack.toLowerCase().includes(normalizedQuery);
}
