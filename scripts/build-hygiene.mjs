// Build-output hygiene policy shared by the webpack config and the Jest
// regression tests.
//
// The production site is published from `server/public` (the Dockerfile copies
// that directory into the nginx image as `/app`). Development builds write to a
// separate sibling directory so that development-only artifacts -- the
// unhashed `bundle.main.js` with its inline source map containing absolute
// checkout paths -- can never end up in the published site, regardless of the
// order in which the two builds are run.

import fs from 'node:fs';
import path from 'node:path';

/**
 * Directory of the production site. This is the directory the Docker image
 * ships and the only directory `npm run build` emits into.
 *
 * @param {string} repoRoot absolute path of the repository root
 * @returns {string}
 */
export function getProductionOutputDir(repoRoot) {
  return path.join(repoRoot, 'server', 'public');
}

/**
 * Directory of development builds served by `npm run watch:server` on port
 * 8080. It is a sibling of the production directory on purpose: it must not
 * live inside `server/public`, otherwise `COPY --from=stage1 /app/server/public /app`
 * (or a plain copy of the publish directory) would ship development files.
 *
 * @param {string} repoRoot absolute path of the repository root
 * @returns {string}
 */
export function getDevelopmentOutputDir(repoRoot) {
  return path.join(repoRoot, 'server', 'public-dev');
}

/**
 * Whether a path inside the production output directory is a repository-provided
 * static asset that must survive output cleaning.
 *
 * The repository keeps the site's icons tree (`server/public/icons`, including
 * the Blueprint icon fonts) and the favicons directly in the publish directory.
 * Webpack itself never emits these files, so cleaning must leave them alone.
 *
 * `relativePath` is the POSIX-style path relative to `output.path` that webpack
 * passes to `output.clean.keep` (for example `icons/logos/prometheus-logo.svg`
 * or `favicon.ico`).
 *
 * @param {string} relativePath
 * @returns {boolean}
 */
export function keepProductionStaticAsset(relativePath) {
  const normalized = relativePath.split(path.sep).join('/');
  return (
    normalized === 'icons' ||
    normalized.startsWith('icons/') ||
    normalized === 'favicon.ico' ||
    normalized.startsWith('favicon-')
  );
}

/**
 * `output.clean` options for the given build mode.
 *
 * Webpack 5.113 refuses to clean an output directory that lives inside the
 * compiler context unless an explicit `keep` option is configured (it emits an
 * `UnsafeOutputCleanWarning` and skips cleaning otherwise). Both modes therefore
 * supply a keep predicate:
 *
 * - production: keep the tracked static site assets, remove every build-generated
 *   file from previous compilations (stale hashed bundles/maps and, in a
 *   polluted checkout or Docker build context, development leftovers);
 * - development: the output directory is exclusive to webpack artifacts, so no
 *   file is kept.
 *
 * @param {boolean} isProduction
 * @returns {{ keep: (relativePath: string) => boolean }}
 */
export function createCleanOptions(isProduction) {
  return {
    keep: isProduction ? keepProductionStaticAsset : () => false,
  };
}

/**
 * Lists the repository-provided static site assets that live in the production
 * output directory: the whole `icons/` tree (logos, misc icons and the
 * Blueprint icon fonts) plus the favicon files at its root.
 *
 * Development builds mirror these files into the isolated development output
 * directory so that `npm run watch:server` serves the same runtime URLs the
 * application references (`icons/logos/...`, `icons/misc/...`,
 * `favicon-*.png`).
 *
 * @param {string} productionDir absolute path of `server/public`
 * @returns {string[]} sorted POSIX-style paths relative to `productionDir`
 */
export function listStaticSiteAssets(productionDir) {
  /** @type {string[]} */
  const assets = [];

  /**
   * @param {string} dir absolute directory to walk
   * @param {string} relativeDir POSIX-style path of `dir` relative to productionDir
   */
  const walk = (dir, relativeDir) => {
    /** @type {import('node:fs').Dirent[]} */
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const absolutePath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(absolutePath, relativePath);
      } else if (entry.isFile()) {
        assets.push(relativePath.split(path.sep).join('/'));
      }
    }
  };

  walk(path.join(productionDir, 'icons'), 'icons');

  /** @type {import('node:fs').Dirent[]} */
  let rootEntries = [];
  try {
    rootEntries = fs.readdirSync(productionDir, { withFileTypes: true });
  } catch {
    rootEntries = [];
  }
  for (const entry of rootEntries) {
    if (entry.isFile() && entry.name.startsWith('favicon')) {
      assets.push(entry.name);
    }
  }

  return assets.sort();
}

/**
 * Classifies a file (POSIX-style path relative to an output directory) as a
 * build-generated artifact of the webpack configuration. Used by regression
 * tests to describe the exact set of files that cleaning is expected to remove.
 *
 * @param {string} relativePath
 * @returns {boolean}
 */
export function isGeneratedBuildArtifact(relativePath) {
  const normalized = relativePath.split(path.sep).join('/');
  if (normalized === 'index.html') return true;
  if (normalized.endsWith('.map')) return true;
  if (normalized.endsWith('.LICENSE.txt')) return true;
  if (normalized.startsWith('static/media/')) return true;
  // Root bundles: bundle.[name].js / bundle.[name].[contenthash].js and the
  // matching CSS, plus the `[id].chunk.bundle.[name].[contenthash].css`
  // chunk filename pattern.
  return normalized.startsWith('bundle.') || normalized.includes('.chunk.bundle.');
}
