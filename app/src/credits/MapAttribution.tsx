import { useI18n } from '../i18n/I18n';

/**
 * The map's compact attribution line (issue #14): it names Cliopatria, whose CC BY 4.0 licence requires
 * visible credit, and opens the full credits view.
 */
export function MapAttribution({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  return (
    <p className="map-attribution" data-testid="map-attribution">
      <span>{t('attribution.compact')}</span>
      <button type="button" onClick={onOpen} aria-haspopup="dialog">
        {t('credits.open')}
      </button>
    </p>
  );
}
