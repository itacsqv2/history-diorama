import { describe, expect, it, vi } from 'vitest';
import { Photo, PhotoFigure, licenceFacts, photoAllowed, type PhotoRecord } from './Photo';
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
    expect(html).toContain('alt="Foto di Helsinki"');
    expect(html).toContain('Foto: ');
  });

  it('renders nothing, no empty box, when the record has no photo', () => {
    expect(markup('en', <Photo id="wd:Q1757" photo={undefined} name="Helsinki" />)).toBe('');
  });

  it('names the file when the subject has no name', () => {
    expect(markup('en', <Photo id="wd:Q1757" photo={HELSINKI} name={null} />)).toContain('alt="Photo of Helsinki Lutheran Cathedral');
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
    const onFail = vi.fn();
    expect(markup('en', <PhotoFigure photo={HELSINKI} name="Helsinki" id="wd:Q1757" failed="media/Q1757.webp" onFail={onFail} />)).toBe('');
    expect(markup('en', <PhotoFigure photo={HELSINKI} name="Helsinki" id="wd:Q1757" failed="media/Q9.webp" onFail={onFail} />)).toContain('event-photo');
  });

  it.each(['CC0-1.0', 'LicenseRef-PublicDomain', 'CC-BY-2.0', 'CC-BY-SA-3.0-DE', 'CC-BY-SA-4.0', 'CC-BY-3.0-IGO'])('accepts %s', (license) => {
    expect(photoAllowed({ ...HELSINKI, license, ...(licenceFacts(license) && { licenseName: licenceFacts(license)!.name, licenseUrl: licenceFacts(license)!.url }) }, 'wd:Q1757')).toBe(true);
  });
});
