import { describe, expect, it } from 'vitest';
import seoFiles, { PRODUCTION_SITE_URL, robotsTxt, siteRoot, siteUrl, sitemapXml } from './seo-files.mjs';

describe('seo files', () => {
  it('has no site root when DIORAMA_SITE_URL is unset or blank', () => {
    expect(siteRoot(undefined)).toBeUndefined();
    expect(siteRoot('  ')).toBeUndefined();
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

  it('writes a robots.txt without a Sitemap line when there is no site root', () => {
    expect(robotsTxt(undefined)).toBe('User-agent: *\nAllow: /\n');
  });

  it('emits robots.txt alone, with no Sitemap line, when the variable is unset', () => {
    const emitted: Record<string, string> = {};
    const plugin = seoFiles({}) as unknown as { generateBundle: (this: { emitFile: (f: { fileName: string; source: string }) => void }) => void };
    plugin.generateBundle.call({ emitFile: (f) => (emitted[f.fileName] = f.source) });
    expect(Object.keys(emitted)).toEqual(['robots.txt']);
    expect(emitted['robots.txt']).not.toContain('Sitemap');
  });

  it('emits both files into the build when the variable is set', () => {
    const emitted: Record<string, string> = {};
    const plugin = seoFiles({ DIORAMA_SITE_URL: 'https://example.org' }) as unknown as {
      generateBundle: (this: { emitFile: (f: { fileName: string; source: string }) => void }) => void;
    };
    plugin.generateBundle.call({ emitFile: (f) => (emitted[f.fileName] = f.source) });
    expect(Object.keys(emitted).sort()).toEqual(['robots.txt', 'sitemap.xml']);
    expect(emitted['robots.txt']).toContain('Sitemap: https://example.org/sitemap.xml');
  });

  it('uses the custom domain on a Cloudflare Pages build of main', () => {
    expect(PRODUCTION_SITE_URL).toBe('https://diorama.chscq.info');
    expect(siteUrl({ CF_PAGES: '1', CF_PAGES_BRANCH: 'main' })).toBe('https://diorama.chscq.info');
  });

  it('leaves Pages preview builds and local builds without a site address', () => {
    expect(siteUrl({ CF_PAGES: '1', CF_PAGES_BRANCH: 'm7/custom-domain' })).toBeUndefined();
    expect(siteUrl({ CF_PAGES_BRANCH: 'main' })).toBeUndefined();
    expect(siteUrl({})).toBeUndefined();
  });

  it('lets DIORAMA_SITE_URL win over the Pages default', () => {
    expect(siteUrl({ DIORAMA_SITE_URL: 'https://diorama-theta.vercel.app', CF_PAGES: '1', CF_PAGES_BRANCH: 'main' })).toBe('https://diorama-theta.vercel.app');
    expect(siteUrl({ DIORAMA_SITE_URL: '  ', CF_PAGES: '1', CF_PAGES_BRANCH: 'main' })).toBe('https://diorama.chscq.info');
  });

  it('emits the sitemap for the custom domain on a Pages production build', () => {
    const emitted: Record<string, string> = {};
    const plugin = seoFiles({ CF_PAGES: '1', CF_PAGES_BRANCH: 'main' }) as unknown as {
      generateBundle: (this: { emitFile: (f: { fileName: string; source: string }) => void }) => void;
    };
    plugin.generateBundle.call({ emitFile: (f) => (emitted[f.fileName] = f.source) });
    expect(emitted['robots.txt']).toContain('Sitemap: https://diorama.chscq.info/sitemap.xml');
    expect(emitted['sitemap.xml']).toContain('<loc>https://diorama.chscq.info/</loc>');
  });
});
