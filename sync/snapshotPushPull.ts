// ===============================================
// File: sync/snapshotPushPull.ts
// Purpose: push / pull encrypted snapshots to PocketBase.
// Notes:
// • Re-queues a push if another push is in flight
// • Emits addSyncLog("🔁 Running queued push …") when that happens
// • Still JS-only – no Expo rebuild required
// ===============================================

import * as FileSystem from "expo-file-system";
import { decryptSnapshot } from "@/utils/encryption";
import { generateSyncKey, exportEncryptedState } from "@/sync/registrySyncManager";
import { useRegistryStore } from "@/store/RegistryStore";
import { useUserStore } from "@/store/UserStore";
import * as Sentry from "@sentry/react-native";
import { checkNetworkConnectivity, getPocketBase, invalidatePocketBaseUrl } from "./pocketSync";
import { getCurrentWorkspaceId } from "./getWorkspace";
import { addSyncLog } from "@/components/sync/syncUtils";
import { getWorkspaceKey } from "./workspaceKey";
import { Platform } from 'react-native';
import pako from 'pako';
import {
  SyncRunOptions,
  SyncTrigger,
  buildPushDiagnostics,
  createOncePerKey,
  createPushBackoff,
  describeSyncError,
  isPayloadRejection,
  isPermissionRejection,
  isSkipSyncSilently,
  summarizeSyncError,
  syncErrorSignature,
} from './syncDiagnostics';
import { decidePull, decidePush, loadSyncMarker, saveSyncMarker } from './snapshotGuard';

export type { SyncRunOptions, SyncTrigger } from './syncDiagnostics';

let debug = false;
let lastExport = 0;
let dirtyAfterPush = false;           // <— new flag

const WEB_SNAPSHOT_KEY = 'encrypted_state_snapshot';

// Pauses automatic pushes after the server deterministically rejects the payload (400/413),
// so task edits / app-state changes don't re-send a snapshot that cannot be accepted.
const pushBackoff = createPushBackoff();
// Each distinct sync failure is sent to Sentry once per session; repeats stay in the sync log.
const shouldReportToSentry = createOncePerKey();

const reportSyncError = (err: unknown, operation: string, extra: Record<string, unknown>) => {
  if (isSkipSyncSilently(err)) return; // control flow (dev build / no reachable server), not an error
  const info = describeSyncError(err);
  if (!shouldReportToSentry(syncErrorSignature(operation, info))) return;
  Sentry.captureException(err, {
    tags: { sync_op: operation, sync_status: String(info.status ?? 'none') },
    extra,
  });
};

