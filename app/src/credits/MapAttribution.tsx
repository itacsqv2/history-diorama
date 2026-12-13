import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n/I18n';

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

/** The CSS variable, set on the line's parent, that holds the line's height in pixels (#183). */
const ATTRIBUTION_HEIGHT_VAR = '--attribution-h';

/**
 * Publishes the line's height to its parent as `--attribution-h`, so the legend and the map controls
 * stand above it however many rows it wraps to on a phone (#183).
 */
function useHeightVar() {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = line.current;
    const parent = el?.parentElement;
    if (!el || !parent || typeof ResizeObserver === 'undefined') return;
    const publish = () => parent.style.setProperty(ATTRIBUTION_HEIGHT_VAR, `${el.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      parent.style.removeProperty(ATTRIBUTION_HEIGHT_VAR);
    };
  }, []);
  return line;
}

/**
 * The map's compact attribution line (issue #14): it names Cliopatria, whose CC BY 4.0 licence requires
 * visible credit, and opens the full credits view. While the modern reference shows (`reference`, #61) it
 * also credits OpenStreetMap under ODbL, the notice a Produced Work needs (ODbL 1.0, section 4.3).
 */
export function MapAttribution({ reference, onOpen }: { reference: boolean; onOpen: () => void }) {
  const { t } = useI18n();
  const line = useHeightVar();
  return (
    <p ref={line} className="map-attribution" data-testid="map-attribution">
      <span>{t('attribution.compact')}</span>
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
    </p>
  );
}
