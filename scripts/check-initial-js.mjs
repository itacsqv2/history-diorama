#!/usr/bin/env node
/**
 * Initial JS budget (design 3.9): the JavaScript that `index.html` loads before anything else, gzipped,
 * must stay under 450 KB. That is every `<script src>` and `<link rel="modulepreload">` in the built
 * `index.html`. Chunks loaded later through `import()`, such as MapLibre's, do not count.
 *
 * It also fails when map code reaches those files (issue #13): MapLibre, the style and the palette
 * belong in the lazy `MapPanes` chunk. `MAP_MARKERS` are strings only that code contains;
 * `app/test/initial-js.test.ts` checks that they are still there.
 *
 * Usage: node scripts/check-initial-js.mjs [dist]   (default app/dist). Exits 1 over budget or on a leak.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const BUDGET_BYTES = 450_000;

/** Strings found only in map code: a style layer ID, the label font, the first palette tone, MapLibre itself. */
export const MAP_MARKERS = ['polity-fill', 'Inter SemiBold', '#c9a27e', 'maplibregl'];

/** `[{ url, marker }]` for each map marker in a JS file that `index.html` loads up front. */
export function mapLeaks(dist) {
  const html = readFileSync(join(dist, 'index.html'), 'utf-8');
  return initialScripts(html).flatMap((url) => {
    const text = readFileSync(join(dist, url.replace(/^\//, '')), 'utf-8');
    return MAP_MARKERS.filter((m) => text.includes(m)).map((marker) => ({ url, marker }));
  });
}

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
  const leaks = mapLeaks(dist);
  for (const l of leaks) console.error(`${l.url} contains map code ("${l.marker}"): it belongs in the lazy MapPanes chunk`);
  if (leaks.length > 0) process.exit(1);
  if (total > BUDGET_BYTES) {
    console.error(`${line}: OVER BUDGET`);
    process.exit(1);
  }
  console.log(line);
}
