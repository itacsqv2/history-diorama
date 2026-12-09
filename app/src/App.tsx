import type { Lang } from './state/lang';
import type { Catalogue } from './i18n/catalogue';
import { I18nProvider } from './i18n/I18n';
import { Shell } from './shell/Shell';

export function App({ lang, catalogue }: { lang: Lang; catalogue: Catalogue }) {
  return (
    <I18nProvider initial={{ lang, catalogue }}>
      <Shell />
    </I18nProvider>
  );
}
