import { useId, useState } from 'react';
import { Credits } from '../credits/Credits';
import { MapAttribution } from '../credits/MapAttribution';
import { useI18n } from '../i18n/I18n';
import { Timeline } from '../timeline/Timeline';
import { useTimeView } from '../timeline/useTimeView';
import { MapArea } from '../map/MapArea';
import { PolityAnnouncer, PolityDetails } from '../panels/polity/PolityPanel';
import { PolityContext, usePolityState } from '../panels/polity/store';
import { useProjection, useSelectionUrl } from '../state/useView';
import { selFromHash } from '../state/view';
import { LanguageSwitch } from './LanguageSwitch';
import { MapControls } from './MapControls';

/**
 * The page frame (design 2, 3.8): a full-screen map area, a floating top bar, the side panel
 * (a bottom sheet on phones) and the timeline. The date, the window, the projection and the selected
 * polity (#13) live here, so the map and the panel share them. Each is restored from the URL hash on
 * load and written back to it (#15, design 3.8); the map keeps its own centre and zoom there.
 */
export function Shell() {
  const { t } = useI18n();
  // Collapsed by default, so the map keeps at least 75% of the screen (PRD-NAV-01). It opens from its
  // handle; the content tasks (M2, M3) open it when it has something to show, as selecting a polity does.
  const [panelOpen, setPanelOpen] = useState(false);
  const [linkSel] = useState(() => selFromHash(window.location.hash));
  const polity = usePolityState(() => setPanelOpen(true), linkSel && { e: linkSel.e, agg: linkSel.agg });
  const [creditsOpen, setCreditsOpen] = useState(false);
  const time = useTimeView();
  const [projection, setProjection] = useProjection();
  useSelectionUrl(polity.state.selected, polity.state.pending !== null, time.view.t);
  const bodyId = useId();

  return (
    <PolityContext value={polity}>
      <div className={panelOpen ? 'app panel-open' : 'app'}>
        <main className="map" aria-label={t('map.label')} data-testid="map-area">
          <MapArea view={time.view} projection={projection} />
          <MapControls projection={projection} onProjection={setProjection} />
        </main>
        <MapAttribution onOpen={() => setCreditsOpen(true)} />

        <header className="topbar">
          <div className="wordmark">
            <h1>{t('app.name')}</h1>
            <p>{t('app.tagline')}</p>
          </div>
          <LanguageSwitch />
          <button type="button" className="topbar-button" aria-haspopup="dialog" data-testid="credits-open" onClick={() => setCreditsOpen(true)}>
            {t('credits.open')}
          </button>
        </header>

        <aside className={panelOpen ? 'panel open' : 'panel'} aria-label={t('panel.handle')} data-testid="panel">
          <button
            type="button"
            className="panel-handle"
            aria-expanded={panelOpen}
            aria-controls={bodyId}
            data-testid="panel-toggle"
            onClick={() => setPanelOpen((open) => !open)}
          >
            {t('panel.handle')}
          </button>
          <PolityAnnouncer />
          <div className="panel-body" id={bodyId}>
            <PolityDetails />
            <section className="panel-section">
              <h2>{t('panel.here')}</h2>
            </section>
            <section className="panel-section">
              <h2>{t('panel.meanwhile')}</h2>
            </section>
          </div>
        </aside>

        <section className="timeline" aria-label={t('timeline.label')} data-testid="timeline-area">
          <Timeline {...time} />
        </section>

        {creditsOpen && <Credits onClose={() => setCreditsOpen(false)} />}
      </div>
    </PolityContext>
  );
}
