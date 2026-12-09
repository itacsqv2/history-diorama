import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'app/src/**/*.test.{ts,tsx}', 'app/test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/e2e/**', 'spike/**'],
  },
});
