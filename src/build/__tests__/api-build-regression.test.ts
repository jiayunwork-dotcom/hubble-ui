import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { JSDOM } from 'jsdom';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const devOutputDir = path.join(repoRoot, 'server', 'public-dev');
const prodOutputDir = path.join(repoRoot, 'server', 'public');
const webpackEntry = path.join(repoRoot, 'node_modules', 'webpack', 'bin', 'webpack.js');
const prodEnvFile = path.join(repoRoot, '.env.production');

const unique = crypto.randomBytes(4).toString('hex');
const DEV_HOST_A = `sec264-reg-a-${unique}.example.test`;
const DEV_HOST_B = `sec264-reg-b-${unique}.example.test`;
const DEV_BASE_A = `http://${DEV_HOST_A}:8090/api`;
const DEV_BASE_B = `http://${DEV_HOST_B}:19091/hubble-api`;
const PROD_FICTIONAL_HOST = `sec264-prod-leak-${unique}.example.test`;

jest.setTimeout(300000);

/**
 * Runs one one-shot webpack compilation (`--no-watch`) with the given env
 * file. The config's `watch: true` is overridden by the CLI flag, so the
 * process exits after a single compile (the documented
 * `npm run watch:client -- --no-watch` path).
 */
function runWebpack(mode: 'development' | 'production', envFile?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: mode };
  if (envFile) {
    env.HUBBLE_DEV_ENV_FILE = envFile;
  }

  const result = spawnSync(process.execPath, [webpackEntry, '--no-watch'], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
    timeout: 180_000,
  });

  if (result.status !== 0) {
    throw new Error(
      [
        `webpack ${mode} build failed (status ${result.status}):`,
        result.stdout?.slice(-4000),
        result.stderr?.slice(-4000),
      ].join('\n'),
    );
  }

  return result.stdout + result.stderr;
}

function sha256(content: Buffer | string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/** Extracts the base64 inline source map appended by `devtool: inline-source-map`. */
function extractInlineSourceMap(bundleSource: string): Buffer {
  const match = bundleSource.match(/sourceMappingURL=data:application\/json[^,]*,(.*)$/s);
  if (!match) {
    throw new Error('entry bundle does not contain an inline source map');
  }
  return Buffer.from(match[1], 'base64');
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
      } else if (entry.isFile()) {
        out.push(absolute);
      }
    }
  };
  walk(dir);
  return out;
}

/**
 * Boots the REAL compiled entry bundle inside an isolated jsdom document built
 * from one saved development homepage, with network access recorded. Mirrors
 * the `npm run watch:server` two-homepage acceptance scenario without binding
 * a port: the HTML is the exact artifact the server serves.
 */
