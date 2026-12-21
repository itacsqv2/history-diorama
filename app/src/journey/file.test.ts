import { describe, expect, it } from 'vitest';
import { JOURNEY_MAX_STEPS, JOURNEY_NOTE_MAX, parseJourney } from './file';

const step = (extra: Record<string, unknown> = {}) => ({ t: 1496, span: 20, view: { center: [-69.94, 18.46], zoom: 5 }, select: 'wd:Q34820#P571', ...extra });
const file = (steps: unknown[] = [step()], extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1, kind: 'Journey', id: 'a-path', license: 'CC-BY-4.0', title: { en: 'A path', it: 'Un percorso' }, steps, ...extra,
});

describe('the journey file guard (#271)', () => {
  it('reads a journey, with and without notes', () => {
    const journey = parseJourney(file([step({ note: { en: 'One.', it: 'Uno.' }, cites: ['wd:Q34820#P571'], polities: ['wd:Q217196'] }), step({ t: 1500 })]));
    expect(journey?.steps).toHaveLength(2);
    expect(journey?.steps[0]).toMatchObject({ note: { en: 'One.', it: 'Uno.' }, cites: ['wd:Q34820#P571'], polities: ['wd:Q217196'] });
    expect(journey?.steps[1]).toMatchObject({ note: null, cites: [], polities: [] });
  });

  it('reads the committed fixture shape of the schema: 12 steps and notes of 140 characters', () => {
    expect(parseJourney(file(Array.from({ length: JOURNEY_MAX_STEPS }, () => step({ note: { en: 'x'.repeat(JOURNEY_NOTE_MAX), it: 'è'.repeat(JOURNEY_NOTE_MAX) } }))))).not.toBeNull();
  });

  it.each([
    ['not an object', null],
    ['an array', []],
    ['another kind', file([step()], { kind: 'JourneyIndex' })],
    ['another schema version', file([step()], { schemaVersion: 2 })],
    ['no title in Italian', file([step()], { title: { en: 'A path' } })],
    ['no steps', file([])],
    ['13 steps', file(Array.from({ length: 13 }, () => step()))],
    ['steps that are not a list', file([step()], { steps: {} })],
    ['a step that is not an object', file(['x'])],
    ['a date that is not a number', file([step({ t: '1496' })])],
    ['a date that is not finite', file([step({ t: Infinity })])],
    ['a window of 0', file([step({ span: 0 })])],
    ['no event', file([{ ...step(), select: undefined }])],
    ['an event ID of another shape', file([step({ select: 'Q1' })])],
    ['a longitude past 180', file([step({ view: { center: [181, 0], zoom: 5 } })])],
    ['a latitude past 90', file([step({ view: { center: [0, 91], zoom: 5 } })])],
    ['a centre of one number', file([step({ view: { center: [0], zoom: 5 } })])],
    ['a zoom past 22', file([step({ view: { center: [0, 0], zoom: 23 } })])],
    ['a negative zoom', file([step({ view: { center: [0, 0], zoom: -1 } })])],
    ['4 polities', file([step({ polities: ['wd:Q1', 'wd:Q2', 'wd:Q3', 'wd:Q4'] })])],
    ['7 cites', file([step({ cites: ['wd:Q1', 'wd:Q2', 'wd:Q3', 'wd:Q4', 'wd:Q5', 'wd:Q6', 'wd:Q7'] })])],
    ['a note of 141 characters', file([step({ note: { en: 'x'.repeat(141), it: 'y' } })])],
    ['a note in one language', file([step({ note: { en: 'x' } })])],
    ['a note that is a string', file([step({ note: 'x' })])],
    ['an empty note', file([step({ note: { en: '', it: 'x' } })])],
  ])('returns null for %s', (_name, raw) => {
    expect(parseJourney(raw)).toBeNull();
  });
});
