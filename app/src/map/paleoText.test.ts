import { describe, expect, it } from 'vitest';
import { PRESENT } from '@diorama/time';
import en from '../i18n/en.json' with { type: 'json' };
import it_ from '../i18n/it.json' with { type: 'json' };
import { translator } from '../i18n/catalogue';
import { parsePaleoIndex } from './paleo';
import { paleoLines, paleoNotice } from './paleoText';

const INDEX = parsePaleoIndex({
  handoverMa: 250,
  models: [
    { fromMa: 0, id: 'muller2019', name: 'Müller et al. 2019', version: 'v3.0' },
    { fromMa: 260, id: 'merdith2021', name: 'Merdith et al. 2021', version: 'v1.2.4' },
  ],
  slices: [
    { ageMa: 0, model: 'muller2019', path: 'paleo/muller2019/0.json' },
    { ageMa: 250, model: 'muller2019', path: 'paleo/muller2019/250.json' },
    { ageMa: 260, model: 'merdith2021', path: 'paleo/merdith2021/260.json' },
    { ageMa: 600, model: 'merdith2021', path: 'paleo/merdith2021/600.json' },
  ],
})!;
const slice = (ageMa: number) => INDEX.slices.find((s) => s.ageMa === ageMa)!;
const at = (ma: number) => PRESENT - ma * 1e6;
const tr = { en: translator(en, 'en'), it: translator(it_, 'it') };

describe('the paleogeography card (#201)', () => {
  it('names the age and model of the slice and says it is not an ancient shoreline, in English', () => {
    const lines = paleoLines(slice(250), INDEX, at(250), 1e7, 'en', tr.en);
    expect(lines[0]).toContain('250 million years ago');
    expect(lines[0]).toContain('Müller et al. 2019, v3.0');
    expect(lines[1]).toContain('not ancient shorelines');
  });

  it('writes the same card in Italian', () => {
    const lines = paleoLines(slice(250), INDEX, at(250), 1e7, 'it', tr.it);
    expect(lines[0]).toContain('250 milioni di anni fa');
    expect(lines[1]).toContain('Non sono antiche linee di costa');
  });

  it("says 'today' for the 0 Ma slice", () => {
    expect(paleoLines(slice(0), INDEX, at(0), 1e7, 'en', tr.en)[0]).toContain('today');
    expect(paleoLines(slice(0), INDEX, at(0), 1e7, 'it', tr.it)[0]).toContain('oggi');
  });

  it("adds the reader's own date only when it differs from the slice", () => {
    expect(paleoLines(slice(250), INDEX, at(250), 1e7, 'en', tr.en)).toHaveLength(3); // label, kind, handover
    expect(paleoLines(slice(0), INDEX, at(0), 1e7, 'en', tr.en)).toHaveLength(2);
    const near = paleoLines(slice(0), INDEX, at(1), 1e7, 'en', tr.en);
    expect(near[2]).toContain('nearest reconstruction');
  });

  it('adds the model handover near 250 Ma and not far from it', () => {
    expect(paleoLines(slice(250), INDEX, at(250), 1e7, 'en', tr.en).join(' ')).toContain('changes model near 250 million years ago, from Müller et al. 2019 to Merdith et al. 2021');
    expect(paleoLines(slice(260), INDEX, at(260), 1e7, 'en', tr.en).join(' ')).toContain('changes model');
    expect(paleoLines(slice(0), INDEX, at(0), 1e7, 'en', tr.en).join(' ')).not.toContain('changes model');
    expect(paleoLines(slice(600), INDEX, at(600), 1e7, 'en', tr.en).join(' ')).not.toContain('changes model');
  });

  it("repeats the Merdith authors' limit before 400 Ma only", () => {
    expect(paleoLines(slice(600), INDEX, at(600), 1e7, 'en', tr.en).join(' ')).toContain('past 400 million years');
    expect(paleoLines(slice(260), INDEX, at(260), 1e7, 'en', tr.en).join(' ')).not.toContain('past 400 million years');
  });

  it('tells the reader when the slice on screen is not the one of the date, or none is', () => {
    expect(paleoNotice({ kind: 'ok' }, at(5), 1e7, 'en', tr.en)).toBeNull();
    expect(paleoNotice({ kind: 'stale', shown: slice(0) }, at(300), 1e7, 'en', tr.en)).toContain('for today, not for 300 million years ago');
    expect(paleoNotice({ kind: 'none' }, at(5), 1e7, 'it', tr.it)).toContain('Nessuna ricostruzione');
  });
});
