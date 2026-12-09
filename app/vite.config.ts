import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * The timeline ends on 1 January of the year after the build. The app itself never reads the
 * clock (INV-2), so the year is fixed here, at build time, in Node.
 */
const AXIS_END_YEAR = new Date().getUTCFullYear() + 1;

export default defineConfig({
  plugins: [react()],
  define: { __AXIS_END_YEAR__: JSON.stringify(AXIS_END_YEAR) },
});
