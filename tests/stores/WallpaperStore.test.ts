/**
 * Wallpaper caching paths:
 *  - web: remote URI stored as-is (no download)
 *  - native: downloaded into WALLPAPER_DIR; a failed download must not leave the error body behind
 *    (expo-file-system's downloadAsync writes the body even for 404s).
 */

const mockPlatform = { OS: 'ios' };
const mockFiles = new Set<string>();
const mockDownload = { status: 200 };
const mockFs = {
  documentDirectory: 'file:///mock/documents/',
  cacheDirectory: 'file:///mock/cache/',
  getInfoAsync: jest.fn(async (path: string) => ({ exists: mockFiles.has(path) })),
  makeDirectoryAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async (path: string) => {
    mockFiles.delete(path);
  }),
  copyAsync: jest.fn(async ({ to }: { from: string; to: string }) => {
    mockFiles.add(to);
  }),
  downloadAsync: jest.fn(async (_remote: string, local: string) => {
    // like the real implementation: the response body is saved regardless of status
    mockFiles.add(local);
    return { uri: local, status: mockDownload.status };
  }),
};

jest.mock('react-native', () => ({ Platform: mockPlatform }));
jest.mock('expo-file-system', () => mockFs);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('expo-constants', () => ({ expoConfig: { version: '1.2.80' } }));
jest.mock('@sentry/react-native', () => ({ addBreadcrumb: jest.fn(), captureException: jest.fn(), captureMessage: jest.fn() }));
jest.mock('@/components/sync/syncUtils', () => ({ addSyncLog: jest.fn() }));
const mockAsset = { downloadAsync: jest.fn(async () => undefined), localUri: 'file:///mock/asset-cache/augustus.jpg' as string | null, uri: 'https://app.test/assets/augustus.abc123.jpg' };
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn(() => mockAsset) } }));
jest.mock('@/services', () => ({
  getWallpapers: () => [],
  // only `wallpaper-augustus` is bundled in this test
  getWallpaperModule: (key: string) => (key === 'wallpaper-augustus' ? 1 : undefined),
}));
jest.mock('@/constants', () => ({
  WALLPAPER_DIR: 'file:///mock/documents/wallpapers/',
  LAST_APP_VERSION_KEY: '@last_app_version',
}));

// require (not import) so the mock objects above are initialized before the store module loads
const { useWallpaperStore } = require('@/store/WallpaperStore') as typeof import('@/store/WallpaperStore');

const REMOTE = 'https://kaiba-wallpapers.s3.amazonaws.com/wallpapers/Fusion.jpg';
const LOCAL = 'file:///mock/documents/wallpapers/wallpaper-Fusion.jpg';

beforeEach(() => {
  jest.clearAllMocks();
  mockFiles.clear();
  mockDownload.status = 200;
  mockPlatform.OS = 'ios';
  mockAsset.localUri = 'file:///mock/asset-cache/augustus.jpg';
  useWallpaperStore.setState({ cache: {}, currentWallpaper: null });
});

describe('cacheWallpaper – native', () => {
  it('caches the local file on a successful download', async () => {
    await useWallpaperStore.getState().cacheWallpaper('wallpaper-Fusion', REMOTE);
    expect(mockFs.downloadAsync).toHaveBeenCalledWith(REMOTE, LOCAL);
    expect(useWallpaperStore.getState().cache['wallpaper-Fusion']).toBe(LOCAL);
  });

  it('keeps an existing valid local file without re-downloading', async () => {
    mockFiles.add(LOCAL);
    await useWallpaperStore.getState().cacheWallpaper('wallpaper-Fusion', REMOTE);
    expect(mockFs.downloadAsync).not.toHaveBeenCalled();
    expect(mockFs.deleteAsync).not.toHaveBeenCalled();
    expect(useWallpaperStore.getState().cache['wallpaper-Fusion']).toBe(LOCAL);
  });

  it('removes the saved error body on a 404 so it is never cached as the wallpaper', async () => {
    mockDownload.status = 404;
    await useWallpaperStore.getState().cacheWallpaper('wallpaper-Fusion', REMOTE);

    expect(mockFs.deleteAsync).toHaveBeenCalledWith(LOCAL, { idempotent: true });
    expect(mockFiles.has(LOCAL)).toBe(false);
    // existing fallback behavior preserved: remote URI cached
    expect(useWallpaperStore.getState().cache['wallpaper-Fusion']).toBe(REMOTE);

    // a later attempt (e.g. after the bucket is restored) downloads again instead of reusing the error page
    mockDownload.status = 200;
    await useWallpaperStore.getState().cacheWallpaper('wallpaper-Fusion', REMOTE);
    expect(mockFs.downloadAsync).toHaveBeenCalledTimes(2);
    expect(useWallpaperStore.getState().cache['wallpaper-Fusion']).toBe(LOCAL);
  });
});

