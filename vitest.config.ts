import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tests use a fixed axis end so they do not change with the calendar (app/vite.config.ts sets the real one).
  define: { __AXIS_END_YEAR__: '2027' },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'app/src/**/*.test.{ts,tsx}', 'app/test/**/*.test.ts', 'scripts/**/*.test.ts', 'functions/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/e2e/**', 'spike/**'],
  },
});
