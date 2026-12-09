import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHANGES_URL, parseChangeYears } from '../src/timeline/changes';

// `npm run data:fixtures` (run by verify before Vitest) writes the pipeline's output here.
const PUBLIC = join(import.meta.dirname, '..', 'public');

describe('polities.changes.json from the pipeline (#6, design 3.5)', () => {
  it('is published where the timeline loader reads it, and the loader accepts it', () => {
    const path = join(PUBLIC, CHANGES_URL);
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      throw new Error(`${path} is missing: run \`npm run data:fixtures\` first`);
    }
    const data: unknown = JSON.parse(text);
    const years = parseChangeYears(data);
    expect(years).not.toBeNull();
    expect(years).toEqual(data);
    // The fixtures hold the polities valid in 1400 to 1600 (design 3.5), so ticks cover that span.
    expect(years!.length).toBeGreaterThan(50);
    expect(years![0]).toBeLessThanOrEqual(1400);
    expect(years!.at(-1)).toBeGreaterThan(1600);
  });
});
