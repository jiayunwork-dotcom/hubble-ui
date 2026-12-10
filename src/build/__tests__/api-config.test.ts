import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEV_API_BASE_GLOBAL_NAME,
  DEV_API_BASE_META_NAME,
  composeDevelopmentApiBase,
  createDevelopmentApiBootstrapTags,
  normalizeApiPath,
  parseDotenvFile,
} from '../../../scripts/dev-api-bootstrap.mjs';

const repoRoot = path.resolve(__dirname, '..', '..', '..');

/**
 * Regression tests for the API configuration leakage fix.
 *
 * The reported failure mode was: a fictional `API_HOST` placed in
 * `.env.production` (or a host/port/path change in `.env.development`) was
 * substituted into the compiled entry script by dotenv-webpack's
 * DefinePlugin replacement. In production the unreachable-looking development
 * branch survived minification because `Environment#isDev` is a runtime
 * getter, so the local hostname ended up in the published
 * `server/public/bundle.main.<hash>.js` (and a dev env change rewrote the
 * reusable unhashed `bundle.main.js` byte-for-byte).
 *
 * The fix keeps all API addresses out of the client bundle:
 *   - production resolves the API from the page `<base>` at runtime;
 *   - development embeds the `.env.development` address per homepage in
 *     `index.html` via `DevApiBootstrapPlugin`.
 */
describe('development API bootstrap helpers', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubble-api-env-'));

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parses KEY=VALUE files with comments, whitespace and quotes', () => {
    const envFile = path.join(tmpDir, '.env.development');
    fs.writeFileSync(
      envFile,
      [
        '# a comment',
        '',
        'API_SCHEMA = "http"',
        "API_HOST='dev-host.example.test'",
        'API_PORT=18091',
        'API_PATH=/hubble-api',
        'UNQUOTED=value',
      ].join('\n'),
    );

    expect(parseDotenvFile(envFile)).toEqual({
      API_SCHEMA: 'http',
      API_HOST: 'dev-host.example.test',
      API_PORT: '18091',
      API_PATH: '/hubble-api',
      UNQUOTED: 'value',
    });
  });

  it('returns an empty object for a missing env file', () => {
    expect(parseDotenvFile(path.join(tmpDir, 'does-not-exist.env'))).toEqual({});
  });

  it('normalizes the API path to a leading slash and defaults to /api', () => {
    expect(normalizeApiPath('/api')).toBe('/api');
    expect(normalizeApiPath('api')).toBe('/api');
    expect(normalizeApiPath('')).toBe('/api');
    expect(normalizeApiPath(undefined)).toBe('/api');
    expect(normalizeApiPath('/custom/path')).toBe('/custom/path');
  });

  it('composes the repository default development address', () => {
    expect(
      composeDevelopmentApiBase({
        API_SCHEMA: 'http',
        API_HOST: 'localhost',
        API_PORT: '8090',
        API_PATH: '/api',
      }),
    ).toBe('http://localhost:8090/api');
  });

  it('composes each development env set into its own absolute base URL', () => {
    expect(
      composeDevelopmentApiBase({
        API_SCHEMA: 'http',
        API_HOST: 'sec264-page-a.example.test',
        API_PORT: '8090',
        API_PATH: '/api',
      }),
    ).toBe('http://sec264-page-a.example.test:8090/api');

    expect(
      composeDevelopmentApiBase({
        API_SCHEMA: 'http',
        API_HOST: 'sec264-page-b.example.test',
        API_PORT: '19091',
        API_PATH: '/hubble-api',
      }),
    ).toBe('http://sec264-page-b.example.test:19091/hubble-api');
  });

  it('falls back to http/localhost/api when fields are absent', () => {
    expect(composeDevelopmentApiBase({})).toBe('http://localhost/api');
    expect(composeDevelopmentApiBase({ API_SCHEMA: 'https:' })).toBe('https://localhost/api');
  });

  it('emits a meta tag and a window bootstrap script carrying the URL', () => {
    const tags = createDevelopmentApiBootstrapTags('http://dev.example.test:8090/api');

    expect(tags).toContain(
      `<meta name="${DEV_API_BASE_META_NAME}" content="http://dev.example.test:8090/api" />`,
    );
    expect(tags).toContain(
      `window.${DEV_API_BASE_GLOBAL_NAME}="http://dev.example.test:8090/api";`,
    );
  });

  it('HTML-escapes attribute-breaking characters in the embedded URL', () => {
    const tags = createDevelopmentApiBootstrapTags('http://dev.example.test/api?"x=<y>&z');

    expect(tags).toContain('content="http://dev.example.test/api?&quot;x=&lt;y&gt;&amp;z"');
    // The JSON-encoded script keeps the raw URL safely inside a JS string.
    expect(tags).toContain(
      `window.${DEV_API_BASE_GLOBAL_NAME}="http://dev.example.test/api?\\"x=<y>&z";`,
    );
  });
});

