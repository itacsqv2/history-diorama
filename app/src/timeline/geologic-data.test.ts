import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRESENT } from '@diorama/time';
import { describe, expect, it } from 'vitest';
import { GEOLOGIC_START, intervalSpan, parseGeologic } from './geologic';
import { ERA_BANDS } from './scale';

// `npm run data:fixtures` (run by verify before Vitest) writes the pipeline's output here (#199).
const FILE = join(import.meta.dirname, '..', '..', 'public', 'data', 'geologic-scale.json');
const doc = JSON.parse(readFileSync(FILE, 'utf8')) as { intervals: unknown[]; sources: { id: string; license: string }[]; icsVersion: string };
const intervals = parseGeologic(doc) ?? [];

describe('the published geologic scale', () => {
  it('is accepted by the app, with 171 intervals and the two sources', () => {
    expect(intervals).toHaveLength(171);
    expect(doc.icsVersion).toBe('v2026/06');
    expect(Object.fromEntries(doc.sources.map((s) => [s.id, s.license]))).toEqual({
      'src:ics-chart': 'LicenseRef-AllRightsReserved',
      'src:macrostrat-intervals': 'CC-BY-4.0',
    });
  });
  it('shares its boundaries with the era registry (the Precambrian ends and the Phanerozoic starts at 538.8 Ma)', () => {
    const find = (id: string) => intervals.find((i) => i.id === id)!;
    expect(PRESENT - find('gts:eon:phanerozoic').bAge * 1e6).toBe(ERA_BANDS.precambrian.end);
    expect(intervalSpan(find('gts:eon:proterozoic'))!.end).toBe(ERA_BANDS.precambrian.end);
    expect(PRESENT - find('gts:era:cenozoic').bAge * 1e6).toBe(ERA_BANDS.cenozoic.start);
  });
  it('starts its Hadean at the Cosmos end', () => {
    const hadean = intervals.find((i) => i.id === 'gts:eon:hadean')!;
    expect([hadean.bAge, hadean.tAge, hadean.color]).toEqual([4567, 4031, '#AE027E']);
    expect(intervalSpan(hadean)!.start).toBe(GEOLOGIC_START);
    expect(GEOLOGIC_START).toBe(ERA_BANDS.cosmos.end);
  });
});
