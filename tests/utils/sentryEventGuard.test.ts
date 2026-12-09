import { createSentryEventGuard, eventFingerprintKey } from '@/utils/sentryEventGuard';

const errorEvent = (type: string, value: string) => ({ exception: { values: [{ type, value }] } });

describe('eventFingerprintKey', () => {
  it('prefers an explicit fingerprint', () => {
    expect(eventFingerprintKey({ fingerprint: ['sync', 'push'], message: 'x' })).toBe('fp:sync|push');
  });

  it('uses the outermost exception type and value', () => {
    const event = { exception: { values: [{ type: 'Inner', value: 'cause' }, { type: 'ClientResponseError', value: 'Failed to update record.' }] } };
    expect(eventFingerprintKey(event)).toBe('ex:ClientResponseError:Failed to update record.');
  });

  it('falls back to the message', () => {
    expect(eventFingerprintKey({ message: 'Wallpaper file missing' })).toBe('msg:Wallpaper file missing');
  });
});

describe('createSentryEventGuard', () => {
  it('passes the first N identical events and drops the rest', () => {
    const guard = createSentryEventGuard(3);
    const results = Array.from({ length: 50 }, () => guard(errorEvent('ClientResponseError', 'Failed to update record.')));
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(results.slice(3).every((r) => r === null)).toBe(true);
  });

  it('counts distinct errors independently so new failures are still reported', () => {
    const guard = createSentryEventGuard(1);
    expect(guard(errorEvent('TypeError', 'a is undefined'))).not.toBeNull();
    expect(guard(errorEvent('TypeError', 'a is undefined'))).toBeNull();
    expect(guard(errorEvent('TypeError', 'b is undefined'))).not.toBeNull();
    expect(guard({ message: 'crash in render' })).not.toBeNull();
  });

  it('returns the same event object it was given', () => {
    const guard = createSentryEventGuard();
    const event = errorEvent('Error', 'boom');
    expect(guard(event)).toBe(event);
  });
});
