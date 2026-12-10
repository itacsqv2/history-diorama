import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUDGET_BYTES, initialScripts, MAP_MARKERS, mapLeaks, measure } from '../../scripts/check-initial-js.mjs';

/** Design 3.9 "Initial JS": what `scripts/check-initial-js.mjs` counts, run by `npm run build` in verify. */
describe('initial JS budget check', () => {
  it('counts the entry script and module preloads, not stylesheets or lazy chunks', () => {
    const html = `<script type="module" crossorigin src="/assets/index-a.js"></script>
      <link rel="modulepreload" crossorigin href="/assets/shared-b.js">
      <link rel="stylesheet" href="/assets/index-c.css">`;
    expect(initialScripts(html)).toEqual(['/assets/index-a.js', '/assets/shared-b.js']);
  });

  it('measures gzip sizes and fails loudly when index.html loads nothing', () => {
    const dist = mkdtempSync(join(tmpdir(), 'diorama-initial-js-'));
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'assets', 'index-a.js'), 'x'.repeat(10_000));
    writeFileSync(join(dist, 'index.html'), '<script type="module" src="/assets/index-a.js"></script>');
    const { files, total } = measure(dist);
    expect(files).toHaveLength(1);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThan(BUDGET_BYTES);
    writeFileSync(join(dist, 'index.html'), '<p>no script</p>');
    expect(() => measure(dist)).toThrow('loads no script');
  });

  it('the budget is 450 KB', () => {
    expect(BUDGET_BYTES).toBe(450_000);
  });

  it('finds map code in an initial script, and not in a lazy chunk (issue #13)', () => {
    const dist = mkdtempSync(join(tmpdir(), 'diorama-initial-leak-'));
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'assets', 'index-a.js'), 'const panel = 1;');
    writeFileSync(join(dist, 'assets', 'MapView-b.js'), 'const id = "polity-fill@1500";');
    writeFileSync(join(dist, 'index.html'), '<script type="module" src="/assets/index-a.js"></script>');
    expect(mapLeaks(dist)).toEqual([]);
    writeFileSync(join(dist, 'assets', 'index-a.js'), 'const c = ["#c9a27e"], id = "polity-fill";');
    expect(mapLeaks(dist)).toEqual([
      { url: '/assets/index-a.js', marker: 'polity-fill' },
      { url: '/assets/index-a.js', marker: '#c9a27e' },
    ]);
  });

  it('looks for markers the map code and MapLibre still contain', () => {
    const at = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf-8');
    const source = at('../src/map/style.ts') + at('../src/map/palette.ts');
    for (const marker of MAP_MARKERS.filter((m) => m !== 'maplibregl')) expect(source, marker).toContain(marker);
    expect(at('../../node_modules/maplibre-gl/dist/maplibre-gl.mjs')).toContain('maplibregl');
  });
});
