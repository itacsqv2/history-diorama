import { describe, expect, it } from 'vitest';
import { Photo, photoAllowed, type PhotoRecord } from './Photo';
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
    const html = markup(lang, <Photo photo={HELSINKI} name="Helsinki" />);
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
    const html = markup('it', <Photo photo={HELSINKI} name="Helsinki" />);
    expect(html).toContain('alt="Foto di Helsinki"');
    expect(html).toContain('Foto: ');
  });

  it('renders nothing, no empty box, when the record has no photo', () => {
    expect(markup('en', <Photo photo={undefined} name="Helsinki" />)).toBe('');
  });

  it('names the file when the subject has no name', () => {
    expect(markup('en', <Photo photo={HELSINKI} name={null} />)).toContain('alt="Photo of Helsinki Lutheran Cathedral');
  });

  it('shows the author as text, never as markup', () => {
    const html = markup('en', <Photo photo={{ ...HELSINKI, author: '<img src=x onerror=alert(1)>' }} name="Helsinki" />);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('shows an author with a <b> tag as that text, not as bold markup', () => {
    const html = markup('en', <Photo photo={{ ...HELSINKI, author: 'Jane <b>Doe</b> &amp; Co' }} name="Helsinki" />);
    expect(html).not.toContain('<b>');
    expect(html).toContain('Jane &lt;b&gt;Doe&lt;/b&gt; &amp;amp; Co');
  });

  it.each([
    ['a licence outside the allowlist', { license: 'CC-BY-NC-4.0' }],
    ['GFDL', { license: 'GFDL-1.3' }],
    ['a Commons URL instead of a self-hosted file', { file: 'https://upload.wikimedia.org/x.webp' }],
    ['a path outside media/', { file: '../secret.webp' }],
    ['a file page on another site', { page: 'https://example.org/wiki/File:A.jpg' }],
    ['a licence page on another site', { licenseUrl: 'https://example.org/licence' }],
    ['a javascript: file page', { page: 'javascript:alert(1)' }],
    ['no author', { author: ' ' }],
    ['a size over 320 px', { width: 321 }],
  ] as const)('draws nothing for %s', (_name, change) => {
    const bad = { ...HELSINKI, ...change } as PhotoRecord;
    expect(photoAllowed(bad)).toBe(false);
    expect(markup('en', <Photo photo={bad} name="Helsinki" />)).toBe('');
  });

  it.each(['CC0-1.0', 'LicenseRef-PublicDomain', 'CC-BY-2.0', 'CC-BY-SA-3.0-DE', 'CC-BY-SA-4.0'])('accepts %s', (license) => {
    expect(photoAllowed({ ...HELSINKI, license })).toBe(true);
  });
});
