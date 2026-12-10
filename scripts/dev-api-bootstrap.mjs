// Build-time generation of the per-document development API bootstrap.
//
// The development entry script must stay byte-identical when only the API
// host/port/path in `.env.development` change (the unhashed
// `bundle.main.js` is reused by `npm run watch:server`). The API address is
// therefore NOT compiled into the bundle: this plugin reads `.env.development`
// and embeds the resolved base URL into that compilation's `index.html` as a
// `<meta name="hubble-api-base">` tag plus a tiny inline bootstrap that sets
// `window.__HUBBLE_API_BASE__`. The runtime reader lives in
// `src/environment/api-url.ts` and is covered by the same regression suite.
//
// Production builds never instantiate this plugin and never read
// `.env.production` for client substitution, so a fictional `API_HOST` in
// `.env.production` cannot reach `server/public` (neither the bundles nor
// their source maps).

import fs from 'node:fs';

import HtmlWebpackPlugin from 'html-webpack-plugin';

export const DEV_API_BASE_META_NAME = 'hubble-api-base';
export const DEV_API_BASE_GLOBAL_NAME = '__HUBBLE_API_BASE__';

/**
 * Parses a small dotenv-style file (`KEY=VALUE`, optional `#` comments and
 * matching surrounding quotes). Returns an empty object when the file does
 * not exist so callers can fall back to defaults.
 *
 * @param {string} filePath absolute path of the env file
 * @returns {Record<string, string>}
 */
export function parseDotenvFile(filePath) {
  /** @type {Record<string, string>} */
  const env = {};

  /** @type {string} */
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return env;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const equalsIndex = line.indexOf('=');
    if (equalsIndex === -1) {
      continue;
    }

    const key = line.slice(0, equalsIndex).trim();
    let value = line.slice(equalsIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }

    if (key) {
      env[key] = value;
    }
  }

  return env;
}

/**
 * Normalizes the configured API path to a leading-slash form, defaulting to
 * `/api` when unset.
 *
 * @param {string | undefined} apiPath
 * @returns {string}
 */
export function normalizeApiPath(apiPath) {
  const path = apiPath && apiPath.length > 0 ? apiPath : '/api';
  return path.startsWith('/') ? path : `/${path}`;
}

/**
 * Composes the development API base URL from `.env.development` fields using
 * the same shape the entry historically built from `process.env.API_*`:
 * `http://<host>[:<port>]/<path>` (no trailing slash; the HTTP client appends
 * the missing separator).
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function composeDevelopmentApiBase(env) {
  const schemaRaw = env.API_SCHEMA || 'http';
  const schema = schemaRaw.endsWith(':') ? schemaRaw : `${schemaRaw}:`;
  const hostname = env.API_HOST || 'localhost';
  const port = env.API_PORT || '';
  const apiPath = normalizeApiPath(env.API_PATH);

  return `${schema}//${hostname}${port ? `:${port}` : ''}${apiPath}`;
}

/**
 * Escapes a value for safe inclusion in a double-quoted HTML attribute.
 *
 * @param {string} value
 * @returns {string}
 */
function escapeHtmlAttribute(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Builds the inline bootstrap markup inserted into `<head>`.
 *
 * @param {string} apiBase
 * @returns {string}
 */
export function createDevelopmentApiBootstrapTags(apiBase) {
  const metaTag = `<meta name="${DEV_API_BASE_META_NAME}" content="${escapeHtmlAttribute(apiBase)}" />`;
  const globalScript = `<script>window.${DEV_API_BASE_GLOBAL_NAME}=${JSON.stringify(apiBase)};</script>`;
  return `${metaTag}${globalScript}`;
}

/**
 * Webpack plugin that embeds the development API base into the HtmlWebpackPlugin
 * homepage immediately before `</head>`. Tapping `beforeEmit` (after HTML
 * minification) keeps the injected bootstrap untouched by the HTML minimizer
 * and guarantees the tags are part of the emitted `index.html` on disk (and
 * therefore of every page `npm run watch:server` serves).
 */
export class DevApiBootstrapPlugin {
  /**
   * @param {{ envFile: string }} options
   */
  constructor({ envFile }) {
    this.envFile = envFile;
  }

  /**
   * @param {import('webpack').Compiler} compiler
   * @returns {void}
   */
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('DevApiBootstrapPlugin', compilation => {
      HtmlWebpackPlugin.getCompilationHooks(compilation).beforeEmit.tap(
        { name: 'DevApiBootstrapPlugin', stage: 0 },
        pluginArgs => {
          const apiBase = composeDevelopmentApiBase(parseDotenvFile(this.envFile));
          const bootstrapTags = createDevelopmentApiBootstrapTags(apiBase);

          if (!pluginArgs.html.includes(`name="${DEV_API_BASE_META_NAME}"`)) {
            pluginArgs.html = pluginArgs.html.replace('</head>', `${bootstrapTags}</head>`);
          }

          return pluginArgs;
        },
      );
    });
  }
}
