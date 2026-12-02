import { addSyncLog } from "@/components/sync/syncUtils";
import { useToastStore } from "@/store/ToastStore";
import { exportLogsToServer } from "./pocketSync";
import { useUserStore } from "@/store/UserStore";
import { describeSyncError, isPermissionRejection, isSkipSyncSilently, summarizeSyncError } from "./syncDiagnostics";

// Why the server export failed, in words a person can act on.
const explainExportFailure = (error: unknown): string => {
  if (isSkipSyncSilently(error)) {
    return 'sync server unreachable (see the "No reachable PocketBase server" log for each URL tried)';
  }
  const info = describeSyncError(error);
  if (isPermissionRejection(info.status)) {
    return `server refused the upload (status ${info.status}): debug_logs only accepts writes from superusers`;
  }
  return `${info.status ? `status ${info.status}: ` : ''}${summarizeSyncError(info)}`;
};

  export const exportLogs = async (syncLogs: Array<{id: string; message: string; timestamp: Date; status: 'info' | 'success' | 'error' | 'verbose' |'warning'; details?: string}>) => {
    const premium = useUserStore.getState().preferences.premium === true;
    if (!premium) {
      useToastStore.getState().showToast('Premium required for log export', 'error');
      return;
    }

    try {
      addSyncLog('Exporting logs to server...', 'info');
      await exportLogsToServer(syncLogs);
      addSyncLog('Logs exported successfully', 'success');
      useToastStore.getState().showToast('Logs exported successfully', 'success');
    } catch (error) {
      addSyncLog('Failed to export logs to server – use CSV to save them locally', 'error', explainExportFailure(error));
      useToastStore.getState().showToast('Server export failed – try CSV', 'error');
    }
  };
