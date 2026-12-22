import { describe, expect, it } from 'vitest';
import e2e from '../../../e2e/fixtures/dress/europe-1500-1800.json' with { type: 'json' };
import { catalogues, markup } from '../testing';
import { DressView, Lightbox } from './Dress';
import { parseDress } from './shard';

/** #280: the section and its lightbox in English and Italian (the browser behaviour is in `app/e2e/dress.spec.ts`). */

const shard = parseDress(e2e, 'europe', '1500-1800')!;
const clean = (html: string) => html.replace(/<!-- -->/g, '').replace(/&#x27;/g, "'");

describe('DressView', () => {
  it.each(['en', 'it'] as const)('shows the heading, the area, a grid of lazy thumbnails with badges and the count in %s', (lang) => {
    const c = catalogues[lang];
    const html = clean(markup(lang, <DressView shard={shard} />));
    expect(html).toContain(`>${c['dress.heading']}</h2>`);
    expect(html).toContain(`${c['region.europe']}, ${c['dress.era.1500-1800']}`);
    expect(html).toContain(`aria-label="${c['dress.list']}"`);
    expect(html.match(/<li data-testid="dress-item"/g)).toHaveLength(4);
    // The 240 px file, with its size set and loaded lazily; the 960 px file is not in the page until the lightbox opens.
    expect(html).toContain('src="/data/dress/img/met-1001-240.webp"');
    expect(html).toContain('width="160" height="240"');
    expect(html).toContain('width="240" height="180"');
    expect(html.match(/loading="lazy"/g)).toHaveLength(4);
    expect(html).not.toContain('-960.webp');
    expect(html).not.toContain('<dialog');
    // The badge has its word, twice artefact and twice depiction.
    expect(html.split(c['dress.badge.artefact']).length - 1).toBe(2);
    expect(html.split(c['dress.badge.depiction']).length - 1).toBe(2);
    expect(html).toContain('Test doublet (fixture)');
    expect(html).toContain('ca. 1600');
    expect(html).toContain(c['dress.count'].replace('{shown}', '4').replace('{eligible}', new Intl.NumberFormat(lang).format(4210)));
  });

  it('opens nothing by itself and gives each tile a dialog opener', () => {
    const html = markup('en', <DressView shard={shard} />);
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(4);
  });
});

describe('Lightbox', () => {
  const noop = () => undefined;
  it.each(['en', 'it'] as const)('shows the 960 px picture and every fact in %s', (lang) => {
    const c = catalogues[lang];
    const html = clean(markup(lang, <Lightbox items={shard.items} at={0} onAt={noop} onClose={noop} />));
    expect(html).toContain('<img src="/data/dress/img/cleveland-2001-960.webp" alt="Test doublet (fixture)" width="640" height="960"');
    expect(html).toMatch(/<dialog[^>]* aria-labelledby="([^"]+)"/);
    const id = /aria-labelledby="([^"]+)"/.exec(html)![1];
    expect(html).toContain(`<h3 id="${id}"`);
    expect(html).toContain(c['dress.counter'].replace('{n}', '1').replace('{total}', '4'));
    expect(html).toContain('Fixture Workshop');
    expect(html).toContain('The Cleveland Museum of Art');
    expect(html).toContain('<a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noopener noreferrer">CC0 1.0</a>');
    expect(html).toContain(`href="https://clevelandart.org/art/1900.2001" target="_blank" rel="noopener noreferrer">${c['dress.museumPage']}`);
    expect(html).toContain(c['dress.note.artefact']);
    expect(html).toContain(c['dress.close']);
    expect(html).toContain(c['dress.prev']);
  });

  it('shows the depiction note and no maker row for an item without a maker', () => {
    const html = clean(markup('en', <Lightbox items={shard.items} at={3} onAt={noop} onClose={noop} />));
    expect(html).toContain(catalogues.en['dress.note.depiction']);
    expect(html).not.toContain('data-testid="dress-fact-maker"');
    expect(html).toContain('www.metmuseum.org/art/collection/search/1002');
  });
});
