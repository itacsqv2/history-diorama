import { describe, expect, it } from 'vitest';
import { Photo, PhotoGallery, UNKNOWN_AUTHOR, licenceFacts, photoAllowed, shownImages, type PhotoRecord } from './Photo';
import { catalogues, markup } from './testing';

/**
 * #130: the photo of an event or place, in English and Italian. The record is the fixture's own (Helsinki
 * Cathedral, Q1757, a Wikimedia Commons file under CC BY-SA 4.0 with its real author and file page).
 */

const HELSINKI: PhotoRecord = {
  file: 'media/Q1757.webp',
  width: 320,
  height: 210,
  author: 'Old Pionear',
  license: 'CC-BY-SA-4.0',
  licenseName: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  page: 'https://commons.wikimedia.org/wiki/File:Helsinki_Lutheran_Cathedral_(panoraaman%C3%A4k%C3%B6ala)-2_(s%C3%A4%C3%A4t%C3%B6).jpg',
  title: 'Helsinki Lutheran Cathedral (panoraamanäköala)-2 (säätö).jpg',
};

describe('Photo (#130)', () => {
  it.each(['en', 'it'] as const)('shows the thumbnail with its author, licence and file page in %s', (lang) => {
    const html = markup(lang, <Photo id="wd:Q1757" photo={HELSINKI} name="Helsinki" />);
    const c = catalogues[lang];
    expect(html).toContain('<img src="/data/media/Q1757.webp" width="320" height="210"');
    expect(html).toContain(`alt="${c['photo.alt'].replace('{name}', 'Helsinki')}"`);
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
    expect(html).toContain(c['photo.by']);
    expect(html).toMatch(/<span dir="auto"[^>]*>Old Pionear<\/span>/);
    expect(html).toContain('<a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>');
    expect(html).toContain(`rel="noopener noreferrer">${c['photo.commons']}</a>`);
    expect(html).toContain(`href="${HELSINKI.page}"`);
  });

  it('says it in Italian', () => {
    const html = markup('it', <Photo id="wd:Q1757" photo={HELSINKI} name="Helsinki" />);
    expect(html).toContain('alt="Immagine di Helsinki"');
    expect(html).toContain('Autore: '); // the prefix names the author for every role, so it is not "Photo:"
  });

  it('renders nothing, no empty box, when the record has no photo', () => {
    expect(markup('en', <Photo id="wd:Q1757" photo={undefined} name="Helsinki" />)).toBe('');
  });

  it('names the file when the subject has no name', () => {
    expect(markup('en', <Photo id="wd:Q1757" photo={HELSINKI} name={null} />)).toContain('alt="Picture of Helsinki Lutheran Cathedral');
  });

  it('shows the author as text, never as markup', () => {
    const html = markup('en', <Photo id="wd:Q1757" photo={{ ...HELSINKI, author: '<img src=x onerror=alert(1)>' }} name="Helsinki" />);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('shows an author with a <b> tag as that text, not as bold markup', () => {
    const html = markup('en', <Photo id="wd:Q1757" photo={{ ...HELSINKI, author: 'Jane <b>Doe</b> &amp; Co' }} name="Helsinki" />);
    expect(html).not.toContain('<b>');
    expect(html).toContain('Jane &lt;b&gt;Doe&lt;/b&gt; &amp;amp; Co');
  });

  const REJECTED = [
    ['a licence outside the allowlist', { license: 'CC-BY-NC-4.0' }],
    ['GFDL', { license: 'GFDL-1.3' }],
    ['NC as a port of CC BY', { license: 'CC-BY-4.0-NC', licenseName: 'CC BY 4.0 NC', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/nc/' }],
    ['ND as a port of CC BY-SA', { license: 'CC-BY-SA-4.0-ND', licenseName: 'CC BY-SA 4.0 ND', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/nd/' }],
    ['a port of one letter', { license: 'CC-BY-SA-4.0-D' }],
    ['a version outside 1 to 4', { license: 'CC-BY-SA-5.0' }],
    ['the CC BY-SA code with the NC page', { licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/' }],
    ['the CC BY-SA code with a CC BY 3.0 page', { licenseUrl: 'https://creativecommons.org/licenses/by/3.0/' }],
    ['a licence name that is not the code\'s', { licenseName: 'CC BY 4.0' }],
    ['a licence page on another site', { licenseUrl: 'https://example.org/licence' }],
    ['a licence page on creativecommons.org.evil.com', { licenseUrl: 'https://creativecommons.org.evil.com/licenses/by-sa/4.0/' }],
    ['a protocol-relative licence page', { licenseUrl: '//creativecommons.org/licenses/by-sa/4.0/' }],
    ['a Commons URL instead of a self-hosted file', { file: 'https://upload.wikimedia.org/x.webp' }],
    ['a path outside media/', { file: '../secret.webp' }],
    ['a dot-dot after the file name', { file: 'media/Q1757.webp/../../x.webp' }],
    ['an encoded slash in the file', { file: 'media%2FQ1757.webp' }],
    ['a file of another item', { file: 'media/Q1.webp' }],
    ['a file page on another site', { page: 'https://example.org/wiki/File:A.jpg' }],
    ['a file page on commons.wikimedia.org.evil.com', { page: 'https://commons.wikimedia.org.evil.com/wiki/File:A.jpg' }],
    ['a file page with a userinfo host', { page: 'https://commons.wikimedia.org@evil.com/wiki/File:A.jpg' }],
    ['a file page with a backslash host', { page: 'https://commons.wikimedia.org\\@evil.com/wiki/File:A.jpg' }],
    ['a protocol-relative file page', { page: '//commons.wikimedia.org/wiki/File:A.jpg' }],
    ['an http file page', { page: 'http://commons.wikimedia.org/wiki/File:A.jpg' }],
    ['a javascript: file page', { page: 'javascript:alert(1)' }],
    ['no author', { author: ' ' }],
    ['a width of 321', { width: 321 }],
    ['a height of 321', { height: 321 }],
    ['a width of 0', { width: 0 }],
    ['a height of 0', { height: 0 }],
    ['a width that is not an integer', { width: 100.5 }],
    ['a width that is NaN', { width: Number.NaN }],
  ] as const;

  it.each(REJECTED)('draws nothing for %s', (_name, change) => {
    const bad = { ...HELSINKI, ...change } as PhotoRecord;
    expect(photoAllowed(bad, 'wd:Q1757')).toBe(false);
    expect(markup('en', <Photo id="wd:Q1757" photo={bad} name="Helsinki" />)).toBe('');
  });

  it.each([
    ['a founding record', 'wd:Q1757#P571'],
    ['a start-date record', 'wd:Q1757#P580'],
    ['a point-in-time record', 'wd:Q1757#P585'],
    ['a NOAA earthquake', 'noaa-eq:1757'],
    ['a test event', 'test:e1'],
    ['an ID that is not a QID', 'wd:Q'],
    ['an ID with a leading zero', 'wd:Q0757'],
    ['an item other than the file\'s', 'wd:Q1'],
  ])('draws nothing on %s, even with a valid photo record', (_name, id) => {
    expect(photoAllowed(HELSINKI, id)).toBe(false);
    expect(markup('en', <Photo id={id} photo={HELSINKI} name="Helsinki" />)).toBe('');
  });

  it('has one table of licence names and pages, the pipeline\'s', () => {
    expect(licenceFacts('CC0-1.0')).toEqual({ name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' });
    expect(licenceFacts('LicenseRef-PublicDomain')).toEqual({ name: 'Public domain', url: 'https://creativecommons.org/publicdomain/mark/1.0/' });
    expect(licenceFacts('CC-BY-SA-4.0')).toEqual({ name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' });
    expect(licenceFacts('CC-BY-3.0-DE')).toEqual({ name: 'CC BY 3.0 DE', url: 'https://creativecommons.org/licenses/by/3.0/de/' });
    expect(licenceFacts('CC-BY-3.0-IGO')).toEqual({ name: 'CC BY 3.0 IGO', url: 'https://creativecommons.org/licenses/by/3.0/igo/' });
    expect(licenceFacts('CC-BY-NC-4.0')).toBeNull();
    expect(licenceFacts('CC-BY-4.0-NC')).toBeNull();
    expect(licenceFacts('CC-BY-SA-4.0-ND')).toBeNull();
  });

  it('draws nothing once the file has failed to load, and only for that file', () => {
    expect(shownImages(HELSINKI, undefined, 'wd:Q1757', new Set(['media/Q1757.webp']))).toEqual([]);
    expect(shownImages(HELSINKI, undefined, 'wd:Q1757', new Set(['media/Q9.webp']))).toHaveLength(1);
  });

  it.each(['CC0-1.0', 'LicenseRef-PublicDomain', 'CC-BY-2.0', 'CC-BY-SA-3.0-DE', 'CC-BY-SA-4.0', 'CC-BY-3.0-IGO'])('accepts %s', (license) => {
    expect(photoAllowed({ ...HELSINKI, license, ...(licenceFacts(license) && { licenseName: licenceFacts(license)!.name, licenseUrl: licenceFacts(license)!.url }) }, 'wd:Q1757')).toBe(true);
  });
});

/** #279: the gallery. The records are the fixture's own (Mexico City, Q1489: a photo, a coat of arms with a restriction, a locator map). */
const large = (stem: string, width: number, height: number) => ({ file: `media/${stem}.960.webp`, width, height });
const MEXICO: PhotoRecord[] = [
  {
    file: 'media/Q1489.webp', width: 320, height: 213, large: large('Q1489', 960, 640), role: 'p18', author: 'Gobierno CDMX', license: 'CC0-1.0',
    licenseName: 'CC0 1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', page: 'https://commons.wikimedia.org/wiki/File:A.jpg', title: 'A.jpg',
  },
  {
    file: 'media/Q1489-1.webp', width: 266, height: 320, large: large('Q1489-1', 799, 960), role: 'p94', restrictions: ['insignia'], author: UNKNOWN_AUTHOR,
    license: 'LicenseRef-PublicDomain', licenseName: 'Public domain', licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
    page: 'https://commons.wikimedia.org/wiki/File:B.svg', title: 'B.svg',
  },
  {
    file: 'media/Q1489-2.webp', width: 320, height: 209, large: large('Q1489-2', 960, 627), role: 'p242', author: 'TUBS', license: 'CC-BY-SA-3.0',
    licenseName: 'CC BY-SA 3.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/', page: 'https://commons.wikimedia.org/wiki/File:C.svg', title: 'C.svg',
  },
];
const noop = () => undefined;
const gallery = (lang: 'en' | 'it', at: number, open = false, list = MEXICO) =>
  markup(lang, <PhotoGallery shown={shownImages(list[0], list, 'wd:Q1489', new Set())} at={at} name="Mexico City" open={open} onAt={noop} onOpen={noop} onFail={noop} />);

describe('Photo gallery (#279)', () => {
  it('shows the hero at 320 px with a role label, a strip of every image and the credit', () => {
    const html = gallery('en', 0);
    expect(html).toContain('<img src="/data/media/Q1489.webp" width="320" height="213" alt="Picture of Mexico City, image 1 of 3" loading="lazy"');
    expect(html).toContain('data-testid="photo-role">Photo</span>');
    expect(html).toContain('aria-label="Image 1 of 3: Photo"');
    expect(html).toContain('aria-label="Image 2 of 3: Coat of arms"');
    expect(html).toContain('aria-label="Image 3 of 3: Locator map"');
    expect(html.match(/data-testid="photo-thumb"/g)).toHaveLength(3);
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('Gobierno CDMX');
    expect(html).not.toContain('data-testid="photo-lightbox"'); // closed
  });

  it('labels the coat of arms and the locator map and writes their alternative text', () => {
    expect(gallery('en', 1)).toContain('alt="Coat of arms of Mexico City, image 2 of 3"');
    expect(gallery('en', 2)).toContain('alt="Map showing where Mexico City is, image 3 of 3"');
    expect(gallery('it', 1)).toContain('alt="Stemma di Mexico City, immagine 2 di 3"');
    expect(gallery('it', 1)).toContain('data-testid="photo-role">Stemma</span>');
    expect(gallery('it', 2)).toContain('Mappa di localizzazione');
  });

  it.each([
    ['en', 'Author unknown', 'Coat of arms or insignia'],
    ['it', 'Autore sconosciuto', 'Stemma o insegna'],
  ] as const)('shows an unknown author and the insignia notice in %s', (lang, unknown, notice) => {
    const html = gallery(lang, 1);
    expect(html).toContain(`data-testid="photo-author">${unknown}</span>`);
    expect(html).not.toContain('>unknown<');
    expect(html).toContain('data-testid="photo-restriction"');
    expect(html).toContain(notice);
    expect(html).toContain('href="https://creativecommons.org/publicdomain/mark/1.0/"');
    expect(gallery(lang, 0)).not.toContain('photo-restriction');
  });

  it('names a restriction word it has no text for, as text', () => {
    const list = [MEXICO[0], { ...MEXICO[1], restrictions: ['insignia', 'moral-rights'] }];
    const html = gallery('en', 1, false, list);
    expect(html).toContain('Commons notes a restriction on this image (moral-rights)');
  });

  it.each(['moral rights', '<b>x</b>', 'Insignia', '1insignia', '-x', 'a'.repeat(32), ''])('draws nothing for the restriction word %j', (word) => {
    const bad = { ...MEXICO[1], restrictions: [word] };
    expect(photoAllowed(bad, 'wd:Q1489', 1)).toBe(false);
  });

  it.each([['en', 'Public domain'], ['it', 'Pubblico dominio']] as const)('writes the public-domain licence through the catalogue in %s, and keeps the link', (lang, label) => {
    const html = gallery(lang, 1);
    expect(html).toContain(`rel="noopener noreferrer">${label}</a>`);
    expect(html).toContain('href="https://creativecommons.org/publicdomain/mark/1.0/"');
    expect(gallery(lang, 2)).toContain('CC BY-SA 3.0'); // a CC code keeps its own name
  });

  it('labels the dialog with the item name in each language', () => {
    expect(gallery('en', 0, true)).toContain('aria-label="Enlarged image of Mexico City"');
    expect(gallery('it', 0, true)).toContain('aria-label="Immagine ingrandita di Mexico City"');
  });

  it('keeps the dialog padding in an inner wrapper, so a click on it is not a backdrop click', () => {
    expect(gallery('en', 0, true)).toMatch(/<dialog[^>]*><div class="photo-lightbox-inner">/);
  });

  it('gives the hero the aspect ratio of the tallest image of a gallery, and none to a single image', () => {
    expect(gallery('en', 0)).toContain('style="aspect-ratio:320 / 320"');
    expect(gallery('en', 0, false, [MEXICO[0]])).not.toContain('aspect-ratio');
  });

  it('opens the 960 px image in a dialog with the same credit and the restriction notice', () => {
    const html = gallery('en', 1, true);
    expect(html).toContain('<dialog');
    expect(html).toContain('src="/data/media/Q1489-1.960.webp" width="799" height="960"');
    expect(html).toContain('data-testid="photo-lightbox-credit"');
    expect(html).toContain('data-testid="photo-restriction-large"');
    expect(html).toContain('2 of 3');
    expect(html).toContain('aria-label="Next image"');
    expect(gallery('it', 0, true)).toContain('Chiudi');
  });

  it('falls back to the 320 px file in the lightbox when the record has no large file (data before #279)', () => {
    const old = [{ ...MEXICO[0], large: undefined, role: undefined }];
    expect(gallery('en', 0, true, old)).toContain('src="/data/media/Q1489.webp"');
    // One image: no strip, no steps, no label for a plain photo.
    const html = gallery('en', 0, false, old);
    expect(html).not.toContain('photo-strip');
    expect(html).not.toContain('photo-role');
    expect(gallery('en', 0, true, old)).not.toContain('photo-prev');
  });

  it('keeps `photo` alone when the list has fewer than two images, and shows at most four', () => {
    expect(shownImages(MEXICO[0], [MEXICO[0]], 'wd:Q1489', new Set())).toHaveLength(1);
    const five = [...MEXICO, { ...MEXICO[2], file: 'media/Q1489-3.webp', large: large('Q1489-3', 960, 627) }, { ...MEXICO[2], file: 'media/Q1489-4.webp' }];
    expect(shownImages(five[0], five, 'wd:Q1489', new Set())).toHaveLength(4);
  });

  it('draws an image only at its own position: a file name from another position is dropped', () => {
    const swapped = [MEXICO[0], MEXICO[2], MEXICO[1]]; // -2 at position 1, -1 at position 2
    expect(shownImages(swapped[0], swapped, 'wd:Q1489', new Set()).map((s) => s.photo.file)).toEqual(['media/Q1489.webp']);
  });

  it.each([
    ['a large file of another stem', { large: large('Q1489-9', 960, 640) }],
    ['a large file outside media/', { large: { file: 'https://upload.wikimedia.org/x.webp', width: 960, height: 640 } }],
    ['a large width of 961', { large: large('Q1489', 961, 640) }],
    ['a large height of 0', { large: large('Q1489', 960, 0) }],
    ['a role that is not a property', { role: 'p999' }],
    ['an empty restriction', { restrictions: ['insignia', ' '] }],
    ['a restriction that is not text', { restrictions: [1] }],
  ] as const)('draws nothing for %s', (_name, change) => {
    const bad = { ...MEXICO[0], ...change } as unknown as PhotoRecord;
    expect(photoAllowed(bad, 'wd:Q1489')).toBe(false);
    expect(markup('en', <Photo id="wd:Q1489" photo={bad} name="Mexico City" />)).toBe('');
  });

  it('draws the Photo component through its first render, closed, with every image', () => {
    const html = markup('it', <Photo id="wd:Q1489" photo={MEXICO[0]} photos={MEXICO} name="Mexico City" />);
    expect(html).toContain('role="group" aria-label="Immagini di Mexico City"');
    expect(html).toContain('Immagine di Mexico City, immagine 1 di 3');
  });
});
