import { useEffect } from 'react';
import { Platform } from 'react-native';
import { startLoadPull } from '@/sync/loadPull';

// Web: pull the workspace snapshot on every page load, on any route (see sync/loadPull.ts).
export const useWebLoadPull = () => {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    startLoadPull().catch(() => {
      // the pull already logged why it failed
    });
  }, []);
};
