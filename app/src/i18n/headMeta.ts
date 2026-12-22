import type { Lang } from '../state/lang';
import type { Translate } from './catalogue';

/**
 * The page's search and sharing metadata in the active language (issue #208). `index.html` ships the English
 * set, because a static page has one head. When the interface language changes, `applyHeadMeta` rewrites the
 * same tags. Crawlers that do not run scripts read the English set. No tag holds an absolute URL: the same
 * `index.html` serves the custom domain, the Pages and Vercel addresses and previews, and Open Graph tags without
 * `og:url` and `og:image` are valid. `sitemap.xml` names the production address (#288).
 */
export interface HeadMeta {
  title: string;
  description: string;
  /** Open Graph locale, `en_GB` or `it_IT`. */
  locale: string;
}

const LOCALES: Record<Lang, string> = { en: 'en_GB', it: 'it_IT' };

export function headMeta(lang: Lang, t: Translate): HeadMeta {
  return { title: `${t('app.name')}: ${t('app.tagline')}`, description: t('app.description'), locale: LOCALES[lang] };
}

/** `content` of each tag the app keeps in step with the language, by its `name` or `property` attribute. */
function tagValues(meta: HeadMeta): Record<string, string> {
  return {
    description: meta.description,
    'og:title': meta.title,
    'og:description': meta.description,
    'og:locale': meta.locale,
    'twitter:title': meta.title,
    'twitter:description': meta.description,
  };
}

export function applyHeadMeta(doc: Document, meta: HeadMeta): void {
  doc.title = meta.title;
  for (const [key, content] of Object.entries(tagValues(meta))) {
    const tag = doc.head.querySelector(`meta[name="${key}"], meta[property="${key}"]`);
    if (tag) tag.setAttribute('content', content);
  }
}