function launchPage(html: string, label: string) {
  const dom = new JSDOM(html, {
    url: 'http://127.0.0.1:8080/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const win = dom.window as unknown as Window & typeof globalThis & Record<string, any>;
  const requests: { url: string; method: string }[] = [];
  const logs: string[] = [];

  // Self-contained Request/Headers stubs installed in the jsdom realm. The
  // test worker's own global is Jest's jsdom environment, which (like a real
  // jsdom window) has no fetch/Request constructor; the bundle constructs
  // `new Headers()` / `new Request(...)` inside its request builder before
  // calling fetch, so these must exist on the evaluated window. The recorder
  // only needs the URL; the mock fetch never settles.
  class MockHeaders {
    private entries: Array<[string, string]> = [];
    append(name: string, value: string) {
      this.entries.push([name, value]);
    }
    set(name: string, value: string) {
      const idx = this.entries.findIndex(([key]) => key.toLowerCase() === name.toLowerCase());
      if (idx >= 0) this.entries[idx] = [name, value];
      else this.entries.push([name, value]);
    }
    get(name: string) {
      return this.entries.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? null;
    }
    has(name: string) {
      return this.entries.some(([key]) => key.toLowerCase() === name.toLowerCase());
    }
    forEach(callback: (value: string, key: string) => void) {
      for (const [key, value] of this.entries) callback(value, key);
    }
  }

  class MockRequest {
    url: string;
    method: string;
    headers: MockHeaders;
    signal?: unknown;
    constructor(
      input: string | { url: string },
      init: { method?: string; headers?: MockHeaders; signal?: unknown } = {},
    ) {
      this.url = typeof input === 'string' ? input : input.url;
      this.method = init.method || 'GET';
      this.headers = init.headers instanceof MockHeaders ? init.headers : new MockHeaders();
      this.signal = init.signal;
    }
  }

  win.Headers = MockHeaders as unknown as typeof Headers;
  win.Request = MockRequest as unknown as typeof Request;
  win.TextEncoder = globalThis.TextEncoder;
  win.TextDecoder = globalThis.TextDecoder;

  class NoopObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  win.ResizeObserver = NoopObserver as unknown as typeof ResizeObserver;
  win.IntersectionObserver = NoopObserver as unknown as typeof IntersectionObserver;
  win.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    }) as unknown as MediaQueryList;
  win.Element.prototype.scrollIntoView = () => {};

  win.fetch = ((input: MockRequest | string) => {
    const url = typeof input === 'string' ? input : input.url;
    requests.push({
      url,
      method: typeof input === 'object' && input?.method ? input.method : 'GET',
    });
    return new Promise<Response>(() => {});
  }) as unknown as typeof fetch;

  win.addEventListener('error', event => {
    logs.push(`[${label}] window error: ${(event as ErrorEvent).message}`);
  });

  // Execute the page's own inline bootstrap (our config script) in order.
  for (const script of Array.from(win.document.querySelectorAll('script:not([src])'))) {
    const code = script.textContent || '';
    if (!code.trim()) continue;
    try {
      win.eval(code);
    } catch (error) {
      logs.push(`[${label}] inline script error: ${(error as Error).message}`);
    }
  }

  return {
    dom,
    win,
    requests,
    logs,
    metaBase: win.document.querySelector('meta[name="hubble-api-base"]')?.getAttribute('content'),
    evalBundle(source: string) {
      try {
        win.eval(source);
      } catch (error) {
        logs.push(`[${label}] bundle eval threw: ${(error as Error).stack || error}`);
      }
    },
    async firstRequest(timeoutMs = 30_000) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (requests.length > 0) return requests[0];
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return null;
    },
    close() {
      try {
        dom.window.close();
      } catch {
        // already closed
      }
    },
  };
}

