/**
 * Exercises the real sync/snapshotPushPull module against a fake PocketBase client.
 * Reproduces the production failure: PATCH registry_snapshots → 400
 * {"snapshot_blob":"Must be no more than 5000 character(s)."} (PocketBase ≥0.23 default text max).
 */

const mockCipher = 'U2FsdGVkX1'.padEnd(81234, 'Q'); // ~ size of a real compressed+encrypted snapshot
const mockWorkspaceId = 'w8x7c6v5b4n3m2l';
const mockDeviceId = 'ios-17.4-lzx9k2-abcdef123456';

const mockState = {
  syncStatus: 'idle' as string,
  records: [] as Array<{ id: string; snapshot_blob?: string; updated?: string }>,
  updateError: null as any,
  createError: null as any,
  getPocketBaseError: null as any,
  // `updated` the fake server stamps on records it writes (PocketBase format)
  serverUpdated: undefined as string | undefined,
};

const mockCollection = {
  getList: jest.fn(async () => ({ items: mockState.records })),
  update: jest.fn(async (id: string, body: any) => {
    if (mockState.updateError) throw mockState.updateError;
    return { id, ...body, updated: mockState.serverUpdated };
  }),
  create: jest.fn(async (body: any) => {
    if (mockState.createError) throw mockState.createError;
    return { id: 'newrecord123456', ...body, updated: mockState.serverUpdated };
  }),
};
const mockGetPocketBase = jest.fn(async () => {
  if (mockState.getPocketBaseError) throw mockState.getPocketBaseError;
  return { collection: jest.fn(() => mockCollection) };
});
const mockAddSyncLog = jest.fn();
const mockCaptureException = jest.fn();
const mockSetSyncStatus = jest.fn((s: string) => {
  mockState.syncStatus = s;
});
const mockHydrateAll = jest.fn();

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-file-system', () => ({
  documentDirectory: 'file:///mock/documents/',
  EncodingType: { UTF8: 'utf8' },
  readAsStringAsync: jest.fn(async () => mockCipher),
  writeAsStringAsync: jest.fn(async () => undefined),
}));
jest.mock('@sentry/react-native', () => ({
  captureException: mockCaptureException,
  addBreadcrumb: jest.fn(),
}));
jest.mock('@/components/sync/syncUtils', () => ({ addSyncLog: mockAddSyncLog }));
jest.mock('@/sync/pocketSync', () => ({
  checkNetworkConnectivity: jest.fn(async () => true),
  getPocketBase: mockGetPocketBase,
  invalidatePocketBaseUrl: jest.fn(),
}));
jest.mock('@/sync/getWorkspace', () => ({ getCurrentWorkspaceId: jest.fn(async () => mockWorkspaceId) }));
jest.mock('@/sync/workspaceKey', () => ({ getWorkspaceKey: jest.fn(async () => 'workspace-secret-key') }));
jest.mock('@/sync/registrySyncManager', () => ({
  generateSyncKey: jest.fn(async () => mockDeviceId),
  exportEncryptedState: jest.fn(async () => 'file:///mock/documents/stateSnapshot.enc'),
}));
jest.mock('@/utils/encryption', () => ({ decryptSnapshot: jest.fn() }));
jest.mock('@/store/UserStore', () => ({
  useUserStore: { getState: () => ({ preferences: { premium: true, hasCompletedOnboarding: true } }) },
}));
jest.mock('@/store/RegistryStore', () => ({
  useRegistryStore: {
    getState: () => ({
      syncStatus: mockState.syncStatus,
      setSyncStatus: mockSetSyncStatus,
      getAllStoreStates: () => ({ tasks: {} }),
      hydrateAll: mockHydrateAll,
    }),
  },
}));

const makeClientResponseError = (status: number, body: Record<string, any>) => {
  const err: any = new Error(body.message);
  err.name = 'ClientResponseError';
  err.status = status;
  err.response = body;
  err.isAbort = false;
  return err;
};
const blobTooLong = () =>
  makeClientResponseError(400, {
    status: 400,
    message: 'Failed to update record.',
    data: { snapshot_blob: { code: 'validation_max_text_constraint', message: 'Must be no more than 5000 character(s).' } },
  });

