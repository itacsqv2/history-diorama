import { PRESENT } from '@diorama/time';
import { describe, expect, it, vi } from 'vitest';
import {
  bandJump,
  barVisible,
  formatAge,
  GEOLOGIC_END,
  GEOLOGIC_START,
  inkOn,
  intervalName,
  intervalSpan,
  jumpChangesView,
  layoutBands,
  layoutScale,
  loadGeologic,
  nameFits,
  parseGeologic,
  pickRank,
  type GeoInterval,
} from './geologic';
import { ERA_BANDS, MIN_BAND_PX } from './scale';

const iv = (id: string, name: string, rank: GeoInterval['rank'], bAge: number, tAge: number, color = '#336699'): GeoInterval => ({
  id,
  name,
  rank,
  bAge,
  tAge,
  color,
});
// Real boundaries (ICS v2026/06, as Macrostrat serves them) and the ICS Hadean.
const HADEAN = iv('gts:eon:hadean', 'Hadean', 'eon', 4567, 4031, '#AE027E');
const ARCHEAN = iv('gts:eon:archean', 'Archean', 'eon', 4031, 2500, '#FF3399');
const PROTEROZOIC = iv('gts:eon:proterozoic', 'Proterozoic', 'eon', 2500, 538.8, '#FF70B8');
const PHANEROZOIC = iv('gts:eon:phanerozoic', 'Phanerozoic', 'eon', 538.8, 0, '#9AD9DD');
const EONS = [HADEAN, ARCHEAN, PROTEROZOIC, PHANEROZOIC];
const CENOZOIC = iv('gts:era:cenozoic', 'Cenozoic', 'era', 66, 0, '#F2F91D');
const MESOZOIC = iv('gts:era:mesozoic', 'Mesozoic', 'era', 251.902, 66, '#67C5CA');
const PALEOZOIC = iv('gts:era:paleozoic', 'Paleozoic', 'era', 538.8, 251.902, '#99C08D');

describe('boundaries', () => {
  it('start the Hadean at the Cosmos end, not at 4567 Ma, so no date is in two ranges', () => {
    const s = intervalSpan(HADEAN)!;
    expect(s).toEqual({ start: ERA_BANDS.cosmos.end, end: PRESENT - 4031e6, clamped: true });
    expect(PRESENT - 4567e6).toBeLessThan(s.start);
  });
  it('meet the era registry: Precambrian ends and the Phanerozoic starts at 538.8 Ma', () => {
    expect(intervalSpan(PHANEROZOIC)!.start).toBe(ERA_BANDS.precambrian.end);
    expect(intervalSpan(PROTEROZOIC)!.end).toBe(ERA_BANDS.precambrian.end);
    expect(intervalSpan(CENOZOIC)!.start).toBe(ERA_BANDS.cenozoic.start);
  });
  it('are clamped at the start of History and dropped when nothing is inside', () => {
    expect(intervalSpan(PHANEROZOIC)!.end).toBe(GEOLOGIC_END);
    expect(intervalSpan(iv('x', 'x', 'age', 0.0042, 0))).toBeNull();
  });
  it('tile the eons without a gap or an overlap', () => {
    const spans = EONS.map((i) => intervalSpan(i)!);
    for (let k = 1; k < spans.length; k++) expect(spans[k]!.start).toBe(spans[k - 1]!.end);
    expect(spans[0]!.start).toBe(GEOLOGIC_START);
  });
});

describe('layout', () => {
  const start = ERA_BANDS.cosmos.start;
  const end = ERA_BANDS.history.end;
  it('draws the eons in order across the window, the Hadean first from the Cosmos end', () => {
    const bands = layoutBands(EONS, 'eon', start, end, 1000);
    expect(bands.map((b) => b.interval.id)).toEqual(EONS.map((i) => i.id));
    expect(bands[0]!.clamped).toBe(true);
    expect(bands[0]!.left).toBeCloseTo(((GEOLOGIC_START - start) / (end - start)) * 1000, 6);
    for (let k = 1; k < bands.length; k++) expect(bands[k]!.left).toBeCloseTo(bands[k - 1]!.right, 6);
  });
  it('clips to the bar and marks a band under the minimum size as no control', () => {
    const narrow = layoutBands([CENOZOIC], 'era', start, end, 1000);
    expect(narrow[0]!.right - narrow[0]!.left).toBeLessThan(MIN_BAND_PX);
    expect(narrow[0]!.interactive).toBe(false);
    const zoomed = layoutBands([CENOZOIC], 'era', PRESENT - 100e6, PRESENT - 50e6, 600);
    expect(zoomed[0]!.left).toBeGreaterThanOrEqual(0);
    expect(zoomed[0]!.right).toBeLessThanOrEqual(600);
    expect(zoomed[0]!.interactive).toBe(true);
  });
  it('returns nothing for no width, an empty window or other ranks', () => {
    expect(layoutBands(EONS, 'eon', start, end, 0)).toEqual([]);
    expect(layoutBands(EONS, 'eon', 5, 5, 500)).toEqual([]);
    expect(layoutBands(EONS, 'era', start, end, 500)).toEqual([]);
  });
});

