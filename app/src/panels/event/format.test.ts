import { describe, expect, it } from 'vitest';
import { PRECISION } from '@diorama/time';
import { translator, type Catalogue } from '../../i18n/catalogue';
import en from '../../i18n/en.json';
import itCatalogue from '../../i18n/it.json';
import { standin } from '../../data/standins';
import { eventWhen, formatPoint } from './format';

/** #57, PRD-TRU-02, AC-8: "When" at the source's precision, with its note, in both languages. */

const t = { en: translator(en as Catalogue, 'en'), it: translator(itCatalogue as Catalogue, 'it') };
type Event = { id: string; interval: { start: number; end?: number }; precisionYears: number; geometry: { coordinates: [number, number] } };
const event = (path: string, id: string) => (standin(path) as { records: Event[] }).records.find((r) => r.id === id)!;

describe('eventWhen', () => {
  it('writes Santa Maria delle Grazie, built in the 15th century, at century precision', () => {
    const smg = event('events/long-1000-1500.json', 'wd:Q244952#P571');
    expect(eventWhen(smg, 'en', t.en)).toEqual({ text: '15th century', note: 'dated only to the century' });
    expect(eventWhen(smg, 'it', t.it)).toEqual({ text: 'XV secolo', note: 'datato solo al secolo' });
  });

  it('writes The Last Supper at decade precision', () => {
    const supper = event('events/1450-1500.json', 'wd:Q128910#P571');
    expect(eventWhen(supper, 'en', t.en)).toEqual({ text: '1490s', note: 'dated only to the decade' });
    expect(eventWhen(supper, 'it', t.it)).toEqual({ text: '1490–1499', note: 'datato solo al decennio' });
  });

  it('writes the Italian Wars as a range of years, 1494 – 1559 (AC-23)', () => {
    const wars = event('events/1500-1550.json', 'wd:Q273348');
    expect(eventWhen(wars, 'en', t.en)).toEqual({ text: '1494 – 1559', note: 'dated only to the year' });
    expect(eventWhen(wars, 'it', t.it).text).toBe('1494 – 1559');
  });

  it('writes a day-precise date with no note, in the proleptic Gregorian calendar the data stores', () => {
    // Julian 18 April 1506 (calendarNote "julian"); the panel adds the original-calendar line.
    const basilica = event('events/1500-1550.json', 'wd:Q12512#P571');
    expect(eventWhen(basilica, 'en', t.en)).toEqual({ text: '28 April 1506', note: null });
    expect(eventWhen(basilica, 'it', t.it)).toEqual({ text: '28 aprile 1506', note: null });
  });

  it('writes BCE years and an ongoing interval as its start', () => {
    expect(eventWhen({ interval: { start: -43, end: -42 }, precisionYears: PRECISION.year }, 'en', t.en).text).toBe('44 BCE');
    expect(eventWhen({ interval: { start: -43, end: -42 }, precisionYears: PRECISION.year }, 'it', t.it).text).toBe('44 a.C.');
    expect(eventWhen({ interval: { start: -199, end: -99 }, precisionYears: PRECISION.century }, 'en', t.en).text).toBe('2nd century BCE');
    expect(eventWhen({ interval: { start: 1401 }, precisionYears: PRECISION.century }, 'en', t.en).text).toBe('15th century');
  });
});

describe('formatPoint', () => {
  it('writes degrees with hemispheres in the reader\'s number format', () => {
    const smg = event('events/long-1000-1500.json', 'wd:Q244952#P571');
    expect(formatPoint(smg.geometry.coordinates, 'en', t.en)).toBe('45.4658° N, 9.1711° E');
    expect(formatPoint(smg.geometry.coordinates, 'it', t.it)).toBe('45,4658° N, 9,1711° E');
    expect(formatPoint([-77.0047, -12.5], 'it', t.it)).toBe('12,5° S, 77,0047° O');
  });
});
