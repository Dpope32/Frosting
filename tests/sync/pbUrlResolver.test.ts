import {
  createPocketBaseUrlResolver,
  expandCandidateUrls,
  healthUrlFor,
  isPocketBaseHealthBody,
  probePocketBase,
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
});
