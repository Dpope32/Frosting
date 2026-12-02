import {
  describeSyncError,
  summarizeSyncError,
  syncErrorSignature,
  isPayloadRejection,
  isPermissionRejection,
  isSkipSyncSilently,
  createPushBackoff,
  createOncePerKey,
  redactId,
  buildPushDiagnostics,
} from '@/sync/syncDiagnostics';

// Mirrors pocketbase@0.26 ClientResponseError for the production failure in PocketBase's _logs
// on 2026-10-07: PATCH registry_snapshots → 400, details {"snapshot_blob":"Must be no more than
// 5000 character(s)."}. (The log stores only the message; the code below is illustrative.)
const makeClientResponseError = (status: number, body: Record<string, any>) => {
  const err: any = new Error(body.message);
  err.name = 'ClientResponseError';
  err.status = status;
  err.response = body;
  err.url = 'https://kaiba.vercel.app/api/proxy/pb/collections/registry_snapshots/records/abc';
  err.isAbort = false;
  return err;
};

const PRODUCTION_400 = makeClientResponseError(400, {
  status: 400,
  message: 'Failed to update record.',
  data: {
    snapshot_blob: {
      code: 'validation_max_text_constraint',
      message: 'Must be no more than 5000 character(s).',
    },
  },
});

describe('describeSyncError', () => {
  it('extracts status, message and field validation errors from a PocketBase 400', () => {
    expect(describeSyncError(PRODUCTION_400)).toEqual({
      status: 400,
      message: 'Failed to update record.',
      fieldErrors: {
        snapshot_blob: 'validation_max_text_constraint: Must be no more than 5000 character(s).',
      },
      isAbort: false,
    });
  });

  it('summarizes the rejected field for the sync log', () => {
    expect(summarizeSyncError(describeSyncError(PRODUCTION_400))).toBe(
      'Failed to update record. (snapshot_blob → validation_max_text_constraint: Must be no more than 5000 character(s).)'
    );
  });

  it('handles plain errors without a status', () => {
    expect(describeSyncError(new Error('Network request failed'))).toEqual({
      status: null,
      message: 'Network request failed',
      fieldErrors: {},
      isAbort: false,
    });
  });

  it('handles aborted requests (status 0)', () => {
    const aborted: any = new Error('The request was autocancelled.');
    aborted.status = 0;
    aborted.isAbort = true;
    aborted.response = {};
    const info = describeSyncError(aborted);
    expect(info.status).toBeNull();
    expect(info.isAbort).toBe(true);
  });

  it('handles non-Error throws', () => {
    expect(describeSyncError('boom').message).toBe('boom');
    expect(describeSyncError(undefined).message).toBe('Unknown error');
  });
});

describe('classification helpers', () => {
  it('treats 400 and 413 as deterministic payload rejections only', () => {
    expect(isPayloadRejection(400)).toBe(true);
    expect(isPayloadRejection(413)).toBe(true);
    [null, 401, 403, 404, 429, 500, 502].forEach((s) => expect(isPayloadRejection(s as any)).toBe(false));
  });

  it('treats 401 and 403 as permission rejections (collection write rules), not payload ones', () => {
    expect(isPermissionRejection(401)).toBe(true);
    expect(isPermissionRejection(403)).toBe(true);
    [null, 400, 404, 413, 429, 500].forEach((s) => expect(isPermissionRejection(s as any)).toBe(false));
  });

  it('recognizes the SKIP_SYNC_SILENTLY control-flow error', () => {
    expect(isSkipSyncSilently(new Error('SKIP_SYNC_SILENTLY'))).toBe(true);
    expect(isSkipSyncSilently(new Error('other'))).toBe(false);
    expect(isSkipSyncSilently('SKIP_SYNC_SILENTLY')).toBe(false);
  });

  it('produces a stable signature for identical failures', () => {
    const a = syncErrorSignature('update', describeSyncError(PRODUCTION_400));
    const b = syncErrorSignature('update', describeSyncError(PRODUCTION_400));
    expect(a).toBe(b);
    expect(syncErrorSignature('create', describeSyncError(PRODUCTION_400))).not.toBe(a);
  });
});

describe('redactId', () => {
  it('keeps a short prefix/suffix and the length only', () => {
    expect(redactId('ios-17.4-lzx9k2-abcdef123456')).toBe('ios-…56(28)');
    expect(redactId('short')).toBe('***(5)');
    expect(redactId(undefined)).toBe('none');
    expect(redactId('')).toBe('none');
  });
});

describe('createPushBackoff', () => {
  it('allows pushes until a payload rejection, then backs off exponentially up to the cap', () => {
    const backoff = createPushBackoff({ baseMs: 1000, maxMs: 5000 });
    const t0 = 1_000_000;
    expect(backoff.check(t0).allowed).toBe(true);

    expect(backoff.recordRejection('snapshot_blob too long', t0)).toBe(1000);
    expect(backoff.check(t0 + 500)).toEqual({ allowed: false, remainingMs: 500, rejections: 1, reason: 'snapshot_blob too long' });
    expect(backoff.check(t0 + 1000).allowed).toBe(true);

    expect(backoff.recordRejection('again', t0 + 1000)).toBe(2000);
    expect(backoff.recordRejection('again', t0 + 3000)).toBe(4000);
    expect(backoff.recordRejection('again', t0 + 7000)).toBe(5000); // capped
  });

  it('resets after a successful push', () => {
    const backoff = createPushBackoff({ baseMs: 1000, maxMs: 5000 });
    backoff.recordRejection('x', 0);
    backoff.recordRejection('x', 0);
    backoff.recordSuccess();
    expect(backoff.check(0)).toEqual({ allowed: true, remainingMs: 0, rejections: 0, reason: '' });
    expect(backoff.recordRejection('x', 0)).toBe(1000);
  });
});

describe('createOncePerKey', () => {
  it('reports each key once', () => {
    const once = createOncePerKey();
    expect(once('a')).toBe(true);
    expect(once('a')).toBe(false);
    expect(once('b')).toBe(true);
  });
});

describe('buildPushDiagnostics', () => {
  it('includes lengths, field names and redacted ids but never secrets or payload contents', () => {
    const cipher = 'U2FsdGVkX1'.padEnd(81234, 'A');
    const diag = buildPushDiagnostics(describeSyncError(PRODUCTION_400), {
      trigger: 'background',
      runId: 'm1abc',
      operation: 'update',
      recordId: 'k3jd9s8f7g6h5j4',
      workspaceId: 'w8x7c6v5b4n3m2l',
      deviceId: 'ios-17.4-lzx9k2-abcdef123456',
      payloadFields: ['device_id', 'snapshot_blob', 'timestamp'],
      snapshotBlobLength: cipher.length,
    });

    expect(diag).toMatchObject({
      trigger: 'background',
      operation: 'update',
      status: 400,
      snapshotBlobLength: 81234,
      payloadFields: ['device_id', 'snapshot_blob', 'timestamp'],
      fieldErrors: { snapshot_blob: expect.stringContaining('5000') },
      recordId: 'k3jd…j4(15)',
      workspaceId: 'w8x7…2l(15)',
    });
    const serialized = JSON.stringify(diag);
    expect(serialized).not.toContain('U2FsdGVkX1');
    expect(serialized).not.toContain('w8x7c6v5b4n3m2l');
    expect(serialized).not.toContain('abcdef123456');
  });
});