type SyncModule = typeof import('@/sync/snapshotPushPull');
let sync: SyncModule;
let nowSpy: jest.SpyInstance;
let now = 1_760_000_000_000;

const logMessages = () => mockAddSyncLog.mock.calls.map((c) => String(c[0]));
const logsMatching = (re: RegExp) => mockAddSyncLog.mock.calls.filter((c) => re.test(String(c[0])));

beforeEach(() => {
  jest.clearAllMocks();
  jest.resetModules(); // fresh module state (backoff, once-per-session reporting, lastExport)
  mockState.syncStatus = 'idle';
  mockState.records = [];
  mockState.updateError = null;
  mockState.createError = null;
  mockState.getPocketBaseError = null;
  mockState.serverUpdated = undefined;
  now = 1_760_000_000_000;
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
  sync = require('@/sync/snapshotPushPull');
});

afterEach(() => {
  nowSpy.mockRestore();
});

describe('pushSnapshot – update path', () => {
  it('sends the same payload shape as before (no schema/payload change)', async () => {
    mockState.records = [{ id: 'k3jd9s8f7g6h5j4' }];
    await sync.pushSnapshot({ trigger: 'background' });

    expect(mockCollection.update).toHaveBeenCalledTimes(1);
    const [recordId, body] = mockCollection.update.mock.calls[0] as unknown as [string, any];
    expect(recordId).toBe('k3jd9s8f7g6h5j4');
    expect(Object.keys(body).sort()).toEqual(['device_id', 'snapshot_blob', 'timestamp']);
    expect(body.snapshot_blob).toBe(mockCipher);
    expect(body.device_id).toBe(mockDeviceId);
    expect(mockCollection.create).not.toHaveBeenCalled();
    expect(logsMatching(/^✅ Push ok \[background\].*op=update.*blob=81234/)).toHaveLength(1);
  });

  it('logs the PocketBase validation body (field, status, lengths, redacted ids) without secrets', async () => {
    mockState.records = [{ id: 'k3jd9s8f7g6h5j4' }];
    mockState.updateError = blobTooLong();

    await expect(sync.pushSnapshot({ trigger: 'background' })).rejects.toThrow('Failed to update record.');

    const failure = logsMatching(/^❌ Push failed \[background\]/);
    expect(failure).toHaveLength(1);
    expect(failure[0][0]).toContain('status=400');
    expect(failure[0][0]).toContain('snapshot_blob → validation_max_text_constraint: Must be no more than 5000 character(s).');
    expect(failure[0][1]).toBe('error');

    const details = JSON.parse(failure[0][2]);
    expect(details).toMatchObject({
      trigger: 'background',
      operation: 'update',
      status: 400,
      snapshotBlobLength: 81234,
      payloadFields: ['device_id', 'snapshot_blob', 'timestamp'],
      recordId: 'k3jd…j4(15)',
      workspaceId: 'w8x7…2l(15)',
      deviceId: 'ios-…56(28)',
    });
    const allLogText = JSON.stringify(mockAddSyncLog.mock.calls);
    expect(allLogText).not.toContain('U2FsdGVkX1');
    expect(allLogText).not.toContain('workspace-secret-key');
    expect(allLogText).not.toContain(mockWorkspaceId);

    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    const [, sentryCtx] = mockCaptureException.mock.calls[0];
    expect(sentryCtx.tags).toMatchObject({ sync_op: 'push', sync_status: '400' });
    expect(sentryCtx.extra.fieldErrors).toHaveProperty('snapshot_blob');
    expect(JSON.stringify(sentryCtx)).not.toContain('U2FsdGVkX1');

    // status must never be left as 'syncing'
    expect(mockState.syncStatus).toBe('idle');
  });

  it('does not create a request/error loop on repeated automatic pushes after a payload rejection', async () => {
    mockState.records = [{ id: 'k3jd9s8f7g6h5j4' }];
    mockState.updateError = blobTooLong();
    await expect(sync.pushSnapshot({ trigger: 'startup' })).rejects.toThrow();
    const callsAfterFirst = mockGetPocketBase.mock.calls.length;

    // 25 task edits / app-state flips inside the backoff window
    for (let i = 0; i < 25; i++) {
      now += 1000;
      await expect(sync.pushSnapshot({ trigger: 'task-change' })).resolves.toBeUndefined();
    }

    expect(mockGetPocketBase.mock.calls.length).toBe(callsAfterFirst);
    expect(mockCollection.update).toHaveBeenCalledTimes(1);
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(logsMatching(/^⏸️ Push skipped \[task-change\]/)).toHaveLength(25);
  });

  it('retries after the backoff window, reports the same failure to Sentry only once, and doubles the wait', async () => {
    mockState.records = [{ id: 'k3jd9s8f7g6h5j4' }];
    mockState.updateError = blobTooLong();
    await expect(sync.pushSnapshot({ trigger: 'startup' })).rejects.toThrow();
    expect(logMessages().some((m) => /Auto-push paused for 2 min/.test(m))).toBe(true);

    now += 2 * 60_000; // first window (2 min) elapsed
    await expect(sync.pushSnapshot({ trigger: 'task-change' })).rejects.toThrow();
    expect(mockCollection.update).toHaveBeenCalledTimes(2);
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(logMessages().some((m) => /Auto-push paused for 4 min/.test(m))).toBe(true);

    now += 60_000; // still inside the second window
    await sync.pushSnapshot({ trigger: 'task-change' });
    expect(mockCollection.update).toHaveBeenCalledTimes(2);
  });

  it('resumes normally once the server accepts the snapshot (e.g. after the schema limit is raised)', async () => {
    mockState.records = [{ id: 'k3jd9s8f7g6h5j4' }];
    mockState.updateError = blobTooLong();
    await expect(sync.pushSnapshot({ trigger: 'startup' })).rejects.toThrow();

    mockState.updateError = null;
    now += 2 * 60_000;
    await sync.pushSnapshot({ trigger: 'task-change' });
    // backoff reset: an immediate follow-up push goes straight through
    await sync.pushSnapshot({ trigger: 'task-change' });
    expect(mockCollection.update).toHaveBeenCalledTimes(3);
    expect(logsMatching(/^✅ Push ok/)).toHaveLength(2);
  });

  it('does not engage the backoff for transient (non-payload) failures', async () => {
    mockState.records = [{ id: 'k3jd9s8f7g6h5j4' }];
    mockState.updateError = makeClientResponseError(502, { status: 502, message: 'Bad Gateway', data: {} });
    await expect(sync.pushSnapshot({ trigger: 'background' })).rejects.toThrow();
    mockState.updateError = null;
    await sync.pushSnapshot({ trigger: 'background' });
    expect(mockCollection.update).toHaveBeenCalledTimes(2);
  });
});

