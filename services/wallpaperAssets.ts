// Bundled wallpapers (halftone set by @alimdesigner_, free to use in projects).
// Files live in assets/images/wallpapers/<name>.jpg; the wallpaper key is `wallpaper-<name>`.
// Metro needs literal require() paths, so every wallpaper is listed explicitly.
export const WALLPAPER_ASSETS: Record<string, number> = {
  augustus: require('@/assets/images/wallpapers/augustus.jpg'),
  ruins: require('@/assets/images/wallpapers/ruins.jpg'),
  caryatids: require('@/assets/images/wallpapers/caryatids.jpg'),
  amphora: require('@/assets/images/wallpapers/amphora.jpg'),
  aqueduct: require('@/assets/images/wallpapers/aqueduct.jpg'),
  mist: require('@/assets/images/wallpapers/mist.jpg'),
  athena: require('@/assets/images/wallpapers/athena.jpg'),
  colonnade: require('@/assets/images/wallpapers/colonnade.jpg'),
  colossus: require('@/assets/images/wallpapers/colossus.jpg'),
  colosseum: require('@/assets/images/wallpapers/colosseum.jpg'),
  dusk: require('@/assets/images/wallpapers/dusk.jpg'),
  frieze: require('@/assets/images/wallpapers/frieze.jpg'),
  muse: require('@/assets/images/wallpapers/muse.jpg'),
  horse: require('@/assets/images/wallpapers/horse.jpg'),
  medusa: require('@/assets/images/wallpapers/medusa.jpg'),
  pantheon: require('@/assets/images/wallpapers/pantheon.jpg'),
  parthenon: require('@/assets/images/wallpapers/parthenon.jpg'),
  sunset: require('@/assets/images/wallpapers/sunset.jpg'),
  coast: require('@/assets/images/wallpapers/coast.jpg'),
  nike: require('@/assets/images/wallpapers/nike.jpg'),
};

export const WALLPAPER_KEY_PREFIX = 'wallpaper-';

/** Returns the bundled asset module for a wallpaper key like `wallpaper-augustus`, if there is one. */
export const getWallpaperModule = (wallpaperKey: string): number | undefined => {
  if (!wallpaperKey.startsWith(WALLPAPER_KEY_PREFIX)) return undefined;
  const name = wallpaperKey.slice(WALLPAPER_KEY_PREFIX.length);
  return Object.prototype.hasOwnProperty.call(WALLPAPER_ASSETS, name) ? WALLPAPER_ASSETS[name] : undefined;
};