describe('development build API isolation', () => {
  const tempEnvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubble-dev-env-'));
  const envFileA = path.join(tempEnvDir, '.env.development.a');
  const envFileB = path.join(tempEnvDir, '.env.development.b');

  beforeAll(() => {
    fs.writeFileSync(
      envFileA,
      [`API_SCHEMA=http`, `API_HOST=${DEV_HOST_A}`, `API_PORT=8090`, `API_PATH=/api`, ''].join(
        '\n',
      ),
    );
    fs.writeFileSync(
      envFileB,
      [
        `API_SCHEMA=http`,
        `API_HOST=${DEV_HOST_B}`,
        `API_PORT=19091`,
        `API_PATH=/hubble-api`,
        '',
      ].join('\n'),
    );
  });

  afterAll(() => {
    fs.rmSync(tempEnvDir, { recursive: true, force: true });
  });

  it('emits byte-identical entry script and inline map for two API env sets, with per-page HTML config', async () => {
    runWebpack('development', envFileA);
    const bundleA = fs.readFileSync(path.join(devOutputDir, 'bundle.main.js'), 'utf8');
    const htmlA = fs.readFileSync(path.join(devOutputDir, 'index.html'), 'utf8');
    const mapA = extractInlineSourceMap(bundleA);
    const hashA = sha256(bundleA);
    const mapHashA = sha256(mapA);

    runWebpack('development', envFileB);
    const bundleB = fs.readFileSync(path.join(devOutputDir, 'bundle.main.js'), 'utf8');
    const htmlB = fs.readFileSync(path.join(devOutputDir, 'index.html'), 'utf8');
    const mapB = extractInlineSourceMap(bundleB);

    // The entry script and its embedded source map are byte-identical even
    // though host, port and path all changed.
    expect(sha256(bundleB)).toBe(hashA);
    expect(sha256(mapB)).toBe(mapHashA);
    expect(mapB.equals(mapA)).toBe(true);

    // The addresses live only in the per-page HTML bootstrap...
    expect(htmlA).toContain(`<meta name="hubble-api-base" content="${DEV_BASE_A}"`);
    expect(htmlA).toContain(`window.__HUBBLE_API_BASE__="${DEV_BASE_A}";`);
    expect(htmlB).toContain(`<meta name="hubble-api-base" content="${DEV_BASE_B}"`);
    expect(htmlB).toContain(`window.__HUBBLE_API_BASE__="${DEV_BASE_B}";`);
    // ...and never in the reusable entry script or its map.
    expect(bundleA).not.toContain(DEV_HOST_A);
    expect(bundleA).not.toContain(DEV_HOST_B);
    expect(bundleB).not.toContain(DEV_HOST_A);
    expect(bundleB).not.toContain(DEV_HOST_B);
    expect(mapA.toString('utf8')).not.toContain(DEV_HOST_A);
    expect(mapA.toString('utf8')).not.toContain(DEV_HOST_B);
    expect(mapB.toString('utf8')).not.toContain(DEV_HOST_A);
    expect(mapB.toString('utf8')).not.toContain(DEV_HOST_B);

    // Expose artifacts to the late-execution test via module-scoped state.
    savedArtifacts = { bundle: bundleB, htmlA, htmlB };
  });

  let savedArtifacts: { bundle: string; htmlA: string; htmlB: string } | null = null;

  it('routes each homepage first request to its own API even when page A script runs late', async () => {
    expect(savedArtifacts).not.toBeNull();
    const { bundle, htmlA, htmlB } = savedArtifacts!;

    // Both saved homepages exist as independent documents before either
    // script runs. The second homepage is "delivered" and executed first;
    // the first fetched page's bundle is evaluated only afterwards.
    const pageB = launchPage(htmlB, 'B');
    const pageA = launchPage(htmlA, 'A');

    try {
      expect(pageA.metaBase).toBe(DEV_BASE_A);
      expect(pageB.metaBase).toBe(DEV_BASE_B);

      pageB.evalBundle(bundle);
      const firstB = await pageB.firstRequest();
      if (!firstB) {
        throw new Error(`page B issued no request; logs: ${pageB.logs.join(' | ')}`);
      }
      expect(firstB.url.startsWith(`${DEV_BASE_B}/`)).toBe(true);

      // Late first execution of the originally fetched page A must still use
      // A's address, not the address of the newer page / shared bundle.
      pageA.evalBundle(bundle);
      const firstA = await pageA.firstRequest();
      if (!firstA) {
        throw new Error(`page A issued no request; logs: ${pageA.logs.join(' | ')}`);
      }
      expect(firstA.url.startsWith(`${DEV_BASE_A}/`)).toBe(true);

      // The very first request of each page is the protocol control stream
      // under that page's own API prefix.
      expect(firstA.url).toContain('/control-stream');
      expect(firstB.url).toContain('/control-stream');
    } finally {
      pageA.close();
      pageB.close();
    }
  });
});

describe('production build API leakage', () => {
  it('keeps a fictional API_HOST out of every published file including source maps', () => {
    const originalEnv = fs.readFileSync(prodEnvFile, 'utf8');
    try {
      fs.writeFileSync(prodEnvFile, `API_PATH=/api\nAPI_HOST=${PROD_FICTIONAL_HOST}\n`);

      runWebpack('production');

      const leaks: string[] = [];
      for (const file of walkFiles(prodOutputDir)) {
        const content = fs.readFileSync(file);
        if (content.includes(Buffer.from(PROD_FICTIONAL_HOST))) {
          leaks.push(path.relative(prodOutputDir, file));
        }
      }
      expect(leaks).toEqual([]);

      // The production homepage still ships the same-origin root <base>.
      const indexHtml = fs.readFileSync(path.join(prodOutputDir, 'index.html'), 'utf8');
      expect(indexHtml).toContain('<base href="/"/>');
      expect(indexHtml).not.toContain('hubble-api-base');
    } finally {
      fs.writeFileSync(prodEnvFile, originalEnv);
    }

    // The tracked env file is restored byte-for-byte.
    expect(fs.readFileSync(prodEnvFile, 'utf8')).toBe(originalEnv);
  });
});
