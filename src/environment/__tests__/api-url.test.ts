import { JSDOM } from 'jsdom';

import {
  DEV_API_BASE_GLOBAL_NAME,
  DEV_API_BASE_META_NAME,
  buildApiUrl,
  readEmbeddedDevelopmentApiBase,
  resolveDevelopmentApiBase,
  resolveProductionApiBase,
} from '../api-url';

/**
 * Regression tests for the runtime API-base policy introduced by the
 * API_HOST leakage fix.
 *
 * Production rule (see the task specification):
 *   - <base> same-origin AND its path ends with '/' -> resolve `api/`
 *     against that base directory;
 *   - missing <base>, cross-origin <base>, or a base path that does not end
 *     with '/' -> `${location.origin}/api/`.
 *
 * Development rule: the per-document bootstrap embedded in the generated
 * homepage (meta tag / window global) wins; no build-time env value is
 * compiled into the entry bundle.
 */
describe('resolveProductionApiBase', () => {
  const domFromHtml = (html: string, url = 'https://hubble.example.com/page') =>
    new JSDOM(`<!doctype html><html><head>${html}</head><body></body></html>`, { url });

  it('uses the site root api/ for the repository default <base href="/">', () => {
    const doc = domFromHtml('<base href="/" />').window.document;

    expect(resolveProductionApiBase(doc)).toBe('https://hubble.example.com/api/');
  });

  it('keeps api/ under a same-origin base directory whose path ends with /', () => {
    const doc = domFromHtml('<base href="/hubble-ui/" />').window.document;

    expect(resolveProductionApiBase(doc)).toBe('https://hubble.example.com/hubble-ui/api/');
  });

  it('accepts an absolute same-origin base with a trailing slash', () => {
    const doc = domFromHtml('<base href="https://hubble.example.com/deployed/" />').window.document;

    expect(resolveProductionApiBase(doc)).toBe('https://hubble.example.com/deployed/api/');
  });

  it('falls back to the site /api/ when there is no <base> element', () => {
    const doc = domFromHtml('').window.document;

    expect(doc.querySelector('base')).toBeNull();
    expect(resolveProductionApiBase(doc)).toBe('https://hubble.example.com/api/');
  });

  it('falls back to the site /api/ when <base> points at another origin', () => {
    const doc = domFromHtml('<base href="https://other-origin.example.test/some/dir/" />').window
      .document;

    expect(resolveProductionApiBase(doc)).toBe('https://hubble.example.com/api/');
  });

  it('falls back to the site /api/ when the same-origin base path has no trailing slash', () => {
    const doc = domFromHtml('<base href="/hubble" />').window.document;

    expect(resolveProductionApiBase(doc)).toBe('https://hubble.example.com/api/');
  });

  it('does not treat the last path segment as a directory when the slash is missing', () => {
    // Naive `new URL('api/', base.href)` would resolve this to
    // `/sub/api/`; the policy requires the root `/api/` instead.
    const doc = domFromHtml('<base href="/sub/hubble" />').window.document;

    expect(resolveProductionApiBase(doc)).toBe('https://hubble.example.com/api/');
  });

  it('handles a protocol-relative cross-origin base as cross-origin', () => {
    const doc = domFromHtml(
      '<base href="//cdn.example.test/hubble/" />',
      'https://hubble.example.com/',
    ).window.document;

    expect(resolveProductionApiBase(doc)).toBe('https://hubble.example.com/api/');
  });

  it('is selected by buildApiUrl for a non-dev environment', () => {
    const doc = domFromHtml('<base href="/prefixed/" />').window.document;

    expect(buildApiUrl({ isDev: false }, doc)).toBe('https://hubble.example.com/prefixed/api/');
  });
});

describe('resolveDevelopmentApiBase', () => {
  const devUrl = 'http://127.0.0.1:8080/';

  it('reads the API base from the embedded meta tag', () => {
    const apiBase = 'http://dev-api-a.example.test:8090/api';
    const doc = new JSDOM(
      `<!doctype html><html><head><meta name="${DEV_API_BASE_META_NAME}" content="${apiBase}" /></head></html>`,
      { url: devUrl },
    ).window.document;

    expect(readEmbeddedDevelopmentApiBase(doc)).toBe(apiBase);
    expect(resolveDevelopmentApiBase(doc)).toBe(apiBase);
  });

  it('falls back to the window bootstrap global when the meta tag is absent', () => {
    const dom = new JSDOM('<!doctype html><html><head></head></html>', { url: devUrl });
    dom.window[DEV_API_BASE_GLOBAL_NAME] = 'http://dev-api-b.example.test:19091/hubble-api';

    expect(readEmbeddedDevelopmentApiBase(dom.window.document)).toBe(
      'http://dev-api-b.example.test:19091/hubble-api',
    );
    expect(resolveDevelopmentApiBase(dom.window.document)).toBe(
      'http://dev-api-b.example.test:19091/hubble-api',
    );
  });

  it('prefers the meta tag over the window global', () => {
    const dom = new JSDOM(
      `<!doctype html><html><head><meta name="${DEV_API_BASE_META_NAME}" content="http://from-meta:8090/api" /></head></html>`,
      { url: devUrl },
    );
    dom.window[DEV_API_BASE_GLOBAL_NAME] = 'http://from-global:8090/api';

    expect(resolveDevelopmentApiBase(dom.window.document)).toBe('http://from-meta:8090/api');
  });

  it('derives a location-based default when no bootstrap is embedded', () => {
    const doc = new JSDOM('<!doctype html><html><head></head></html>', {
      url: 'http://localhost:8090/page',
    }).window.document;

    expect(resolveDevelopmentApiBase(doc)).toBe('http://localhost:8090/api');
  });

  it('is selected by buildApiUrl for a dev environment', () => {
    const apiBase = 'http://page-a.example.test:8090/api';
    const doc = new JSDOM(
      `<!doctype html><html><head><meta name="${DEV_API_BASE_META_NAME}" content="${apiBase}" /></head></html>`,
      { url: devUrl },
    ).window.document;

    expect(buildApiUrl({ isDev: true }, doc)).toBe(apiBase);
  });
});
