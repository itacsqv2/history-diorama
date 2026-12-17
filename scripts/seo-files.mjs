/**
 * `robots.txt` and `sitemap.xml` (issue #208). A sitemap needs absolute URLs and the repository defines no
 * production domain, so the build reads it from `DIORAMA_SITE_URL`. Unset, it uses `https://diorama.example`:
 * a reserved name that never resolves, so a build made without the variable cannot point crawlers at a real host.
 * The app is one page. Its views live in the URL hash, which crawlers do not index, so the sitemap lists one URL.
 */
export const DEFAULT_SITE_URL = 'https://diorama.example';

/** The site root with one trailing slash. Throws for anything but an http(s) URL. */
export function siteRoot(value) {
  const raw = (value ?? '').trim() || DEFAULT_SITE_URL;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`DIORAMA_SITE_URL is not a URL: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`DIORAMA_SITE_URL must be http(s): ${raw}`);
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}/`;
}

export function sitemapXml(root) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${root}</loc></url>\n</urlset>\n`;
}

export function robotsTxt(root) {
  return `User-agent: *\nAllow: /\n\nSitemap: ${root}sitemap.xml\n`;
}

/** Vite plugin: emits both files into the build. */
export default function seoFiles(env = process.env) {
  return {
    name: 'diorama-seo-files',
    generateBundle() {
      const root = siteRoot(env.DIORAMA_SITE_URL);
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt(root) });
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml(root) });
    },
  };
}
