// ===============================================
// File: sync/loadPull.ts
// Purpose: on web, pull the workspace snapshot once per page load, whatever route the page opened on.
// Why: the startup sync lives in app/index.tsx, which only mounts when the page opens at "/".
// Seen 2026-12-03: web was refreshed on /modals/sync and never pulled until the manual Pull.
// A pull on "/" overlapping the startup sync shares its run (see pullLatestSnapshot).
// ===============================================

export interface PersistedStore {
  persist?: {
    hasHydrated: () => boolean;
    onFinishHydration: (listener: () => void) => () => void;
  };
}

// zustand's persist.hasHydrated() returns a boolean, so awaiting it waits for nothing.
export const waitForHydration = (store: PersistedStore): Promise<void> =>
  new Promise(resolve => {
    const persist = store.persist;
    if (!persist || persist.hasHydrated()) {
      resolve();
      return;
    }
    const unsubscribe = persist.onFinishHydration(() => {
      unsubscribe();
      resolve();
    });
  });

export interface LoadPullDeps {
  // every store the pull merges into, plus the user store (premium / onboarding)
  stores: PersistedStore[];
  // notes are read from their own storage; loading them after a merge would replace it
  loadNotes: () => Promise<void>;
  getPreferences: () => { premium?: boolean; hasCompletedOnboarding?: boolean };
  getWorkspaceId: () => Promise<string | null>;
  pull: () => Promise<void>;
}

export type LoadPullOutcome = 'pulled' | 'skipped:not-premium' | 'skipped:onboarding' | 'skipped:no-workspace';

export const runLoadPull = async (deps: LoadPullDeps): Promise<LoadPullOutcome> => {
  await Promise.all(deps.stores.map(waitForHydration));
  await deps.loadNotes();
  const { premium, hasCompletedOnboarding } = deps.getPreferences();
  if (premium !== true) return 'skipped:not-premium';
  if (!hasCompletedOnboarding) return 'skipped:onboarding';
  if (!(await deps.getWorkspaceId())) return 'skipped:no-workspace';
  await deps.pull();
  return 'pulled';
};

let started: Promise<LoadPullOutcome> | null = null;

// Once per page load. The pull logs its own outcome and failures.
export const startLoadPull = (): Promise<LoadPullOutcome> => {
  if (started) return started;
  // required lazily so this module stays importable in tests without the app's stores
  const store = require('@/store');
  const { useProjectStore: useTaskStore } = require('@/store/ToDo');
  const { getCurrentWorkspaceId } = require('@/sync/getWorkspace');
  const { pullLatestSnapshot } = require('@/sync/snapshotPushPull');
  started = runLoadPull({
    stores: [
      store.useUserStore,
      useTaskStore,
      store.useProjectStore,
      store.useHabitStore,
      store.useBillStore,
      store.useCalendarStore,
      store.useVaultStore,
      store.usePeopleStore,
      store.useCustomCategoryStore,
      store.useTagStore,
      store.useNoteStore,
      store.usePortfolioStore,
    ],
    loadNotes: () => store.useNoteStore.getState().loadNotes(),
    getPreferences: () => store.useUserStore.getState().preferences,
    getWorkspaceId: getCurrentWorkspaceId,
    pull: () => pullLatestSnapshot({ trigger: 'startup' }),
  });
  return started;
};
