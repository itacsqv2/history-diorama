import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../i18n/I18n';
import type { Catalogue } from '../i18n/catalogue';
import en from '../i18n/en.json';
import it from '../i18n/it.json';
import type { Lang } from '../state/lang';

/**
 * Test only: the markup of `node` in a reader's language, with the real catalogue. `react-dom/server`
 * renders without a DOM and runs no effect, so a test sees what the first render shows.
 */
export function markup(lang: Lang, node: ReactNode): string {
  const catalogue = (lang === 'it' ? it : en) as Catalogue;
  return renderToStaticMarkup(<I18nProvider initial={{ lang, catalogue }}>{node}</I18nProvider>);
}

export const catalogues = { en, it } as const;