describe('a stretch the finer rank does not cover', () => {
  it('keeps the Hadean, an eon with no era, beside the Eoarchean era', () => {
    const eoarchean = iv('gts:era:eoarchean', 'Eoarchean', 'era', 4031, 3600);
    const t = PRESENT - 4.3e9;
    const { rank, bands } = layoutScale([...EONS, eoarchean], t - 4e8, t + 4e8, 800);
    expect(rank).toBe('era');
    expect(bands.map((b) => b.interval.id)).toEqual(['gts:eon:hadean', 'gts:era:eoarchean']);
    expect(bands[0]!.clamped).toBe(true);
    expect(bands.some((b, k) => k > 0 && b.start < bands[k - 1]!.end)).toBe(false);
  });
});

describe('a coarse interval the finer rank covers in part', () => {
  it('fills only the uncovered middle, so no gap is left', () => {
    const era = iv('gts:era:x', 'X', 'era', 300, 100);
    const periods = [iv('gts:period:a', 'A', 'period', 300, 250), iv('gts:period:b', 'B', 'period', 200, 100)];
    const { rank, bands } = layoutScale([era, ...periods], PRESENT - 320e6, PRESENT - 80e6, 1200);
    expect(rank).toBe('period');
    expect(bands.map((b) => b.interval.id)).toEqual(['gts:period:a', 'gts:era:x', 'gts:period:b']);
    const gap = bands[1]!;
    expect([gap.start, gap.end]).toEqual([PRESENT - 250e6, PRESENT - 200e6]);
    for (let k = 1; k < bands.length; k++) expect(bands[k]!.left).toBeCloseTo(bands[k - 1]!.right, 6);
  });
});

describe('pickRank edges', () => {
  // 12 periods from 112 to 100 Ma, a window over exactly them, and one era over the same years.
  const periods = Array.from({ length: 12 }, (_, k) => iv(`gts:period:p${k}`, `P${k}`, 'period', 101 + k, 100 + k));
  const era = iv('gts:era:e', 'E', 'era', 112, 100);
  const start = PRESENT - 112e6;
  const end = PRESENT - 100e6;
  it('chooses a rank with exactly 12 intervals', () => {
    expect(pickRank([era, ...periods], start, end)).toBe('period');
  });
  it('moves to the next rank when a 13th interval overlaps the window by a millisecond-scale sliver', () => {
    const sliver = iv('gts:period:s', 'S', 'period', 100 + 0.001 / 1e6, 99);
    expect(pickRank([era, ...periods, sliver], start, end)).toBe('era');
  });
  it('does not count an interval that only touches the window', () => {
    const touching = iv('gts:period:t', 'T', 'period', 100, 99);
    expect(pickRank([era, ...periods, touching], start, end)).toBe('period');
  });
});

describe('rank and visibility', () => {
  const all = [...EONS, PALEOZOIC, MESOZOIC, CENOZOIC];
  it('picks the finest rank with at most 12 bands in the window', () => {
    expect(pickRank(all, ERA_BANDS.cosmos.start, ERA_BANDS.history.end)).toBe('era');
    expect(pickRank(EONS, ERA_BANDS.cosmos.start, ERA_BANDS.history.end)).toBe('eon');
  });
  it('is shown only while the window holds geologic time', () => {
    expect(barVisible(1400, 1600)).toBe(false);
    expect(barVisible(GEOLOGIC_END, GEOLOGIC_END + 100)).toBe(false);
    expect(barVisible(PRESENT - 100e6, PRESENT - 50e6)).toBe(true);
    expect(barVisible(ERA_BANDS.cosmos.start, ERA_BANDS.cosmos.end - 1)).toBe(false);
  });
  it('jumps to the middle of a band with a window a quarter wider', () => {
    const b = layoutBands([MESOZOIC], 'era', PRESENT - 600e6, PRESENT, 1000)[0]!;
    const { t, span } = bandJump(b);
    expect(t).toBeCloseTo((b.start + b.end) / 2, 3);
    expect(span).toBeCloseTo((b.end - b.start) * 1.25, 0);
  });
});

