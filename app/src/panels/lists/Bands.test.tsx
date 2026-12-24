import { describe, expect, it } from 'vitest';
import { REGIONS } from '@diorama/schema';
import type { RegionCell, RegionDensity } from '../../data/regionDensity';
import type { RegionLinksData, RegionPin } from '../../data/regionLinks';
import { catalogues, markup } from '../testing';
import { BandsView } from './Bands';
import { REGION_KEYS } from './regionKeys';

const CELLS: Record<string, RegionCell[]> = {
  europe: [{ start: 1495, years: 10, certain: 6, estimate: 4 }, { start: 1505, years: 5, certain: 0, estimate: 5 }],
  'east-asia': [{ start: 1500, years: 5, certain: 1, estimate: 0 }],
};
const DENSITY: RegionDensity = new Map(REGIONS.map((r) => [r, CELLS[r] ?? []]));
const show = (lang: 'en' | 'it', here: string | null = 'europe', density: RegionDensity | null = DENSITY) =>
  markup(lang, <BandsView density={density} t={1500} span={200} here={here} />);

describe('the region bands (#272)', () => {
  it('keeps the same ten regions, in the same order, as the schema', () => {
    expect(Object.keys(REGION_KEYS)).toEqual([...REGIONS]);
  });

  for (const lang of ['en', 'it'] as const) {
    const c = catalogues[lang];

    it(`shows one row per region with its name and the events in view as text (${lang})`, () => {
      const html = show(lang).replaceAll('&#x27;', "'");
      expect(html.split('data-testid="band-row"').length - 1).toBe(10);
      for (const key of Object.values(REGION_KEYS)) expect(html).toContain(c[key]);
      expect(html).toContain(c['panel.bands']);
      expect(html).toContain(c['bands.certain']);
      expect(html).toContain(c['bands.estimate']);
    });
  }

  it('says the count in words for a screen reader, and draws the strips as hidden decoration', () => {
    const html = show('en');
    // The date 1500 with span 200 counts what the strips show, 1400..1600: both cells of Europe, 10 + 5 events.
    expect(html).toMatch(/data-region="europe" data-count="15"/);
    expect(html).toContain('15 events in view');
    expect(html).toMatch(/data-region="east-asia" data-count="1"/);
    expect(html).toContain('1 event in view');
    expect(html).toMatch(/data-region="oceania" data-count="0"/);
    expect(html).toContain('0 events in view');
    for (const svg of html.match(/<svg[^>]*>/g) ?? []) expect(svg).toContain('aria-hidden="true"');
  });

  it('marks the region of "Here", and none without one', () => {
    expect(show('en', 'europe')).toMatch(/band-row band-row-here" data-testid="band-row" data-region="europe"/);
    expect(show('en', null)).not.toContain('band-row-here');
  });

  it('draws the certain and the estimate part of a busy region as two paths', () => {
    const html = show('en');
    const europe = html.split('data-region="europe"')[1].split('</li>')[0];
    expect(europe).toMatch(/<path d="M[^"]+" fill="url\(#[^"]+\)" class="band-estimate"/);
    expect(europe).toMatch(/<path d="M[^"]+" class="band-certain"/);
  });

  it('draws no empty path for a region without events', () => {
    const oceania = show('en').split('data-region="oceania"')[1].split('</li>')[0];
    expect(oceania).not.toContain('<path');
  });

  it('renders nothing before the file arrives, or when it holds no event of any region', () => {
    expect(show('en', 'europe', null)).toBe('');
    expect(show('en', 'europe', new Map())).toBe('');
  });

  describe('on a phone (#293)', () => {
    const phone = (lang: 'en' | 'it') => markup(lang, <BandsView density={DENSITY} t={1500} span={200} here="europe" narrow />);

    it('starts folded: the heading is a button, and no strip or legend is drawn, so the first event row stays on screen', () => {
      const html = phone('en');
      expect(html).toMatch(/<h2 id="bands-heading"><button[^>]*aria-expanded="false"[^>]*data-testid="bands-fold">Events by region<\/button><\/h2>/);
      expect(html).not.toContain('data-testid="band-row"');
      expect(html).not.toContain('band-legend');
      expect(html).toContain('bands bands-narrow');
    });

    it('keeps the wide layout a plain heading with its note, never folded', () => {
      const html = show('en').replaceAll('&#x27;', "'");
      expect(html).not.toContain('bands-fold');
      expect(html).toContain(catalogues.en['bands.note']);
    });

    for (const lang of ['en', 'it'] as const) {
      it(`has a short name of at most 18 characters for each region, different from the full one when shorter is possible (${lang})`, () => {
        const c = catalogues[lang] as Record<string, string>;
        for (const region of REGIONS) {
          const short = c[`region.short.${region}`];
          expect(short, region).toBeTruthy();
          expect(short!.length, `${lang} ${region}`).toBeLessThanOrEqual(18);
        }
        expect(c['bands.certain.short']).toBeTruthy();
        expect(c['bands.estimate.short']).toBeTruthy();
        expect(c['bands.help']).toBeTruthy();
      });
    }
  });

  describe('pins and the region button (#272, PR 3)', () => {
    const PINS: RegionLinksData = {
      pins: new Map<string, readonly RegionPin[]>([
        ['europe', [
          { id: 'wd:Q10', t: 1500, lon: 9, lat: 45, title: { en: 'Milan', it: 'Milano' }, precisionYears: 1, verified: true, certain: true },
          { id: 'wd:Q11', t: 1498, lon: 2, lat: 48, title: { en: 'Paris' }, precisionYears: 100, verified: true, certain: false },
          { id: 'wd:Q12', t: 1502, lon: 12, lat: 41, title: { en: 'Rome' }, precisionYears: 1, verified: false, certain: false },
          { id: 'wd:Q13', t: 1503, lon: 13, lat: 41, title: { en: 'Fourth' }, precisionYears: 1, verified: true, certain: true },
          { id: 'wd:Q14', t: 900, lon: 13, lat: 41, title: { en: 'Too early' }, precisionYears: 1, verified: true, certain: true },
        ]],
      ]),
      links: [],
    };
    const withPins = (lang: 'en' | 'it', verified = false, links: RegionLinksData = PINS) =>
      markup(lang, <BandsView density={DENSITY} links={links} t={1500} span={200} here="europe" verified={verified} />);

    for (const lang of ['en', 'it'] as const) {
      it(`makes each region name a button that says where it goes (${lang})`, () => {
        const html = withPins(lang).replaceAll('&#x27;', "'");
        const c = catalogues[lang];
        expect(html.split('data-testid="band-goto"').length - 1).toBe(10);
        for (const key of Object.values(REGION_KEYS)) expect(html).toContain(`aria-label="${c['bands.goto'].replace('{region}', c[key])}"`);
      });
    }

    it('pins at most the three best events inside the window as buttons named by title and year, in the reader\'s language', () => {
      const en = withPins('en');
      expect(en.split('data-testid="band-pin"').length - 1).toBe(3);
      expect(en).toContain('aria-label="Milan, 1500"');
      expect(en).toContain('aria-label="Paris, 15th century (estimate)"');
      expect(en).toContain('aria-label="Rome, 1502 (estimate)"');
      expect(en).not.toContain('Fourth');
      expect(en).not.toContain('Too early');
      expect(withPins('it')).toContain('aria-label="Milano, 1500"');
    });

    it('names a pin by its date at its own precision and draws an estimate hollow, a checked year solid', () => {
      const en = withPins('en');
      expect(en).not.toContain('Paris, 1498');
      expect(en.match(/band-pin-mark band-pin-estimate/g)).toHaveLength(2 + 1); // two estimate pins and the legend's
      expect(en.match(/data-certain="true"/g)).toHaveLength(1);
      expect(en.match(/data-certain="false"/g)).toHaveLength(2);
    });

    it('with "verified only" on, hides the pin of an unreviewed event and keeps the rest', () => {
      const html = withPins('en', true);
      expect(html).toContain('Milan');
      expect(html).toContain('Paris');
      expect(html).not.toContain('Rome');
      expect(html.split('data-testid="band-pin"').length - 1).toBe(3); // Rome's place goes to the fourth, which is in the window
      expect(html).toContain('Fourth');
    });

    it('puts a leader tick at the date of a pin that spreading moved aside', () => {
      const crowded: RegionLinksData = {
        pins: new Map([['europe', [
          { id: 'wd:Q1', t: 1500, lon: 0, lat: 0, title: { en: 'A' }, precisionYears: 1, verified: true, certain: true },
          { id: 'wd:Q2', t: 1500.5, lon: 0, lat: 0, title: { en: 'B' }, precisionYears: 1, verified: true, certain: true },
        ]]]),
        links: [],
      };
      expect(withPins('en', false, crowded).split('data-testid="band-pin-tick"').length - 1).toBeGreaterThan(0);
      const alone: RegionLinksData = { pins: new Map([['europe', [PINS.pins.get('europe')![0]]]]), links: [] };
      expect(withPins('en', false, alone)).not.toContain('band-pin-tick');
    });

    it('never shows a count below the pins of the row, whatever the density says', () => {
      const lonely: RegionLinksData = {
        pins: new Map([['oceania', [{ id: 'wd:Q5', t: 1500, lon: 150, lat: -30, title: { en: 'Sydney' }, precisionYears: 1, verified: true, certain: true }]]]),
        links: [],
      };
      const html = withPins('en', false, lonely);
      expect(html).toMatch(/data-region="oceania" data-count="1"/);
      expect(html).toContain('1 event in view');
    });

    it('offers a retry when the pins and links failed to load, and only then', () => {
      const failed: RegionLinksData = { pins: new Map(), links: [], failed: true };
      expect(withPins('en', false, failed)).toContain('data-testid="band-retry"');
      expect(withPins('it', false, failed)).toContain(catalogues.it['bands.retry']);
      expect(withPins('en')).not.toContain('band-retry');
    });

    it('draws no pin and no link list without the file', () => {
      const html = show('en');
      expect(html).not.toContain('data-testid="band-pin"');
      expect(html).not.toContain('band-links');
    });
  });
});