describe('pushSnapshot – create path', () => {
  it('creates the first record for a workspace with the original payload', async () => {
    mockState.records = [];
    await sync.pushSnapshot({ trigger: 'workspace-create' });

    expect(mockCollection.create).toHaveBeenCalledTimes(1);
    const body = (mockCollection.create.mock.calls[0] as unknown as [any])[0];
    expect(Object.keys(body).sort()).toEqual(['device_id', 'snapshot_blob', 'workspace_id']);
    expect(body.workspace_id).toBe(mockWorkspaceId);
    expect(mockCollection.update).not.toHaveBeenCalled();
    expect(logsMatching(/^✅ Push ok \[workspace-create\].*op=create/)).toHaveLength(1);
  });

  it('reports create-path validation failures with operation=create', async () => {
    mockState.records = [];
    mockState.createError = makeClientResponseError(400, {
      status: 400,
      message: 'Failed to create record.',
      data: { snapshot_blob: { code: 'validation_max_text_constraint', message: 'Must be no more than 5000 character(s).' } },
    });
    await expect(sync.pushSnapshot({ trigger: 'workspace-create' })).rejects.toThrow('Failed to create record.');
    const failure = logsMatching(/^❌ Push failed \[workspace-create\]/);
    expect(JSON.parse(failure[0][2])).toMatchObject({
      operation: 'create',
      payloadFields: ['device_id', 'snapshot_blob', 'workspace_id'],
    });
  });
});

