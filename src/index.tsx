import React from 'react';
import { createRoot } from 'react-dom/client';

import { Environment } from '~/environment';
import { buildApiUrl } from '~/environment/api-url';
import { Store } from '~/store';
import { DataLayer } from '~/data-layer';
import { Router, RouterProvider } from '~/router';
import { UILayer } from '~/ui-layer';
import { Application, ApplicationProvider } from '~/application';

import './blueprint.scss';
import './index.scss';

declare global {
  interface Window {
    debugTools: any;
  }
}

const run = async () => {
  const env = Environment.new();
  const store = new Store();

  // Production derives the API base from the page `<base>` (same-origin with
  // a trailing-slash path keeps `api/` under that directory; otherwise the
  // site root `/api/` is used). Development reads the per-document bootstrap
  // that the build embedded into this homepage, so the entry bundle stays
  // independent of `.env.development` and reusable across recompilations.
  const apiUrl = buildApiUrl(env);
  const dataLayer = DataLayer.new({
    store,
    customProtocolBaseURL: apiUrl,
    customProtocolRequestTimeout: 3000,
    customProtocolMessagesInJSON: env.isDev,
    customProtocolCORSEnabled: true,
  });

  const router = new Router(dataLayer);

  const uiLayer = UILayer.new({
    router,
    store,
    dataLayer,
    isCSSVarsInjectionEnabled: true,
  });

  const renderFn = (targetElem: Element, app: Application) => {
    const root = createRoot(targetElem);

    // NOTE: Use RouterProvider here not to create dependency cycle:
    // Application -> Router -> <Our app component> -> useApplication
    root.render(
      <ApplicationProvider app={app}>
        <RouterProvider router={app.router} />
      </ApplicationProvider>,
    );
  };

  const app = new Application(env, router, store, dataLayer, uiLayer, renderFn);

  app
    .onBeforeMount(() => {
      uiLayer.onBeforeMount();
    })
    .onMounted(app => {
      app.uiLayer.onMounted();
    })
    .mount('#app');
};

// TODO: run() if only we are running not as library
run();
