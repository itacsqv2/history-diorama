import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchJourney, JOURNEY_MAX_STEPS, JOURNEY_NOTE_MAX, MAX_LATITUDE, MAX_ZOOM, parseJourney } from './file';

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
    ['a latitude past the map (85.05)', file([step({ view: { center: [0, 85.06], zoom: 5 } })])],
    ['a latitude past the map, south', file([step({ view: { center: [0, -86], zoom: 5 } })])],
    ['a centre of one number', file([step({ view: { center: [0], zoom: 5 } })])],
    ['a zoom past 22', file([step({ view: { center: [0, 0], zoom: 22.5 } })])],
    ['a zoom of 23', file([step({ view: { center: [0, 0], zoom: 23 } })])],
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

describe('the limits of the map', () => {
  it('reads a view at the limits, as the schema does', () => {
    expect(MAX_ZOOM).toBe(22);
    expect(MAX_LATITUDE).toBe(85.05);
    expect(parseJourney(file([step({ view: { center: [180, 85.05], zoom: 22 } }), step({ view: { center: [-180, -85.05], zoom: 0 } })]))).not.toBeNull();
  });
});

describe('reading a journey file (#271)', () => {
  afterEach(() => vi.restoreAllMocks());
  const reply = (body: unknown, ok = true): typeof fetch => (async () => ({ ok, status: ok ? 200 : 404, json: async () => body })) as unknown as typeof fetch;
  const signal = () => new AbortController().signal;

  it('gives the journey of a good file', async () => {
    const got = await fetchJourney('a-path', signal(), false, reply(file()));
    expect(got.status).toBe('ready');
  });

  it('asks for the file under data/journeys, past the cache only on Retry', async () => {
    const fetcher = vi.fn(reply(file()));
    await fetchJourney('a-path', signal(), false, fetcher);
    await fetchJourney('a-path', signal(), true, fetcher);
    expect(fetcher.mock.calls[0]).toEqual(['/data/journeys/a-path.json', expect.objectContaining({ cache: 'default' })]);
    expect(fetcher.mock.calls[1]![1]).toEqual(expect.objectContaining({ cache: 'reload' }));
  });

  it('fails for a missing file, a file that is not a journey, and one with another id', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await fetchJourney('a-path', signal(), false, reply({}, false))).toEqual({ status: 'failed' });
    expect(await fetchJourney('a-path', signal(), false, reply({ nope: 1 }))).toEqual({ status: 'failed' });
    expect(await fetchJourney('other-path', signal(), false, reply(file()))).toEqual({ status: 'failed' });
  });

  it('fails when the network does, and when the body is not JSON', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const down = (async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    const notJson = (async () => ({ ok: true, status: 200, json: async () => JSON.parse('{') })) as unknown as typeof fetch;
    expect(await fetchJourney('a-path', signal(), false, down)).toEqual({ status: 'failed' });
    expect(await fetchJourney('a-path', signal(), false, notJson)).toEqual({ status: 'failed' });
  });

  it('throws when it was aborted, so the caller does not show a failure for a read it dropped', async () => {
    const abort = new AbortController();
    abort.abort();
    const aborted = (async () => {
      throw new DOMException('aborted', 'AbortError');
    }) as unknown as typeof fetch;
    await expect(fetchJourney('a-path', abort.signal, false, aborted)).rejects.toThrow();
  });
});
