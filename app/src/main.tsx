import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/cormorant-garamond/500.css';
import '@fontsource/cormorant-garamond/600.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import { App } from './App';
import { loadCatalogue } from './i18n/catalogue';
import { initialLang, writeLangToUrl } from './state/lang';
import './styles.css';

// The URL wins; else the browser language (design 3.10). The choice is written back to the
// hash at once, so a link copied from the address bar opens in the same language.
const lang = initialLang(window.location.hash, navigator.language);
writeLangToUrl(lang);
document.documentElement.lang = lang;

loadCatalogue(lang).then(
  (catalogue) => {
    // React replaces the hidden load-failure notice that index.html keeps inside #root.
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App lang={lang} catalogue={catalogue} />
      </StrictMode>,
    );
  },
  (error: unknown) => {
    // No catalogue means no translated text: show the static two-language notice from index.html.
    console.error(`DIORAMA: could not load the "${lang}" catalogue`, error);
    document.getElementById('boot-retry')?.addEventListener('click', () => window.location.reload());
    document.getElementById('boot-error')?.removeAttribute('hidden');
  },
);
