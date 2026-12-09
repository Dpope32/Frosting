// Caps how many times the same error event is sent to Sentry per app session.
// The first occurrences of every distinct error are still reported with full context;
// only repeats beyond the cap are dropped, which keeps a hot loop (e.g. a failing
// sync retried on every task edit) from exhausting the project quota and causing 429s.

interface GuardableEvent {
  message?: string;
  fingerprint?: string[];
  exception?: { values?: Array<{ type?: string; value?: string }> };
}

export const eventFingerprintKey = (event: GuardableEvent): string => {
  if (event.fingerprint && event.fingerprint.length > 0) {
    return `fp:${event.fingerprint.join('|')}`;
  }
  const exception = event.exception?.values?.[event.exception.values.length - 1];
  if (exception) {
    return `ex:${exception.type ?? 'Error'}:${(exception.value ?? '').slice(0, 200)}`;
  }
  return `msg:${(event.message ?? '').slice(0, 200)}`;
};

export const createSentryEventGuard = (maxPerKey = 3) => {
  const counts = new Map<string, number>();
  return <T extends GuardableEvent>(event: T): T | null => {
    const key = eventFingerprintKey(event);
    const seen = (counts.get(key) ?? 0) + 1;
    counts.set(key, seen);
    return seen > maxPerKey ? null : event;
  };
};
