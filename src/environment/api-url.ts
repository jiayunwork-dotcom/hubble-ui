import type { Environment } from '~/environment';

/**
 * Per-document bootstrap contract used by development builds.
 *
 * `npm run watch:client` compiles the entry script once with the API settings
 * from `.env.development` and the `DevApiBootstrapPlugin` embeds the resolved
 * API base URL into that build's `index.html` (a `<meta>` tag plus a tiny
 * inline bootstrap). The entry script itself never contains the host, port or
 * path, so two development compilations that only differ in `.env.development`
 * emit byte-identical `bundle.main.js` (and inline source map), while every
 * served homepage keeps the API address that was current when *that* page was
 * generated. A homepage saved before a rebuild therefore still uses its own
 * address even if its script is first executed after a newer homepage has been
 * delivered.
 */
export const DEV_API_BASE_META_NAME = 'hubble-api-base';

export const DEV_API_BASE_GLOBAL_NAME = '__HUBBLE_API_BASE__';

/**
 * Production API base resolution.
 *
 * The published page ships `<base href="/" />` (and deployments may rewrite
 * it via the cilium/nginx base-url configuration). The API lives under
 * `api/` relative to the base directory exactly when:
 *
 *  - a `<base>` element is present and its resolved href is same-origin with
 *    the page, and
 *  - the base path ends with `/` (so `api/` resolves inside that directory).
 *
 * In every other case -- no `<base>`, a cross-origin base, or a base path
 * that does not end in `/` -- the API is served from the site root at
 * `/api/`.
 */
export function resolveProductionApiBase(doc: Document): string {
  const siteApiBase = `${doc.location.origin}/api/`;

  const base = doc.querySelector('base');
  const baseHref = base?.href || base?.getAttribute('href') || null;
  if (!baseHref) {
    return siteApiBase;
  }

  let parsedBase: URL;
  try {
    parsedBase = new URL(baseHref);
  } catch {
    return siteApiBase;
  }

  if (parsedBase.origin !== doc.location.origin) {
    return siteApiBase;
  }

  if (!parsedBase.pathname.endsWith('/')) {
    return siteApiBase;
  }

  try {
    return new URL('api/', parsedBase).href;
  } catch {
    return siteApiBase;
  }
}

/**
 * Reads the API base URL embedded in a development homepage.
 *
 * The `<meta>` tag is the primary source because it is part of the parsed
 * document and does not depend on inline-script execution order. The
 * `window` global is the equivalent bootstrap for environments that execute
 * the page's inline script.
 */
export function readEmbeddedDevelopmentApiBase(doc: Document): string | null {
  const meta = doc.querySelector(`meta[name="${DEV_API_BASE_META_NAME}"]`);
  const metaContent = meta?.getAttribute('content')?.trim();
  if (metaContent) {
    return metaContent;
  }

  const bootstrapWindow = doc.defaultView as (Window & Record<string, unknown>) | null;
  const globalValue = bootstrapWindow?.[DEV_API_BASE_GLOBAL_NAME];
  if (typeof globalValue === 'string' && globalValue.trim().length > 0) {
    return globalValue.trim();
  }

  return null;
}

/**
 * Development API base resolution for a page that carries the build bootstrap.
 * When the bootstrap is missing (for example a bare bundle evaluated outside
 * a generated homepage), derive the base from the page location. Build-time
 * `.env.development` values are never compiled into the client bundle.
 */
export function resolveDevelopmentApiBase(doc: Document): string {
  const embedded = readEmbeddedDevelopmentApiBase(doc);
  if (embedded) {
    return embedded;
  }

  const { protocol, hostname, port } = doc.location;
  const schema = protocol.endsWith(':') ? protocol : `${protocol}:`;
  const portPart = port ? `:${port}` : '';
  return `${schema}//${hostname}${portPart}/api`;
}

/**
 * Resolves the API base URL for the running page. `env.isDev` selects the
 * development bootstrap path; production always applies the `<base>` rule.
 */
export function buildApiUrl(env: Pick<Environment, 'isDev'>, doc: Document = document): string {
  return env.isDev ? resolveDevelopmentApiBase(doc) : resolveProductionApiBase(doc);
}