// ————————————————————— PUSH ——————————————————————
export const pushSnapshot = async (options: SyncRunOptions = {}): Promise<void> => {
  const trigger: SyncTrigger = options.trigger ?? 'unspecified';
  // premium-only feature
  if (!useUserStore.getState().preferences.premium) return;

  const gate = pushBackoff.check();
  if (!gate.allowed) {
    addSyncLog(
      `⏸️ Push skipped [${trigger}] – server rejected the last snapshot; next attempt in ${Math.ceil(gate.remainingMs / 1000)}s`,
      'verbose',
      gate.reason
    );
    return;
  }

  // if a push is already running, mark dirty and bail
  if (useRegistryStore.getState().syncStatus === 'syncing') {
    dirtyAfterPush = true;
    addSyncLog(`🔄 Push queued [${trigger}] while another sync is in progress`, 'verbose');
    return;
  }

  // we're the primary push now
  useRegistryStore.getState().setSyncStatus('syncing');
  const runId = Date.now().toString(36);
  const startedAt = Date.now();
  let outcome = 'error';
  let operation = 'lookup';
  let recordId: string | undefined;
  let workspaceIdForLog: string | null = null;
  let deviceIdForLog: string | undefined;
  let payloadFields: string[] = [];
  let blobLength: number | undefined;
  addSyncLog(`📤 Push start [${trigger}] run=${runId}`, 'info');
  if (debug) {
    addSyncLog(`🛰️  ${runId} – push`, 'info');
  }

  try {
    if (debug) {
      addSyncLog('Pushing snapshot to PocketBase', 'info');
    }

    // guards
    if (!useUserStore.getState().preferences.hasCompletedOnboarding) {
      outcome = 'skipped:onboarding';
      if (debug) {
        addSyncLog('Skipping push – onboarding not completed', 'warning');
      }
      return;
    }

    if (!(await checkNetworkConnectivity())) {
      outcome = 'skipped:offline';
      addSyncLog('Skipping push – no network connection', 'warning');
      return;
    }
    if (debug) {
      addSyncLog(`🔍 checkNetworkConnectivity called from snapshotPushPull.ts pushSnapshot() - Platform.OS: ${Platform.OS}`, 'verbose');
    }
    
    const pb = await getPocketBase({ fresh: trigger === 'manual' });
    const workspaceId = await getCurrentWorkspaceId();
    workspaceIdForLog = workspaceId;
    if (!workspaceId) {
      outcome = 'skipped:no-workspace';
      if (debug) {
        addSyncLog('No workspace configured, aborting push', 'warning');
      }
      return;
    }

    const deviceId = await generateSyncKey();
    deviceIdForLog = deviceId;
    const now = Date.now();
    const state = useRegistryStore.getState().getAllStoreStates();

    // export only once per 10 s
    if (now - lastExport >= 10_000) {
      await exportEncryptedState(state);
      lastExport = now;
      if (debug) {
        addSyncLog(
          `💾 snapshot encrypted → stateSnapshot.enc from snapshotPushPull.ts  (${new Date(now).toISOString()})`,
          'info'
        );
      }
    } else {
      addSyncLog('⏸Export skipped – <10 s since last', 'verbose');
    }

    // Web compatibility: read from localStorage instead of FileSystem
    let cipher: string;
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        cipher = window.localStorage.getItem(WEB_SNAPSHOT_KEY) || '';
        if (!cipher) {
          outcome = 'skipped:no-local-snapshot';
          if (debug) {
            addSyncLog('No snapshot found in localStorage', 'warning');
          }
          return;
        }
      } else {
        outcome = 'skipped:no-localStorage';
        if (debug) {
          addSyncLog('localStorage not available on web', 'error');
        }
        return;
      }
    } else {
      cipher = await FileSystem.readAsStringAsync(
        `${FileSystem.documentDirectory}stateSnapshot.enc`
      );
    }
    blobLength = cipher.length;

    // Update existing record or create if none exists
    try {
      const { items } = await pb.collection('registry_snapshots')
        .getList(1, 1, { filter: `workspace_id="${workspaceId}"` });
      
      if (items.length > 0) {
        const pushDecision = decidePush({
          remoteUpdated: items[0].updated,
          marker: await loadSyncMarker(),
          workspaceId,
        });
        if (!pushDecision.allowed) {
          outcome = pushDecision.outcome;
          addSyncLog(`⏸️ Push held [${trigger}] – ${pushDecision.reason}`, 'warning');
          return;
        }

        // Update existing record
        const updatePayload = {
          device_id: deviceId,
          snapshot_blob: cipher,
          timestamp: new Date().toISOString(),
        };
        operation = 'update';
        recordId = items[0].id;
        payloadFields = Object.keys(updatePayload).sort();
        const saved = await pb.collection('registry_snapshots').update(items[0].id, updatePayload);
        await saveSyncMarker(workspaceId, saved?.updated);
        outcome = 'updated';
        if (debug) {
          addSyncLog(`📝 Updated existing snapshot (record: ${items[0].id})`, 'verbose');
        }
      } else {
        // Create first record for this workspace
        const createPayload = {
          workspace_id: workspaceId,
          device_id: deviceId,
          snapshot_blob: cipher,
        };
        operation = 'create';
        recordId = undefined;
        payloadFields = Object.keys(createPayload).sort();
        const saved = await pb.collection('registry_snapshots').create(createPayload);
        await saveSyncMarker(workspaceId, saved?.updated);
        outcome = 'created';
        if (debug) {
          addSyncLog('✨ Created first snapshot for workspace', 'verbose');
        }
      }
    } catch (createErr) {
      // Handle unique constraint errors gracefully
      if (createErr instanceof Error && createErr.message.includes('unique')) {
        const { items } = await pb.collection('registry_snapshots')
          .getList(1, 1, { filter: `workspace_id="${workspaceId}"` });
        
        if (items.length > 0) {
          const updatePayload = {
            device_id: deviceId,
            snapshot_blob: cipher,
            timestamp: new Date().toISOString(),
          };
          operation = 'update-after-unique';
          recordId = items[0].id;
          payloadFields = Object.keys(updatePayload).sort();
          const saved = await pb.collection('registry_snapshots').update(items[0].id, updatePayload);
          await saveSyncMarker(workspaceId, saved?.updated);
          outcome = 'updated';
          if (debug) {
            addSyncLog('📝 Updated after unique constraint error', 'verbose');
          }
        } else {
          throw createErr;
        }
      } else {
        throw createErr;
      }
    }

    pushBackoff.recordSuccess();
    addSyncLog(
      `✅ Push ok [${trigger}] run=${runId} op=${operation} blob=${blobLength} chars in ${Date.now() - startedAt}ms`,
      'success'
    );
    if (debug) {
      addSyncLog(`Successfully pushed data to PocketBase 🛰️  ${runId} – push done`, 'success');
    }
  } catch (err) {
    if (isSkipSyncSilently(err)) {
      outcome = 'skipped:pocketbase-unavailable';
    } else {
      const info = describeSyncError(err);
      if (info.status === null) invalidatePocketBaseUrl(); // network-level failure: re-probe next time
      const summary = summarizeSyncError(info);
      const diagnostics = buildPushDiagnostics(info, {
        trigger,
        runId,
        operation,
        recordId,
        workspaceId: workspaceIdForLog,
        deviceId: deviceIdForLog,
        payloadFields,
        snapshotBlobLength: blobLength,
      });
      addSyncLog(
        `❌ Push failed [${trigger}] run=${runId} op=${operation} status=${info.status ?? 'n/a'}: ${summary}`,
        'error',
        JSON.stringify(diagnostics)
      );
      if (isPermissionRejection(info.status)) {
        const delayMs = pushBackoff.recordRejection(summary);
        addSyncLog(
          `⏸️ Auto-push paused for ${Math.round(delayMs / 60_000)} min – the server's registry_snapshots rules refuse writes from this app (status ${info.status}); pushes cannot succeed until those rules change`,
          'warning',
          summary
        );
      } else if (isPayloadRejection(info.status)) {
        const delayMs = pushBackoff.recordRejection(summary);
        addSyncLog(
          `⏸️ Auto-push paused for ${Math.round(delayMs / 60_000)} min – the server rejected this snapshot (status ${info.status}); resending it unchanged cannot succeed`,
          'warning',
          summary
        );
      }
      reportSyncError(err, 'push', diagnostics);
    }
    useRegistryStore.getState().setSyncStatus('error');
    throw err;
  } finally {
    useRegistryStore.getState().setSyncStatus('idle');
    // success (✅) and failure (❌) already logged their own line with details
    if (outcome.startsWith('skipped:')) {
      addSyncLog(`📤 Push end [${trigger}] run=${runId} outcome=${outcome} (${Date.now() - startedAt}ms)`, 'verbose');
    }

    // if something changed while we were busy, run again
    if (dirtyAfterPush) {
      dirtyAfterPush = false;
      addSyncLog('🔁 Running queued push after previous push finished', 'verbose');
      await pushSnapshot({ trigger: 'queued' });
    }
  }
};

