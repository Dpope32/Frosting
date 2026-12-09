jest.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import { isDeviceLocalUri, isRenderableImageUri, getRenderableImageUri } from '@/utils/imageUri';

// Shapes taken from real persisted/synced values seen in production state.
const LEGACY_IOS_PROFILE_IMAGE =
  'file:///var/mobile/Containers/Data/Application/6F1C2A6E-0000-4000-8000-123456789ABC/Documents/profile_images/profile_1712345678901.jpg';
const LEGACY_IOS_PICKER_CACHE =
  'file:///var/mobile/Containers/Data/Application/6F1C2A6E-0000-4000-8000-123456789ABC/Library/Caches/ImagePicker/1A2B3C4D.jpg';
const WEB_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U';
const REMOTE_URL = 'https://picsum.photos/200';

describe('isDeviceLocalUri', () => {
  it.each([
    LEGACY_IOS_PROFILE_IMAGE,
    LEGACY_IOS_PICKER_CACHE,
    'FILE:///var/mobile/x.jpg',
    '  file:///var/mobile/x.jpg',
    'content://com.android.providers.media.documents/document/image%3A42',
    'ph://ED7AC36B-A150-4C38-BB8C-B6D696F4F2ED/L0/001',
    'assets-library://asset/asset.JPG?id=1&ext=JPG',
  ])('treats %s as device-local', (uri) => {
    expect(isDeviceLocalUri(uri)).toBe(true);
  });

  it.each([WEB_DATA_URL, REMOTE_URL, 'blob:https://kaiba.vercel.app/1234', '', undefined, null, 42])(
    'does not treat %p as device-local',
    (uri) => {
      expect(isDeviceLocalUri(uri)).toBe(false);
    }
  );
});

describe('isRenderableImageUri on web', () => {
  it('rejects a stale legacy iOS Documents profile image', () => {
    expect(isRenderableImageUri(LEGACY_IOS_PROFILE_IMAGE, 'web')).toBe(false);
  });

  it('rejects a stale iOS ImagePicker cache path', () => {
    expect(isRenderableImageUri(LEGACY_IOS_PICKER_CACHE, 'web')).toBe(false);
  });

  it('accepts a normal web Data URL profile image', () => {
    expect(isRenderableImageUri(WEB_DATA_URL, 'web')).toBe(true);
  });

  it('accepts remote https images', () => {
    expect(isRenderableImageUri(REMOTE_URL, 'web')).toBe(true);
  });

  it('rejects empty and non-string values', () => {
    expect(isRenderableImageUri('', 'web')).toBe(false);
    expect(isRenderableImageUri('   ', 'web')).toBe(false);
    expect(isRenderableImageUri(undefined, 'web')).toBe(false);
    expect(isRenderableImageUri(null, 'web')).toBe(false);
    expect(isRenderableImageUri({ uri: REMOTE_URL }, 'web')).toBe(false);
  });

  it('defaults to Platform.OS', () => {
    expect(isRenderableImageUri(LEGACY_IOS_PROFILE_IMAGE)).toBe(false);
    expect(isRenderableImageUri(WEB_DATA_URL)).toBe(true);
  });
});

describe('isRenderableImageUri on native (behavior unchanged)', () => {
  it.each(['ios', 'android'])('accepts a normal native file:// profile image on %s', (platform) => {
    expect(isRenderableImageUri(LEGACY_IOS_PROFILE_IMAGE, platform)).toBe(true);
    expect(isRenderableImageUri(LEGACY_IOS_PICKER_CACHE, platform)).toBe(true);
  });

  it('accepts data URLs and remote URLs', () => {
    expect(isRenderableImageUri(WEB_DATA_URL, 'ios')).toBe(true);
    expect(isRenderableImageUri(REMOTE_URL, 'ios')).toBe(true);
  });

  it('still rejects empty values, matching the previous truthiness checks', () => {
    expect(isRenderableImageUri('', 'ios')).toBe(false);
    expect(isRenderableImageUri(undefined, 'ios')).toBe(false);
  });
});

describe('getRenderableImageUri', () => {
  it('returns the original string untouched when renderable', () => {
    expect(getRenderableImageUri(WEB_DATA_URL, 'web')).toBe(WEB_DATA_URL);
    expect(getRenderableImageUri(LEGACY_IOS_PROFILE_IMAGE, 'ios')).toBe(LEGACY_IOS_PROFILE_IMAGE);
  });

  it('returns undefined for device-local URIs on web without mutating the input', () => {
    const persisted = { profilePicture: LEGACY_IOS_PROFILE_IMAGE };
    expect(getRenderableImageUri(persisted.profilePicture, 'web')).toBeUndefined();
    expect(persisted.profilePicture).toBe(LEGACY_IOS_PROFILE_IMAGE);
  });
});
