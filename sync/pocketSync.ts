// ===============================================
// File: sync/pocketSync.ts
// Purpose: PocketBase connectivity helpers + log exporter.
// Notes:
// • URL selection lives in sync/pbUrlResolver.ts: a server only counts when
//   /api/health returns PocketBase's JSON, bare Tailscale hosts also try /pb,
//   candidates are probed in parallel and the winner is cached.
// • All changes JS-only, no native rebuild required.
// • Gracefully handles simulator/dev mode PocketBase import failures
// ===============================================

import { generateSyncKey } from '@/sync/registrySyncManager'
import { useUserStore } from '@/store'
import * as Sentry from '@sentry/react-native'
import { LogEntry } from '@/components/sync/syncUtils'
import { Platform } from 'react-native'
import {
  createPocketBaseUrlResolver,
  expandCandidateUrls,
  healthUrlFor,
  isProxyBaseUrl,
  probePocketBase,
  PROBE_CANCELLED,
} from './pbUrlResolver'
import { StorageUtils } from '@/store/AsyncStorage'

let debug = true;
const getAddSyncLog = () => {
  if (debug) {
    return require('@/components/sync/syncUtils').addSyncLog;
  }
  return () => {};
}

const isSimulatorOrDev = (): boolean => {
  if (__DEV__) { return true}
  return false;
};

// Web builds also try the Vercel proxy, which forwards to PocketBase server-side.
const PROXY_BASE_URL = 'https://kaiba.vercel.app/api/proxy/pb';

const CANDIDATE_URLS = expandCandidateUrls([
  ...(Platform.OS === 'web' ? [PROXY_BASE_URL] : []),
  process.env.EXPO_PUBLIC_POCKETBASE_URL,
  process.env.EXPO_PUBLIC_PB_LAN,
  process.env.EXPO_PUBLIC_PB_URL,
]);

// Kept for API compatibility; dev builds skip sync entirely (see isSimulatorOrDev).
export const setUseDevPocketSync = (_enabled: boolean) => {};

// One entry per attempt: network errors / timeouts retry with the next value.
const HEALTH_TIMEOUTS_MS = Platform.OS === 'web' ? [3000, 4000] : [5000, 8000];

export type PocketBaseType = import('pocketbase').default

export const checkNetworkConnectivity = async (): Promise<boolean> => {
  try {
    if (Platform.OS === 'web') {return true}
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 3_000)
    await fetch('https://clients3.google.com/generate_204', {
      method: 'HEAD',
      signal: controller.signal,
    })
    clearTimeout(timeout)
    return true
  } catch (err) {
    // Being offline is an expected state (every push/pull probes this), not an exception —
    // keep it as context on any real error instead of a standalone Sentry event.
    Sentry.addBreadcrumb({
      category: 'sync',
      message: 'Connectivity probe failed',
      level: 'warning',
      data: { error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) },
    })
    if (Platform.OS === 'web') {return true}
    return false
  }
}

// The last healthy server is probed alone first, so dead candidates aren't re-probed every load.
const PREFERRED_PB_URL_KEY = 'pb_preferred_url';

const pbUrlResolver = createPocketBaseUrlResolver({
  candidates: CANDIDATE_URLS,
  probe: async (baseUrl, signal) => {
    const result = await probePocketBase(baseUrl, {
      timeoutsMs: HEALTH_TIMEOUTS_MS,
      headers: Platform.OS === 'ios' ? { 'Cache-Control': 'no-cache', Pragma: 'no-cache' } : undefined,
      signal,
    });
    // a cancelled probe lost the race to a healthy server: nothing to report
    if (result.reason !== PROBE_CANCELLED) {
      getAddSyncLog()(
        `${result.ok ? '🟢' : '⚪'} [${Platform.OS}] ${healthUrlFor(baseUrl)} → ${result.reason} (${result.ms}ms)`,
        'verbose'
      );
    }
    return result;
  },
  loadPreferred: () => StorageUtils.get<string>(PREFERRED_PB_URL_KEY),
  savePreferred: (url) => {
    (url ? StorageUtils.set(PREFERRED_PB_URL_KEY, url) : StorageUtils.delete(PREFERRED_PB_URL_KEY)).catch(() => {});
  },
});

// Call when a request to the chosen server fails at the network level (no HTTP status),
// so the next sync re-probes instead of reusing a dead URL for the rest of the cache window.
export const invalidatePocketBaseUrl = (): void => pbUrlResolver.reset();

export interface GetPocketBaseOptions {
  // bypass the cached URL / failure cooldown (manual actions like the Pull button)
  fresh?: boolean;
}

export const getPocketBase = async (options: GetPocketBaseOptions = {}): Promise<PocketBaseType> => {
  if (isSimulatorOrDev()) {
    throw new Error('SKIP_SYNC_SILENTLY');
  }
  const { url: selected, results, cached } = await pbUrlResolver.resolve({ fresh: options.fresh });
  if (!selected) {
    if (!cached) {
      const summary = results.map(r => `${r.url} → ${r.reason}`).join('\n');
      getAddSyncLog()(
        `❌ No reachable PocketBase server (${results.length} URL${results.length === 1 ? '' : 's'} tried)`,
        'error',
        `${summary || 'No PocketBase URLs configured'}\n\nThe sync server is only reachable from devices on the Tailscale network.` +
          (Platform.OS === 'web'
            ? ` In Chrome, this site also needs the "Local network access" permission (site settings), or requests to the Tailscale address hang until they time out.`
            : '')
      );
    }
    throw new Error('SKIP_SYNC_SILENTLY');
  }
  if (!cached) {
    const winner = results.find(r => r.url === selected);
    getAddSyncLog()(`🔗 Using PocketBase at ${selected}${winner ? ` (${winner.ms}ms)` : ''}`, 'info');
  }

  let pb;
  try {
    const { default: PocketBase } = await import('pocketbase');
    pb = new PocketBase(selected);
  } catch (importError) {
    const errorMessage = importError instanceof Error ? importError.message : String(importError);
    
    if (errorMessage.includes('Requiring unknown module') || 
        errorMessage.includes('importedAll') ||
        errorMessage.includes('Cannot set property')) {
      getAddSyncLog()(`🧪 [SIM] PocketBase import failed (likely simulator) - skipping sync silently`, 'warning');
    } else {
      getAddSyncLog()(`❌ Failed to import PocketBase: ${errorMessage}`, 'error');
    }
    throw new Error('SKIP_SYNC_SILENTLY');
  }
  
  const isProxyUrl = isProxyBaseUrl(selected);
  
  pb.beforeSend = function (url, options) {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 15000);
    
    let finalUrl = url;
    if (isProxyUrl) { finalUrl = url.replace('/api/proxy/pb/api/', '/api/proxy/pb/')}
    
    return {
      url: finalUrl,
      options: {
        ...options,
        signal: controller.signal,
      },
    };
  };
  
  return pb;
};

export const exportLogsToServer = async (logs: LogEntry[]): Promise<void> => {
  if (!useUserStore.getState().preferences.premium) return

  if (!(await checkNetworkConnectivity())) {
    getAddSyncLog()('No network – abort log export', 'warning')
    return
  }

  const pb = await getPocketBase()
  const deviceId = await generateSyncKey()
  const username = useUserStore.getState().preferences.username ?? 'unknown'

  await pb.collection('debug_logs').create({
    device_id: deviceId,
    username,
    timestamp: new Date().toISOString(),
    logs: JSON.stringify(logs),
  })
}