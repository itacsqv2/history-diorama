import { defineConfig, devices } from '@playwright/test';

/** Port of the preview server. Parallel worktrees set PW_PORT so their verify runs do not collide. */
const PORT = Number(process.env.PW_PORT ?? 4173);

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
  use: {
    baseURL: `http://localhost:${PORT}`,
    launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
    {
      name: 'desktop-gpu',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        launchOptions: { args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] },
      },
    },
  ],
  webServer: {
    command: `npm run build -w app && npm run preview -w app -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
