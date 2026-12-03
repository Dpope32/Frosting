// ===============================================
// File: sync/pbUrlResolver.ts
// Purpose: pick a reachable PocketBase base URL, fast.
// Notes:
// • A server only counts as PocketBase when /api/health returns 200 with PocketBase's
//   JSON body. A 404 from some other web server on the same host is NOT "alive"
//   (that used to point the client at the wrong server and 404 every request).
// • A bare https host (the Tailscale serve root) also gets a "<host>/pb" candidate,
//   because PocketBase is mounted there.
// • The last healthy URL is remembered (across launches) and probed on its own first.
//   The other candidates are only probed if it fails or is slow, so dead URLs are
//   not re-probed on every load and every manual Pull.
// • Otherwise candidates are probed in parallel; the first healthy one wins and the
//   probes still running are cancelled.
// • The winner is cached, and a total failure is remembered briefly, so the
//   back-to-back startup steps (pre-check, pull, push) don't each re-probe.
// • No React Native imports, so this stays unit-testable.
// ===============================================

export const DEFAULT_PB_PORT = 8090;
export const PB_MOUNT_PATH = '/pb';

export interface ProbeResult {
  url: string;
  ok: boolean;
  reason: string;
  ms: number;
}

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

const stripTrailingSlash = (url: string): string => url.replace(/\/+$/, '');

const withDefaultPort = (url: string, port: number): string => {
  const hasPort = /^[a-z]+:\/\/[^/]+:\d+/i.test(url);
  const isPlainHttp = url.startsWith('http://');
  return hasPort || !isPlainHttp ? url : url.replace(/^(http:\/\/[^/]+)/i, `$1:${port}`);
};

const isBareHttpsHost = (url: string): boolean => /^https:\/\/[^/]+$/i.test(url);

export const expandCandidateUrls = (
  raws: Array<string | undefined | null>,
  defaultPort: number = DEFAULT_PB_PORT
): string[] => {
  const out: string[] = [];
  for (const raw of raws) {
    if (!raw || !raw.trim()) continue;
    const url = withDefaultPort(stripTrailingSlash(raw.trim()), defaultPort);
    if (isBareHttpsHost(url)) out.push(`${url}${PB_MOUNT_PATH}`);
    out.push(url);
  }
  return out.filter((url, index) => out.indexOf(url) === index);
};

export const isProxyBaseUrl = (baseUrl: string): boolean => baseUrl.includes('/api/proxy/pb');

export const healthUrlFor = (baseUrl: string): string =>
  isProxyBaseUrl(baseUrl) ? `${baseUrl}/health` : `${baseUrl}/api/health`;

