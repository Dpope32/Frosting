// utils/ProxyServerManager.ts
import { Platform } from 'react-native';

const DEPLOYED_PROXY_BASE_URL = 'https://kaiba.vercel.app/api/proxy';

class ProxyServerManagerClass {
  private isServerRunning: boolean = false;
  private serverCheckPromise: Promise<boolean> | null = null;
  private lastCheckTime: number = 0;
  private readonly CHECK_INTERVAL = 60000; // 1 minute

  private constructor() {}

  private static instance: ProxyServerManagerClass;

  public static getInstance(): ProxyServerManagerClass {
    if (!ProxyServerManagerClass.instance) {
      ProxyServerManagerClass.instance = new ProxyServerManagerClass();
    }
    return ProxyServerManagerClass.instance;
  }

  public async isRunning(): Promise<boolean> {
    if (Platform.OS !== 'web') {
      return true;
    }

    const now = Date.now();
    if (now - this.lastCheckTime < this.CHECK_INTERVAL && this.isServerRunning) {
      return this.isServerRunning;
    }

    if (this.serverCheckPromise) {
      return this.serverCheckPromise;
    }

    this.serverCheckPromise = this.checkServerStatus();
    try {
      this.isServerRunning = await this.serverCheckPromise;
      this.lastCheckTime = now;
      return this.isServerRunning;
    } finally {
      this.serverCheckPromise = null;
    }
  }

  public async getApiUrl(endpoint: string, directUrl: string): Promise<string> {
    if (Platform.OS !== 'web') {
      return directUrl;
    }

    // Use Vercel API route in production
    if (process.env?.NODE_ENV === 'production') {
      // Change this to use the proper URL format for all endpoints
      // Instead of query parameters, use path segments
      return `/api/proxy/${endpoint}`;
    }

    const isRunning = await this.isRunning();
    if (isRunning) {
      return `http://localhost:3000/api/${endpoint}`;
    }
    // Browsers block direct calls to Yahoo etc. (no CORS headers), so without the local proxy
    // use the deployed one: it allows any origin, including the dev server on localhost.
    return `${DEPLOYED_PROXY_BASE_URL}/${endpoint}`;
  }

  private async checkServerStatus(): Promise<boolean> {
    try {
      const url = process.env?.NODE_ENV === 'production'
        ? '/api/proxy/ping'
        : 'http://localhost:3000/api/ping';
      
      const response = await fetch(url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(2000)
      });
      
      const isRunning = response.ok;
      if (isRunning) {
        console.info(
          '%c[ProxyServerManager] Proxy server detected! ✅',
          'background: #4CAF50; color: white; padding: 2px 4px; border-radius: 2px;'
        );
      } else {
        this.showServerNotRunningWarning();
      }
      return isRunning;
    } catch (error) {
      console.error('[ProxyServerManager] Error checking proxy server:', error);
      this.showServerNotRunningWarning();
      return false;
    }
  }

  private showServerNotRunningWarning() {
    if (Platform.OS === 'web') {
      console.warn(
        '%c[ProxyServerManager] Local proxy server not detected, using ' + DEPLOYED_PROXY_BASE_URL + ' ⚠️\n' +
        'To use a local proxy instead, start it with:\n' +
        '> npm run proxy',
        'background: #FFC107; color: black; padding: 2px 4px; border-radius: 2px;'
      );
    }
  }
}

const ProxyServerManager = ProxyServerManagerClass.getInstance();
export default ProxyServerManager;