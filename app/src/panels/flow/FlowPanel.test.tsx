import { describe, expect, it } from 'vitest';
import type { Flow } from '../../map/flows';
import { catalogues, markup } from '../testing';
import FlowList, { LIST_LENGTH } from './FlowList';
import FlowPanel, { capeOf, voyageYears } from './FlowPanel';

const KON_TIKI: Flow = {
  id: 'flow:wd:Q66666935', kind: 'voyage', qid: 'Q66666935', names: { en: 'Kon-Tiki expedition', it: 'Spedizione Kon-Tiki' },
  from: { qid: 'Q1', names: { en: 'Callao', it: 'Callao' }, point: [-77.1, -12.05] }, to: { qid: 'Q2', names: { en: 'Raroia' }, point: [-142.4, -16.05] },
  segments: [{ id: 'flow:wd:Q66666935#1', line: [[-77.1, -12.05], [-142.4, -16.05]], t0: 1947.25, t1: 1947.667, certainty: 'reconstruction', basis: 'endpoints', sourceId: 'src:wikidata-expeditions', ref: 'Q66666935' }],
};

describe('the list of voyages at the date (#270 PR 2, WCAG 2.1.1)', () => {
  it('has one button per voyage, in the reader language, and marks the selected one', () => {
    const it = markup('it', <FlowList flows={[KON_TIKI]} t={1947.4} span={20} selected={KON_TIKI.id} onPick={() => {}} />);
    expect(it).toContain(catalogues.it['flow.list' as keyof typeof catalogues.it]);
    expect(it).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Spedizione Kon-Tiki<\/button>/);
    const en = markup('en', <FlowList flows={[KON_TIKI]} t={1947.4} span={20} selected={null} onPick={() => {}} />);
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

/** Fontenay, as `flows/flows.json` has it; `n` makes others, one year apart. */
const house = (n = 0): Flow => ({
  id: `flow:wd:Q${464918 + n}`, kind: 'foundation', qid: `Q${464918 + n}`, names: n ? { en: `House ${n}` } : { en: 'Abbey of Fontenay', it: 'abbazia di Fontenay' },
  from: { qid: 'Q647070', names: { en: 'Clairvaux Abbey', it: 'abbazia di Clairvaux' }, point: [4.79, 48.15] }, to: { qid: `Q${464918 + n}`, names: { en: 'Abbey of Fontenay' }, point: [4.39, 47.64] },
  segments: [{ id: `flow:wd:Q${464918 + n}#1`, line: [[4.79, 48.15], [4.39, 47.64]], t0: 1118 + n, t1: null, certainty: 'reconstruction', basis: 'endpoints', sourceId: 'src:wikidata-mother-houses', ref: `Q${464918 + n}` }],
});

describe('monastic foundations in the panel (#270)', () => {
  for (const lang of ['en', 'it'] as const) {
    it(`says daughter house of, the year and that the line shows no route in ${lang}`, () => {
      const c = catalogues[lang] as Record<string, string>;
      const mother = lang === 'it' ? 'abbazia di Clairvaux' : 'Clairvaux Abbey';
      const html = markup(lang, <FlowPanel flow={house()} onClear={() => {}} />);
      expect(html).toContain(c['flow.foundation.heading']);
      expect(html).toContain(`data-testid="flow-route">${c['flow.foundation.route']!.replace('{from}', mother).replace('{year}', '1118')}<`);
      expect(html).toContain(`<dt>${c['flow.foundation.when']}</dt><dd data-testid="flow-when">1118<`);
      expect(html).toContain(c['flow.foundation.notRoute']!.replaceAll("'", '&#x27;'));
      expect(html).toContain(`>${c['flow.certainty.reconstruction']}<`);
      expect(html).toContain('href="https://www.wikidata.org/wiki/Q464918"');
      expect(html).not.toContain(c['flow.heading']);
    });
  }

  it('lists the newest first, folds the older ones, and keeps voyages in their own list', () => {
    const flows = [...Array.from({ length: LIST_LENGTH + 3 }, (_, n) => house(n)), KON_TIKI];
    const html = markup('en', <FlowList flows={flows} t={1200} span={20} selected={null} onPick={() => {}} />);
    const [shown, folded] = html.slice(html.indexOf('foundation-list')).split('<details');
    expect(shown!.match(/data-testid="foundation-list-item"/g)).toHaveLength(LIST_LENGTH);
    expect(shown!.indexOf('House 10<')).toBeLessThan(shown!.indexOf('House 9<'));
    expect(folded).toContain('Show 3 earlier foundations');
    expect(folded!.match(/data-testid="foundation-list-item"/g)).toHaveLength(3);
    expect(folded).toContain('Abbey of Fontenay<span class="road-list-km"> Daughter house of Clairvaux Abbey, founded in 1118<');
    expect(html.match(/data-testid="flow-list-item"/g)).toHaveLength(1);
  });

  it('has no voyage heading when no voyage is at the date, and no fold for a short list', () => {
    const html = markup('en', <FlowList flows={[house()]} t={1200} span={20} selected={null} onPick={() => {}} />);
    expect(html).not.toContain('data-testid="flow-list"');
    expect(html).not.toContain('<details');
  });
});

const texel = (id = 'flow:das:out:pl001-pl002:cape', voyages = 12): Flow => ({
  id, kind: 'trade', names: { en: `Texel to Batavia ${voyages}`, it: `Da Texel a Batavia ${voyages}` },
  from: { qid: 'Q1', names: { en: 'Texel' }, point: [4.8, 53] }, to: { qid: 'Q2', names: { en: 'Batavia', it: 'Batavia' }, point: [106.8, -6.1] },
  segments: [{ id: `${id}#1`, line: [[4.8, 53], [106.8, -6.1]], t0: 1652, t1: 1671, periods: [[1652, 1661, 4], [1661, 1671, voyages]], certainty: 'reconstruction', basis: 'endpoints', sourceId: 'src:das-voyages', ref: 'das:101' }],
});

describe('Dutch East India voyages in the panel (#270)', () => {
  const plain = (s: string) => s.replaceAll("'", '&#x27;');
  for (const lang of ['en', 'it'] as const) {
    it(`says whose ships, how many by decade, what is not counted and where to check in ${lang}`, () => {
      const c = catalogues[lang] as Record<string, string>;
      const html = markup(lang, <FlowPanel flow={texel()} onClear={() => {}} />);
      expect(html).toContain(c['flow.trade.heading']);
      expect(html).toContain(c['flow.trade.route.call']!.replace('{from}', 'Texel').replace('{to}', 'Batavia').replace('{count}', '16'));
      expect(html).toContain(`${plain(c['flow.trade.scope']!)} ${plain(c['flow.trade.left.out']!)}`);
      expect(html.match(/<th scope="row">[^<]*<\/th><td>\d+<\/td>/g)).toHaveLength(2);
      expect(html).toMatch(/<th scope="row">1661[^<]*1670<\/th><td>12<\/td>/);
      expect(html).toContain(plain(c['flow.trade.notRoute.call']!));
      expect(html).toContain(`<a href="https://resources.huygens.knaw.nl/das/detailVoyage/101" target="_blank" rel="noopener noreferrer">${c['flow.trade.first']}</a>`);
      expect(html).not.toContain('wikidata.org');
    });
  }

  it('names the regions left out, with China on the way home', () => {
    const c = catalogues.en as Record<string, string>;
    const home = markup('en', <FlowPanel flow={texel('flow:das:home:pl002-pl001')} onClear={() => {}} />);
    expect(home).toContain(c['flow.trade.left.home']);
    for (const region of ['Ceylon', 'China', 'Bengal']) expect(c['flow.trade.left.home']).toContain(region);
  });

  it('says that the register has a gap only for the way home, in the years the text names', () => {
    const gap = catalogues.en['flow.trade.gap' as keyof typeof catalogues.en];
    const shown = (id: string, t0: number) => {
      const f = texel(id);
      return markup('en', <FlowPanel flow={{ ...f, segments: [{ ...f.segments[0]!, t0, t1: t0 + 5, periods: [[t0, t0 + 5, 6]] }] }} onClear={() => {}} />).includes(gap);
    };
    const home = 'flow:das:home:pl002-pl001';
    expect([1599, 1600, 1609, 1610, 1669, 1670, 1689, 1690].filter((y) => shown(home, y))).toEqual([1600, 1609, 1670, 1689]);
    expect(shown('flow:das:out:pl001-pl002', 1675)).toBe(false);
    for (const y of ['1600', '1609', '1670', '1689']) expect(gap).toContain(y);
  });

  it('says why the line passes the Cape, or not', () => {
    expect(capeOf({ id: 'flow:das:out:pl001-pl002:cape' })).toBe('call');
    expect(capeOf({ id: 'flow:das:out:pl001-pl002' })).toBe('none');
    expect(capeOf({ id: 'flow:das:out:pl001-pl066' })).toBe('ends');
    expect(markup('en', <FlowPanel flow={texel('flow:das:out:pl001-pl002')} onClear={() => {}} />)).toContain('columns for the Cape have no date');
  });

  it('gives the number as part of a pair of ports when the Cape splits it, and as the whole when it does not', () => {
    const route = (id: string) => /data-testid="flow-route">([^<]*)</.exec(markup('en', <FlowPanel flow={texel(id)} onClear={() => {}} />))![1];
    expect(route('flow:das:out:pl001-pl002:cape')).toContain('with a dated call at the Cape');
    expect(route('flow:das:out:pl001-pl002')).toContain('with no dated call at the Cape');
    expect(route('flow:das:out:pl001-pl066')).toBe('From Texel to Batavia. The register counts 16 voyages that arrived.');
  });

  it('links a voyage number, and writes any other reference as text', () => {
    const f = texel();
    const source = (ref: string) => markup('en', <FlowPanel flow={{ ...f, segments: [{ ...f.segments[0]!, ref }] }} onClear={() => {}} />);
    expect(source('das:7')).toContain('href="https://resources.huygens.knaw.nl/das/detailVoyage/7"');
    for (const ref of ['das:1/../x', 'das:0', 'das:1?x=1', 'Q1']) {
      expect(source(ref)).not.toContain('detailVoyage');
      expect(source(ref)).toContain(ref);
    }
  });

  it('lists the routes of the decade at the date, the busiest first, and folds the others', () => {
    const flows = Array.from({ length: LIST_LENGTH + 2 }, (_, n) => texel(`flow:das:out:pl0${10 + n}-pl002`, n + 5));
    const html = markup('en', <FlowList flows={flows} t={1665} span={1} selected={null} onPick={() => {}} />);
    const [shown, folded] = html.slice(html.indexOf('trade-list')).split('<details');
    expect(shown!.match(/data-testid="trade-list-item"/g)).toHaveLength(LIST_LENGTH);
    expect(shown!.indexOf('Batavia 14<')).toBeLessThan(shown!.indexOf('Batavia 13<'));
    expect(shown).toMatch(/1661[^<]*1670, voyages: 14</);
    expect(folded).toContain('Show 2 more');
    expect(html).not.toContain('data-testid="flow-list"');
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
