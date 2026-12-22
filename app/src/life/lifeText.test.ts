import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import { translator, type Catalogue } from '../i18n/catalogue';
import type { GeoInterval } from '../timeline/geologic';
import { parseLife, type Life } from './life';
import { EVENT_TOKEN, groupLine, lifeLines, NAMES_SHOWN, NAMES_TOKEN, STAGE_TOKEN, tickLabel } from './lifeText';

const tr = { en: translator(en as Catalogue, 'en'), it: translator(it_ as Catalogue, 'it') };
const group = (i: number, stageId = 's:1') => ({ id: `txn:${i}`, name: `Group${i}`, rank: i % 2 ? 'class' : 'phylum', firstMaxMa: 521, firstMinMa: 514.5, stageId });
const stage: GeoInterval = { id: 's:1', name: 'Stage 3', rank: 'age', bAge: 521, tAge: 514.5, color: '#000000' };
const life = (n: number, extinctions: unknown[] = []): Life => parseLife({ schemaVersion: 1, kind: 'FirstAppearances', appearances: Array.from({ length: n }, (_, i) => group(i + 1)), extinctions })!;
const ends = { id: 'wd:Q1', label: { en: 'Big event', it: 'Grande evento' }, ageMa: 514.5, boundaryId: 'b', url: 'https://example.org/e' };
const begins = { id: 'wd:Q2', label: { en: 'Early event' }, ageMa: 521, boundaryId: 'b' };

describe('lifeLines', () => {
  it('says that no group has its first fossil in the stage, and still names the events on its edges', () => {
    const [first, ...rest] = lifeLines(life(0, [ends]), stage, 'en', tr.en);
    expect(first!.text).toBe(`No group of living things has its first known fossil in the ${STAGE_TOKEN}.`);
    expect(rest.map((l) => l.kind)).toEqual(['ends']);
    expect(lifeLines(life(0), stage, 'it', tr.it).map((l) => l.text)).toEqual([`Nessun gruppo di esseri viventi ha il suo primo fossile noto nel ${STAGE_TOKEN}.`]);
  });

  it('names the groups, counts them and adds the caveat, with tokens where a name goes', () => {
    const lines = lifeLines(life(3), stage, 'en', tr.en);
    expect(lines.map((l) => l.kind)).toEqual(['first', 'rule']);
    expect(lines[0]!.text).toBe(`First known fossils in the ${STAGE_TOKEN} (521 Ma to 514.5 Ma): 3 groups of living things, ${NAMES_TOKEN}.`);
    expect(lines[0]!.names).toBe('Group1, Group2, Group3');
    expect(lines[0]!.stage).toBe('Stage 3');
    expect(lines[1]!.text).toContain('not the date or the place where the group began');
  });

  it('uses the singular for one group', () => {
    expect(lifeLines(life(1), stage, 'en', tr.en)[0]!.text).toContain('1 group of living things');
  });

  it(`shows ${NAMES_SHOWN} names and counts the rest`, () => {
    const l = lifeLines(life(NAMES_SHOWN + 4), stage, 'en', tr.en)[0]!;
    expect(l.names!.split(', ')).toHaveLength(NAMES_SHOWN);
    expect(l.text).toContain(`${NAMES_TOKEN}, and 4 more.`);
  });

  it('adds the events on the stage edges, with the event name in the language of the reader when it has one', () => {
    const l = life(2, [ends, begins]);
    const en_ = lifeLines(l, stage, 'en', tr.en);
    expect(en_.map((x) => x.kind)).toEqual(['first', 'rule', 'ends', 'begins']);
    expect(en_[2]!.text).toBe(`This stage ends with the ${EVENT_TOKEN} (514.5 Ma).`);
    expect(en_[2]!.event).toEqual({ name: 'Big event', fallback: false, url: 'https://example.org/e' });
    const it2 = lifeLines(l, stage, 'it', tr.it);
    expect(it2[2]!.event).toEqual({ name: 'Grande evento', fallback: false, url: 'https://example.org/e' });
    expect(it2[3]!.event).toEqual({ name: 'Early event', fallback: true });
  });

  it('writes the Italian sentences with the Italian plural and decimal comma', () => {
    const [first, rule, event] = lifeLines(life(2, [ends]), stage, 'it', tr.it);
    expect(first!.text).toBe(`Primi fossili noti nel ${STAGE_TOKEN} (da 521 Ma a 514,5 Ma): 2 gruppi di esseri viventi, ${NAMES_TOKEN}.`);
    expect(rule!.text).toContain('Non indicano né la data né il luogo');
    expect(event!.text).toBe(`Questo piano termina con l'evento «${EVENT_TOKEN}» (514,5 Ma).`);
    expect(lifeLines(life(1), stage, 'it', tr.it)[0]!.text).toContain('1 gruppo di esseri viventi');
  });
});

describe('groupLine and tickLabel', () => {
  it('writes a group with its rank and the range of its first fossil', () => {
    const g = life(2).appearances[1]!;
    expect(groupLine(g, 'en', tr.en)).toEqual({ name: 'Group2', rest: ', phylum, first known fossil 521 Ma to 514.5 Ma' });
    expect(groupLine(g, 'it', tr.it).rest).toBe(', phylum, primo fossile noto da 521 Ma a 514,5 Ma');
  });
  it('names one event, or counts the events of a cluster with their ages', () => {
    const l = life(0, [ends, begins]);
    expect(tickLabel([l.extinctions[0]!], 'en', tr.en)).toBe('Big event, 514.5 Ma. Go to this event.');
    expect(tickLabel(l.extinctions, 'en', tr.en)).toBe('2 mass extinction events from 521 Ma to 514.5 Ma. Go to them.');
    expect(tickLabel(l.extinctions, 'it', tr.it)).toBe('2 estinzioni di massa da 521 Ma a 514,5 Ma. Vai a questi eventi.');
  });
});
