import fs from 'node:fs';
import path from 'node:path';
import * as url from 'node:url';
import webpack from 'webpack';

import { sassNodeModulesLoadPaths, sassSvgInlinerFactory } from '@blueprintjs/node-build-scripts';
import HtmlWebpackPlugin from 'html-webpack-plugin';
import MiniCssExtractPlugin from 'mini-css-extract-plugin';

import {
  createCleanOptions,
  getDevelopmentOutputDir,
  getProductionOutputDir,
  listStaticSiteAssets,
} from './scripts/build-hygiene.mjs';
import { DevApiBootstrapPlugin } from './scripts/dev-api-bootstrap.mjs';

const __dirname = url.fileURLToPath(new URL('.', import.meta.url));

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv.startsWith('prod');
const isDevelopment = nodeEnv.startsWith('dev');

// Production builds publish `server/public` (copied to `/app` by the
// Dockerfile). Development builds use a separate sibling directory so that
// development artifacts (unhashed bundles with absolute-path inline maps) can
// never be published, no matter which build ran last in the working tree.
const outputDir = isProduction
  ? getProductionOutputDir(__dirname)
  : getDevelopmentOutputDir(__dirname);

/**
 * Development-only plugin that mirrors the repository-provided static site
 * assets (`server/public/icons` and the favicons) into the isolated development
 * output directory.
 *
 * In production these files already live in `output.path` and the clean
 * keep-rule preserves them. The development output directory is separate and
 * starts empty, so without this mirror `npm run watch:server` would 404 the
 * runtime URLs the application references (`icons/logos/...`,
 * `icons/misc/...`, `favicon-*.png`).
 */
class MirrorStaticSiteAssetsPlugin {
  /**
   * @param {string} staticAssetsDir absolute path of the production publish
   * directory that contains the tracked static assets
   */
  constructor(staticAssetsDir) {
    this.staticAssetsDir = staticAssetsDir;
  }

  /**
   * @param {import('webpack').Compiler} compiler
   * @returns {void}
   */
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('MirrorStaticSiteAssetsPlugin', compilation => {
      compilation.hooks.processAssets.tap(
        {
          name: 'MirrorStaticSiteAssetsPlugin',
          stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONS,
        },
        () => {
          for (const relativePath of listStaticSiteAssets(this.staticAssetsDir)) {
            const content = fs.readFileSync(path.join(this.staticAssetsDir, relativePath));
            compilation.emitAsset(relativePath, new webpack.sources.RawSource(content));
          }
        },
      );
    });
  }
}

const sassfunctions = {
  /**
   * Sass function to inline a UI icon svg and change its path color.
   *
   * Usage:
   * svg-icon("16px/icon-name.svg", (path: (fill: $color)) )
   */
  'svg-icon($path, $selectors: null)': sassSvgInlinerFactory(
    path.join(__dirname, 'src/icons/blueprint'),
    {
      optimize: true,
      encodingFormat: 'uri',
    },
  ),
};

const stylesLoaders = ({ enableSass, enableModules }) => {
  const sassOpts = {
    modules: enableModules
      ? {
          mode: 'local',
          namedExport: false,
          localIdentName: '[name]_[local]_[hash:base64:5]',
          exportLocalsConvention: 'camelCase',
        }
      : false,
    importLoaders: 2,
    sourceMap: true,
    url: false,
  };

  const cssOpts = {
    modules: enableModules
      ? {
          mode: 'local',
          namedExport: false,
          localIdentName: '[name]_[local]_[hash:base64:5]',
          exportLocalsConvention: 'camelCase',
        }
      : false,
    importLoaders: 1,
    sourceMap: true,
    url: false,
  };

  return [
    {
      loader: MiniCssExtractPlugin.loader,
    },
    {
      loader: 'css-loader',
      options: enableSass ? sassOpts : cssOpts,
    },
  ].concat(
    enableSass
      ? [
          {
            loader: 'sass-loader',
            options: {
              sourceMap: true,
              sassOptions: {
                loadPaths: sassNodeModulesLoadPaths,
                functions: sassfunctions,
                silenceDeprecations: [
                  'import',
                  'legacy-js-api',
                  'global-builtin',
                  'color-functions',
                ],
                quietDeps: true,
              },
            },
          },
        ]
      : [],
  );
};

