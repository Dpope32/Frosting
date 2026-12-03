import { runLoadPull, waitForHydration, LoadPullDeps, PersistedStore } from '@/sync/loadPull';

// A persisted zustand store that finishes loading from storage when `finish()` is called.
const makeStore = (hydrated = false) => {
  let done = hydrated;
  const listeners = new Set<() => void>();
  const store: PersistedStore & { finish: () => void } = {
    persist: {
      hasHydrated: () => done,
      onFinishHydration: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    finish: () => {
      done = true;
      listeners.forEach(l => l());
    },
  };
  return store;
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const deps = (overrides: Partial<LoadPullDeps> = {}): LoadPullDeps => ({
  stores: [],
  loadNotes: jest.fn(async () => undefined),
  getPreferences: () => ({ premium: true, hasCompletedOnboarding: true }),
  getWorkspaceId: async () => '9xx4zcgzoegk9hs',
  pull: jest.fn(async () => undefined),
  ...overrides,
});

describe('waitForHydration', () => {
  it('resolves at once for a store that has already loaded, or one without persist', async () => {
    await expect(waitForHydration(makeStore(true))).resolves.toBeUndefined();
    await expect(waitForHydration({})).resolves.toBeUndefined();
  });
});

describe('runLoadPull', () => {
  it('waits for every store and the notes to load before pulling', async () => {
    const tasks = makeStore();
    const notes = makeStore(true);
    const d = deps({ stores: [tasks, notes] });

    const run = runLoadPull(d);
    await flush();
    expect(d.pull).not.toHaveBeenCalled();

    tasks.finish();
    await expect(run).resolves.toBe('pulled');
    expect(d.loadNotes).toHaveBeenCalledTimes(1);
    expect(d.pull).toHaveBeenCalledTimes(1);
  });

  it('does not pull without premium, before onboarding, or without a workspace', async () => {
    const notPremium = deps({ getPreferences: () => ({ premium: false, hasCompletedOnboarding: true }) });
    await expect(runLoadPull(notPremium)).resolves.toBe('skipped:not-premium');

    const onboarding = deps({ getPreferences: () => ({ premium: true, hasCompletedOnboarding: false }) });
    await expect(runLoadPull(onboarding)).resolves.toBe('skipped:onboarding');

    const noWorkspace = deps({ getWorkspaceId: async () => null });
    await expect(runLoadPull(noWorkspace)).resolves.toBe('skipped:no-workspace');

    expect(notPremium.pull).not.toHaveBeenCalled();
    expect(onboarding.pull).not.toHaveBeenCalled();
    expect(noWorkspace.pull).not.toHaveBeenCalled();
  });

  it('passes a pull failure on to the caller', async () => {
    const d = deps({ pull: jest.fn(async () => { throw new Error('SKIP_SYNC_SILENTLY'); }) });
    await expect(runLoadPull(d)).rejects.toThrow('SKIP_SYNC_SILENTLY');
  });
});
