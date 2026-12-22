import { describe, expect, it } from 'vitest';
import { roadId, type Road } from '../../map/roads';
import { catalogues, markup } from '../testing';
import RoadList from './RoadList';
import RoadPanel, { roadYears } from './RoadPanel';

const base: Road = {
  id: roadId(7), name: 'Roma-Ostia', kind: 'main', certainty: 'estimate', dating: 'span', t0: -299, t1: 301,
  lines: [[[12.5, 41.9], [12.3, 41.75]]], bbox: [12.3, 41.75, 12.5, 41.9], km: 23.6,
};
const DATED: Road = { ...base, id: roadId(8), name: 'Lugdunum-Vienna', kind: 'secondary', certainty: 'certain', dating: 'source', t0: 50, t1: 301 };
const evil: Road = { ...base, name: '<img src=x onerror=alert(1)>' };

describe('the list of roads in view (#270 PR 3, WCAG 2.1.1)', () => {
  it('has one button per road with its length, marks the selected one, and speaks the reader language', () => {
    const it = markup('it', <RoadList roads={[base, DATED]} selected={base.id} onPick={() => {}} />);
    expect(it).toContain(catalogues.it['road.list' as keyof typeof catalogues.it]);
    expect(it).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Roma-Ostia<span[^>]*> circa 24 km<\/span><\/button>/);
    const en = markup('en', <RoadList roads={[base, DATED]} selected={null} onPick={() => {}} />);
    expect(en).toMatch(/<button[^>]*aria-pressed="false"[^>]*>Lugdunum-Vienna<span[^>]*> about 24 km/);
    expect((en.match(/data-testid="road-list-item"/g) ?? []).length).toBe(2);
  });
});

describe('the road in the panel (#270 PR 3)', () => {
  for (const lang of ['en', 'it'] as const) {
    it(`shows the name, class, length, years, certainty, the dating note and the source in ${lang}`, () => {
      const c = catalogues[lang] as Record<string, string>;
      const html = markup(lang, <RoadPanel road={base} onClear={() => {}} />);
      expect(html).toContain('Roma-Ostia');
      expect(html).toContain(`data-testid="road-class">${c['road.class.main']}<`);
      expect(html).toContain(c['road.km']!.replace('{km}', '24'));
      expect(html).toContain(`data-certainty="estimate">${c['road.certainty.estimate']}<`);
      // An undated road says it has no date and is not claimed to be built at the start of the span.
      expect(html).toContain('data-dating="span"');
      expect(html).toContain(c['road.dating.span']!.replace(/'/g, '&#x27;'));
      expect(html).toContain('href="https://doi.org/10.5281/zenodo.17122148"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).toContain('CC BY 4.0');
      expect(html).toContain(`>${c['road.clear']}<`);
      expect(html).toContain(`data-testid="road-announce">${c['road.announce']!.replace('{name}', 'Roma-Ostia')}<`);
    });
  }

  it('says the source dates the road, and names the class, when it does', () => {
    const html = markup('en', <RoadPanel road={DATED} onClear={() => {}} />);
    expect(html).toContain('data-dating="source"');
    expect(html).toContain('Dated by the source');
    expect(html).not.toContain('gives no date');
    expect(html).toContain('>Secondary road<');
    expect(html).toContain('>Certain: within');
  });

  it('writes a name from the data as text, never as markup', () => {
    const html = markup('en', <RoadPanel road={evil} onClear={() => {}} />);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });
});

describe('roadYears', () => {
  const range = (a: string, b: string) => `${a} - ${b}`;
  it('gives one year for a road drawn for one year, and a range otherwise; the end is the start of the year after the last', () => {
    expect(roadYears(406, 407, 'en', range)).toBe('406 CE');
    expect(roadYears(50, 301, 'en', range)).toBe('50 CE - 300 CE');
    expect(roadYears(-299, 301, 'en', range)).toBe('300 BCE - 300 CE');
    expect(roadYears(-299, 301, 'it', range)).toBe('300 a.C. - 300 d.C.');
  });
});
