// HUB-110-MAINTENANCE-MODE: Graceful read-only / maintenance-mode gate allowing /api/health, read-only /api/directory,
// release manifests, and Owner Console bypass while returning 503 + Retry-After + EN/VI notice on non-owner mutations.
import { json, type Store } from './hub.mts';
import { mutate } from './ledger.mts';

export const MAINTENANCE_MODE_KEY = 'config/maintenance-mode';
export const DEFAULT_RETRY_AFTER_SECONDS = 300;
export const MIN_RETRY_AFTER_SECONDS = 30;
export const MAX_RETRY_AFTER_SECONDS = 86_400;

export interface MaintenanceNotice {
  en: string;
  vi: string;
}

export interface MaintenanceModePolicy {
  enabled: boolean;
  retryAfterSeconds: number;
  message: MaintenanceNotice;
  revision: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

const DEFAULT_NOTICE: MaintenanceNotice = {
  en: 'HNMO Hub is temporarily in read-only maintenance mode. Please try again shortly.',
  vi: 'HNMO Hub đang bảo trì ở chế độ chỉ đọc. Vui lòng thử lại sau ít phút.',
};

const READ_ONLY_PATHS = new Set([
  '/api/health',
  '/api/directory',
  '/api/latest',
  '/api/licence-packages',
  '/api/download-status',
  '/download',
]);

export function isReadOnlyAllowedDuringMaintenance(method: string, pathname: string): boolean {
  if (pathname.startsWith('/c/')) return true;
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (READ_ONLY_PATHS.has(pathname)) return true;
  if (pathname.startsWith('/s/')) return true;
  return false;
}

export async function readMaintenanceMode(store: Store): Promise<MaintenanceModePolicy> {
  const raw = (await store.get(MAINTENANCE_MODE_KEY, { type: 'json' })) as Partial<MaintenanceModePolicy> | null;
  const retry = typeof raw?.retryAfterSeconds === 'number' && Number.isInteger(raw.retryAfterSeconds)
    ? Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(MIN_RETRY_AFTER_SECONDS, raw.retryAfterSeconds))
    : DEFAULT_RETRY_AFTER_SECONDS;
  return {
    enabled: raw?.enabled === true,
    retryAfterSeconds: retry,
    message: {
      en: typeof raw?.message?.en === 'string' && raw.message.en.trim() ? raw.message.en.trim().slice(0, 240) : DEFAULT_NOTICE.en,
      vi: typeof raw?.message?.vi === 'string' && raw.message.vi.trim() ? raw.message.vi.trim().slice(0, 240) : DEFAULT_NOTICE.vi,
    },
    revision: typeof raw?.revision === 'number' && Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
    updatedBy: typeof raw?.updatedBy === 'string' ? raw.updatedBy : null,
  };
}

export async function saveMaintenanceMode(
  store: Store,
  input: { enabled: boolean; retryAfterSeconds?: number; message?: Partial<MaintenanceNotice>; expectedRevision?: number },
  by: string,
  now = new Date(),
): Promise<{ ok: true; policy: MaintenanceModePolicy } | { ok: false; error: 'revision_conflict'; currentRevision: number }> {
  const nowIso = now.toISOString();
  const retry = input.retryAfterSeconds !== undefined
    ? Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(MIN_RETRY_AFTER_SECONDS, Math.floor(input.retryAfterSeconds)))
    : undefined;

  return mutate<Partial<MaintenanceModePolicy>, { ok: true; policy: MaintenanceModePolicy } | { ok: false; error: 'revision_conflict'; currentRevision: number }>(
    store,
    MAINTENANCE_MODE_KEY,
    async (stored) => {
      const curRev = typeof stored?.revision === 'number' && Number.isInteger(stored.revision) ? stored.revision : 0;
      if (input.expectedRevision !== undefined && input.expectedRevision !== curRev) {
        return { keep: { ok: false, error: 'revision_conflict', currentRevision: curRev } };
      }
      const next: MaintenanceModePolicy = {
        enabled: input.enabled,
        retryAfterSeconds: retry ?? (typeof stored?.retryAfterSeconds === 'number' ? stored.retryAfterSeconds : DEFAULT_RETRY_AFTER_SECONDS),
        message: {
          en: typeof input.message?.en === 'string' && input.message.en.trim() ? input.message.en.trim().slice(0, 240) : DEFAULT_NOTICE.en,
          vi: typeof input.message?.vi === 'string' && input.message.vi.trim() ? input.message.vi.trim().slice(0, 240) : DEFAULT_NOTICE.vi,
        },
        revision: curRev + 1,
        updatedAt: nowIso,
        updatedBy: by,
      };
      return { next, result: { ok: true, policy: next } };
    },
  );
}

export async function maintenanceGate(store: Store, req: Request): Promise<Response | null> {
  const policy = await readMaintenanceMode(store);
  if (!policy.enabled) return null;
  const pathname = new URL(req.url).pathname;
  if (isReadOnlyAllowedDuringMaintenance(req.method, pathname)) return null;

  return json(
    {
      error: 'maintenance_mode',
      retryAfterSeconds: policy.retryAfterSeconds,
      notice: policy.message,
    },
    503,
    { 'Retry-After': String(policy.retryAfterSeconds) },
  );
}
