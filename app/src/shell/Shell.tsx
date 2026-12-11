import { lazy, Suspense, useEffect, useId, useState } from 'react';
import { Credits } from '../credits/Credits';
import { MapAttribution } from '../credits/MapAttribution';
import { useI18n } from '../i18n/I18n';
import { Timeline } from '../timeline/Timeline';
import { useTimeView } from '../timeline/useTimeView';
import { MapArea } from '../map/MapArea';
import { ItemContext, useItemState } from '../panels/event/store';
import { PolityDetails, SelectionAnnouncer } from '../panels/polity/PolityPanel';
import { PolityContext, usePolityState } from '../panels/polity/store';
import { useProjection, useSelectionUrl } from '../state/useView';
import { selFromHash, type SelKey } from '../state/view';
import { LanguageSwitch } from './LanguageSwitch';

/** The event panel is a lazy chunk, loaded on the first event or place selection (design 3.9). */
const EventDetails = lazy(() => import('../panels/event').then((m) => ({ default: m.EventDetails })));

/**
 * The page frame (design 2, 3.8): a full-screen map area, a floating top bar, the side panel
 * (a bottom sheet on phones) and the timeline. The date, the window, the projection, the selected
 * polity (#13) and the selected event or place (#57) live here, so the map and the panel share them.
 * Each is restored from the URL hash on load and written back to it (#15, design 3.8); the map keeps
 * its own centre and zoom there.
 */
export function Shell() {
  const { t } = useI18n();
  // Collapsed by default, so the map keeps at least 75% of the screen (PRD-NAV-01). It opens from its
  // handle; the content tasks (M2, M3) open it when it has something to show, as selecting a polity does.
  const [panelOpen, setPanelOpen] = useState(false);
  const [linkSel] = useState(() => selFromHash(window.location.hash));
  const polity = usePolityState(() => setPanelOpen(true), linkSel?.kind === 'polity' ? { e: linkSel.e, agg: linkSel.agg } : null);
  // A one-part `sel` whose detail is a polity entity becomes a polity link (#57, Q2).
  const item = useItemState(
    { onSelect: () => setPanelOpen(true), onEntity: (e) => polity.link({ e, agg: false }) },
    linkSel?.kind === 'item' ? linkSel.id : null,
  );
  // One selection at a time: a new polity selection or link replaces the event or place quietly, and
  // the reverse. Each side reacts only when its own selection or link changes.
  const { replace: replacePolity } = polity;
  const { replace: replaceItem } = item;
  const politySel = polity.state.selected ?? polity.state.pending;
  const itemSel = item.state.selected ?? item.state.pending;
  useEffect(() => {
    if (politySel) replaceItem();
  }, [politySel, replaceItem]);
  useEffect(() => {
    if (itemSel) replacePolity();
  }, [itemSel, replacePolity]);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const time = useTimeView();
  const [projection, setProjection] = useProjection();
  const politySelected = polity.state.selected;
  const itemSelected = item.state.selected;
  useSelectionUrl(
    politySelected
      ? { kind: 'polity', e: politySelected.e, agg: politySelected.agg }
      : itemSelected
        ? { kind: 'item', id: itemSelected.id }
        : null,
    polity.state.pending !== null || item.state.pending !== null || item.state.failed !== null,
    time.view.t,
    (key: SelKey) => (key.kind === 'polity' ? polity.link({ e: key.e, agg: key.agg }) : item.link(key.id, 'link')),
  );
  const itemShown = item.state.selected || item.state.pending || item.state.failed || item.state.unresolved !== null;
  const bodyId = useId();

  return (
    <PolityContext value={polity}>
      <ItemContext value={item}>
        <div className={panelOpen ? 'app panel-open' : 'app'}>
          <main className="map" aria-label={t('map.label')} data-testid="map-area">
            <MapArea view={time.view} projection={projection} onProjection={setProjection} />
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

          <aside ref={polity.panel} className={panelOpen ? 'panel open' : 'panel'} aria-label={t('panel.handle')} data-testid="panel">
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
            <SelectionAnnouncer />
            <div className="panel-body" id={bodyId}>
              {itemShown && (
                <Suspense fallback={null}>
                  <EventDetails />
                </Suspense>
              )}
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
      </ItemContext>
    </PolityContext>
  );
}
