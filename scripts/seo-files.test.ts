import { describe, expect, it } from 'vitest';
import seoFiles, { DEFAULT_SITE_URL, robotsTxt, siteRoot, sitemapXml } from './seo-files.mjs';

describe('seo files', () => {
  it('uses the documented default when DIORAMA_SITE_URL is unset or blank', () => {
    expect(siteRoot(undefined)).toBe(`${DEFAULT_SITE_URL}/`);
    expect(siteRoot('  ')).toBe(`${DEFAULT_SITE_URL}/`);
  });

  it('normalises the configured URL to one trailing slash', () => {
    expect(siteRoot('https://example.org')).toBe('https://example.org/');
    expect(siteRoot('https://example.org/atlas//')).toBe('https://example.org/atlas/');
  });

  it('rejects a value that is not an http(s) URL', () => {
    expect(() => siteRoot('not a url')).toThrow(/not a URL/);
    expect(() => siteRoot('ftp://example.org')).toThrow(/http/);
  });

  it('writes a robots.txt that allows everything and points to the sitemap', () => {
    expect(robotsTxt('https://example.org/')).toBe('User-agent: *\nAllow: /\n\nSitemap: https://example.org/sitemap.xml\n');
  });

  it('writes a sitemap with the one page', () => {
    const xml = sitemapXml('https://example.org/');
    expect(xml).toContain('<loc>https://example.org/</loc>');
    expect(xml.match(/<url>/g)).toHaveLength(1);
  });

  it('emits both files into the build', () => {
    const emitted: Record<string, string> = {};
    const plugin = seoFiles({ DIORAMA_SITE_URL: 'https://example.org' }) as unknown as {
      generateBundle: (this: { emitFile: (f: { fileName: string; source: string }) => void }) => void;
    };
    plugin.generateBundle.call({ emitFile: (f) => (emitted[f.fileName] = f.source) });
    expect(Object.keys(emitted).sort()).toEqual(['robots.txt', 'sitemap.xml']);
    expect(emitted['robots.txt']).toContain('Sitemap: https://example.org/sitemap.xml');
  });
});
