#!/usr/bin/env node
/**
 * Initial JS budget (design 3.9): the JavaScript that `index.html` loads before anything else, gzipped,
 * must stay under 450 KB. That is every `<script src>` and `<link rel="modulepreload">` in the built
 * `index.html`. Chunks loaded later through `import()`, such as MapLibre's, do not count.
 *
 * Usage: node scripts/check-initial-js.mjs [dist]   (default app/dist). Exits 1 over budget.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const BUDGET_BYTES = 450_000;

/** Paths, relative to the site root, of the JS files `html` loads up front. */
export function initialScripts(html) {
  const urls = new Set();
  for (const tag of html.match(/<(script|link)\b[^>]*>/g) ?? []) {
    const isScript = tag.startsWith('<script');
    if (!isScript && !/\brel=["']modulepreload["']/.test(tag)) continue;
    const url = /\b(?:src|href)=["']([^"']+)["']/.exec(tag)?.[1];
    if (url && url.endsWith('.js')) urls.add(url);
  }
  return [...urls];
}

/** `{ files: [{ url, gzip }], total }` for the build in `dist`. */
export function measure(dist) {
  const html = readFileSync(join(dist, 'index.html'), 'utf-8');
  const files = initialScripts(html).map((url) => {
    if (/^(https?:)?\/\//.test(url)) throw new Error(`index.html loads a script from another origin: ${url}`);
    return { url, gzip: gzipSync(readFileSync(join(dist, url.replace(/^\//, '')))).length };
  });
  if (files.length === 0) throw new Error('index.html loads no script: the scan is broken');
  return { files, total: files.reduce((sum, f) => sum + f.gzip, 0) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2] ?? 'app/dist';
  const { files, total } = measure(dist);
  for (const f of files) console.log(`  ${f.url}: ${(f.gzip / 1000).toFixed(1)} KB gzip`);
  const line = `initial JS: ${(total / 1000).toFixed(1)} KB gzip of ${BUDGET_BYTES / 1000} KB budget (design 3.9)`;
  if (total > BUDGET_BYTES) {
    console.error(`${line}: OVER BUDGET`);
    process.exit(1);
  }
  console.log(line);
}
