import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { langFromHash, writeLangToUrl, type Lang } from '../state/lang';
import { loadCatalogue, translator, type Catalogue, type Translate } from './catalogue';

interface I18n {
  lang: Lang;
  t: Translate;
  /** Loads the catalogue, then switches the interface. Never reloads the page. */
  setLang: (lang: Lang) => void;
}

const I18nContext = createContext<I18n | null>(null);

export function useI18n(): I18n {
  const value = use(I18nContext);
  if (!value) throw new Error('useI18n needs an I18nProvider');
  return value;
}

/** Applies the language to the document: `<html lang>` (WCAG 3.1.1) and the tab title. */
function applyToDocument(lang: Lang, t: Translate): void {
  document.documentElement.lang = lang;
  document.title = t('app.name');
}

interface Props {
  initial: { lang: Lang; catalogue: Catalogue };
  children: ReactNode;
}

export function I18nProvider({ initial, children }: Props) {
  const [active, setActive] = useState(initial);
  // Only the latest request may apply, so a slow load cannot undo a later switch.
  const request = useRef(0);

  const setLang = useCallback((lang: Lang) => {
    const id = ++request.current;
    writeLangToUrl(lang);
    void loadCatalogue(lang).then((catalogue) => {
      if (id === request.current) setActive({ lang, catalogue });
    });
  }, []);

  const value = useMemo<I18n>(
    () => ({ lang: active.lang, t: translator(active.catalogue, active.lang), setLang }),
    [active, setLang],
  );

  useEffect(() => applyToDocument(value.lang, value.t), [value]);

  // A hand-edited or pasted hash also switches the language.
  useEffect(() => {
    const onHash = () => {
      const lang = langFromHash(window.location.hash);
      if (lang) setLang(lang);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [setLang]);

  return <I18nContext value={value}>{children}</I18nContext>;
}
