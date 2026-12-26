import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { PROJECTIONS, type Projection } from '../state/view';

/** True while the page is in full screen; the reader can also leave it with Escape. */
function useFullscreen(): boolean {
  const [on, setOn] = useState(() => document.fullscreenElement !== null);
  useEffect(() => {
    const onChange = () => setOn(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  return on;
}

/** The Compare button (#158): whether two maps are open, and the press that opens or closes the second. */
export interface CompareToggle {
  on: boolean;
  onToggle(): void;
}

/**
 * Globe or flat map, and full screen (issue #15, PRD-NAV-07, PRD-NAV-08). They ship in the map chunk,
 * so they appear with the map and cost no initial JS (design 3.9). Plain buttons, so Tab
 * reaches them and Enter or Space presses them. Full screen takes the whole page, so the timeline and
 * the panel stay. A browser without the Fullscreen API (iPhone Safari) gets no button. `compare` is null where the window
 * is too narrow for two maps (#158).
 */
export function MapControls({ projection, onProjection, compare }: { projection: Projection; onProjection(p: Projection): void; compare: CompareToggle | null }) {
  const { t } = useI18n();
  const fullscreen = useFullscreen();
  const toggleFullscreen = () => {
    const done = fullscreen ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    done.catch((error: unknown) => console.warn('DIORAMA: full screen was refused', error));
  };
  return (
    <div className="map-controls" role="group" aria-label={t('map.controls')} data-testid="map-controls">
      {PROJECTIONS.map((p) => (
        <button key={p} type="button" aria-pressed={p === projection} data-testid={`projection-${p}`} onClick={() => onProjection(p)}>
          {t(`map.projection.${p}`)}
        </button>
      ))}
      {compare && (
        <button type="button" aria-pressed={compare.on} data-testid="compare-toggle" onClick={compare.onToggle}>
          {t('compare.toggle')}
        </button>
      )}
      {document.fullscreenEnabled && (
        <button type="button" data-testid="fullscreen" onClick={toggleFullscreen}>
          {t(fullscreen ? 'map.fullscreen.exit' : 'map.fullscreen.enter')}
        </button>
      )}
    </div>
  );
}
