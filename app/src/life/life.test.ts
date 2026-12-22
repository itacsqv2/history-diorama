import { PRESENT } from '@diorama/time';
import { describe, expect, it } from 'vitest';
import type { GeoInterval } from '../timeline/geologic';
import { eventName, eventsAround, eventYear, firstsIn, layoutTicks, loadLife, parseLife, stageAt, tickJump, TICK_PX, type Extinction, type Life } from './life';

const doc = (over: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  kind: 'FirstAppearances',
  appearances: [
    { id: 'txn:1', name: 'Trilobita', rank: 'class', firstMaxMa: 521, firstMinMa: 514.5, stageId: 'gts:age:stage-3', place: { collection: '1', rangeMa: [521, 514.5], slices: [[520, 1, 2]] } },
    { id: 'txn:2', name: 'Porifera', rank: 'phylum', firstMaxMa: 520, firstMinMa: 515, stageId: 'gts:age:stage-3', extant: true },
    { id: 'txn:3', name: 'Echinoidea', rank: 'class', firstMaxMa: 480, firstMinMa: 470, stageId: 'gts:age:floian' },
  ],
  extinctions: [{ id: 'wd:Q1', label: { en: 'Permian-Triassic mass extinction', it: 'Estinzione di massa del Permiano-Triassico' }, ageMa: 251.902, boundaryId: 'gts:era:mesozoic', url: 'https://en.wikipedia.org/wiki/x' }],
  ...over,
});

const stage = (id: string, bAge: number, tAge: number): GeoInterval => ({ id, name: id, rank: 'age', bAge, tAge, color: '#000000' });
const ev = (id: string, ageMa: number): Extinction => ({ id, label: { en: id }, ageMa, boundaryId: 'gts:x' });

describe('parseLife', () => {
  it('reads the groups, the place of the oldest occurrence and the events', () => {
    const life = parseLife(doc())!;
    expect(life.appearances.map((a) => a.name)).toEqual(['Trilobita', 'Porifera', 'Echinoidea']);
    expect(life.appearances[0]!.place).toEqual({ collection: '1', rangeMa: [521, 514.5], slices: [[520, 1, 2]] });
    expect(life.appearances[1]).not.toHaveProperty('place');
    expect(life.extinctions[0]).toMatchObject({ id: 'wd:Q1', ageMa: 251.902, url: 'https://en.wikipedia.org/wiki/x' });
  });

  it.each([
    ['not an object', null],
    ['another kind', doc({ kind: 'PaleoIndex' })],
    ['another version', doc({ schemaVersion: 2 })],
    ['no groups list', doc({ appearances: undefined })],
    ['a rank that is neither phylum nor class', doc({ appearances: [{ id: 'txn:1', name: 'A', rank: 'order', firstMaxMa: 2, firstMinMa: 1, stageId: 's' }] })],
    ['a range that runs backwards', doc({ appearances: [{ id: 'txn:1', name: 'A', rank: 'class', firstMaxMa: 1, firstMinMa: 2, stageId: 's' }] })],
    ['an ID twice', doc({ appearances: [{ id: 'txn:1', name: 'A', rank: 'class', firstMaxMa: 2, firstMinMa: 1, stageId: 's' }, { id: 'txn:1', name: 'B', rank: 'class', firstMaxMa: 2, firstMinMa: 1, stageId: 's' }] })],
    ['a place with no slice', doc({ appearances: [{ id: 'txn:1', name: 'A', rank: 'class', firstMaxMa: 2, firstMinMa: 1, stageId: 's', place: { collection: '1', rangeMa: [2, 1], slices: [] } }] })],
    ['a place with a latitude out of range', doc({ appearances: [{ id: 'txn:1', name: 'A', rank: 'class', firstMaxMa: 2, firstMinMa: 1, stageId: 's', place: { collection: '1', rangeMa: [2, 1], slices: [[1, 0, 91]] } }] })],
    ['a place with a range that runs backwards', doc({ appearances: [{ id: 'txn:1', name: 'A', rank: 'class', firstMaxMa: 2, firstMinMa: 1, stageId: 's', place: { collection: '1', rangeMa: [1, 2], slices: [[1, 0, 0]] } }] })],
    ['a place with a collection that is not a number', doc({ appearances: [{ id: 'txn:1', name: 'A', rank: 'class', firstMaxMa: 2, firstMinMa: 1, stageId: 's', place: { collection: 'x', rangeMa: [2, 1], slices: [[1, 0, 0]] } }] })],
    ['an event with no English label', doc({ extinctions: [{ id: 'wd:Q1', label: { it: 'x' }, ageMa: 1, boundaryId: 'b' }] })],
    ['an event link that is not https', doc({ extinctions: [{ id: 'wd:Q1', label: { en: 'x' }, ageMa: 1, boundaryId: 'b', url: 'http://x' }] })],
    ['an event with no age', doc({ extinctions: [{ id: 'wd:Q1', label: { en: 'x' }, boundaryId: 'b' }] })],
  ])('refuses %s', (_, data) => {
    expect(parseLife(data)).toBeNull();
  });
});

