import { describe, expect, it } from 'vitest';
import type { LayerSpecification } from 'maplibre-gl';
import { NEUTRAL_FILL, POLITY_PALETTE } from './palette';
import { stipplePixels, STIPPLE_DOT, STIPPLE_PAPER } from './stipple';
import { baseStyle, fillColour, labelFilter, labelText, minLabelArea, polityLayers, POLITY_LAYERS, STIPPLE, timeFilter } from './style';

const ARCHIVE = { tiles: '/data/polities/era_1000_1500.pmtiles', labels: '/data/polities/era_1000_1500.labels.json', layer: 'polities' };

function allLayers(lang: 'en' | 'it' = 'en'): LayerSpecification[] {
  const { below, above } = polityLayers(ARCHIVE, 1450, lang);
  return [...baseStyle({}).layers, ...below, ...above];
}

/** Every `[op, ...]` sub-expression of a value, depth first. */
function expressions(value: unknown): unknown[][] {
  if (!Array.isArray(value)) return typeof value === 'object' && value !== null ? Object.values(value).flatMap(expressions) : [];
  return [value, ...value.flatMap(expressions)];
}

/** Evaluates the subset of filter expressions the polity layers use, at integer zoom `z`. */
function evaluate(expr: unknown, props: Record<string, number>, z: number): unknown {
  if (!Array.isArray(expr)) return expr;
  const [op, ...args] = expr as [string, ...unknown[]];
  const ev = (e: unknown) => evaluate(e, props, z);
  switch (op) {
    case 'get':
      return props[args[0] as string];
    case 'zoom':
      return z;
    case 'all':
      return args.every((a) => ev(a) === true);
    case '<=':
      return (ev(args[0]) as number) <= (ev(args[1]) as number);
    case '>':
      return (ev(args[0]) as number) > (ev(args[1]) as number);
    case '>=':
      return (ev(args[0]) as number) >= (ev(args[1]) as number);
    case '==':
      return ev(args[0]) === ev(args[1]);
    case 'step': {
      const input = ev(args[0]) as number;
      let out = args[1];
      for (let i = 2; i < args.length; i += 2) if (input >= (args[i] as number)) out = args[i + 1];
      return ev(out);
    }
    default:
      throw new Error(`unexpected operator ${op}`);
  }
}

describe('polity style (AC-10, INV-4): border changes never animate or morph', () => {
  it('turns every paint transition off for the whole style', () => {
    expect(baseStyle({}).transition).toEqual({ duration: 0, delay: 0 });
  });

  it('sets no per-property transition on any layer', () => {
    for (const layer of allLayers()) {
      const paint = ('paint' in layer ? layer.paint : {}) ?? {};
      const transitions = Object.entries(paint).filter(([k]) => k.endsWith('-transition'));
      expect(transitions, layer.id).toEqual([]);
    }
  });

  it('reads the polity years only in filters, never in paint or layout (no interpolation over time)', () => {
    for (const layer of allLayers()) {
      const styled = [('paint' in layer && layer.paint) || {}, ('layout' in layer && layer.layout) || {}];
      const years = expressions(styled).filter((e) => e[0] === 'get' && (e[1] === 'f' || e[1] === 't'));
      expect(years, layer.id).toEqual([]);
    }
  });

  it('keeps polygon opacity constant', () => {
    const fill = allLayers().find((l) => l.id === POLITY_LAYERS.fill)!;
    expect(fill.type === 'fill' && fill.paint?.['fill-opacity']).toBe(1);
  });
});

describe('time filter: exactly the rows valid in the year, f <= year < t (AC-4)', () => {
  const row = (f: number, t: number, agg = 0) => ({ f, t, agg, a: 1e9 });
  it.each([
    [row(1440, 1450), false],
    [row(1440, 1451), true],
    [row(1450, 1453), true],
    [row(1451, 1460), false],
  ])('row %j at 1450 -> %s', (props, valid) => {
    expect(evaluate(timeFilter(1450, 0), props, 3)).toBe(valid);
  });

  it('separates aggregates from polities', () => {
    expect(evaluate(timeFilter(1450, 0), row(1400, 1500, 1), 3)).toBe(false);
    expect(evaluate(timeFilter(1450, 1), row(1400, 1500, 1), 3)).toBe(true);
  });
});

