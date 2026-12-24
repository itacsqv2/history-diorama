import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import seoFiles from '../scripts/seo-files.mjs';
import thirdPartyLicences from '../scripts/third-party-licences.mjs';

/**
 * The timeline ends on 1 January of the year after the build. The app itself never reads the
 * clock (INV-2), so the year is fixed here, at build time, in Node.
 */
const AXIS_END_YEAR = new Date().getUTCFullYear() + 1;

// thirdPartyLicences writes third-party-licenses.txt from the modules the build bundled (issue #38),
// worker bundles included: its worker plugin records them.
const licences = thirdPartyLicences();

/**
 * `vite preview` serves the browser tests. Node closes an idle connection after 5 s, and a test that reuses it at that
 * moment fails with ECONNRESET (#356). Two minutes is longer than any pause inside a test. The build is not affected.
 */
const previewKeepAlive: Plugin = {
  name: 'diorama-preview-keep-alive',
  configurePreviewServer({ httpServer }) {
    if ('keepAliveTimeout' in httpServer) httpServer.keepAliveTimeout = 120_000;
  },
};

export default defineConfig({
  plugins: [react(), licences, seoFiles(), previewKeepAlive],
  define: { __AXIS_END_YEAR__: JSON.stringify(AXIS_END_YEAR) },
  // The lazy map chunk (MapLibre) is about 1.1 MB minified by design; the initial JS has its own
  // gzipped budget, checked by scripts/check-initial-js.mjs (design 3.9).
  build: { chunkSizeWarningLimit: 1200 },
  // The engine worker (#56) is an ES module worker, started with `{ type: 'module' }` (app/src/data/client.ts).
  worker: { format: 'es', plugins: () => [licences.api.worker()] },
});