describe('loadLife', () => {
  const answer = (ok: boolean, body: unknown) => (async () => ({ ok, status: ok ? 200 : 404, json: async () => body })) as unknown as typeof fetch;
  it('returns the parsed file', async () => {
    expect((await loadLife('/x', answer(true, doc()))).appearances).toHaveLength(3);
  });
  it('rejects a failed request and a file of the wrong shape, so the card can say so and offer Retry', async () => {
    await expect(loadLife('/x', answer(false, {}))).rejects.toThrow('HTTP 404');
    await expect(loadLife('/x', answer(true, { kind: 'Nope' }))).rejects.toThrow('not a FirstAppearances');
  });
});

describe('stages and events', () => {
  const life = parseLife(doc())!;
  const stages = [stage('gts:age:stage-3', 521, 514.5), stage('gts:age:stage-4', 514.5, 506.5), stage('gts:age:floian', 477.1, 470)];
  it('finds the stage that holds the age, the older edge open and the younger closed', () => {
    expect(stageAt(stages, 518)!.id).toBe('gts:age:stage-3');
    expect(stageAt(stages, 514.5)!.id).toBe('gts:age:stage-3');
    expect(stageAt(stages, 510)!.id).toBe('gts:age:stage-4');
    expect(stageAt(stages, 600)).toBeNull();
    expect(stageAt([], 518)).toBeNull();
  });
  it('takes the finest interval of the scale that holds the age', () => {
    const scale = [{ ...stage('gts:period:cambrian', 538.8, 486.85), rank: 'period' as const }, ...stages];
    expect(stageAt(scale, 518)!.id).toBe('gts:age:stage-3');
    expect(stageAt(scale, 490)!.id).toBe('gts:period:cambrian');
  });
  it('lists the groups of a stage in file order', () => {
    expect(firstsIn(life, { id: 'gts:age:stage-3' }).map((a) => a.name)).toEqual(['Trilobita', 'Porifera']);
    expect(firstsIn(life, { id: 'gts:age:nope' })).toEqual([]);
  });
  it('puts an event on the edge of the stage it ends or begins', () => {
    const l: Life = { appearances: [], extinctions: [ev('end', 66), ev('start', 72.1), ev('far', 100)] };
    const around = eventsAround(l, { bAge: 72.1, tAge: 66 });
    expect(around.ends.map((e) => e.id)).toEqual(['end']);
    expect(around.begins.map((e) => e.id)).toEqual(['start']);
  });
  it('names an event in the language, or in English with a flag when the language has no label', () => {
    const e = life.extinctions[0]!;
    expect(eventName(e, 'it')).toEqual({ name: 'Estinzione di massa del Permiano-Triassico', fallback: false });
    expect(eventName(ev('x', 1), 'it')).toEqual({ name: 'x', fallback: true });
    expect(eventName(e, 'en')).toEqual({ name: 'Permian-Triassic mass extinction', fallback: false });
  });
});

describe('layoutTicks', () => {
  const start = PRESENT - 600e6;
  const end = PRESENT;
  it('draws an event inside the window at its place and leaves out the rest', () => {
    const ticks = layoutTicks([ev('a', 300), ev('out', 700)], start, end, 600);
    expect(ticks).toHaveLength(1);
    expect(ticks[0]!.x).toBeCloseTo(300, 5);
  });
  it('merges events closer than a target into one tick at their mean, and keeps the others apart', () => {
    const ticks = layoutTicks([ev('a', 300), ev('b', 299), ev('c', 100)], start, end, 600);
    expect(ticks.map((t) => t.events.map((e) => e.id))).toEqual([['a', 'b'], ['c']]);
    expect(ticks[0]!.x).toBeCloseTo(300.5, 5);
  });
  it('keeps two events exactly one target apart as two ticks', () => {
    expect(layoutTicks([ev('a', 300), ev('b', 300 - TICK_PX)], start, end, 600)).toHaveLength(2);
    expect(layoutTicks([ev('a', 300), ev('b', 300 - TICK_PX + 1)], start, end, 600)).toHaveLength(1);
  });
  it('is empty for no width or an empty window', () => {
    expect(layoutTicks([ev('a', 1)], start, end, 0)).toEqual([]);
    expect(layoutTicks([ev('a', 1)], end, end, 600)).toEqual([]);
  });
});

describe('tickJump', () => {
  it('goes to a single event at the same window width', () => {
    const tick = { x: 0, events: [ev('a', 66)] };
    expect(tickJump(tick, 600e6)).toEqual({ t: eventYear(ev('a', 66)), span: 600e6 });
  });
  it('goes to a window that holds every event of a cluster', () => {
    const tick = { x: 0, events: [ev('a', 70), ev('b', 66)] };
    const jump = tickJump(tick, 600e6);
    expect(jump.t).toBeCloseTo(PRESENT - 68e6, 3);
    expect(jump.span).toBeGreaterThanOrEqual(4e6 * 1.5);
  });
});
