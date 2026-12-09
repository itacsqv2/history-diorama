import { useI18n } from '../i18n/I18n';
import { LANGS } from '../state/lang';

/**
 * Two buttons in the top bar. Each language name is written in that language and
 * carries its own `lang` (WCAG 3.1.2), so "Italiano" is read as Italian on an English page.
 */
export function LanguageSwitch() {
  const { lang, t, setLang } = useI18n();
  return (
    <div className="lang-switch" role="group" aria-label={t('lang.switch')}>
      {LANGS.map((code) => (
        <button
          key={code}
          type="button"
          lang={code}
          aria-pressed={code === lang}
          data-testid={`lang-${code}`}
          onClick={() => setLang(code)}
        >
          {t(`lang.${code}`)}
        </button>
      ))}
    </div>
  );
}
