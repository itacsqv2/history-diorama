import { describe, expect, it } from 'vitest';
import { PRESENT } from '@diorama/time';
import type { GeoInterval } from '../../timeline/geologic';
import { ladderAt } from './ladder';

/** #272: the geologic position of a date, from a small scale shaped like the published one. */

const iv = (id: string, rank: GeoInterval['rank'], bAge: number, tAge: number, name = id): GeoInterval => ({ id, name, rank, bAge, tAge, color: '#336699' });
const SCALE: GeoInterval[] = [
  iv('hadean', 'eon', 4567, 4031),
  iv('phanerozoic', 'eon', 538.8, 0),
  iv('paleozoic', 'era', 538.8, 251.9),
  iv('mesozoic', 'era', 251.9, 66),
  iv('cenozoic', 'era', 66, 0),
  iv('permian', 'period', 298.9, 251.9),
  iv('paleogene', 'period', 66, 23.03),
  iv('cretaceous', 'period', 145, 66),
  iv('quaternary', 'period', 2.58, 0),
  iv('guadalupian', 'epoch', 272.95, 259.5),
  iv('holocene', 'epoch', 0.0117, 0),
  iv('roadian', 'age', 272.95, 268.8),
];
const at = (ma: number) => PRESENT - ma * 1e6;
const ids = (ma: number, span = 1e6) => ladderAt(SCALE, at(ma), span).map((s) => s.interval.id);

describe('ladderAt', () => {
  it('lists one interval per rank, coarse to fine: Phanerozoic, Paleozoic, Permian, Guadalupian, Roadian at 270 Ma', () => {
    expect(ids(270)).toEqual(['phanerozoic', 'paleozoic', 'permian', 'guadalupian', 'roadian']);
  });

  it('leaves out a rank with no interval at the date: the Hadean has an eon and nothing finer', () => {
    expect(ids(4300)).toEqual(['hadean']);
    expect(ids(100)).toEqual(['phanerozoic', 'mesozoic', 'cretaceous']);
  });

  it('gives a boundary date to the younger interval, as the scale bar does: 66 Ma is the Paleogene, not the Cretaceous', () => {
    expect(ids(66)).toEqual(['phanerozoic', 'cenozoic', 'paleogene']);
    expect(ids(66.0001)).toEqual(['phanerozoic', 'mesozoic', 'cretaceous']);
  });

  it('holds the present in the youngest intervals and nothing before the first or after the last', () => {
    expect(ids(0)).toEqual(['phanerozoic', 'cenozoic', 'quaternary', 'holocene']);
    expect(ids(5000)).toEqual([]);
  });

  it('marks the rank the scale bar shows for the window, and only it', () => {
    const steps = ladderAt(SCALE, at(270), 1e6);
    expect(steps.filter((s) => s.zoomed).map((s) => s.interval.rank)).toEqual(['age']);
    // Over the Hadean alone the finest rank with an interval in the window is the eon.
    expect(ladderAt(SCALE, at(4300), 1e6).map((s) => [s.interval.rank, s.zoomed])).toEqual([['eon', true]]);
  });
});