describe('repository wiring for the API configuration fix', () => {
  const webpackConfig = fs.readFileSync(path.join(repoRoot, 'webpack.config.mjs'), 'utf8');
  const entrySource = fs.readFileSync(path.join(repoRoot, 'src', 'index.tsx'), 'utf8');
  const runtimeModule = fs.readFileSync(
    path.join(repoRoot, 'src', 'environment', 'api-url.ts'),
    'utf8',
  );
  const pluginSource = fs.readFileSync(
    path.join(repoRoot, 'scripts', 'dev-api-bootstrap.mjs'),
    'utf8',
  );

  it('webpack config uses the per-page development bootstrap plugin', () => {
    expect(webpackConfig).toContain("from './scripts/dev-api-bootstrap.mjs'");
    expect(webpackConfig).toContain('new DevApiBootstrapPlugin({');
    expect(webpackConfig).toContain("path.join(__dirname, '.env.development')");
  });

  it('only instantiates the bootstrap plugin in development builds', () => {
    const devSpreadMatch = webpackConfig.match(
      /\.\.\.\(isProduction\s*\?\s*\[\]\s*:\s*\[([\s\S]*?)\]\)/,
    );
    expect(devSpreadMatch).not.toBeNull();
    expect(devSpreadMatch?.[1]).toContain('new MirrorStaticSiteAssetsPlugin');
    expect(devSpreadMatch?.[1]).toContain('new DevApiBootstrapPlugin');

    // The plugin file itself only hooks HtmlWebpackPlugin beforeEmit.
    expect(pluginSource).toContain('beforeEmit.tap');
    expect(pluginSource).toContain(DEV_API_BASE_META_NAME);
  });

  it('no longer feeds .env files through dotenv-webpack DefinePlugin substitution', () => {
    expect(webpackConfig).not.toContain('dotenv-webpack');
    expect(webpackConfig).not.toContain('new Dotenv');
    // The old dynamic env-file selection (`path: `.env${...}`) is gone.
    expect(webpackConfig).not.toContain('`.env${');
    expect(webpackConfig).not.toMatch(/process\.env\.API_/);
  });

  it('the entry resolves the API through the runtime module and contains no build-time API env reads', () => {
    expect(entrySource).toContain("import { buildApiUrl } from '~/environment/api-url'");
    expect(entrySource).toContain('const apiUrl = buildApiUrl(env);');

    for (const removedToken of [
      'process.env.API_HOST',
      'process.env.API_SCHEMA',
      'process.env.API_PORT',
      'process.env.API_PATH',
    ]) {
      expect(entrySource).not.toContain(removedToken);
    }
  });

  it('the runtime module implements the strict same-origin trailing-slash base rule', () => {
    expect(runtimeModule).toContain('parsedBase.origin !== doc.location.origin');
    expect(runtimeModule).toContain("parsedBase.pathname.endsWith('/')");
    expect(runtimeModule).toContain("new URL('api/', parsedBase).href");
    expect(runtimeModule).toContain('`${doc.location.origin}/api/`');
    expect(runtimeModule).toContain(DEV_API_BASE_META_NAME);
  });

  it('keeps the single webpack entry pointing at src/index.tsx (no new entry)', () => {
    expect(webpackConfig).toContain("entry: path.resolve(__dirname, './src/index.tsx')");
    expect(webpackConfig).not.toMatch(/entry:\s*\{/);
  });

  it('keeps the existing watch:server and watch:client scripts unchanged', () => {
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts['watch:server']).toBe('servor ./server/public-dev index.html 8080');
    expect(packageJson.scripts['watch:client']).toBe('NODE_ENV=development webpack --progress');
  });
});
