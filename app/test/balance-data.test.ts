import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOMAIN_SHARE_PERCENT, MAX_MARKERS, REGION_SHARE_PERCENT, SpatiotemporalEngine, checkChunk, checkChunkIndex } from '@diorama/engine';
import type { HistoricalEvent } from '@diorama/schema';
import { describe, expect, it } from 'vitest';
import { cellOf, cellsAcross, mercatorY } from '../../packages/engine/src/view';
import { servesFullData } from './full-data';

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
const YEARS = [1400, 1450, 1475, 1500, 1525, 1550, 1600];

const byRank = (a: HistoricalEvent, b: HistoricalEvent) =>
  b.relevance.score - a.relevance.score || a.precisionYears - b.precisionYears || (a.id < b.id ? -1 : 1);

const count = (events: readonly HistoricalEvent[], key: 'region' | 'domain') => {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e[key], (counts.get(e[key]) ?? 0) + 1);
  return counts;
};

describe('world view balance on the built data (AC-27, #126)', () => {
  // Reading every chunk exceeded Vitest's 5 s default under load, so this test gets 30 s, as events-data does.
  it('passes 40% per region or 30% per domain of the desktop world markers only when no other candidate is left', () => {
    // The chunks repeat an event that spans several of them.
    const events = new Map<string, HistoricalEvent>();
    for (const entry of checkChunkIndex(read('events/index.json'))) for (const e of checkChunk(read(entry.path), entry)) events.set(e.id, e);
    const engine = new SpatiotemporalEngine([...events.values()]);
    const { bbox: [west, south, east, north], span, zoom } = DESKTOP_WORLD;
    const cell = (e: HistoricalEvent) => {
      const [lon, lat] = (e.geometry as unknown as { coordinates: [number, number] }).coordinates;
      return cellOf(lon, mercatorY(lat), cellsAcross(zoom));
    };
    const met: number[] = [];
    for (const t of YEARS) {
      const { markers, focus } = engine.query({ t, ...DESKTOP_WORLD });
      const shown = markers.map((m) => m.event);
      expect(shown.length, `${t}`).toBeGreaterThanOrEqual(12);
      const regionCap = Math.floor((shown.length * REGION_SHARE_PERCENT) / 100);
      const domainCap = Math.floor((shown.length * DOMAIN_SHARE_PERCENT) / 100);
      const regions = count(shown, 'region');
      const domains = count(shown, 'domain');
      // The best disclosed event of every cell without a marker. Held events and repeated subjects (#347) are left to engine.test.ts.
      const taken = new Set(shown.map(cell));
      const best = new Map<number, HistoricalEvent>();
      for (const e of [...events.values()].sort(byRank)) {
        if (e.geometry.type !== 'Point' || e.minZoom > zoom || e.precisionYears > span / 2) continue;
        if (!(e.interval.start < focus.end && focus.start < (e.interval.end ?? Infinity))) continue;
        const [lon, lat] = e.geometry.coordinates as [number, number];
        if (lon < west || lon > east || lat < south || lat > north) continue;
        const c = cell(e);
        if (!taken.has(c) && !best.has(c)) best.set(c, e);
      }
      // The caps never cost a marker: fewer than 14 means no disclosed cell is left.
      if (shown.length < MAX_MARKERS && shown.every((e) => e.minZoom <= zoom)) expect(best.size, `cells left out at ${t}`).toBe(0);
      if (Math.max(...regions.values()) <= regionCap && Math.max(...domains.values()) <= domainCap) {
        met.push(t);
        continue;
      }
      // Over a cap: each event left out has a full region or domain.
      const left = [...best.values()].filter((e) => (regions.get(e.region) ?? 0) < regionCap && (domains.get(e.domain) ?? 0) < domainCap);
      expect(left.map((e) => e.id), `candidates left out at ${t}`).toEqual([]);
    }
    // On the fixtures only 1500 lacks candidates: the two cells left without a marker hold events of a full region or domain.
    if (!servesFullData(DATA)) expect(met).toEqual(YEARS.filter((t) => t !== 1500));
  }, 30_000);
});
