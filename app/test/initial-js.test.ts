import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUDGET_BYTES, initialScripts, measure } from '../../scripts/check-initial-js.mjs';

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
});