export default {
  target: 'web',
  entry: path.resolve(__dirname, './src/index.tsx'),
  mode: isProduction ? 'production' : 'development',
  watch: isDevelopment,
  devtool: isProduction ? 'source-map' : 'inline-source-map',
  output: {
    path: outputDir,
    // Remove artifacts from previous compilations before emitting. In
    // production this keeps the repository-provided static files
    // (`server/public/icons`, favicons) while deleting stale hashed bundles
    // and any development leftovers that may predate the build (e.g. files
    // carried into a Docker build context).
    clean: createCleanOptions(isProduction),
    filename: isProduction ? 'bundle.[name].[contenthash].js' : 'bundle.[name].js',
    devtoolModuleFilenameTemplate: isProduction ? undefined : '[absolute-resource-path]',
    assetModuleFilename: 'static/media/[name].[hash:8][ext][query]',
  },
  stats: {
    colors: true,
  },
  optimization: {
    minimizeOptions: {
      // The cilium chart nginx looks for the exact `<base href="/"/>` string to apply
      // hubble.ui.baseUrl, and webpack's html minimizer turns it into `<base href=/>`.
      html: false,
    },
  },
  resolve: {
    extensions: ['.tsx', '.ts', '.js', '.jsx', '.json', '.mjs'],
    alias: {
      '~backend': path.resolve(__dirname, './backend'),
      '~': path.resolve(__dirname, './src/'),
      '~e2e': path.resolve(__dirname, './src/testing/e2e/'),
    },
  },
  module: {
    rules: [
      {
        enforce: 'pre',
        test: /\.(js|jsx|mjs|ts|tsx)$/,
        loader: 'source-map-loader',
        include: path.resolve(__dirname, 'src'),
      },
      {
        test: /\.js$/,
        type: 'javascript/auto',
      },
      {
        test: /\.ts(x?)$/,
        exclude: /node_modules/,
        use: ['babel-loader'],
      },
      {
        test: /\.(bmp|gif|jpg|jpeg|png|woff|woff2|eot|ttf)$/,
        type: 'asset',
      },
      {
        test: /\.svg$/,
        exclude: /node_modules/,
        use: ['svg-react-loader'],
      },
      {
        test: /\.css$/,
        use: stylesLoaders({ enableSass: false, enableModules: false }),
      },
      {
        test: /.blueprint\.scss$/,
        use: stylesLoaders({ enableSass: true, enableModules: false }),
      },
      {
        test: /\.s[ac]ss$/,
        use: stylesLoaders({ enableSass: true, enableModules: true }),
        exclude: /.blueprint\.scss$/,
      },
    ],
  },
  plugins: [
    new webpack.DefinePlugin({
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV),
      'process.env.BLUEPRINT_NAMESPACE': JSON.stringify('bp6'),
    }),
    new MiniCssExtractPlugin({
      filename: 'bundle.[name].[contenthash].css',
      chunkFilename: '[id].chunk.bundle.[name].[contenthash].css',
    }),
    // NOTE: `.env.production` is deliberately NOT fed to a DefinePlugin-style
    // loader. Production API resolution is runtime-only (see
    // `src/environment/api-url.ts` and the `<base>` rule), so fictional
    // API_HOST values in `.env.production` can never be substituted into the
    // published bundles or source maps. Development API settings are embedded
    // per-page into `index.html` by the plugin below instead of the bundle.
    new HtmlWebpackPlugin({
      filename: path.resolve(outputDir, `index.html`),
      template: path.resolve(__dirname, `./src/index.html`),
      chunksSortMode: 'auto',
      minify: true,
    }),
    // The isolated development output directory needs the tracked static
    // site assets; production keeps them in `server/public` itself.
    ...(isProduction
      ? []
      : [
          new MirrorStaticSiteAssetsPlugin(getProductionOutputDir(__dirname)),
          new DevApiBootstrapPlugin({
            envFile: process.env.HUBBLE_DEV_ENV_FILE || path.join(__dirname, '.env.development'),
          }),
        ]),
  ],
};