describe('aggregates are a dashed outline only (D1)', () => {
  it('draws no fill and no label for aggregates', () => {
    const layers = allLayers();
    const agg = layers.find((l) => l.id === POLITY_LAYERS.agg)!;
    expect(agg.type).toBe('line');
    expect(agg.type === 'line' && agg.paint?.['line-dasharray']).toEqual([3, 2]);
    for (const id of [POLITY_LAYERS.fill, POLITY_LAYERS.line]) {
      const l = layers.find((x) => x.id === id)!;
      expect('filter' in l && evaluate(l.filter, { f: 1400, t: 1500, agg: 1, a: 1e9 }, 3), id).toBe(false);
    }
    expect(evaluate(labelFilter(1450), { f: 1400, t: 1500, agg: 1, a: 1e9 }, 3)).toBe(false);
  });
});

describe('labels', () => {
  it('use the Italian name when there is one, else Cliopatria name; English uses n (design 3.10)', () => {
    expect(labelText('it')).toEqual(['coalesce', ['get', 'n_it'], ['get', 'n']]);
    expect(labelText('en')).toEqual(['get', 'n']);
    const label = (lang: 'en' | 'it') => allLayers(lang).find((l) => l.id === POLITY_LAYERS.label)!;
    const italian = label('it');
    expect(italian.type === 'symbol' && (italian.layout as Record<string, unknown>)['text-field']).toEqual(labelText('it'));
  });

  it('are gated by area and zoom: a big polity is named at world zoom, a small one only when zoomed in', () => {
    const at = (a: number, z: number) => evaluate(labelFilter(1450), { f: 1400, t: 1500, agg: 0, a }, z);
    expect(at(3_000_000, 1)).toBe(true); // Ming-sized
    expect(at(20_000, 1)).toBe(false); // Duchy of Milan-sized
    expect(at(20_000, 5)).toBe(true);
    expect(at(167, 0)).toBe(false); // Himyarite Kingdom (design 3.6)
    expect(at(167, 8)).toBe(true);
    expect(at(1, 12)).toBe(true);
  });

  it('gate shrinks by 4 per zoom level', () => {
    expect(minLabelArea(1) / minLabelArea(2)).toBeCloseTo(4);
    expect(Math.round(minLabelArea(1))).toBe(2_450_570); // (40 px × 40,075 km / 1,024 px)²
  });

  it('keep the time rule in every zoom branch', () => {
    for (const z of [0, 1, 4, 7, 8, 12]) {
      expect(evaluate(labelFilter(1450), { f: 1451, t: 1500, agg: 0, a: 1e9 }, z), `z${z}`).toBe(false);
    }
  });
});

describe('colours (INV-6): slot c to the 12-slot palette', () => {
  const colourOf = (c: unknown) => {
    const [, , ...rest] = fillColour() as unknown[];
    for (let i = 0; i + 1 < rest.length; i += 2) if (rest[i] === c) return rest[i + 1];
    return rest.at(-1);
  };
  it('maps each slot 0..11 to a distinct palette tone', () => {
    expect(POLITY_PALETTE).toHaveLength(12);
    expect(new Set(POLITY_PALETTE).size).toBe(12);
    for (let c = 0; c < 12; c++) expect(colourOf(c)).toBe(POLITY_PALETTE[c]);
  });
  it('falls back to the neutral fill when c is missing or out of range', () => {
    expect(colourOf(undefined)).toBe(NEUTRAL_FILL);
    expect(colourOf(12)).toBe(NEUTRAL_FILL);
    expect(POLITY_PALETTE).not.toContain(NEUTRAL_FILL);
  });
});

describe('no polity recorded (AC-9, INV-3)', () => {
  it('draws all land with the stipple pattern, under the polities', () => {
    const layers = allLayers();
    const land = layers.find((l) => l.id === 'land-unrecorded')!;
    expect(land.type === 'fill' && land.paint?.['fill-pattern']).toBe(STIPPLE);
    expect(baseStyle({}).layers.indexOf(land)).toBeLessThan(baseStyle({}).layers.findIndex((l) => l.id === 'lakes'));
  });
  it('is paper with dots, not a plain fill', () => {
    const { width, height, data } = stipplePixels();
    const colours = new Set<string>();
    for (let i = 0; i < width * height; i++) colours.add(data.slice(i * 4, i * 4 + 3).join(','));
    expect(colours).toEqual(new Set([STIPPLE_PAPER.join(','), STIPPLE_DOT.join(',')]));
  });
});
