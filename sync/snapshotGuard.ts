// ===============================================
// File: sync/snapshotGuard.ts
// Purpose: decide whether a pull may merge the server snapshot and whether a push may overwrite it.
// Why: each workspace has ONE shared registry_snapshots record and pulls *merge* it into the local
// stores. Tasks are hard-deleted, so merging an old snapshot brings deleted tasks back. When write
// access was locked the server's newest snapshot was from 2026-04-27.
// Rule: a device that has not pushed or pulled since this fix never merges a snapshot written before
// the cutoff (it pushes its own data instead), and never overwrites a post-cutoff snapshot it has
// not pulled yet. Once a device has synced, it skips snapshots it already has.
// ===============================================

import { StorageUtils } from '@/store/AsyncStorage';

export const STALE_SNAPSHOT_CUTOFF_ISO = '2026-12-02T00:00:00.000Z';
export const STALE_SNAPSHOT_CUTOFF_MS = Date.parse(STALE_SNAPSHOT_CUTOFF_ISO);

// PocketBase returns "2026-04-27 21:09:25.575Z"; Hermes only parses strict ISO, so add the "T".
export const parsePocketBaseDate = (value: unknown): number | null => {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value.trim().replace(' ', 'T'));
  return Number.isFinite(ms) ? ms : null;
};

// The server `updated` value of the snapshot this device last pushed or pulled.
export interface SyncMarker {
  workspaceId: string;
  snapshotUpdated: string;
}

export interface GuardInput {
  remoteUpdated: unknown; // registry_snapshots.updated of the server record
  marker: SyncMarker | null;
  workspaceId: string;
  cutoffMs?: number;
}

export type PullDecision =
  | { apply: true }
  | { apply: false; outcome: 'already-current' | 'held:stale-snapshot'; reason: string };

export type PushDecision =
  | { allowed: true }
  | { allowed: false; outcome: 'skipped:not-yet-pulled'; reason: string };

const markerMsFor = (marker: SyncMarker | null, workspaceId: string): number | null =>
  marker && marker.workspaceId === workspaceId ? parsePocketBaseDate(marker.snapshotUpdated) : null;

export const describeSnapshotDate = (value: unknown): string => {
  const ms = parsePocketBaseDate(value);
  return ms === null ? 'an unknown date' : new Date(ms).toISOString().slice(0, 10);
};

export const decidePull = ({
  remoteUpdated,
  marker,
  workspaceId,
  cutoffMs = STALE_SNAPSHOT_CUTOFF_MS,
}: GuardInput): PullDecision => {
  const remoteMs = parsePocketBaseDate(remoteUpdated);
  const markerMs = markerMsFor(marker, workspaceId);

  if (markerMs !== null) {
    if (remoteMs !== null && remoteMs <= markerMs) {
      return { apply: false, outcome: 'already-current', reason: 'this device already has that snapshot' };
    }
    return { apply: true };
  }

  if (remoteMs === null || remoteMs < cutoffMs) {
    return {
      apply: false,
      outcome: 'held:stale-snapshot',
      reason: `the server snapshot is from ${describeSnapshotDate(remoteUpdated)}, before the sync fix; this device pushes its own data instead of merging it`,
    };
  }
  return { apply: true };
};

export const decidePush = ({
  remoteUpdated,
  marker,
  workspaceId,
  cutoffMs = STALE_SNAPSHOT_CUTOFF_MS,
}: GuardInput): PushDecision => {
  if (markerMsFor(marker, workspaceId) !== null) return { allowed: true };

  const remoteMs = parsePocketBaseDate(remoteUpdated);
  if (remoteMs !== null && remoteMs >= cutoffMs) {
    return {
      allowed: false,
      outcome: 'skipped:not-yet-pulled',
      reason: `another device pushed on ${describeSnapshotDate(remoteUpdated)}; this device pulls that first so it doesn't overwrite it`,
    };
  }
  return { allowed: true };
};

export interface StartupSkipInput extends GuardInput {
  remoteDeviceId: unknown; // registry_snapshots.device_id of the server record
  deviceId: string;
}

export type StartupDecision =
  | { skip: true }
  | { skip: false; reason: 'different-device' | 'unconfirmed-snapshot' };

// Startup may skip the full sync only when this device wrote the server copy AND has confirmed
// that exact copy (pushed or pulled it) since this fix. "Same device" alone is not enough: while
// writes were locked every push from the phone was refused, so the copy it wrote in April was
// months behind its local data.
export const decideStartupSkip = ({ remoteDeviceId, deviceId, ...guard }: StartupSkipInput): StartupDecision => {
  if (remoteDeviceId !== deviceId) return { skip: false, reason: 'different-device' };
  const pull = decidePull(guard);
  if (!pull.apply && pull.outcome === 'already-current') return { skip: true };
  return { skip: false, reason: 'unconfirmed-snapshot' };
};

const MARKER_KEY = 'sync_snapshot_marker';

export const loadSyncMarker = async (): Promise<SyncMarker | null> =>
  (await StorageUtils.get<SyncMarker>(MARKER_KEY)) ?? null;

export const saveSyncMarker = async (workspaceId: string, snapshotUpdated: unknown): Promise<void> => {
  if (typeof snapshotUpdated !== 'string' || parsePocketBaseDate(snapshotUpdated) === null) return;
  await StorageUtils.set<SyncMarker>(MARKER_KEY, { workspaceId, snapshotUpdated });
};
