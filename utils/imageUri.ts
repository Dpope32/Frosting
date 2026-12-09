import { Platform } from 'react-native';

// URI schemes that only resolve inside the app sandbox of the device that created them
// (iOS/Android file paths, Android content providers, iOS Photos asset refs).
// These can arrive on web through synced People/Notes data and can never load there.
const DEVICE_LOCAL_SCHEMES = ['file:', 'content:', 'ph:', 'assets-library:'];

export const isDeviceLocalUri = (uri: unknown): boolean => {
  if (typeof uri !== 'string') return false;
  const normalized = uri.trim().toLowerCase();
  return DEVICE_LOCAL_SCHEMES.some((scheme) => normalized.startsWith(scheme));
};

/**
 * Whether an image URI from persisted/synced state can be handed to <Image> on this platform.
 *
 * Native: unchanged behavior — any non-empty string is attempted (local files are valid there).
 * Web: device-local URIs (e.g. file:///var/mobile/...) are rejected so callers fall back to
 * their placeholder instead of issuing a request the browser can never satisfy.
 *
 * Read-only: never mutates or strips the stored value, so the originating device keeps it.
 */
export const isRenderableImageUri = (
  uri: unknown,
  platform: string = Platform.OS
): uri is string => {
  if (typeof uri !== 'string' || uri.trim() === '') return false;
  if (platform !== 'web') return true;
  return !isDeviceLocalUri(uri);
};

export const getRenderableImageUri = (
  uri: unknown,
  platform: string = Platform.OS
): string | undefined => (isRenderableImageUri(uri, platform) ? uri : undefined);
