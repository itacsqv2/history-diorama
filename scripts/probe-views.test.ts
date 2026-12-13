/** The probe step's measurement (#153, AC-11), on a small synthetic event set. The thresholds are tested in pytest. */
import { REGIONS, type Region, type RegionLookup } from '@diorama/schema';
import { SpatiotemporalEngine } from '@diorama/engine';
import { describe, expect, it } from 'vitest';
import { point } from '../packages/engine/src/fixtures';
import { measure, redact, type ProbeView } from './probe-views';

/** A grid in which every cell is `region`, so the centre's region is known whatever the centre. */
const gridOf = (region: Region): RegionLookup => ({ cells: new Uint8Array(720 * 360).fill(REGIONS.indexOf(region)) });

const world: ProbeView = { name: 'world-1500-flat', t: 1500, span: 200, bbox: [-180, -85, 180, 85], zoom: 2, cap: null, centre: [20, 30] };

function engine(): SpatiotemporalEngine {
  const europe = Array.from({ length: 10 }, (_, i) => point({ id: `eu${i}`, lon: 2 + i * 0.1, lat: 48.8, start: 1500, score: 0.9 - i * 0.01 }));
  const italian = { ...point({ id: 'ea', lon: 116.4, lat: 39.9, start: 1500, score: 0.5, region: 'east-asia', domain: 'art' }) };
  italian.title = { en: 'ea', it: 'ea' };
  return new SpatiotemporalEngine([
    ...europe, italian,
    point({ id: 'af', lon: 36.8, lat: -1.3, start: 1500, score: 0.1, region: 'sub-saharan-africa', domain: 'war' }),
    point({ id: 'late', lon: 2, lat: 48.8, start: 1900, score: 1 }),
  ]);
}

describe('probe-views measure (#153)', () => {
  it('counts the lists, the markers and the candidates of a region-mode world view', () => {
    const [m] = measure(engine(), gridOf('east-asia'), [world]);
    expect(m.region).toBe('east-asia');
    expect(m.here).toEqual({ rows: 1, byRegion: { 'east-asia': 1 }, domains: 1 });
    // Half-list cap: the best 5 of the 10 Europe events and the one Africa event.
    expect(m.meanwhile).toEqual({ rows: 6, byRegion: { europe: 5, 'sub-saharan-africa': 1 }, domains: 2 });
    expect(m.candidates).toEqual({
      europe: { count: 10, best: 0.9 }, 'east-asia': { count: 1, best: 0.5 }, 'sub-saharan-africa': { count: 1, best: 0.1 },
    });
    expect(m.markers.count).toBeGreaterThan(0);
    expect(Object.values(m.markers.byRegion).reduce((a, b) => a + b, 0)).toBe(m.markers.count);
    expect(m.italian.withItalian).toBe(1);
    expect(m.italian.shown).toBeGreaterThanOrEqual(7);
  });

  it('gives no region from zoom 3, where "here" is the view', () => {
    const view: ProbeView = { ...world, name: 'journey-3-italy', bbox: [0, 40, 20, 50], zoom: 5.6 };
    const [m] = measure(engine(), gridOf('east-asia'), [view]);
    expect(m.region).toBeNull();
    expect(m.here.byRegion).toEqual({ europe: 10 });
    expect(m.meanwhile.byRegion).toEqual({ 'east-asia': 1, 'sub-saharan-africa': 1 });
  });

  it('reads the centre region from the grid, and the candidates follow the date', () => {
    const [a, b] = measure(engine(), gridOf('europe'), [world, { ...world, name: 'world-1900-flat', t: 1900 }]);
    expect(a.region).toBe('europe');
    expect(b.candidates).toEqual({ europe: { count: 1, best: 1 } });
  });

  it('writes no record ID in its output', () => {
    const out = JSON.stringify(measure(engine(), gridOf('europe'), [world]));
    expect(out).not.toMatch(/wd:|noaa-eq:|cliopatria:|test:|Q[0-9]/);
  });

  it('replaces ID-shaped text in its error line', () => {
    expect(redact('events/x.json: wd:Q1#P571 has no title; test:eu0, Q42')).toBe('events/x.json: <id> has no title; <id> <id>');
  });
});