// ————————————————————— PULL ——————————————————————
// One pull at a time: a pull requested while another is running (e.g. the web load pull and the
// "/" startup sync) shares that run instead of fetching and merging the snapshot twice.
let pullInFlight: Promise<void> | null = null;

export const pullLatestSnapshot = (options: SyncRunOptions = {}): Promise<void> => {
  if (pullInFlight) {
    addSyncLog(`📥 Pull [${options.trigger ?? 'unspecified'}] shares the pull already running`, 'verbose');
    return pullInFlight;
  }
  const run = runPull(options).finally(() => {
    if (pullInFlight === run) pullInFlight = null;
  });
  pullInFlight = run;
  return run;
};

const runPull = async (options: SyncRunOptions): Promise<void> => {
  const trigger: SyncTrigger = options.trigger ?? 'unspecified';
  if (!useUserStore.getState().preferences.premium) return;
  const pullStartTime = Date.now();
  const runId = pullStartTime.toString(36);
  let outcome = 'error';
  addSyncLog(`📥 Pull start [${trigger}] run=${runId}`, 'info');

  if (debug) {
    addSyncLog('📥 pullLatestSnapshot() called - will make GET request to registry_snapshots', 'verbose');
    addSyncLog(`🛰️  ${runId} – pull`, 'info');
  }
  useRegistryStore.getState().setSyncStatus('syncing');

  try {
    if (!useUserStore.getState().preferences.hasCompletedOnboarding) {
      outcome = 'skipped:onboarding';
      if (debug) {
        addSyncLog('Skipping pull – onboarding not completed', 'warning');
      }
      return;
    }
    if (!(await checkNetworkConnectivity())) {
      outcome = 'skipped:offline';
      if (debug) {
        addSyncLog('Skipping pull – no network connection', 'warning');
      }
      return;
    }
    if (debug) {
      addSyncLog(`🔍 checkNetworkConnectivity called from snapshotPushPull.ts pullLatestSnapshot() - Platform.OS: ${Platform.OS}`, 'verbose');
    }
    const workspaceId = await getCurrentWorkspaceId();
    if (!workspaceId) {
      outcome = 'skipped:no-workspace';
      if (debug) {
        addSyncLog('No workspace configured, aborting pull', 'warning');
      }
      return;
    }

    const pb = await getPocketBase({ fresh: trigger === 'manual' });
    const { items } = await pb.collection('registry_snapshots').getList(1, 1, {
      filter: `workspace_id="${workspaceId}"`,
      sort: '-created',
    });

    if (items.length === 0) {
      outcome = 'no-snapshot';
      if (debug) {
        addSyncLog('📭 No snapshots found on server yet', 'info');
      }
      return;
    }

    const pullDecision = decidePull({
      remoteUpdated: items[0].updated,
      marker: await loadSyncMarker(),
      workspaceId,
    });
    if (!pullDecision.apply) {
      outcome = pullDecision.outcome;
      if (pullDecision.outcome === 'held:stale-snapshot') {
        addSyncLog(`🛡️ Pull held [${trigger}] – ${pullDecision.reason}`, 'warning');
      }
      return;
    }

    const cipher = items[0].snapshot_blob as string;
    const key = await getWorkspaceKey();

    let plain: Record<string, unknown>;
    try {
      const compressedString = decryptSnapshot(cipher, key); 
      const binaryString = atob(compressedString);
      const compressed = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        compressed[i] = binaryString.charCodeAt(i);
      }
      
      const decompressed = pako.inflate(compressed, { to: 'string' });
      plain = JSON.parse(decompressed);
      
    } catch (err) {
      outcome = 'decrypt-failed';
      addSyncLog(
        '❌ Decrypt failed – key mismatch or old format',
        'error',
        `${err instanceof Error ? err.message : String(err)} | blob length: ${typeof cipher === 'string' ? cipher.length : 'n/a'}`
      );
      return;
    }

    // keep local copy so future pushes have baseline
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(WEB_SNAPSHOT_KEY, cipher);
      }
    } else {
      await FileSystem.writeAsStringAsync(
        `${FileSystem.documentDirectory}stateSnapshot.enc`,
        cipher,
        { encoding: FileSystem.EncodingType.UTF8 }
      );
    }
    const pullEndTime = Date.now();
    addSyncLog(`📥 Pull phase took: ${pullEndTime - pullStartTime}ms`, 'info');
    useRegistryStore.getState().hydrateAll(plain);
    await saveSyncMarker(workspaceId, items[0].updated);
    outcome = 'hydrated';
    if (debug) {
      addSyncLog(`✅ Snapshot pulled & stores hydrated  ${runId} – pull done`, 'success');
    }
  } catch (err) {
    if (isSkipSyncSilently(err)) {
      outcome = 'skipped:pocketbase-unavailable';
    } else {
      const info = describeSyncError(err);
      if (info.status === null) invalidatePocketBaseUrl(); // network-level failure: re-probe next time
      addSyncLog(
        `❌ Pull failed [${trigger}] run=${runId} status=${info.status ?? 'n/a'}: ${summarizeSyncError(info)}`,
        'error',
        JSON.stringify({ trigger, runId, status: info.status, message: info.message, fieldErrors: info.fieldErrors, isAbort: info.isAbort })
      );
      reportSyncError(err, 'pull', { trigger, runId, status: info.status, fieldErrors: info.fieldErrors });
    }
    useRegistryStore.getState().setSyncStatus('error');
    throw err;
  } finally {
    useRegistryStore.getState().setSyncStatus('idle');
    if (outcome !== 'error') {
      addSyncLog(`📥 Pull end [${trigger}] run=${runId} outcome=${outcome} (${Date.now() - pullStartTime}ms)`, 'info');
    }
  }
};
