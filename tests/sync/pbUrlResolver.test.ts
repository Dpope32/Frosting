import {
  createPocketBaseUrlResolver,
  expandCandidateUrls,
  healthUrlFor,
  isHealthProbeUrl,
  isPocketBaseHealthBody,
  probePocketBase,
  PROBE_CANCELLED,
  ProbeResult,
} from '@/sync/pbUrlResolver';

const jsonResponse = (status: number, body: unknown) =>
  ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => 'application/json' },
    json: async () => body,
  }) as unknown as Response;

const htmlResponse = (status: number) =>
  ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => 'text/html;charset=utf-8' },
    json: async () => {
      throw new SyntaxError('Unexpected token <');
    },
  }) as unknown as Response;

const PB_HEALTHY = { message: 'API is healthy.', code: 200, data: {} };

describe('expandCandidateUrls', () => {
  it('adds the /pb mount before a bare https host (Tailscale serve root)', () => {
    expect(expandCandidateUrls(['https://fedora.tail557534.ts.net'])).toEqual([
      'https://fedora.tail557534.ts.net/pb',
      'https://fedora.tail557534.ts.net',
    ]);
  });

  it('leaves URLs that already carry a path alone', () => {
    expect(
      expandCandidateUrls(['https://kaiba.vercel.app/api/proxy/pb', 'https://fedora.tail557534.ts.net/pb/'])
    ).toEqual(['https://kaiba.vercel.app/api/proxy/pb', 'https://fedora.tail557534.ts.net/pb']);
  });

  it('adds the default port to plain-http LAN URLs and drops blanks and duplicates', () => {
    expect(
      expandCandidateUrls([undefined, '', 'http://192.168.0.177', 'http://192.168.0.177:8090'])
    ).toEqual(['http://192.168.0.177:8090']);
  });
});

describe('healthUrlFor', () => {
  it('uses /health for the Vercel proxy and /api/health for direct PocketBase', () => {
    expect(healthUrlFor('https://kaiba.vercel.app/api/proxy/pb')).toBe('https://kaiba.vercel.app/api/proxy/pb/health');
    expect(healthUrlFor('https://fedora.tail557534.ts.net/pb')).toBe('https://fedora.tail557534.ts.net/pb/api/health');
  });
});

describe('isPocketBaseHealthBody', () => {
  it('accepts the PocketBase health payload', () => {
    expect(isPocketBaseHealthBody(PB_HEALTHY)).toBe(true);
  });

  it('rejects anything that is not a PocketBase health payload', () => {
    expect(isPocketBaseHealthBody(null)).toBe(false);
    expect(isPocketBaseHealthBody('<html>404</html>')).toBe(false);
    expect(isPocketBaseHealthBody({ status: 'ok' })).toBe(false);
    expect(isPocketBaseHealthBody({ code: 404, message: 'Not found' })).toBe(false);
  });
});

describe('probePocketBase', () => {
  it('treats a 404 from a non-PocketBase server as unreachable (no retry)', async () => {
    const fetchImpl = jest.fn(async () => htmlResponse(404));
    const result = await probePocketBase('https://fedora.tail557534.ts.net', { fetchImpl, timeoutsMs: [50, 50] });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/404/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('accepts a 200 with a PocketBase health body', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(200, PB_HEALTHY));
    const result = await probePocketBase('https://fedora.tail557534.ts.net/pb', { fetchImpl, timeoutsMs: [50] });
    expect(result).toMatchObject({ ok: true, url: 'https://fedora.tail557534.ts.net/pb' });
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://fedora.tail557534.ts.net/pb/api/health',
      expect.objectContaining({ method: 'GET' })
    );
  });

  it('retries network errors with the next timeout, then gives up', async () => {
    const fetchImpl = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const result = await probePocketBase('https://kaiba.vercel.app/api/proxy/pb', {
      fetchImpl,
      timeoutsMs: [20, 20],
      retryDelayMs: 0,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/Failed to fetch/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('reports a timeout when the server never answers', async () => {
    const fetchImpl = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('signal is aborted without reason');
            err.name = 'AbortError';
            reject(err);
          });
        })
    );
    const result = await probePocketBase('https://kaiba.vercel.app/api/proxy/pb', {
      fetchImpl,
      timeoutsMs: [10],
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/timeout after 10ms/);
  });
});

