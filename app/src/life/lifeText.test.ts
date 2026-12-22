import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import { translator, type Catalogue } from '../i18n/catalogue';
import type { GeoInterval } from '../timeline/geologic';
import { parseLife, type Life } from './life';
import { edgeLines, EVENT_TOKEN, groupRow, tickLabel } from './lifeText';

const tr = { en: translator(en as Catalogue, 'en'), it: translator(it_ as Catalogue, 'it') };
const stage: GeoInterval = { id: 's:1', name: 'Stage 3', rank: 'age', bAge: 521, tAge: 514.5, color: '#000000' };
const life = (extinctions: unknown[] = []): Life => parseLife({ schemaVersion: 1, kind: 'FirstAppearances', appearances: [], extinctions })!;
const ends = { id: 'wd:Q1', label: { en: 'Big event', it: 'Grande evento' }, ageMa: 514.5, boundaryId: 'b', url: 'https://example.org/e' };
const begins = { id: 'wd:Q2', label: { en: 'Early event' }, ageMa: 521, boundaryId: 'b' };

describe('edgeLines', () => {
  it('says nothing when no event is on the stage edges', () => {
    expect(edgeLines(life(), stage, 'en', tr.en)).toEqual([]);
  });

  it('writes the events on the stage edges with their dates, those that end the stage first, the name where the token is', () => {
    const lines = edgeLines(life([begins, ends]), stage, 'en', tr.en);
    expect(lines.map((l) => l.kind)).toEqual(['ends', 'begins']);
    expect(lines[0]!.text).toBe(`This stage ends with the ${EVENT_TOKEN} (514.5 Ma).`);
    expect(lines[0]!.event).toEqual({ name: 'Big event', fallback: false, url: 'https://example.org/e' });
    expect(lines[1]!.text).toBe(`This stage begins after the ${EVENT_TOKEN} (521 Ma).`);
  });

  it('writes Italian with the decimal comma, and falls back to the English name with a flag when Italian has none', () => {
    const lines = edgeLines(life([ends, begins]), stage, 'it', tr.it);
    expect(lines[0]!.text).toBe(`Questo piano termina con l'evento «${EVENT_TOKEN}» (514,5 Ma).`);
    expect(lines[0]!.event).toEqual({ name: 'Grande evento', fallback: false, url: 'https://example.org/e' });
    expect(lines[1]!.event).toEqual({ name: 'Early event', fallback: true });
  });
});

describe('the panel texts', () => {
  it('names a group with its rank in the language', () => {
    const g = { id: 'txn:1', name: 'Mollusca', rank: 'phylum' as const, firstMaxMa: 521, firstMinMa: 514.5, stageId: 's:1' };
    expect(groupRow(g, tr.en)).toEqual({ name: 'Mollusca', rank: 'phylum' });
    expect(groupRow({ ...g, rank: 'class' }, tr.it)).toEqual({ name: 'Mollusca', rank: 'classe' });
  });

  it('counts the groups with the plural of the language and words the heading around the stage', () => {
    expect(tr.en('panel.life.count', { n: 1 })).toBe('1 group of living things');
    expect(tr.en('panel.life.count', { n: 30 })).toBe('30 groups of living things');
    expect(tr.it('panel.life.count', { n: 1 })).toBe('1 gruppo di esseri viventi');
    expect(tr.it('panel.life.count', { n: 30 })).toBe('30 gruppi di esseri viventi');
    expect(tr.en('panel.life.heading', { stage: 'X' })).toBe('First known fossils in the X');
    expect(tr.it('panel.life.all', { n: 30 })).toBe('Mostra tutti i 30');
  });

  it('names one event on the timeline, or counts the events of a cluster with their ages', () => {
    const l = life([ends, begins]);
    expect(tickLabel([l.extinctions[0]!], 'en', tr.en)).toBe('Big event, 514.5 Ma. Go to this event.');
    expect(tickLabel(l.extinctions, 'en', tr.en)).toBe('2 mass extinction events from 521 Ma to 514.5 Ma. Go to them.');
    expect(tickLabel(l.extinctions, 'it', tr.it)).toBe('2 estinzioni di massa da 521 Ma a 514,5 Ma. Vai a questi eventi.');
  });
});
