import { defineConfig, devices } from '@playwright/test';

/** Port of the preview server. Parallel worktrees set PW_PORT so their verify runs do not collide. */
const PORT = Number(process.env.PW_PORT ?? 4173);
/**
 * `PW_PAGES=1` runs the first server as the Cloudflare Pages Function of #274 (`wrangler pages dev` on the build, with
 * a local R2 bucket holding the build's `dist/data`) instead of `vite preview`, so the same specs prove the app against
 * `/data/*` served from R2 (TESTING.md, "Against the Pages Function"). Everything stays on this machine.
 */
const PAGES = process.env.PW_PAGES === '1';

/** Port of the static server that applies the vercel.json headers to the same build (issue #16). */
const STATIC_PORT = PORT + 10;
/**
 * The same build through the same static server with gzip, like the host: the first-map budget runs on it (issue #240).
 * Worktrees set PW_PORT 10 apart (the static server is PORT + 10), so this one sits 500 above: no two collide.
 */
const GZIP_PORT = PORT + 500;
/**
 * Offline (design 3.5): every host name except localhost fails to resolve, in every project, so a test
 * can never pass by reaching the network. `app/e2e/offline.spec.ts` proves it.
 */
const OFFLINE = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1';

/**
 * Three projects (TESTING.md):
 * - desktop and mobile render WebGL in software (SwiftShader): correctness, and a pessimistic perf floor;
 * - desktop-gpu uses the real GPU through ANGLE/D3D11: the project budgets are enforced on.
 */
export default defineConfig({
  testDir: './app/e2e',
  outputDir: './test-results',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  metadata: { staticUrl: `http://localhost:${STATIC_PORT}`, gzipUrl: `http://localhost:${GZIP_PORT}` },
  use: {
    baseURL: `http://localhost:${PORT}`,
    launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', OFFLINE] },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
    {
      name: 'desktop-gpu',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        launchOptions: { args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', OFFLINE] },
      },
    },
  ],
  webServer: [
    {
      command: PAGES
        ? `npm run build -w app && node scripts/pages-dev.mjs --port ${PORT}`
        : `npm run build -w app && npm run preview -w app -- --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      // Reads `app/dist` per request, so it serves the build above: tests start only after both servers answer.
      command: `node scripts/serve-static.mjs --root app/dist --port ${STATIC_PORT} --mount /data/test/=app/e2e/fixtures/`,
      url: `http://localhost:${STATIC_PORT}/data/test/range-test.pmtiles`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      command: `node scripts/serve-static.mjs --root app/dist --port ${GZIP_PORT} --gzip`,
      url: `http://localhost:${GZIP_PORT}/`,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
