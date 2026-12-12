import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Credits } from '../credits/Credits';
import { MapAttribution } from '../credits/MapAttribution';
import { useI18n } from '../i18n/I18n';
import { Timeline } from '../timeline/Timeline';
import { useTimeView } from '../timeline/useTimeView';
import { MapArea } from '../map/MapArea';
import type { ReferenceView } from '../map/reference';
import { EventSlot } from '../panels/event/EventSlot';
import { setEventsShown } from '../data/eventLoad';
import { LoadAnnouncer, LoadMark, LoadState } from '../panels/LoadState';
import { ItemContext, useItemState } from '../panels/event/store';
import { PolityDetails, SelectionAnnouncer } from '../panels/polity/PolityPanel';
import { PolityContext, usePolityState } from '../panels/polity/store';
import { BordersContext, referenceCredited, useLayers, type Layers } from '../state/layers';
import { useProjection, useSelectionUrl } from '../state/useView';
import { selFromHash, type SelKey } from '../state/view';
import { LanguageSwitch } from './LanguageSwitch';
import { LayersMenu } from './Layers';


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
  const time = useTimeView();
  // One selection at a time (#57). Each store clears the other where the action happens, in the same
  // batch: a polity selection clears the event or place, and a new event or place request the polity.
  // Neither announces "cleared", since the new selection is announced.
  const item = useItemState(
    {
      onSelect: () => setPanelOpen(true),
      // A one-part `sel` whose detail is a polity entity becomes a polity link (Q2).
      onEntity: (e) => polity.link({ e, agg: false }),
      onRequest: () => polity.replace(),
      // A place's history loads the chunks nearest the timeline date first (#58).
      date: () => time.view.t,
    },
    linkSel?.kind === 'item' ? linkSel.id : null,
  );
  const polity = usePolityState(
    () => {
      setPanelOpen(true);
      item.replace();
    },
    linkSel?.kind === 'polity' ? { e: linkSel.e, agg: linkSel.agg } : null,
  );
  const [creditsOpen, setCreditsOpen] = useState(false);
  // The modern reference (#61): the map reports it; the attribution credits it while it shows, and the
  // legend says where it is available while its archive exists and the zoom is at least 10 (B5).
  const [reference, setReference] = useState<ReferenceView>({ shown: false, legend: false });
  const [projection, setProjection] = useProjection();
  // The layers the reader has on (#62), kept in the hash as `l`. A turned-off reference is neither
  // credited nor named in the legend, since it does not show.
  const [layers, toggleLayer] = useLayers();
  // The layers as the map last drew them (#62 review L1): with the requested ones, the credit covers every
  // frame that draws the reference (`referenceCredited`).
  const [drawn, setDrawn] = useState<Layers>(layers);
  // Events off (#62): the #59 load notice, the handle mark and Retry say and do nothing about them.
  useEffect(() => setEventsShown(layers.events), [layers.events]);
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
    (key: SelKey) => {
      if (key.kind === 'item') return item.link(key.id, 'link');
      item.replace();
      polity.link({ e: key.e, agg: key.agg });
    },
  );
  const bodyId = useId();
  // After a Retry that closes the events notice, focus goes to the section heading, never to the page (#59).
  const hereHeading = useRef<HTMLHeadingElement>(null);
  const focusHere = useCallback(() => hereHeading.current?.focus(), []);

  return (
    <PolityContext value={polity}>
      <ItemContext value={item}>
        <BordersContext value={layers.borders}>
        <div className={panelOpen ? 'app panel-open' : 'app'}>
          <main className="map" aria-label={t('map.label')} data-testid="map-area">
            <MapArea view={time.view} projection={projection} onProjection={setProjection} reference={layers.reference && reference.legend} onReference={setReference} layers={layers} onDrawn={setDrawn} />
          </main>
          <MapAttribution reference={referenceCredited(layers, drawn, reference.shown)} onOpen={() => setCreditsOpen(true)} />

          <header className="topbar">
            <div className="wordmark">
              <h1>{t('app.name')}</h1>
              <p>{t('app.tagline')}</p>
            </div>
            <LanguageSwitch />
            <button type="button" className="topbar-button" aria-haspopup="dialog" data-testid="credits-open" onClick={() => setCreditsOpen(true)}>
              {t('credits.open')}
            </button>
            <LayersMenu layers={layers} onToggle={toggleLayer} />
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
              <span>
                {t('panel.handle')}
                <LoadMark />
              </span>
            </button>
            <SelectionAnnouncer />
            <LoadAnnouncer />
            <div className="panel-body" id={bodyId}>
              {/* The year the place squares are drawn in: `placeYear` in map/places.ts, not imported here so
                  @diorama/schema stays out of the initial JS (design 3.9). */}
              <EventSlot year={Math.floor(time.view.t)} />
              <PolityDetails />
              <section className="panel-section">
                <h2 ref={hereHeading} tabIndex={-1} data-testid="panel-here">
                  {t('panel.here')}
                </h2>
                <LoadState focusAfter={focusHere} />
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
        </BordersContext>
      </ItemContext>
    </PolityContext>
  );
}
