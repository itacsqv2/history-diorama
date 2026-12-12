import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOMAIN_SHARE_PERCENT, MAX_MARKERS, REGION_SHARE_PERCENT, SpatiotemporalEngine, checkChunk, checkChunkIndex } from '@diorama/engine';
import type { HistoricalEvent } from '@diorama/schema';
import { describe, expect, it } from 'vitest';

// `npm run data:fixtures` (run by verify before Vitest) writes the pipeline's output here.
const DATA = join(import.meta.dirname, '..', 'public', 'data');

function read(path: string): unknown {
  const file = join(DATA, path);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is missing or not JSON: run \`npm run data:fixtures\` first`);
  }
}

/** The opening world view of a 1440 by 900 desktop at zoom 2, as the app queries it. */
const DESKTOP_WORLD = { span: 200, bbox: [-106.5625, -33.4247, 146.5625, 69.6599] as [number, number, number, number], zoom: 2 };

describe('world view balance on the fixture build (AC-27, #126)', () => {
  // Reading every chunk exceeded Vitest's 5 s default under load, so this test gets 30 s, as events-data does.
  it('keeps no region above 40% and no domain above 30% of the desktop world markers at 1500', () => {
    // Every chunk's events; the engine deduplicates the copies that chunks repeat.
    const events: HistoricalEvent[] = [];
    for (const entry of checkChunkIndex(read('events/index.json'))) events.push(...checkChunk(read(entry.path), entry));
    const { markers } = new SpatiotemporalEngine(events).query({ t: 1500, ...DESKTOP_WORLD });
    expect(markers).toHaveLength(MAX_MARKERS);
    const most = (key: 'region' | 'domain') => {
      const counts = new Map<string, number>();
      for (const m of markers) counts.set(m.event[key], (counts.get(m.event[key]) ?? 0) + 1);
      return Math.max(...counts.values());
    };
    expect(most('region')).toBeLessThanOrEqual(Math.floor((markers.length * REGION_SHARE_PERCENT) / 100));
    expect(most('domain')).toBeLessThanOrEqual(Math.floor((markers.length * DOMAIN_SHARE_PERCENT) / 100));
  }, 30_000);
});
