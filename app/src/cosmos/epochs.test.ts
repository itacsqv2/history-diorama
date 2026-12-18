import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json' with { type: 'json' };
import it_ from '../i18n/it.json' with { type: 'json' };
import { translator } from '../i18n/catalogue';
import { ageAt, durationText, imageAt, licenceLabel, loadEpochs, parseEpochs, passed, phaseText } from './epochs';

const BB = 2000 - 13.797e9;
const row = (id: string, key: string, age: number, derived = false) => ({ id, labelKey: `cosmos.row.${key}`, year: BB + age, ageAfterBigBangYears: age, derived });
const RAW = {
  schema: 'cosmos-epochs/1',
  ageOfUniverseYears: 13.797e9,
  rows: [row('cosmos:big-bang', 'big-bang', 0), row('cosmos:recombination', 'recombination', 371206, true), row('cosmos:reionisation', 'reionisation', 6.5e8, true), row('cosmos:present', 'present', 13.797e9)],
  images: [{ id: 'cosmos:img-hudf-2004', file: 'img/hudf-2004.webp', title: 'Hubble Ultra Deep Field', credit: 'NASA, ESA', license: 'CC-BY-4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', sourceUrl: 'https://esahubble.org/images/heic0406a/', captionKey: 'cosmos.image.hudf', attribution: 'NASA, ESA, and S. Beckwith (STScI) and the HUDF Team.', changes: ['image_resized'], rowId: 'cosmos:reionisation', width: 1024, height: 1024 }],
};
const tr = { en: translator(en, 'en'), it: translator(it_, 'it') };
const has = (key: string) => Object.hasOwn(en, key);
const epochs = parseEpochs(RAW, has)!;

describe('the cosmology epoch table (#198)', () => {
  it('parses the rows without the present and the picture with its row', () => {
    expect(epochs.rows.map((r) => r.id)).toEqual(['cosmos:big-bang', 'cosmos:recombination', 'cosmos:reionisation']);
    expect(epochs.images).toHaveLength(1);
  });

  it('rejects what is not the table, or has a gap', () => {
    expect(parseEpochs(null, has)).toBeNull();
    expect(parseEpochs({ ...RAW, schema: 'other' }, has)).toBeNull();
    expect(parseEpochs({ ...RAW, rows: [] }, has)).toBeNull();
    expect(parseEpochs({ ...RAW, rows: [{ ...RAW.rows[0], year: 'x' }] }, has)).toBeNull();
    expect(parseEpochs({ ...RAW, rows: [{ ...RAW.rows[0], labelKey: 'map.retry' }] }, has)).toBeNull();
    expect(parseEpochs({ ...RAW, images: [{ ...RAW.images[0], licenseUrl: '' }] }, has)).toBeNull();
  });

  it('rejects a key the catalogue lacks: a row label, a caption, its alt text or a change code', () => {
    expect(parseEpochs({ ...RAW, rows: [{ ...RAW.rows[0], labelKey: 'cosmos.row.nowhere' }] }, has)).toBeNull();
    expect(parseEpochs({ ...RAW, images: [{ ...RAW.images[0], captionKey: 'cosmos.image.nowhere' }] }, has)).toBeNull();
    expect(parseEpochs(RAW, (key) => key !== 'cosmos.image.hudf.alt')).toBeNull();
    expect(parseEpochs({ ...RAW, images: [{ ...RAW.images[0], changes: ['no_such_change'] }] }, has)).toBeNull();
    expect(parseEpochs({ ...RAW, images: [{ ...RAW.images[0], attribution: '' }] }, has)).toBeNull();
  });

  it('drops a picture whose row is not in the table', () => {
    expect(parseEpochs({ ...RAW, images: [{ ...RAW.images[0], rowId: 'cosmos:nowhere' }] }, has)!.images).toEqual([]);
  });

  it('counts the epochs a date has passed, from the first instant', () => {
    expect(passed(epochs.rows, BB)).toBe(1);
    expect(passed(epochs.rows, BB + 371205)).toBe(1);
    expect(passed(epochs.rows, BB + 371206)).toBe(2);
    expect(passed(epochs.rows, 2000 - 4.6e9)).toBe(3);
    expect(passed(epochs.rows, BB - 1)).toBe(0); // before the first instant: no epoch passed, and the phase text still reads from the first
  });

  it('shows the picture from the date of its epoch on', () => {
    expect(imageAt(epochs, BB + 6.4e8)).toBeNull();
    expect(imageAt(epochs, BB + 6.5e8)?.id).toBe('cosmos:img-hudf-2004');
    expect(imageAt(epochs, 2000 - 4.6e9)?.id).toBe('cosmos:img-hudf-2004');
    expect(imageAt(null, 0)).toBeNull();
  });

  it('gives the age of the universe at a date, never below zero', () => {
    expect(ageAt(epochs, BB + 9e9)).toBe(9e9);
    expect(ageAt(epochs, BB - 5e6)).toBe(0);
  });

  it('names the phase in the table words, and changes it only when an epoch passes', () => {
    const t = tr.en;
    expect(phaseText(epochs.rows, BB, t)).toBe('Between Big Bang and Recombination.');
    expect(phaseText(epochs.rows, BB + 1e5, t)).toBe('Between Big Bang and Recombination.');
    expect(phaseText(epochs.rows, 2000 - 13.5e9, t)).toBe('Between Recombination and Reionisation.');
    expect(phaseText(epochs.rows, 2000 - 13.4e9, t)).toBe('Between Recombination and Reionisation.');
    expect(phaseText(epochs.rows, 2000 - 9e9, t)).toBe('Latest milestone passed: Reionisation.');
    expect(phaseText(epochs.rows, BB - 1e9, t)).toBe('Between Big Bang and Recombination.');
    expect(phaseText(epochs.rows, 2000 - 9e9, tr.it)).toBe('Ultima tappa superata: Reionizzazione.');
  });

  it('writes spans of years in words, in both languages, choosing the unit after rounding', () => {
    expect(durationText(9.4e9, 'en', tr.en)).toBe('9.4 billion years');
    expect(durationText(6.5e8, 'en', tr.en)).toBe('650 million years');
    expect(durationText(371206, 'en', tr.en)).toBe('371 thousand years');
    expect(durationText(52, 'en', tr.en)).toBe('52 years');
    expect(durationText(9.4e9, 'it', tr.it)).toBe('9,4 miliardi di anni');
    expect(durationText(-5, 'en', tr.en)).toBe('0 years');
    expect(durationText(999.6e6, 'en', tr.en)).toBe('1 billion years');
    expect(durationText(999.6e3, 'en', tr.en)).toBe('1 million years');
    expect(durationText(999.4e6, 'en', tr.en)).toBe('999 million years');
  });

  it('writes the licence from its id', () => {
    expect(licenceLabel('CC-BY-4.0')).toBe('CC BY 4.0');
    expect(licenceLabel('CC0-1.0')).toBe('CC0 1.0');
    expect(licenceLabel('LicenseRef-PublicDomain')).toBe('PublicDomain');
  });

  it('loads the table, and fails on a bad status or a wrong document', async () => {
    const ok = async () => new Response(JSON.stringify(RAW));
    expect((await loadEpochs(has, 'x', ok as typeof fetch)).rows).toHaveLength(3);
    await expect(loadEpochs(has, 'x', (async () => new Response('', { status: 404 })) as typeof fetch)).rejects.toThrow('HTTP 404');
    await expect(loadEpochs(has, 'x', (async () => new Response('{}')) as typeof fetch)).rejects.toThrow('not the cosmology');
  });
});