describe('names in a band', () => {
  it('needs 7 px a glyph and 5 px each side, so the longest names do not clip', () => {
    expect(nameFits(100, 'Paleoproterozoic')).toBe(false); // 16 glyphs: 122 px
    expect(nameFits(121, 'Paleoproterozoic')).toBe(false);
    expect(nameFits(122, 'Paleoproterozoic')).toBe(true);
    expect(nameFits(122, 'Paleoproterozoico')).toBe(false); // Italian, 17 glyphs
    expect(nameFits(129, 'Paleoproterozoico')).toBe(true);
  });
});

describe('a jump that changes nothing', () => {
  it('is told apart from one that moves the view', () => {
    const jump = { t: -5, span: 10 };
    expect(jumpChangesView(jump, { t: -5, span: 10 })).toBe(false);
    expect(jumpChangesView(jump, { t: -4, span: 10 })).toBe(true);
    expect(jumpChangesView(jump, { t: -5, span: 11 })).toBe(true);
  });
});

describe('labels (AC-34)', () => {
  it('writes Ga, Ma and ka with the language separator', () => {
    expect(formatAge(4567, 'en')).toBe('4.567 Ga');
    expect(formatAge(4567, 'it')).toBe('4,567 Ga');
    expect(formatAge(538.8, 'en')).toBe('538.8 Ma');
    expect(formatAge(538.8, 'it')).toBe('538,8 Ma');
    expect(formatAge(251.902, 'it')).toBe('251,902 Ma');
    expect(formatAge(0.0117, 'en')).toBe('11.7 ka');
    expect(formatAge(0.0117, 'it')).toBe('11,7 ka');
    expect(formatAge(0, 'en')).toBe('0 Ma');
    expect(formatAge(1000, 'en')).toBe('1 Ga');
    expect(formatAge(999.9995, 'en')).toBe('1 Ga'); // rounded before the unit is chosen
    expect(formatAge(999.9994, 'en')).toBe('999.999 Ma');
    expect(formatAge(0.9999995, 'it')).toBe('1 Ma');
  });
  it('names the Italian eons, eras and periods and keeps the source name for the rest', () => {
    expect(intervalName(PHANEROZOIC, 'it')).toBe('Fanerozoico');
    expect(intervalName(HADEAN, 'it')).toBe('Adeano');
    expect(intervalName(PHANEROZOIC, 'en')).toBe('Phanerozoic');
    expect(intervalName({ id: 'gts:age:fortunian', name: 'Fortunian' }, 'it')).toBe('Fortunian');
  });
  it('picks the ink with the higher contrast', () => {
    expect(inkOn('#AE027E')).toBe('#ffffff');
    expect(inkOn('#F2F91D')).toBe('#1a1a1a');
    expect(inkOn('#9AD9DD')).toBe('#1a1a1a');
  });
});

describe('the data', () => {
  const doc = { schemaVersion: 1, kind: 'GeologicScale', unit: 'Ma', intervals: EONS };
  it('accepts a valid scale', () => {
    expect(parseGeologic(doc)?.length).toBe(4);
  });
  it.each([
    ['another kind', { ...doc, kind: 'x' }],
    ['another unit', { ...doc, unit: 'ka' }],
    ['no intervals', { ...doc, intervals: [] }],
    ['a missing colour', { ...doc, intervals: [{ ...HADEAN, color: undefined }] }],
    ['a bad colour', { ...doc, intervals: [{ ...HADEAN, color: 'red' }] }],
    ['reversed ages', { ...doc, intervals: [{ ...HADEAN, bAge: 1, tAge: 2 }] }],
    ['a repeated id', { ...doc, intervals: [HADEAN, HADEAN] }],
    ['an unknown rank', { ...doc, intervals: [{ ...HADEAN, rank: 'sub' }] }],
    ['not an object', 'x'],
  ])('rejects %s', (_, bad) => {
    expect(parseGeologic(bad)).toBeNull();
  });
  it('loads nothing, with a warning, when the file fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await loadGeologic('/x', (async () => new Response('', { status: 404 })) as typeof fetch)).toEqual([]);
    expect(await loadGeologic('/x', (async () => new Response('{}')) as typeof fetch)).toEqual([]);
    expect(await loadGeologic('/x', (async () => new Response(JSON.stringify(doc))) as typeof fetch)).toHaveLength(4);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
