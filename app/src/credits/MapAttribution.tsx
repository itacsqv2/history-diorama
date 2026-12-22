import { useI18n } from '../i18n/I18n';
import { useHeightVar } from '../shell/useHeightVar';
import { BORDERS_CREDIT, type MapCredit } from './mapCredit';

/** OpenStreetMap's copyright page, which its attribution guideline asks the credit to link to. */
export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
/** The ODbL 1.0 text. */
export const ODBL_URL = 'https://opendatacommons.org/licenses/odbl/1-0/';
/** OpenStreetMap's attribution, word for word in every language (ODbL 1.0, section 4.3). */
export const OSM_ATTRIBUTION = '© OpenStreetMap contributors';
/** The licence's short name, the same in every language. */
export const ODBL = 'ODbL';
const SPACE = ' ';
const OPEN = ' (';
const CLOSE = ')';

/**
 * The map's compact attribution line (issue #14): it names Cliopatria, whose CC BY 4.0 licence requires
 * visible credit, and opens the full credits view. While the modern reference shows (`reference`, #61) it
 * also credits OpenStreetMap under ODbL, the notice a Produced Work needs (ODbL 1.0, section 4.3). Where the map
 * draws no polity, the line names what it does draw (`mapCredit.ts`). While Roman roads are drawn in the map view at the date
 * (`roads`, #270 PR 3) it also names Itiner-e, whose CC BY 4.0 licence asks for it; with the layer on but no road in view, it does not.
 */
export function MapAttribution({ reference, onOpen, credit = BORDERS_CREDIT, roads = false }: { reference: boolean; onOpen: () => void; credit?: MapCredit; roads?: boolean }) {
  const { t } = useI18n();
  // The legend and the map controls stand above the line however many rows it wraps to (#183).
  const line = useHeightVar<HTMLElement>('--attribution-h');
  return (
    <footer ref={line} className="map-attribution" data-testid="map-attribution">
      {credit.kind !== 'none' && (
        <span data-testid="attribution-data">
          {credit.kind === 'paleo' ? t(credit.fossils ? 'attribution.paleoFossils' : 'attribution.paleo', { model: credit.model }) : credit.kind === 'noBorders' ? t('attribution.noBorders') : t('attribution.compact')}
        </span>
      )}
      {roads && (
        <span data-testid="attribution-roads">{t('attribution.roads')}</span>
      )}
      {reference && (
        <span data-testid="attribution-reference">
          {t('attribution.reference')}
          {SPACE}
          <a href={OSM_COPYRIGHT_URL} target="_blank" rel="noopener noreferrer" lang="en">
            {OSM_ATTRIBUTION}
          </a>
          {OPEN}
          <a href={ODBL_URL} target="_blank" rel="noopener noreferrer" lang="en">
            {ODBL}
          </a>
          {CLOSE}
        </span>
      )}
      <button type="button" onClick={onOpen} aria-haspopup="dialog">
        {t('credits.open')}
      </button>
    </footer>
  );
}
