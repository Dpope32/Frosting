// ===============================================
// File: sync/exportLogsCsv.ts
// Purpose: save every in-memory sync log as a CSV file, with no network involved,
//          so logs can be pulled off a device even when the sync server is down.
// Notes:
// • Web/Electron: browser download. iOS: share sheet (Save to Files, AirDrop…).
//   Android: Storage Access Framework folder picker.
// • JS-only (expo-file-system + RN Share), so it ships in an OTA update.
// ===============================================

import { Platform, Share } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { addSyncLog, getLogQueue } from '@/components/sync/syncUtils';
import { useToastStore } from '@/store/ToastStore';
import { buildLogsCsv, logsCsvFilename } from '@/utils/logsCsv';

// Excel needs a BOM to read UTF-8 (emoji in log messages) correctly.
const UTF8_BOM = '﻿';

const downloadOnWeb = (csv: string, filename: string) => {
  const blob = new Blob([UTF8_BOM + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const saveOnAndroid = async (csv: string, filename: string): Promise<boolean> => {
  const saf = FileSystem.StorageAccessFramework;
  const permission = await saf.requestDirectoryPermissionsAsync();
  if (!permission.granted) return false;
  const fileUri = await saf.createFileAsync(permission.directoryUri, filename.replace(/\.csv$/, ''), 'text/csv');
  await FileSystem.writeAsStringAsync(fileUri, UTF8_BOM + csv, { encoding: FileSystem.EncodingType.UTF8 });
  return true;
};

const shareOnIos = async (csv: string, filename: string): Promise<boolean> => {
  const fileUri = `${FileSystem.cacheDirectory}${filename}`;
  await FileSystem.writeAsStringAsync(fileUri, UTF8_BOM + csv, { encoding: FileSystem.EncodingType.UTF8 });
  const result = await Share.share({ url: fileUri, title: filename });
  return result.action !== Share.dismissedAction;
};

export const exportLogsCsv = async (): Promise<void> => {
  const logs = getLogQueue();
  if (logs.length === 0) {
    useToastStore.getState().showToast('No logs to export yet', 'info');
    return;
  }
  const csv = buildLogsCsv(logs);
  const filename = logsCsvFilename(new Date(), Platform.OS);

  try {
    let saved = true;
    if (Platform.OS === 'web') {
      downloadOnWeb(csv, filename);
    } else if (Platform.OS === 'android') {
      saved = await saveOnAndroid(csv, filename);
    } else {
      saved = await shareOnIos(csv, filename);
    }
    if (!saved) {
      useToastStore.getState().showToast('CSV export cancelled', 'info');
      return;
    }
    addSyncLog(`📄 Exported ${logs.length} logs to ${filename}`, 'success');
    useToastStore.getState().showToast(`Exported ${logs.length} logs to CSV`, 'success');
  } catch (error) {
    addSyncLog('Failed to export logs to CSV', 'error', error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    useToastStore.getState().showToast('CSV export failed', 'error');
  }
};