describe('createPocketBaseUrlResolver', () => {
  const ok = (url: string, ms = 5): ProbeResult => ({ url, ok: true, reason: 'healthy', ms });
  const fail = (url: string, reason = 'timeout'): ProbeResult => ({ url, ok: false, reason, ms: 5 });

  it('probes every candidate in parallel and returns the first healthy one', async () => {
    const order: string[] = [];
    const probe = jest.fn(async (url: string) => {
      order.push(url);
      if (url === 'https://slow-proxy') {
        await new Promise(r => setTimeout(r, 30));
        return fail(url);
      }
      return url === 'https://fedora/pb' ? ok(url) : fail(url, 'HTTP 404 (not PocketBase)');
    });
    const resolver = createPocketBaseUrlResolver({
      candidates: ['https://slow-proxy', 'https://fedora/pb', 'https://fedora'],
      probe,
    });

    const result = await resolver.resolve();

    expect(result.url).toBe('https://fedora/pb');
    expect(order).toEqual(['https://slow-proxy', 'https://fedora/pb', 'https://fedora']);
  });

  it('reuses the chosen URL until the cache expires', async () => {
    let now = 1_000;
    const probe = jest.fn(async (url: string) => ok(url));
    const resolver = createPocketBaseUrlResolver({
      candidates: ['https://fedora/pb'],
      probe,
      now: () => now,
      cacheTtlMs: 60_000,
    });

    await resolver.resolve();
    now += 59_000;
    const second = await resolver.resolve();
    expect(second).toMatchObject({ url: 'https://fedora/pb', cached: true });
    expect(probe).toHaveBeenCalledTimes(1);

    now += 2_000;
    await resolver.resolve();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('shares one probe between concurrent callers', async () => {
    const probe = jest.fn(async (url: string) => {
      await new Promise(r => setTimeout(r, 5));
      return ok(url);
    });
    const resolver = createPocketBaseUrlResolver({ candidates: ['https://fedora/pb'], probe });

    const [a, b, c] = await Promise.all([resolver.resolve(), resolver.resolve(), resolver.resolve()]);

    expect([a.url, b.url, c.url]).toEqual(['https://fedora/pb', 'https://fedora/pb', 'https://fedora/pb']);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('remembers a total failure briefly so back-to-back sync steps fail fast', async () => {
    let now = 0;
    const probe = jest.fn(async (url: string) => fail(url));
    const resolver = createPocketBaseUrlResolver({
      candidates: ['https://a', 'https://b'],
      probe,
      now: () => now,
      failureCooldownMs: 15_000,
    });

    const first = await resolver.resolve();
    expect(first.url).toBeNull();
    expect(first.results).toHaveLength(2);
    expect(probe).toHaveBeenCalledTimes(2);

    now += 10_000;
    const second = await resolver.resolve();
    expect(second).toMatchObject({ url: null, cached: true });
    expect(probe).toHaveBeenCalledTimes(2);

    // a manual action (e.g. the Pull button) can force a fresh probe
    await resolver.resolve({ fresh: true });
    expect(probe).toHaveBeenCalledTimes(4);
  });

  it('returns null with no candidates instead of hanging', async () => {
    const resolver = createPocketBaseUrlResolver({ candidates: [], probe: jest.fn() });
    await expect(resolver.resolve()).resolves.toMatchObject({ url: null, results: [] });
  });

  // Seen on web 2026-12-03: /pb answered in 66ms, but the bare host and the Vercel proxy kept
  // probing (and logging) for another 7s on every load and every manual Pull.
  const WEB = ['https://kaiba.vercel.app/api/proxy/pb', 'https://fedora/pb', 'https://fedora'];
  const hangsUntilCancelled = (url: string, signal: AbortSignal) =>
    new Promise<ProbeResult>(resolve => {
      signal.addEventListener('abort', () => resolve(fail(url, PROBE_CANCELLED)));
    });

  it('cancels the probes still running once one candidate is healthy', async () => {
    const signals: Record<string, AbortSignal> = {};
    const probe = jest.fn((url: string, signal: AbortSignal) => {
      signals[url] = signal;
      return url === 'https://fedora/pb' ? Promise.resolve(ok(url)) : hangsUntilCancelled(url, signal);
    });
    const resolver = createPocketBaseUrlResolver({ candidates: WEB, probe });

    const result = await resolver.resolve();

    expect(result.url).toBe('https://fedora/pb');
    expect(signals['https://kaiba.vercel.app/api/proxy/pb'].aborted).toBe(true);
    expect(signals['https://fedora'].aborted).toBe(true);
    expect(result.results.map(r => r.url)).toEqual(['https://fedora/pb']);
  });

  it('probes only the last healthy URL while it stays healthy, even on a manual refresh', async () => {
    let now = 0;
    const saved: Array<string | null> = [];
    const probe = jest.fn(async (url: string) => (url === 'https://fedora/pb' ? ok(url) : fail(url, 'TypeError: Failed to fetch')));
    const resolver = createPocketBaseUrlResolver({
      candidates: WEB,
      probe,
      now: () => now,
      loadPreferred: async () => 'https://fedora/pb',
      savePreferred: url => saved.push(url),
    });

    await resolver.resolve();
    now += 10 * 60_000; // cache expired
    await resolver.resolve();
    await resolver.resolve({ fresh: true }); // the Pull button

    expect(probe.mock.calls.map(c => c[0])).toEqual(['https://fedora/pb', 'https://fedora/pb', 'https://fedora/pb']);
    expect(saved).toEqual([]); // already the preferred URL
  });

  it('falls back to every other candidate when the last healthy URL fails, and remembers the new winner', async () => {
    const saved: Array<string | null> = [];
    const probe = jest.fn(async (url: string) => (url === 'https://fedora' ? ok(url) : fail(url)));
    const resolver = createPocketBaseUrlResolver({
      candidates: WEB,
      probe,
      loadPreferred: async () => 'https://fedora/pb',
      savePreferred: url => saved.push(url),
    });

    const result = await resolver.resolve();

    expect(result.url).toBe('https://fedora');
    expect(probe.mock.calls.map(c => c[0])).toEqual([
      'https://fedora/pb',
      'https://kaiba.vercel.app/api/proxy/pb',
      'https://fedora',
    ]);
    expect(saved).toEqual(['https://fedora']);
  });

  it('starts the other candidates if the last healthy URL is slow to answer', async () => {
    const probe = jest.fn((url: string, signal: AbortSignal) =>
      url === 'https://fedora' ? Promise.resolve(ok(url)) : hangsUntilCancelled(url, signal)
    );
    const resolver = createPocketBaseUrlResolver({
      candidates: WEB,
      probe,
      loadPreferred: async () => 'https://fedora/pb',
      preferredHeadStartMs: 10,
    });

    await expect(resolver.resolve()).resolves.toMatchObject({ url: 'https://fedora' });
  });

  it('ignores a remembered URL that is no longer a candidate', async () => {
    const probe = jest.fn(async (url: string) => ok(url));
    const resolver = createPocketBaseUrlResolver({
      candidates: ['https://fedora/pb'],
      probe,
      loadPreferred: async () => 'https://old-host',
    });

    await expect(resolver.resolve()).resolves.toMatchObject({ url: 'https://fedora/pb' });
    expect(probe.mock.calls.map(c => c[0])).toEqual(['https://fedora/pb']);
  });

  it('forgets the remembered URL on reset (a request to it failed), so the next resolve probes everything', async () => {
    const saved: Array<string | null> = [];
    const probe = jest.fn(async (url: string) => (url === 'https://fedora/pb' ? ok(url) : fail(url)));
    const resolver = createPocketBaseUrlResolver({
      candidates: WEB,
      probe,
      loadPreferred: async () => 'https://fedora/pb',
      savePreferred: url => saved.push(url),
    });

    await resolver.resolve();
    resolver.reset();
    await resolver.resolve();

    expect(saved).toEqual([null, 'https://fedora/pb']);
    expect(probe.mock.calls.map(c => c[0])).toEqual(['https://fedora/pb', ...WEB]);
  });
});

describe('probePocketBase cancellation', () => {
  it('stops without retrying when the caller cancels it', async () => {
    const ctrl = new AbortController();
    const fetchImpl = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('signal is aborted without reason');
            err.name = 'AbortError';
            reject(err);
          });
        })
    );
    const pending = probePocketBase('https://kaiba.vercel.app/api/proxy/pb', {
      fetchImpl,
      timeoutsMs: [5_000, 5_000],
      retryDelayMs: 0,
      signal: ctrl.signal,
    });
    ctrl.abort();

    await expect(pending).resolves.toMatchObject({ ok: false, reason: PROBE_CANCELLED });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not start when already cancelled', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const fetchImpl = jest.fn();
    await expect(
      probePocketBase('https://fedora/pb', { fetchImpl, signal: ctrl.signal })
    ).resolves.toMatchObject({ ok: false, reason: PROBE_CANCELLED });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('isHealthProbeUrl', () => {
  it('matches the PocketBase and proxy health checks only', () => {
    expect(isHealthProbeUrl('https://fedora.tail557534.ts.net/api/health')).toBe(true);
    expect(isHealthProbeUrl('https://fedora.tail557534.ts.net/pb/api/health')).toBe(true);
    expect(isHealthProbeUrl('https://kaiba.vercel.app/api/proxy/pb/health')).toBe(true);
    expect(isHealthProbeUrl('https://fedora.tail557534.ts.net/pb/api/collections/registry_snapshots/records')).toBe(false);
    expect(isHealthProbeUrl('https://example.com/healthy-recipes')).toBe(false);
  });
});
