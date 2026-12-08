import fs from 'node:fs';
import path from 'node:path';

import {
  createCleanOptions,
  getDevelopmentOutputDir,
  getProductionOutputDir,
  isGeneratedBuildArtifact,
  keepProductionStaticAsset,
  listStaticSiteAssets,
} from '../../../scripts/build-hygiene.mjs';

const repoRoot = path.resolve(__dirname, '..', '..', '..');

/**
 * Regression tests for the build-output isolation fix.
 *
 * The reported failure mode was: running `npm run watch:client -- --no-watch`
 * (development build) and then `npm run build` (production build) in the same
 * working directory left the development-only `bundle.main.js` (whose inline
 * source map embeds the absolute checkout path) inside `server/public`, the
 * directory the Dockerfile ships as `/app`. The fix isolates development
 * output in `server/public-dev` and makes the production build clean its
 * output directory while preserving the repository-provided static assets.
 */
describe('build output hygiene', () => {
  describe('output directories', () => {
    it('publishes the production site from server/public', () => {
      expect(getProductionOutputDir(repoRoot)).toBe(path.join(repoRoot, 'server', 'public'));
    });

    it('writes development builds to a sibling directory outside the publish root', () => {
      const productionDir = getProductionOutputDir(repoRoot);
      const developmentDir = getDevelopmentOutputDir(repoRoot);

      expect(developmentDir).toBe(path.join(repoRoot, 'server', 'public-dev'));
      // The dev directory must not be nested inside the directory that gets
      // copied into the release image.
      expect(developmentDir.startsWith(`${productionDir}${path.sep}`)).toBe(false);
      expect(path.dirname(developmentDir)).toBe(path.dirname(productionDir));
    });
  });

  describe('keepProductionStaticAsset', () => {
    it.each([
      'icons',
      'icons/misc/lightning.svg',
      'icons/logos/prometheus-logo.svg',
      'icons/logos/zookeeper-logo.png',
      'icons/blueprint/16px/arrow-bottom-left.svg',
      'icons/blueprint/20px/caret-down.svg',
      'icons/blueprint/blueprint-icons-16.ttf',
      'icons/blueprint/blueprint-icons-16.woff2',
      'favicon.ico',
      'favicon-16x16.png',
      'favicon-32x32.png',
    ])('keeps the repository static asset %s', relativePath => {
      expect(keepProductionStaticAsset(relativePath)).toBe(true);
    });

    it.each([
      'index.html',
      'bundle.main.js',
      'bundle.main.6553c10308e5b3432350.css',
      'bundle.main.4ea63783f6154fdaa6ae.js',
      'bundle.main.4ea63783f6154fdaa6ae.js.map',
      'bundle.main.4ea63783f6154fdaa6ae.js.LICENSE.txt',
      'bundle.main.44f4ea9820e4166042a8.css',
      'bundle.main.44f4ea9820e4166042a8.css.map',
      'bundle.blueprint-icons-16px-paths.js',
      'bundle.blueprint-icons-16px-paths.93cc406b3898d6c4b799.js.map',
      'bundle.blueprint-icons-all-paths.js',
      '123.chunk.bundle.main.abcdef0123456789.css',
      'static/media/logo.a1b2c3d4.png',
    ])('does not keep the build artifact %s', relativePath => {
      expect(keepProductionStaticAsset(relativePath)).toBe(false);
    });
  });

  describe('createCleanOptions', () => {
    it('cleans generated files but keeps static assets for production', () => {
      const { keep } = createCleanOptions(true);

      expect(keep('icons')).toBe(true);
      expect(keep('icons/logos/grafana-logo.svg')).toBe(true);
      expect(keep('favicon.ico')).toBe(true);

      // The exact development leftover from the reported scenario.
      expect(keep('bundle.main.js')).toBe(false);
      expect(keep('bundle.main.6553c10308e5b3432350.css')).toBe(false);
      expect(keep('index.html')).toBe(false);
      expect(keep('bundle.main.4ea63783f6154fdaa6ae.js.map')).toBe(false);
    });

    it('treats the exclusive development output directory as fully generated', () => {
      const { keep } = createCleanOptions(false);

      expect(keep('bundle.main.js')).toBe(false);
      expect(keep('bundle.main.js.map')).toBe(false);
      expect(keep('bundle.main.6553c10308e5b3432350.css')).toBe(false);
      expect(keep('index.html')).toBe(false);
    });
  });

  describe('isGeneratedBuildArtifact', () => {
    it('recognizes every file shape emitted by the webpack configuration', () => {
      expect(isGeneratedBuildArtifact('index.html')).toBe(true);
      expect(isGeneratedBuildArtifact('bundle.main.js')).toBe(true);
      expect(isGeneratedBuildArtifact('bundle.main.[contenthash].js')).toBe(true);
      expect(isGeneratedBuildArtifact('bundle.main.[contenthash].css')).toBe(true);
      expect(isGeneratedBuildArtifact('bundle.main.[contenthash].js.map')).toBe(true);
      expect(isGeneratedBuildArtifact('bundle.main.[contenthash].js.LICENSE.txt')).toBe(true);
      expect(isGeneratedBuildArtifact('[id].chunk.bundle.main.[hash].css')).toBe(true);
      expect(isGeneratedBuildArtifact('static/media/image.hash8.png')).toBe(true);

      expect(isGeneratedBuildArtifact('icons/logos/kubernetes-logo.svg')).toBe(false);
      expect(isGeneratedBuildArtifact('favicon.ico')).toBe(false);
    });
  });

  describe('listStaticSiteAssets', () => {
    const productionDir = getProductionOutputDir(repoRoot);
    const assets = listStaticSiteAssets(productionDir);

    it('mirrors the tracked icons tree and favicons only', () => {
      // The repository ships 983 files under server/public/icons and 3
      // favicon files at the root of server/public.
      expect(assets).toHaveLength(986);
      expect(assets).toContain('favicon.ico');
      expect(assets).toContain('favicon-16x16.png');
      expect(assets).toContain('favicon-32x32.png');
      expect(assets).toContain('icons/logos/prometheus-logo.svg');
      expect(assets).toContain('icons/logos/kubernetes-logo.svg');
      expect(assets).toContain('icons/misc/namespace-icon.svg');
      expect(assets).toContain('icons/blueprint/blueprint-icons-16.woff2');
    });

    it('returns POSIX paths that all survive the production clean keep-rule', () => {
      for (const asset of assets) {
        expect(asset.split(path.sep).join('/')).toBe(asset);
        expect(keepProductionStaticAsset(asset)).toBe(true);
        // Build outputs must never be mirrored as "static" assets.
        expect(isGeneratedBuildArtifact(asset)).toBe(false);
        expect(asset.startsWith('bundle.')).toBe(false);
        expect(asset).not.toBe('index.html');
      }
    });

    it('points at files that actually exist on disk', () => {
      for (const asset of assets) {
        expect(fs.existsSync(path.join(productionDir, asset))).toBe(true);
      }
    });
  });

  describe('the reported dev-then-prod polluted manifest', () => {
    // File list observed in server/public after running the one-shot
    // development build and then the production build with the old config.
    const pollutedManifest = [
      // production build output (this build)
      'index.html',
      'bundle.main.4ea63783f6154fdaa6ae.js',
      'bundle.main.4ea63783f6154fdaa6ae.js.map',
      'bundle.main.4ea63783f6154fdaa6ae.js.LICENSE.txt',
      'bundle.main.44f4ea9820e4166042a8.css',
      'bundle.main.44f4ea9820e4166042a8.css.map',
      'bundle.blueprint-icons-16px-paths.93cc406b3898d6c4b799.js',
      'bundle.blueprint-icons-16px-paths.93cc406b3898d6c4b799.js.map',
      'bundle.blueprint-icons-20px-paths.268f65592e51c179713.js',
      'bundle.blueprint-icons-20px-paths.268f65592e51c179713.js.map',
      // development build leftovers (the bug)
      'bundle.main.js',
      'bundle.main.6553c10308e5b3432350.css',
      'bundle.blueprint-icons-16px-paths.js',
      'bundle.blueprint-icons-20px-paths.js',
      'bundle.blueprint-icons-all-paths.js',
      'bundle.blueprint-icons-all-paths-loader.js',
      'bundle.blueprint-icons-split-paths-by-size-loader.js',
      // repository-provided static site files
      'favicon.ico',
      'favicon-16x16.png',
      'favicon-32x32.png',
      'icons/misc/lightning.svg',
      'icons/logos/prometheus-logo.svg',
      'icons/blueprint/16px/grid.svg',
      'icons/blueprint/blueprint-icons-16.ttf',
    ];

    it('classifies every development leftover as removable and every static file as kept', () => {
      const devLeftovers = pollutedManifest.filter(
        file =>
          file === 'bundle.main.js' ||
          file.startsWith('bundle.main.6553') ||
          /^bundle\.blueprint-icons-(16|20)px-paths\.js$/.test(file) ||
          file.startsWith('bundle.blueprint-icons-all-paths') ||
          file.startsWith('bundle.blueprint-icons-split-paths'),
      );

      expect(devLeftovers).toHaveLength(7);
      for (const leftover of devLeftovers) {
        expect(isGeneratedBuildArtifact(leftover)).toBe(true);
        expect(keepProductionStaticAsset(leftover)).toBe(false);
      }

      const staticFiles = pollutedManifest.filter(
        file => file.startsWith('favicon') || file.startsWith('icons/'),
      );
      expect(staticFiles.length).toBeGreaterThan(0);
      for (const staticFile of staticFiles) {
        expect(keepProductionStaticAsset(staticFile)).toBe(true);
      }
    });
  });

  describe('repository wiring', () => {
    it('webpack.config.mjs derives output directories and clean options from the helper', () => {
      const configSource = fs.readFileSync(path.join(repoRoot, 'webpack.config.mjs'), 'utf8');

      expect(configSource).toContain("from './scripts/build-hygiene.mjs'");
      expect(configSource).toContain('getProductionOutputDir(__dirname)');
      expect(configSource).toContain('getDevelopmentOutputDir(__dirname)');
      expect(configSource).toContain('createCleanOptions(isProduction)');
      // Development builds mirror the tracked static assets into public-dev.
      expect(configSource).toContain('listStaticSiteAssets');
      expect(configSource).toContain('MirrorStaticSiteAssetsPlugin');
      // The production publish directory must remain server/public.
      expect(getProductionOutputDir(repoRoot)).toContain(path.join('server', 'public'));
    });

    it('watch:server still serves the development homepage on port 8080 from the isolated dev directory', () => {
      const packageJson = JSON.parse(
        fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
      ) as { scripts: Record<string, string> };

      expect(packageJson.scripts['watch:server']).toBe(
        'servor ./server/public-dev index.html 8080',
      );
      expect(packageJson.scripts['watch:client']).toBe('NODE_ENV=development webpack --progress');
      // The production build entrypoint is unchanged.
      expect(packageJson.scripts.build).toBe('run-s check:types build:webpack');
      expect(packageJson.scripts['build:webpack']).toBe('NODE_ENV=production webpack');
    });
  });
});
