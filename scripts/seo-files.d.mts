// Types for scripts/seo-files.mjs, so app/vite.config.ts and the tests can import it.
import type { Plugin } from 'vite';

export function siteRoot(value?: string): string | undefined;
export function sitemapXml(root: string): string;
export function robotsTxt(root?: string): string;
export default function seoFiles(env?: Record<string, string | undefined>): Plugin;
