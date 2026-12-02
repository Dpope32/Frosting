// ===============================================
// File: sync/syncDiagnostics.ts
// Purpose: pure helpers for describing sync failures and pacing pushes.
// Notes:
// • Never logs encryption keys or snapshot contents — only lengths and field names.
// • IDs are redacted to a short prefix/suffix so logs stay correlatable but not reusable.
// ===============================================

export type SyncTrigger =
  | 'startup'
  | 'resume'
  | 'background'
  | 'inactive'
  | 'task-change'
  | 'manual'
  | 'queued'
  | 'workspace-join'
  | 'workspace-create'
  | 'premium-activation'
  | 'unspecified';

export interface SyncRunOptions {
  trigger?: SyncTrigger;
}

export interface SyncErrorInfo {
  status: number | null;
  message: string;
  // field name -> "code: message" as reported by PocketBase validation
  fieldErrors: Record<string, string>;
  isAbort: boolean;
}

export const SKIP_SYNC_SILENTLY = 'SKIP_SYNC_SILENTLY';

export const isSkipSyncSilently = (err: unknown): boolean =>
  err instanceof Error && err.message === SKIP_SYNC_SILENTLY;

export const redactId = (id: unknown): string => {
  if (typeof id !== 'string' || id.length === 0) return 'none';
  if (id.length <= 8) return `***(${id.length})`;
  return `${id.slice(0, 4)}…${id.slice(-2)}(${id.length})`;
};

/**
 * Extracts status + validation details from a PocketBase ClientResponseError
 * (shape: { status, message, response: { message, data: { field: { code, message } } } }).
 * Falls back gracefully for plain Errors and non-Error throws.
 */
export const describeSyncError = (err: unknown): SyncErrorInfo => {
  const anyErr = (err ?? {}) as Record<string, any>;
  const status = typeof anyErr.status === 'number' && anyErr.status > 0 ? anyErr.status : null;
  const response = (anyErr.response ?? anyErr.data ?? {}) as Record<string, any>;
  const rawFields = response && typeof response.data === 'object' && response.data !== null ? response.data : {};

  const fieldErrors: Record<string, string> = {};
  for (const [field, value] of Object.entries(rawFields as Record<string, any>)) {
    if (value && typeof value === 'object') {
      const code = typeof value.code === 'string' ? value.code : 'unknown';
      const message = typeof value.message === 'string' ? value.message : '';
      fieldErrors[field] = message ? `${code}: ${message}` : code;
    } else {
      fieldErrors[field] = String(value);
    }
  }

  const message =
    (typeof response.message === 'string' && response.message) ||
    (err instanceof Error && err.message) ||
    (typeof err === 'string' ? err : 'Unknown error');

  return { status, message, fieldErrors, isAbort: anyErr.isAbort === true };
};

export const summarizeSyncError = (info: SyncErrorInfo): string => {
  const fields = Object.entries(info.fieldErrors).map(([field, detail]) => `${field} → ${detail}`);
  return fields.length > 0 ? `${info.message} (${fields.join('; ')})` : info.message;
};

// Stable key used to report each distinct failure once per session.
export const syncErrorSignature = (operation: string, info: SyncErrorInfo): string =>
  [operation, info.status ?? 'none', Object.keys(info.fieldErrors).sort().join(','), info.message].join('|');

/**
 * 400 = PocketBase validation rejected the payload; 413 = body too large for the proxy/server.
 * Both are deterministic: resending the same snapshot cannot succeed until something changes.
 */
export const isPayloadRejection = (status: number | null): boolean => status === 400 || status === 413;

/**
 * 401/403 = the collection's API rule refuses this (unauthenticated) client, e.g. a
 * create/update rule locked to superusers. Also deterministic until the server rules change.
 */
export const isPermissionRejection = (status: number | null): boolean => status === 401 || status === 403;

export interface PushBackoffState {
  allowed: boolean;
  remainingMs: number;
  rejections: number;
  reason: string;
}

/**
 * Pauses automatic pushes after a deterministic payload rejection so every task edit or
 * app-state change doesn't re-send a snapshot the server will reject again.
 * Exponential: base, 2x base, 4x base … capped at max. Any successful push resets it.
 * State is in-memory only, so every app launch / page load gets a fresh attempt.
 */
export const createPushBackoff = (
  { baseMs = 2 * 60_000, maxMs = 30 * 60_000 }: { baseMs?: number; maxMs?: number } = {}
) => {
  let rejections = 0;
  let blockedUntil = 0;
  let reason = '';

  return {
    check(now: number = Date.now()): PushBackoffState {
      const remainingMs = Math.max(0, blockedUntil - now);
      return { allowed: remainingMs === 0, remainingMs, rejections, reason };
    },
    recordRejection(why: string, now: number = Date.now()): number {
      rejections += 1;
      const delay = Math.min(maxMs, baseMs * 2 ** (rejections - 1));
      blockedUntil = now + delay;
      reason = why;
      return delay;
    },
    recordSuccess(): void {
      rejections = 0;
      blockedUntil = 0;
      reason = '';
    },
  };
};

// Returns true the first time a key is seen in this session, false afterwards.
export const createOncePerKey = () => {
  const seen = new Set<string>();
  return (key: string): boolean => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
};

export interface PushDiagnosticContext {
  trigger: SyncTrigger;
  runId: string;
  operation: string;
  recordId?: string;
  workspaceId?: string | null;
  deviceId?: string;
  payloadFields?: string[];
  snapshotBlobLength?: number;
}

export const buildPushDiagnostics = (info: SyncErrorInfo, ctx: PushDiagnosticContext) => ({
  trigger: ctx.trigger,
  runId: ctx.runId,
  operation: ctx.operation,
  status: info.status,
  message: info.message,
  fieldErrors: info.fieldErrors,
  isAbort: info.isAbort,
  recordId: redactId(ctx.recordId),
  workspaceId: redactId(ctx.workspaceId ?? undefined),
  deviceId: redactId(ctx.deviceId),
  payloadFields: ctx.payloadFields ?? [],
  snapshotBlobLength: ctx.snapshotBlobLength ?? null,
});
