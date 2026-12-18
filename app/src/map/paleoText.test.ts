import { describe, expect, it } from 'vitest';
import { PRESENT } from '@diorama/time';
import en from '../i18n/en.json' with { type: 'json' };
import it_ from '../i18n/it.json' with { type: 'json' };
import { translator } from '../i18n/catalogue';
import { parsePaleoIndex } from './paleo';
import type { FossilSnapshot } from './fossilController';
import { parseFossils, pickFossils } from './fossils';
import { deepLines, fossilLines, fossilNotice, paleoLines, paleoNotice, STAGE_TOKEN } from './paleoText';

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

describe('the fossil lines of the card (#203)', () => {
  const stage = { id: 'gts:age:tortonian', name: 'Tortonian', bAge: 11.63, tAge: 7.246, slices: [] };
  const set = { ageMa: 5, model: 'muller2019', occurrences: 1234, cells: [[0, 0, 1000], [1, 0, 234]] as const };
  const drawn: FossilSnapshot = { status: 'ready', drawn: { stage, set }, gap: null, gapStage: null };

  it('names the stage, its ages, the count and the cells, then says the finds are dated to the stage, in both languages', () => {
    const en_ = fossilLines(drawn, 'en', tr.en);
    expect(en_[0]).toEqual({ text: `${STAGE_TOKEN} (11.63 to 7.246 million years ago). Fossil occurrences: 1,234. Hexagons with a find: 2.`, stage: 'Tortonian' });
    expect(en_[1]).toEqual({ text: en['map.life.rule'], stage: null });
    expect(en_[1]!.text).toMatch(/dated to this stage/);
    const it__ = fossilLines(drawn, 'it', tr.it);
    expect(it__[0]!.text).toBe(`${STAGE_TOKEN} (da 11,63 a 7,246 milioni di anni fa). Occorrenze fossili: 1234. Esagoni con almeno un ritrovamento: 2.`);
    expect(it__[1]!.text).toBe(it_['map.life.rule']);
  });

  it('says why nothing is drawn: no stage before the table, or no set for the stage on this slice', () => {
    expect(fossilLines({ status: 'ready', drawn: null, gap: 'before', gapStage: null }, 'en', tr.en)).toEqual([{ text: en['map.life.before'], stage: null }]);
    expect(fossilLines({ status: 'ready', drawn: null, gap: 'empty', gapStage: stage }, 'en', tr.en)).toEqual([{ text: `${STAGE_TOKEN}: no fossil occurrence is placed on this reconstruction.`, stage: 'Tortonian' }]);
  });

  it('says no occurrence is placed at a date inside the table that the file has no stage for', () => {
    expect(fossilLines({ status: 'ready', drawn: null, gap: 'empty', gapStage: null }, 'en', tr.en)).toEqual([{ text: en['map.life.emptyDate'], stage: null }]);
  });

  it('says nothing while the file loads, when the layer is idle, or when it failed (the notice speaks then)', () => {
    for (const status of ['idle', 'loading', 'failed'] as const) expect(fossilLines({ status, drawn: null, gap: null, gapStage: null }, 'en', tr.en)).toEqual([]);
    expect(fossilNotice({ status: 'failed', drawn: null, gap: null, gapStage: null }, tr.en)).toBe(en['map.life.none']);
    expect(fossilNotice(drawn, tr.en)).toBeNull();
    expect(fossilNotice({ status: 'loading', drawn: null, gap: null, gapStage: null }, tr.it)).toBeNull();
  });

  it('keeps the same lines for every date on the same stage and slice, so the live region announces only a change of either', () => {
    const cell = (n: number) => [[-40, 15, n]];
    const doc = parseFossils({
      schemaVersion: 1, kind: 'FossilOccurrences', sourceId: 's', licence: 'l', stageTable: {}, retrieved: 'r', unit: 'u', rule: 'r', sliceRule: 's', positions: 'p',
      grid: { type: 't', plane: 'p', widthDegreesAtEquator: 3, cellSize: (3 * Math.PI) / 180 / Math.sqrt(3), roundedTo: 0.01, cell: 'c', antimeridian: 'a' },
      models: { muller2019: {} },
      stages: [
        { id: 'gts:age:tortonian', name: 'Tortonian', bAge: 11.63, tAge: 7.246, slices: [{ ageMa: 10, model: 'muller2019', occurrences: 4, cells: cell(4) }] },
        { id: 'gts:age:messinian', name: 'Messinian', bAge: 7.246, tAge: 5.333, slices: [{ ageMa: 10, model: 'muller2019', occurrences: 2, cells: cell(2) }] },
      ],
    })!;
    const ten = { ageMa: 10, model: 'muller2019', path: 'p' };
    const linesAt = (ma: number) => {
      const pick = pickFossils(doc, PRESENT - ma * 1e6, ten);
      const snap: FossilSnapshot = { status: 'ready', drawn: pick.kind === 'set' ? { stage: pick.stage, set: pick.set } : null, gap: null, gapStage: null };
      return fossilLines(snap, 'en', tr.en);
    };
    // 8.9, 8.8, 8.7 and 8.6 Ma are all the Tortonian on the 10 Ma slice: the same lines. The Messinian differs.
    const first = linesAt(8.9);
    expect(first.length).toBeGreaterThan(0);
    for (const ma of [8.8, 8.7, 8.6]) expect(linesAt(ma)).toEqual(first);
    expect(linesAt(6.5)).not.toEqual(first);
  });
});
