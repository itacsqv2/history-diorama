/**
 * Lets plain Node run the workspace TypeScript (#153): the packages import their own files without an
 * extension (`./view`), as the bundler resolution of `tsconfig.base.json` allows, and Node's ESM resolver
 * does not. This hook retries such a relative import with `.ts`. Node strips the types itself.
 * Use: `node --import ./scripts/ts-hooks.mjs <file.ts>`.
 */
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      const relative = specifier.startsWith('./') || specifier.startsWith('../');
      if (!relative || /\.[cm]?[jt]s$/.test(specifier) || error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});