// Health checks are logged by the resolver itself (verbose), so generic fetch logging skips them.
export const isHealthProbeUrl = (url: string): boolean => {
  const path = url.split(/[?#]/)[0].replace(/\/+$/, '');
  return path.endsWith('/api/health') || path.endsWith('/api/proxy/pb/health');
};

export const isPocketBaseHealthBody = (body: unknown): boolean => {
  if (!body || typeof body !== 'object') return false;
  const b = body as Record<string, unknown>;
  return b.code === 200 && typeof b.message === 'string';
};

const describeFetchError = (err: unknown, timeoutMs: number): string => {
  if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
    return `timeout after ${timeoutMs}ms`;
  }
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// reason reported for a probe the caller cancelled because another candidate already won
export const PROBE_CANCELLED = 'cancelled';

export interface ProbeOptions {
  fetchImpl?: FetchImpl;
  // one entry per attempt; network errors/timeouts retry with the next value
  timeoutsMs?: number[];
  retryDelayMs?: number;
  headers?: Record<string, string>;
  // cancels the probe (no retry); it then resolves with reason PROBE_CANCELLED
  signal?: AbortSignal;
}

export const probePocketBase = async (baseUrl: string, options: ProbeOptions = {}): Promise<ProbeResult> => {
  const fetchImpl: FetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeouts = options.timeoutsMs && options.timeoutsMs.length > 0 ? options.timeoutsMs : [4000, 6000];
  const retryDelayMs = options.retryDelayMs ?? 400;
  const { signal } = options;
  const url = healthUrlFor(baseUrl);
  const startedAt = Date.now();
  const cancelled = (): ProbeResult => ({ url: baseUrl, ok: false, reason: PROBE_CANCELLED, ms: Date.now() - startedAt });
  let reason = 'not attempted';

  for (let attempt = 0; attempt < timeouts.length; attempt++) {
    if (signal?.aborted) return cancelled();
    const timeoutMs = timeouts[attempt];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const onCancel = () => ctrl.abort();
    signal?.addEventListener('abort', onCancel);
    try {
      const res = await fetchImpl(url, { method: 'GET', signal: ctrl.signal, headers: options.headers });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      if (res.status === 200 && isPocketBaseHealthBody(body)) {
        return { url: baseUrl, ok: true, reason: 'healthy', ms: Date.now() - startedAt };
      }
      // A definite answer from something that is not a healthy PocketBase: retrying won't help.
      const what = res.status === 200 ? 'unexpected body' : 'not PocketBase';
      return { url: baseUrl, ok: false, reason: `HTTP ${res.status} (${what})`, ms: Date.now() - startedAt };
    } catch (err) {
      if (signal?.aborted) return cancelled();
      reason = describeFetchError(err, timeoutMs);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onCancel);
    }
    if (attempt < timeouts.length - 1 && retryDelayMs > 0) await sleep(retryDelayMs);
  }
  return { url: baseUrl, ok: false, reason, ms: Date.now() - startedAt };
};

export interface ResolveResult {
  url: string | null;
  results: ProbeResult[];
  cached: boolean;
}

export interface ResolverOptions {
  candidates: string[];
  probe: (baseUrl: string, signal: AbortSignal) => Promise<ProbeResult>;
  now?: () => number;
  cacheTtlMs?: number;
  failureCooldownMs?: number;
  // The last healthy URL, kept across launches. It is probed alone first; the other
  // candidates start only if it fails or hasn't answered within preferredHeadStartMs.
  loadPreferred?: () => Promise<string | null | undefined>;
  savePreferred?: (url: string | null) => void;
  preferredHeadStartMs?: number;
}

export const createPocketBaseUrlResolver = ({
  candidates,
  probe,
  now = () => Date.now(),
  cacheTtlMs = 5 * 60_000,
  failureCooldownMs = 15_000,
  loadPreferred,
  savePreferred,
  preferredHeadStartMs = 1_500,
}: ResolverOptions) => {
  let cached: { url: string; at: number } | null = null;
  let lastFailure: { at: number; results: ProbeResult[] } | null = null;
  let inFlight: Promise<ResolveResult> | null = null;
  let preferred: string | null = null;
  let preferredLoaded = !loadPreferred;

  const getPreferred = async (): Promise<string | null> => {
    if (!preferredLoaded) {
      preferredLoaded = true;
      try {
        preferred = (await loadPreferred?.()) ?? null;
      } catch {
        preferred = null;
      }
    }
    return preferred && candidates.includes(preferred) ? preferred : null;
  };

  // `first` (if any) gets a head start; every other candidate starts when it fails or the
  // head start runs out. The first healthy answer wins and the probes still running are cancelled.
  const race = (first: string | null): Promise<ResolveResult> =>
    new Promise(resolve => {
      const rest = candidates.filter(c => c !== first);
      const results: ProbeResult[] = [];
      const running = new Map<string, AbortController>();
      let restStarted = false;
      let settled = false;
      let headStart: ReturnType<typeof setTimeout> | null = null;

      const finish = (url: string | null) => {
        settled = true;
        if (headStart) clearTimeout(headStart);
        running.forEach(ctrl => ctrl.abort());
        running.clear();
        if (url) {
          cached = { url, at: now() };
          lastFailure = null;
          if (url !== preferred) {
            preferred = url;
            savePreferred?.(url);
          }
        } else {
          lastFailure = { at: now(), results: [...results] };
        }
        resolve({ url, results: [...results], cached: false });
      };

      const start = (candidate: string) => {
        const ctrl = new AbortController();
        running.set(candidate, ctrl);
        Promise.resolve()
          .then(() => probe(candidate, ctrl.signal))
          .catch((err): ProbeResult => ({ url: candidate, ok: false, reason: String(err), ms: 0 }))
          .then(result => {
            running.delete(candidate);
            if (settled) return;
            results.push(result);
            if (result.ok) {
              finish(result.url);
              return;
            }
            startRest();
            if (!settled && running.size === 0) finish(null);
          });
      };

      const startRest = () => {
        if (restStarted) return;
        restStarted = true;
        if (headStart) clearTimeout(headStart);
        rest.forEach(start);
      };

      if (first) {
        start(first);
        headStart = setTimeout(startRest, preferredHeadStartMs);
      } else {
        startRest();
      }
    });

  const probeAll = async (): Promise<ResolveResult> => {
    if (candidates.length === 0) return { url: null, results: [], cached: false };
    return race(await getPreferred());
  };

  return {
    resolve({ fresh = false }: { fresh?: boolean } = {}): Promise<ResolveResult> {
      const t = now();
      if (!fresh) {
        if (cached && t - cached.at < cacheTtlMs) {
          return Promise.resolve({ url: cached.url, results: [], cached: true });
        }
        if (lastFailure && t - lastFailure.at < failureCooldownMs) {
          return Promise.resolve({ url: null, results: lastFailure.results, cached: true });
        }
        if (inFlight) return inFlight;
      }
      const run = probeAll().finally(() => {
        if (inFlight === run) inFlight = null;
      });
      inFlight = run;
      return run;
    },
    // A request to the chosen server failed at the network level: forget it, so the next
    // resolve probes every candidate again.
    reset(): void {
      cached = null;
      lastFailure = null;
      inFlight = null;
      preferredLoaded = true;
      if (preferred !== null) {
        preferred = null;
        savePreferred?.(null);
      }
    },
  };
};
