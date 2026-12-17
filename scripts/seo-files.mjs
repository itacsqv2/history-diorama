/**
 * `robots.txt` and `sitemap.xml` (issue #208). A sitemap needs absolute URLs and the repository defines no
 * production domain, so the build reads it from `DIORAMA_SITE_URL`. Unset or empty, the build emits a `robots.txt`
 * without a `Sitemap` line and no `sitemap.xml`: it never points crawlers at a made-up host.
 * The app is one page. Its views live in the URL hash, which crawlers do not index, so the sitemap lists one URL.
 */

/** The site root with one trailing slash, or undefined when `value` is unset or blank. Throws for anything but an http(s) URL. */
export function siteRoot(value) {
  const raw = (value ?? '').trim();
  if (!raw) return undefined;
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

/** `root` is the site root, or undefined to leave the `Sitemap` line out. */
export function robotsTxt(root) {
  return `User-agent: *\nAllow: /\n${root ? `\nSitemap: ${root}sitemap.xml\n` : ''}`;
}

/** Vite plugin: emits `robots.txt` always and `sitemap.xml` only when `DIORAMA_SITE_URL` is set. */
export default function seoFiles(env = process.env) {
  return {
    name: 'diorama-seo-files',
    generateBundle() {
      const root = siteRoot(env.DIORAMA_SITE_URL);
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt(root) });
      if (root) this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml(root) });
    },
  };
}
