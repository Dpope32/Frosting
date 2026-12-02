jest.mock('react-native', () => ({ Platform: { OS: 'web' } }));

// Dev web builds (NODE_ENV !== 'production') used to fall back to calling Yahoo directly when
// the local proxy on :3000 was not running. Browsers block that (Yahoo sends no CORS headers),
// so the Asset Tracker showed cached prices, 0.00% today and N/A for every return column.

type Manager = typeof import('@/utils/ProxyServerManager').default;

const loadManager = (): Manager => {
  let manager: Manager | undefined;
  jest.isolateModules(() => {
    manager = require('@/utils/ProxyServerManager').default;
  });
  return manager!;
};

const YAHOO_DIRECT = 'https://query1.finance.yahoo.com/v8/finance/chart/TSLA?interval=1d';
const originalFetch = global.fetch;

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('ProxyServerManager.getApiUrl on web (dev build)', () => {
  it('uses the deployed proxy when the local proxy is not running', async () => {
    global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as any;
    const manager = loadManager();

    await expect(manager.getApiUrl('yahoo-finance/TSLA', YAHOO_DIRECT))
      .resolves.toBe('https://kaiba.vercel.app/api/proxy/yahoo-finance/TSLA');
  });

  it('keeps the query string when falling back to the deployed proxy', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 404 })) as any;
    const manager = loadManager();

    await expect(manager.getApiUrl('yahoo-finance-history/TSLA?interval=1d&range=1y', YAHOO_DIRECT))
      .resolves.toBe('https://kaiba.vercel.app/api/proxy/yahoo-finance-history/TSLA?interval=1d&range=1y');
  });

  it('prefers the local proxy when it answers the ping', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200 })) as any;
    const manager = loadManager();

    await expect(manager.getApiUrl('yahoo-finance/TSLA', YAHOO_DIRECT))
      .resolves.toBe('http://localhost:3000/api/yahoo-finance/TSLA');
  });
});
