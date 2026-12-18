import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { langFromHash, writeLangToUrl, type Lang } from '../state/lang';
import { applyHeadMeta, headMeta } from './headMeta';
import { loadCatalogue, translator, type Catalogue, type Translate } from './catalogue';

interface I18n {
  lang: Lang;
  t: Translate;
  /** Whether the active catalogue has this key, for keys that data files name (#198). */
  has: (key: string) => boolean;
  /** Loads the catalogue, then switches the interface. Never reloads the page. */
  setLang: (lang: Lang) => void;
}

const I18nContext = createContext<I18n | null>(null);

export function useI18n(): I18n {
  const value = use(I18nContext);
  if (!value) throw new Error('useI18n needs an I18nProvider');
  return value;
}

/** Applies the language to the document: `<html lang>` (WCAG 3.1.1) the tab title and the search and sharing tags. */
function applyToDocument(lang: Lang, t: Translate): void {
  document.documentElement.lang = lang;
  applyHeadMeta(document, headMeta(lang, t));
}

interface Props {
  initial: { lang: Lang; catalogue: Catalogue };
  children: ReactNode;
}

export function I18nProvider({ initial, children }: Props) {
  const [active, setActive] = useState(initial);
  // Only the latest request may apply, so a slow load cannot undo a later switch.
  const request = useRef(0);
  // The language on screen, read by callbacks that must put it back into the URL.
  const shown = useRef(initial.lang);

  const setLang = useCallback((lang: Lang) => {
    const id = ++request.current;
    loadCatalogue(lang).then(
      (catalogue) => {
        if (id !== request.current) return;
        shown.current = lang;
        writeLangToUrl(lang);
        setActive({ lang, catalogue });
      },
      (error: unknown) => {
        // Keep the language on screen, and make the URL say so (a hash edit may have changed it).
        if (id === request.current) writeLangToUrl(shown.current);
        console.error(`DIORAMA: could not load the "${lang}" catalogue`, error);
      },
    );
  }, []);

  const value = useMemo<I18n>(
    () => ({ lang: active.lang, t: translator(active.catalogue, active.lang), has: (key: string) => Object.hasOwn(active.catalogue, key), setLang }),
    [active, setLang],
  );

  useEffect(() => applyToDocument(value.lang, value.t), [value]);

  // A hand-edited or pasted hash also switches the language. An invalid or removed `lang`
  // is rewritten with the language on screen, so the URL keeps describing the page.
  useEffect(() => {
    const onHash = () => {
      const lang = langFromHash(window.location.hash);
      if (lang) setLang(lang);
      else writeLangToUrl(shown.current);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [setLang]);

  return <I18nContext value={value}>{children}</I18nContext>;
}