describe('sync lifecycle logging', () => {
  it('does not send SKIP_SYNC_SILENTLY control-flow errors to Sentry but still rethrows them', async () => {
    mockState.getPocketBaseError = new Error('SKIP_SYNC_SILENTLY');
    await expect(sync.pushSnapshot({ trigger: 'background' })).rejects.toThrow('SKIP_SYNC_SILENTLY');
    await expect(sync.pullLatestSnapshot({ trigger: 'resume' })).rejects.toThrow('SKIP_SYNC_SILENTLY');
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it('emits start/end lines for each push and pull run with trigger and outcome', async () => {
    mockState.records = [];
    await sync.pullLatestSnapshot({ trigger: 'resume' });
    await sync.pushSnapshot({ trigger: 'background' });

    const lifecycle = logMessages().filter((m) => /^(📤|📥|✅|❌)/.test(m));
    expect(lifecycle).toEqual([
      expect.stringMatching(/^📥 Pull start \[resume\] run=/),
      expect.stringMatching(/^📥 Pull end \[resume\] run=.* outcome=no-snapshot/),
      expect.stringMatching(/^📤 Push start \[background\] run=/),
      expect.stringMatching(/^✅ Push ok \[background\] run=.* op=create/),
    ]);
  });

  it('logs decrypt failures during pull instead of swallowing them silently, without hydrating', async () => {
    mockState.records = [{ id: 'k3jd9s8f7g6h5j4', snapshot_blob: 'not-decryptable', updated: AFTER_FIX }];
    const { decryptSnapshot } = require('@/utils/encryption');
    decryptSnapshot.mockImplementation(() => {
      throw new Error('Malformed UTF-8 data');
    });

    await sync.pullLatestSnapshot({ trigger: 'manual' });

    expect(mockHydrateAll).not.toHaveBeenCalled();
    expect(logsMatching(/Decrypt failed/)).toHaveLength(1);
    expect(logsMatching(/^📥 Pull end \[manual\].*outcome=decrypt-failed/)).toHaveLength(1);
  });

  it('keeps pulls working while pushes are paused by the backoff', async () => {
    mockState.records = [{ id: 'k3jd9s8f7g6h5j4' }];
    mockState.updateError = blobTooLong();
    await expect(sync.pushSnapshot({ trigger: 'startup' })).rejects.toThrow();

    const getListBefore = mockCollection.getList.mock.calls.length;
    await sync.pullLatestSnapshot({ trigger: 'resume' }).catch(() => undefined);
    expect(mockCollection.getList.mock.calls.length).toBe(getListBefore + 1);
  });
});

// ————— first sync after the fix: never merge the stale April snapshot down —————
const APRIL_SNAPSHOT = '2026-04-27 21:09:25.575Z'; // the server's newest snapshot when write access was locked
const AFTER_FIX = '2026-12-05 10:00:00.000Z';
const LATER = '2026-12-06 08:30:00.000Z';

const encryptedPayloadFor = (state: Record<string, unknown>) => {
  const pako = require('pako');
  return Buffer.from(pako.deflate(JSON.stringify(state))).toString('base64');
};

describe('snapshot guard – first sync after write access', () => {
  it('does not merge a pre-fix snapshot into a device that has not synced since', async () => {
    mockState.records = [{ id: 'bghtx5w2ubrd9u6', snapshot_blob: 'april-cipher', updated: APRIL_SNAPSHOT }];
    const { decryptSnapshot } = require('@/utils/encryption');

    await sync.pullLatestSnapshot({ trigger: 'resume' });

    expect(decryptSnapshot).not.toHaveBeenCalled();
    expect(mockHydrateAll).not.toHaveBeenCalled();
    expect(logsMatching(/^🛡️ Pull held \[resume\]/)).toHaveLength(1);
    expect(logsMatching(/^📥 Pull end \[resume\].*outcome=held:stale-snapshot/)).toHaveLength(1);
  });

  it('pushes local data over the pre-fix snapshot, then treats its own push as current', async () => {
    mockState.records = [{ id: 'bghtx5w2ubrd9u6', snapshot_blob: 'april-cipher', updated: APRIL_SNAPSHOT }];
    mockState.serverUpdated = AFTER_FIX;

    await sync.pushSnapshot({ trigger: 'startup' });
    expect(mockCollection.update).toHaveBeenCalledTimes(1);

    // the server now holds this device's push
    mockState.records = [{ id: 'bghtx5w2ubrd9u6', snapshot_blob: mockCipher, updated: AFTER_FIX }];
    const { decryptSnapshot } = require('@/utils/encryption');
    await sync.pullLatestSnapshot({ trigger: 'resume' });

    expect(decryptSnapshot).not.toHaveBeenCalled();
    expect(mockHydrateAll).not.toHaveBeenCalled();
    expect(logsMatching(/^📥 Pull end \[resume\].*outcome=already-current/)).toHaveLength(1);
  });

  it('does not let a device that has not synced overwrite a post-fix snapshot it never pulled', async () => {
    mockState.records = [{ id: 'bghtx5w2ubrd9u6', updated: AFTER_FIX }];

    await sync.pushSnapshot({ trigger: 'task-change' });

    expect(mockCollection.update).not.toHaveBeenCalled();
    expect(logsMatching(/^⏸️ Push held \[task-change\]/)).toHaveLength(1);
    expect(logsMatching(/^📤 Push end \[task-change\].*outcome=skipped:not-yet-pulled/)).toHaveLength(1);
  });

  it('merges a post-fix snapshot from another device, then pushes and pulls normally', async () => {
    mockState.records = [{ id: 'bghtx5w2ubrd9u6', snapshot_blob: 'phone-cipher', updated: AFTER_FIX }];
    const { decryptSnapshot } = require('@/utils/encryption');
    decryptSnapshot.mockImplementation(() => encryptedPayloadFor({ tasks: { t1: { id: 't1' } } }));

    await sync.pullLatestSnapshot({ trigger: 'startup' });
    expect(mockHydrateAll).toHaveBeenCalledTimes(1);
    expect(mockHydrateAll).toHaveBeenCalledWith({ tasks: { t1: { id: 't1' } } });

    // after pulling, this device may push over that snapshot
    mockState.serverUpdated = LATER;
    await sync.pushSnapshot({ trigger: 'startup' });
    expect(mockCollection.update).toHaveBeenCalledTimes(1);

    // a later push from another device is merged
    now += 60_000;
    mockState.records = [{ id: 'bghtx5w2ubrd9u6', snapshot_blob: 'phone-cipher-2', updated: '2026-12-07 09:00:00.000Z' }];
    await sync.pullLatestSnapshot({ trigger: 'resume' });
    expect(mockHydrateAll).toHaveBeenCalledTimes(2);
  });
});

describe('concurrent pulls', () => {
  // On web the load pull (root layout) and the "/" startup sync can overlap; they must share one run.
  it('shares one run when a pull starts while another is still running', async () => {
    mockState.records = [{ id: 'bghtx5w2ubrd9u6', snapshot_blob: 'phone-cipher', updated: AFTER_FIX }];
    const { decryptSnapshot } = require('@/utils/encryption');
    decryptSnapshot.mockImplementation(() => encryptedPayloadFor({ tasks: { t1: { id: 't1' } } }));

    await Promise.all([
      sync.pullLatestSnapshot({ trigger: 'startup' }),
      sync.pullLatestSnapshot({ trigger: 'resume' }),
    ]);

    expect(mockCollection.getList).toHaveBeenCalledTimes(1);
    expect(mockHydrateAll).toHaveBeenCalledTimes(1);
    expect(logsMatching(/^📥 Pull start/)).toHaveLength(1);
  });

  it('runs again once the earlier pull has finished, even if it failed', async () => {
    mockState.getPocketBaseError = new Error('SKIP_SYNC_SILENTLY');
    await expect(sync.pullLatestSnapshot({ trigger: 'startup' })).rejects.toThrow('SKIP_SYNC_SILENTLY');

    mockState.getPocketBaseError = null;
    mockState.records = [];
    await sync.pullLatestSnapshot({ trigger: 'manual' });

    expect(logsMatching(/^📥 Pull end \[manual\].*outcome=no-snapshot/)).toHaveLength(1);
  });
});
