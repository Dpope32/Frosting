import { Platform } from "react-native";
import { Asset } from 'expo-asset';
import { WALLPAPER_ASSETS, WALLPAPER_KEY_PREFIX } from './wallpaperAssets';

export interface S3Wallpaper { 
  name: string; 
  uri: string;
}

const preloadedImages: Record<string, HTMLImageElement | boolean> = {};

export const preloadImage = (uri: string): Promise<boolean> => {
  
  if (Platform.OS !== 'web') {
    return Promise.resolve(true); 
  }
  
  if (preloadedImages[uri] === true) {
    return Promise.resolve(true); 
  }
  
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      preloadedImages[uri] = img;
      resolve(true);
    };
    img.onerror = (error) => {
      console.error(`[S3Service] Failed to preload image: ${uri}`, error);
      resolve(false);
    };
    img.src = uri;
  });
};

export const isImagePreloaded = (uri: string): boolean => {
  const preloaded = !!preloadedImages[uri];
  return preloaded;
};

export const getWallpapers = (): S3Wallpaper[] => {
  // Pure: listing wallpapers must not trigger network requests. constants/Backgrounds.ts calls this
  // at module load. Wallpapers are bundled with the app (see wallpaperAssets.ts); `uri` is the
  // resolved asset URL (the served file on web). Native copies the asset into WALLPAPER_DIR via
  // WallpaperStore.cacheWallpaper, which looks the module up by key.
  return Object.entries(WALLPAPER_ASSETS).map(([name, module]) => ({
    name: `${WALLPAPER_KEY_PREFIX}${name}`,
    uri: Asset.fromModule(module).uri,
  }));
};

export const preloadAllWallpapers = async (): Promise<void> => {
  const wallpapers = getWallpapers();
  
  if (Platform.OS === 'web') {
    try {
      await Promise.all(wallpapers.map(({ uri }) => preloadImage(uri)));
    } catch (error) {
      console.error('[S3Service] Error during preload of all wallpapers:', error);
    }
  } else {
  }
};
