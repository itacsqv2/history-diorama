/**
 * `robots.txt` and `sitemap.xml` (issue #208). A sitemap needs absolute URLs, so the build needs the site's address.
 * `DIORAMA_SITE_URL` sets it. Unset, a Cloudflare Pages build of the production branch uses `PRODUCTION_SITE_URL`
 * (#288); Pages sets `CF_PAGES_BRANCH` during its builds. Any other build emits a `robots.txt` without a `Sitemap`
 * line and no `sitemap.xml`, so a preview never points crawlers at itself.
 * The app is one page. Its views live in the URL hash, which crawlers do not index, so the sitemap lists one URL.
 */

/** The production address, a custom domain of the Pages project `diorama` (#288). */
export const PRODUCTION_SITE_URL = 'https://diorama.chscq.info';

/** The Pages production branch: pushes to it deploy the production site. */
const PRODUCTION_BRANCH = 'main';

/** The site address for this build: `DIORAMA_SITE_URL` if set, else the production address on a Pages production build. */
export function siteUrl(env) {
  const explicit = (env.DIORAMA_SITE_URL ?? '').trim();
  if (explicit) return explicit;
  return env.CF_PAGES === '1' && env.CF_PAGES_BRANCH === PRODUCTION_BRANCH ? PRODUCTION_SITE_URL : undefined;
}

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

/** Vite plugin: emits `robots.txt` always and `sitemap.xml` only when the build has a site address (see `siteUrl`). */
export default function seoFiles(env = process.env) {
  return {
    name: 'diorama-seo-files',
    generateBundle() {
      const root = siteRoot(siteUrl(env));
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robotsTxt(root) });
      if (root) this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml(root) });
    },
  };
}
