jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import {
  STALE_SNAPSHOT_CUTOFF_ISO,
  decidePull,
  decidePush,
  decideStartupSkip,
  parsePocketBaseDate,
} from '@/sync/snapshotGuard';

// The server's only snapshot for the active workspace was last written 2026-04-27 (seen in prod).
// Tasks are hard-deleted locally, so merging that snapshot would bring deleted tasks back.
const APRIL_SNAPSHOT = '2026-04-27 21:09:25.575Z';
const AFTER_FIX = '2026-12-05 10:00:00.000Z';
const LATER = '2026-12-06 08:30:00.000Z';
const WS = '9xx4zcgzoegk9hs';

describe('parsePocketBaseDate', () => {
  it('parses PocketBase "YYYY-MM-DD HH:mm:ss.sssZ" timestamps (space, not T)', () => {
    expect(parsePocketBaseDate(APRIL_SNAPSHOT)).toBe(Date.parse('2026-04-27T21:09:25.575Z'));
  });

  it('accepts ISO strings and rejects empty or invalid values', () => {
    expect(parsePocketBaseDate(STALE_SNAPSHOT_CUTOFF_ISO)).toBe(Date.parse(STALE_SNAPSHOT_CUTOFF_ISO));
    expect(parsePocketBaseDate('')).toBeNull();
    expect(parsePocketBaseDate(undefined)).toBeNull();
    expect(parsePocketBaseDate('not a date')).toBeNull();
  });
});

describe('decidePull', () => {
  it('holds a snapshot written before the fix on a device that has not synced since', () => {
    const d = decidePull({ remoteUpdated: APRIL_SNAPSHOT, marker: null, workspaceId: WS });
    expect(d).toMatchObject({ apply: false, outcome: 'held:stale-snapshot' });
  });

  it('holds when the server timestamp cannot be read and nothing is known locally', () => {
    expect(decidePull({ remoteUpdated: undefined, marker: null, workspaceId: WS })).toMatchObject({ apply: false });
  });

  it('applies a snapshot another device pushed after the fix', () => {
    expect(decidePull({ remoteUpdated: AFTER_FIX, marker: null, workspaceId: WS })).toEqual({ apply: true });
  });

  it('skips the snapshot this device already pushed or pulled', () => {
    const marker = { workspaceId: WS, snapshotUpdated: AFTER_FIX };
    expect(decidePull({ remoteUpdated: AFTER_FIX, marker, workspaceId: WS })).toMatchObject({
      apply: false,
      outcome: 'already-current',
    });
  });

  it('applies a newer snapshot once this device has synced', () => {
    const marker = { workspaceId: WS, snapshotUpdated: AFTER_FIX };
    expect(decidePull({ remoteUpdated: LATER, marker, workspaceId: WS })).toEqual({ apply: true });
  });

  it('ignores a marker from another workspace', () => {
    const marker = { workspaceId: 'otherworkspace1', snapshotUpdated: LATER };
    expect(decidePull({ remoteUpdated: APRIL_SNAPSHOT, marker, workspaceId: WS })).toMatchObject({
      apply: false,
      outcome: 'held:stale-snapshot',
    });
  });
});

describe('decidePush', () => {
  it('lets a device that has not synced replace a snapshot written before the fix', () => {
    expect(decidePush({ remoteUpdated: APRIL_SNAPSHOT, marker: null, workspaceId: WS })).toEqual({ allowed: true });
  });

  it('stops a device that has not synced from overwriting a post-fix snapshot it never pulled', () => {
    expect(decidePush({ remoteUpdated: AFTER_FIX, marker: null, workspaceId: WS })).toMatchObject({
      allowed: false,
      outcome: 'skipped:not-yet-pulled',
    });
  });

  it('keeps the existing behaviour once the device has synced', () => {
    const marker = { workspaceId: WS, snapshotUpdated: AFTER_FIX };
    expect(decidePush({ remoteUpdated: LATER, marker, workspaceId: WS })).toEqual({ allowed: true });
  });
});

describe('decideStartupSkip', () => {
  // The phone wrote the April snapshot; every push after that was refused while writes were locked.
  const PHONE = 'ios-18.6.2-mfag0n9m-99e1b5456544';
  const WEB = 'web-undefined-may81cb8-jgq6w7au';

  it('does not skip on the device that wrote a snapshot it has not confirmed since the fix (seen 2026-12-03)', () => {
    expect(
      decideStartupSkip({ remoteDeviceId: PHONE, deviceId: PHONE, remoteUpdated: APRIL_SNAPSHOT, marker: null, workspaceId: WS })
    ).toEqual({ skip: false, reason: 'unconfirmed-snapshot' });
  });

  it('skips when this device last pushed exactly the server copy', () => {
    const marker = { workspaceId: WS, snapshotUpdated: AFTER_FIX };
    expect(
      decideStartupSkip({ remoteDeviceId: PHONE, deviceId: PHONE, remoteUpdated: AFTER_FIX, marker, workspaceId: WS })
    ).toEqual({ skip: true });
  });

  it('does not skip when the server copy is newer than the one this device confirmed', () => {
    const marker = { workspaceId: WS, snapshotUpdated: AFTER_FIX };
    expect(
      decideStartupSkip({ remoteDeviceId: PHONE, deviceId: PHONE, remoteUpdated: LATER, marker, workspaceId: WS })
    ).toEqual({ skip: false, reason: 'unconfirmed-snapshot' });
  });

  it('does not skip when another device wrote the server copy', () => {
    const marker = { workspaceId: WS, snapshotUpdated: AFTER_FIX };
    expect(
      decideStartupSkip({ remoteDeviceId: WEB, deviceId: PHONE, remoteUpdated: AFTER_FIX, marker, workspaceId: WS })
    ).toEqual({ skip: false, reason: 'different-device' });
  });

  it('ignores a marker from another workspace', () => {
    const marker = { workspaceId: 'otherworkspace1', snapshotUpdated: AFTER_FIX };
    expect(
      decideStartupSkip({ remoteDeviceId: PHONE, deviceId: PHONE, remoteUpdated: AFTER_FIX, marker, workspaceId: WS })
    ).toEqual({ skip: false, reason: 'unconfirmed-snapshot' });
  });
});