describe('cacheWallpaper / getCachedWallpaper – web', () => {
  it('stores and returns the remote URI without touching the file system', async () => {
    mockPlatform.OS = 'web';
    await useWallpaperStore.getState().cacheWallpaper('wallpaper-Fusion', REMOTE);
    expect(mockFs.downloadAsync).not.toHaveBeenCalled();
    expect(await useWallpaperStore.getState().getCachedWallpaper('wallpaper-Fusion')).toBe(REMOTE);
  });
});

describe('bundled wallpapers', () => {
  const BUNDLED_LOCAL = 'file:///mock/documents/wallpapers/wallpaper-augustus.jpg';
  const ASSET_URI = 'https://app.test/assets/augustus.abc123.jpg';

  it('native: copies the packaged asset into the wallpaper dir without downloading', async () => {
    await useWallpaperStore.getState().cacheWallpaper('wallpaper-augustus', ASSET_URI);
    expect(mockAsset.downloadAsync).toHaveBeenCalled();
    expect(mockFs.copyAsync).toHaveBeenCalledWith({ from: 'file:///mock/asset-cache/augustus.jpg', to: BUNDLED_LOCAL });
    expect(mockFs.downloadAsync).not.toHaveBeenCalled();
    expect(useWallpaperStore.getState().cache['wallpaper-augustus']).toBe(BUNDLED_LOCAL);
  });

  it('native: falls back to the uri it was given when the asset has no local file', async () => {
    mockAsset.localUri = null;
    await useWallpaperStore.getState().cacheWallpaper('wallpaper-augustus', ASSET_URI);
    expect(mockFs.copyAsync).not.toHaveBeenCalled();
    expect(useWallpaperStore.getState().cache['wallpaper-augustus']).toBe(ASSET_URI);
  });

  it('web: serves the current asset url even when a stale one is persisted', async () => {
    mockPlatform.OS = 'web';
    useWallpaperStore.setState({ cache: { 'wallpaper-augustus': 'https://app.test/assets/augustus.OLDHASH.jpg' } });
    expect(await useWallpaperStore.getState().getCachedWallpaper('wallpaper-augustus')).toBe(ASSET_URI);
  });
});

describe('persist migration to v4', () => {
  it('drops cache entries pointing at the removed S3 bucket and keeps local files', () => {
    const migrate = useWallpaperStore.persist.getOptions().migrate!;
    const result = migrate(
      {
        cache: {
          'wallpaper-Fusion': 'https://kaiba-wallpapers.s3.amazonaws.com/wallpapers/Fusion.jpg',
          'wallpaper-jfk': 'file:///mock/documents/wallpapers/wallpaper-jfk.jpg',
        },
        currentWallpaper: 'wallpaper-jfk',
      },
      3
    ) as { cache: Record<string, string>; currentWallpaper: string | null };
    expect(result.cache).toEqual({ 'wallpaper-jfk': 'file:///mock/documents/wallpapers/wallpaper-jfk.jpg' });
    expect(result.currentWallpaper).toBe('wallpaper-jfk');
  });
});
