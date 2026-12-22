import { describe, expect, it } from 'vitest';
import type { Flow } from '../../map/flows';
import { catalogues, markup } from '../testing';
import FlowList from './FlowList';
import FlowPanel, { voyageYears } from './FlowPanel';

const KON_TIKI: Flow = {
  id: 'flow:wd:Q66666935', kind: 'voyage', qid: 'Q66666935', names: { en: 'Kon-Tiki expedition', it: 'Spedizione Kon-Tiki' },
  from: { qid: 'Q1', names: { en: 'Callao', it: 'Callao' }, point: [-77.1, -12.05] }, to: { qid: 'Q2', names: { en: 'Raroia' }, point: [-142.4, -16.05] },
  segments: [{ id: 'flow:wd:Q66666935#1', line: [[-77.1, -12.05], [-142.4, -16.05]], t0: 1947.25, t1: 1947.667, certainty: 'reconstruction', basis: 'endpoints', sourceId: 'src:wikidata-expeditions', ref: 'Q66666935' }],
};

describe('the list of voyages at the date (#270 PR 2, WCAG 2.1.1)', () => {
  it('has one button per voyage, in the reader language, and marks the selected one', () => {
    const it = markup('it', <FlowList flows={[KON_TIKI]} selected={KON_TIKI.id} onPick={() => {}} />);
    expect(it).toContain(catalogues.it['flow.list' as keyof typeof catalogues.it]);
    expect(it).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Spedizione Kon-Tiki<\/button>/);
    const en = markup('en', <FlowList flows={[KON_TIKI]} selected={null} onPick={() => {}} />);
    expect(en).toMatch(/<button[^>]*aria-pressed="false"[^>]*>Kon-Tiki expedition<\/button>/);
  });
});

describe('the voyage in the panel (#270 PR 2)', () => {
  for (const lang of ['en', 'it'] as const) {
    it(`shows the name, the route, the year, the certainty, the not-a-route line and the source in ${lang}`, () => {
      const c = catalogues[lang] as Record<string, string>;
      const html = markup(lang, <FlowPanel flow={KON_TIKI} onClear={() => {}} />);
      expect(html).toContain(lang === 'it' ? 'Spedizione Kon-Tiki' : 'Kon-Tiki expedition');
      // A place with no Italian name shows its English one, marked as such.
      expect(html).toContain(c['flow.route']!.replace('{from}', 'Callao').replace('{to}', 'Raroia'));
      expect(html).toContain('>1947<');
      expect(html).toContain(`data-certainty="reconstruction">${c['flow.certainty.reconstruction']}<`);
      expect(html).toContain(c['flow.notRoute']);
      expect(html).toContain('href="https://www.wikidata.org/wiki/Q66666935"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).toContain(`>${c['flow.clear']}<`);
      expect(html).toContain(`data-testid="flow-announce">${c['flow.announce']!.replace('{name}', lang === 'it' ? 'Spedizione Kon-Tiki' : 'Kon-Tiki expedition')}<`);
    });
  }

  it('says the line is not the route only when the basis is the end points', () => {
    const real: Flow = { ...KON_TIKI, segments: [{ ...KON_TIKI.segments[0]!, basis: 'source', certainty: 'certain' }] };
    const html = markup('en', <FlowPanel flow={real} onClear={() => {}} />);
    expect(html).not.toContain('flow-not-route');
    expect(html).toContain('>Certain<');
  });

  it('names the Julian calendar when the segment carries the note', () => {
    const julian: Flow = { ...KON_TIKI, segments: [{ ...KON_TIKI.segments[0]!, calendarNote: 'julian' }] };
    expect(markup('en', <FlowPanel flow={julian} onClear={() => {}} />)).toContain('Converted from the Julian calendar');
  });

  it('writes a name from the data as text, never as markup', () => {
    const evil: Flow = { ...KON_TIKI, names: { en: '<img src=x onerror=alert(1)>' } };
    const html = markup('en', <FlowPanel flow={evil} onClear={() => {}} />);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });
});

describe('voyageYears', () => {
  const range = (a: string, b: string) => `${a} - ${b}`;
  it('gives one year for a voyage inside a year, and a range for one that spans years', () => {
    expect(voyageYears(1947.25, 1947.667, 'en', range)).toBe('1947');
    expect(voyageYears(1776.5, 1780.8, 'en', range)).toBe('1776 - 1780');
    // An end exactly at the start of a year belongs to the year before.
    expect(voyageYears(1900.5, 1901, 'en', range)).toBe('1900');
    expect(voyageYears(1900, null, 'en', range)).toBe('1900');
  });
});
