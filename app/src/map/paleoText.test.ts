import { describe, expect, it } from 'vitest';
import { PRESENT } from '@diorama/time';
import en from '../i18n/en.json' with { type: 'json' };
import it_ from '../i18n/it.json' with { type: 'json' };
import { translator } from '../i18n/catalogue';
import { parsePaleoIndex } from './paleo';
import { deepLines, paleoLines, paleoNotice } from './paleoText';

const INDEX = parsePaleoIndex({
  handoverMa: 250,
  models: [
    { fromMa: 0, id: 'muller2019', name: 'Müller et al. 2019', version: 'v3.0' },
    { fromMa: 260, id: 'merdith2021', name: 'Merdith et al. 2021', version: 'v1.2.4' },
  ],
  slices: [
    { ageMa: 0, model: 'muller2019', path: 'paleo/muller2019/0.json' },
    { ageMa: 244, model: 'muller2019', path: 'paleo/muller2019/244.json' },
    { ageMa: 245, model: 'muller2019', path: 'paleo/muller2019/245.json' },
    { ageMa: 250, model: 'muller2019', path: 'paleo/muller2019/250.json' },
    { ageMa: 260, model: 'merdith2021', path: 'paleo/merdith2021/260.json' },
    { ageMa: 270, model: 'merdith2021', path: 'paleo/merdith2021/270.json' },
    { ageMa: 271, model: 'merdith2021', path: 'paleo/merdith2021/271.json' },
    { ageMa: 600, model: 'merdith2021', path: 'paleo/merdith2021/600.json' },
  ],
})!;
const slice = (ageMa: number) => INDEX.slices.find((s) => s.ageMa === ageMa)!;
const at = (ma: number) => PRESENT - ma * 1e6;
const tr = { en: translator(en, 'en'), it: translator(it_, 'it') };

const live = (ageMa: number, lang: 'en' | 'it' = 'en', t = at(ageMa)) => paleoLines(slice(ageMa), INDEX, t, 1e7, lang, tr[lang]).live;
const handover = (ageMa: number) => live(ageMa).join(' ').includes('changes model');

describe('the paleogeography card (#201)', () => {
  it('names the age and model of the slice and says it is not an ancient shoreline, in English', () => {
    const lines = live(250);
    expect(lines[0]).toContain('250 million years ago');
    expect(lines[0]).toContain('Müller et al. 2019, v3.0');
    expect(lines[1]).toContain('not ancient shorelines');
  });

  it('writes the same card in Italian', () => {
    const lines = live(250, 'it');
    expect(lines[0]).toContain('250 milioni di anni fa');
    expect(lines[1]).toContain('Non sono antiche linee di costa');
  });

  it("says 'today' for the 0 Ma slice", () => {
    expect(live(0)[0]).toContain('today');
    expect(live(0, 'it')[0]).toContain('oggi');
  });

  it("puts the reader's own date outside the live lines, and only when it differs from the slice", () => {
    expect(paleoLines(slice(250), INDEX, at(250), 1e7, 'en', tr.en).date).toBeNull();
    expect(paleoLines(slice(0), INDEX, at(0), 1e7, 'en', tr.en).date).toBeNull();
    const near = paleoLines(slice(0), INDEX, at(1), 1e7, 'en', tr.en);
    expect(near.date).toContain('nearest reconstruction');
    expect(near.live.join(' ')).not.toContain('nearest reconstruction');
    expect(near.live).toEqual(live(0)); // the live text does not change while the date moves inside a slice
    expect(paleoLines(slice(0), INDEX, at(2), 1e7, 'en', tr.en).live).toEqual(near.live);
  });

  it('names the model change for slices from 245 to 270 Ma, and not outside that window', () => {
    expect(live(250).join(' ')).toContain('changes model near 250 million years ago, from Müller et al. 2019 to Merdith et al. 2021');
    expect(handover(244)).toBe(false);
    expect(handover(245)).toBe(true);
    expect(handover(250)).toBe(true);
    expect(handover(260)).toBe(true);
    expect(handover(270)).toBe(true);
    expect(handover(271)).toBe(false);
    expect(handover(0)).toBe(false);
    expect(handover(600)).toBe(false);
  });

  it("repeats the Merdith authors' limit before 400 Ma only", () => {
    expect(live(600).join(' ')).toContain('past 400 million years');
    expect(live(260).join(' ')).not.toContain('past 400 million years');
  });

  it('tells the reader when the slice on screen is not the one of the date, or none is', () => {
    expect(paleoNotice({ kind: 'ok' }, at(5), 1e7, 'en', tr.en)).toBeNull();
    expect(paleoNotice({ kind: 'stale', shown: slice(0) }, at(300), 1e7, 'en', tr.en)).toContain('for today, not for 300 million years ago');
    expect(paleoNotice({ kind: 'none' }, at(5), 1e7, 'it', tr.it)).toContain('Nessuna ricostruzione');
  });
});

describe('the card of the plain sphere (#201 part B)', () => {
  it('keeps the live text fixed across the range and puts the reader date in its own line, in both languages', () => {
    for (const [lang, cat] of [['en', en], ['it', it_]] as const) {
      const tr = translator(cat, lang);
      const a = deepLines(PRESENT - 1.5e9, 200e6, lang, tr);
      const b = deepLines(PRESENT - 3.8e9, 200e6, lang, tr);
      expect(a.live).toEqual(b.live);
      expect(a.live).toEqual([cat['map.deep.label'], cat['map.deep.note']]);
      expect(a.date).not.toBe(b.date);
      expect(a.date).toMatch(/1[.,]5/);
      expect(b.date).toMatch(/3[.,]8/);
    }
  });
});
