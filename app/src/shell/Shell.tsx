import { useCallback, useEffect, useId, useReducer, useState, useSyncExternalStore } from 'react';
import { Credits } from '../credits/Credits';
import { MapAttribution } from '../credits/MapAttribution';
import { BORDERS_CREDIT, sameCredit, type MapCredit } from '../credits/mapCredit';
import { useI18n } from '../i18n/I18n';
import { Timeline } from '../timeline/Timeline';
import { useTimeView } from '../timeline/useTimeView';
import { MapArea } from '../map/MapArea';
import type { Flow } from '../map/flows';
import type { Road } from '../map/roads';
import type { ReferenceView } from '../map/reference';
import { rendererAt, rendererHides } from '../map/renderers';
import { EventSlot } from '../panels/event/EventSlot';
import { setEventsShown } from '../data/eventLoad';
import { setListsShown } from '../data/lists';
import { LoadAnnouncer, LoadMark } from '../panels/LoadState';
import { lazyPanel } from '../panels/lazyPanel';
import { DeepTime, isDeepTime } from '../panels/lists/DeepTime';
import { HandleArea, HereSection, MeanwhileSection } from '../panels/lists/Lists';
import { MeanwhileJump } from '../panels/lists/MeanwhileJump';
import { DressSlot } from '../panels/dress/DressSlot';
import { Bands } from '../panels/lists/Bands';
import { ItemContext, useItemState } from '../panels/event/store';
import { PolityDetails, SelectionAnnouncer } from '../panels/polity/PolityPanel';
import { PolityContext, usePolityState } from '../panels/polity/store';
import { useCompare } from '../state/compare';
import { BordersContext, referenceCredited, useLayers, type Layers } from '../state/layers';
import { useProjection, useSelectionUrl } from '../state/useView';
import { selFromHash, type SelKey } from '../state/view';
import { revealAt } from '../data/reveal';
import { SearchBox } from '../search/SearchBox';
import type { SearchRecord } from '../search/match';
import { pickPlan } from '../search/pick';
import { JourneyMenu } from './JourneyMenu';
import { JourneySlot, useJourneyLink } from './JourneySlot';
import { LanguageSwitch } from './LanguageSwitch';
import { LayersMenu } from './Layers';
import { GuideHint } from '../guide/GuideHint';
import { GuideHost } from '../guide/GuideHost';
import { dismissHint, guideLinked, hintDismissed } from '../guide/guide';
// The voyage and road panels: a failed chunk shows a note with Retry, never a blank app (`lazyPanel`).
const FlowPanel = lazyPanel(() => import('../panels/flow/FlowPanel'));
const FlowList = lazyPanel(() => import('../panels/flow/FlowList'));
const RoadPanel = lazyPanel(() => import('../panels/road/RoadPanel'));
const RoadList = lazyPanel(() => import('../panels/road/RoadList'));
import { useHeightVar } from './useHeightVar';
import { EXPAND_QUERY, PANEL_CLOSED, panelReducer } from './panelState';
import type { StepAnnouncement } from './announce';
import { ViewAnnouncer } from './ViewAnnouncer';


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
  // The expand button widens it over the map (`panelState.ts`); closing it resets that.
  const [panel, dispatchPanel] = useReducer(panelReducer, PANEL_CLOSED);
  const panelOpen = panel.open;
  const setPanelOpen = (open: boolean) => dispatchPanel({ type: 'open', open });
  // The panel can widen on a phone and on a desktop at least 1200 px wide: narrower, the overlay would cover the journey
  // card, the attribution line and the map's notices (`EXPAND_QUERY`).
  const canExpand = useSyncExternalStore(subscribeExpandable, expandable, () => false);
  // On phones the open sheet hides the map controls, the legend and the attribution line (styles.css). A focused
  // control among them would lose focus to the page, so focus moves to the sheet's handle (2.4.3, 2.4.11; #209).
  useEffect(() => {
    if (!panelOpen || !window.matchMedia('(max-width: 760px)').matches) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('.map-controls, .map-legend, .map-attribution')) {
      document.querySelector<HTMLElement>('[data-testid="panel-toggle"]')?.focus();
    }
  }, [panelOpen]);
  // The selected voyage (#270): the map reports a click on a line, and the panel shows it from a lazy chunk. It is not in the hash.
  const [flow, setFlow] = useState<Flow | null>(null);
  const [activeFlows, setActiveFlows] = useState<Flow[]>([]);
  // The selected Roman road and the longest roads in view (#270 PR 3), the same way. Not in the hash.
  const [road, setRoad] = useState<Road | null>(null);
  const [activeRoads, setActiveRoads] = useState<Road[]>([]);
  const [roadsDrawn, setRoadsDrawn] = useState(false);
  const onRoads = useCallback((roads: Road[], onScreen: boolean) => {
    setActiveRoads(roads);
    setRoadsDrawn(onScreen);
  }, []);
  // Two maps side by side (#158), while the link has `cmp` and the window is wide enough.
  const compare = useCompare();
  const [linkSel] = useState(() => selFromHash(window.location.hash));
  const time = useTimeView();
  // The map unmounts in the cosmos (`MapView` is replaced there), so the stale check of the road and voyage hooks never runs there:
  // no voyage or road stays selected when the date reaches it.
  const inCosmos = rendererAt(time.view.t) === 'cosmos';
  if (inCosmos && (flow || road)) {
    setFlow(null);
    setRoad(null);
  }
  const [journeyLink, closeJourney] = useJourneyLink();
  const [stepSay, setStepSay] = useState<StepAnnouncement | null>(null);
  const [playing, setPlaying] = useState(false);
  // During a journey on a phone the sheet stays at its peek (the handle only), so the step's place shows between the card and
  // the sheet (#271, design 3). The reader can still open it from the handle.
  // Entering a journey closes the sheet: a state adjustment during render, keyed on the switch into a journey, not an effect.
  // `keepPeek` runs in the stores' callbacks, which both stores refresh after every commit, so it reads this render's value.
  const inJourney = journeyLink !== null;
  const [wasInJourney, setWasInJourney] = useState(false);
  if (inJourney !== wasInJourney) {
    setWasInJourney(inJourney);
    if (inJourney && window.matchMedia('(max-width: 760px)').matches) setPanelOpen(false);
  }
  const keepPeek = () => inJourney && window.matchMedia('(max-width: 760px)').matches;
  // Not during a phone journey either: the journey card would cover the head of the raised sheet.
  // Nor over two maps (#158): the expanded panel would cover the right one. It widens again when the comparison closes.
  const expandAllowed = panelOpen && canExpand && !keepPeek() && !(compare.open && compare.wide && !inCosmos);
  const expanded = panel.expanded && expandAllowed;
  // Escape with the focus on the page itself (a click on the panel's text puts it there) narrows the expanded panel too,
  // unless a top bar menu is open: that Escape closes the menu (`useDismiss`), so one Escape does one thing. Escape on the
  // map keeps its own meaning (`selection.ts`), and Escape in the panel goes through `onKeyDownCapture` below.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (document.activeElement !== document.body && document.activeElement !== null)) return;
      if (document.querySelector('.topbar [aria-expanded="true"]')) return;
      dispatchPanel({ type: 'escape' });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [expanded]);
  // One selection at a time (#57). Each store clears the other where the action happens, in the same
  // batch: a polity selection clears the event or place, and a new event or place request the polity.
  // Neither announces "cleared", since the new selection is announced.
  const item = useItemState(
    {
      onSelect: () => {
        setFlow(null);
        setRoad(null);
        setPanelOpen(!keepPeek());
      },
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
      setFlow(null);
      setRoad(null);
      setPanelOpen(!keepPeek());
      item.replace();
    },
    linkSel?.kind === 'polity' ? { e: linkSel.e, agg: linkSel.agg } : null,
  );
  // A click on a voyage line replaces the event or polity selection, and any of those replaces the voyage. A road does the same,
  // and a voyage and a road replace each other.
  const pickFlow = useCallback(
    (next: Flow | null) => {
      if (next) {
        item.replace();
        polity.replace();
        setRoad(null);
        dispatchPanel({ type: 'open', open: true });
      }
      setFlow(next);
    },
    [item, polity],
  );
  const pickRoad = useCallback(
    (next: Road | null) => {
      if (next) {
        item.replace();
        polity.replace();
        setFlow(null);
        dispatchPanel({ type: 'open', open: true });
      }
      setRoad(next);
    },
    [item, polity],
  );
  const [creditsOpen, setCreditsOpen] = useState(false);
  // The video guide: a top bar button (in the layers menu on phones) and, until the reader acts on it once, a hint. A `?guide`
  // link opens it at once and counts as acting on the hint.
  const [guideOpen, setGuideOpen] = useState(guideLinked);
  const [guideHint, setGuideHint] = useState(() => {
    if (!guideLinked()) return !hintDismissed();
    dismissHint();
    return false;
  });
  const endHint = () => {
    dismissHint();
    setGuideHint(false);
  };
  const openGuide = () => {
    endHint();
    setGuideOpen(true);
  };
  // The modern reference (#61): the map reports it; the attribution credits it while it shows, and the
  // legend says where it is available while its archive exists and the zoom is at least 10 (B5).
  const [reference, setReference] = useState<ReferenceView>({ shown: false, legend: false });
  // What the credit line names (#201): the political data, or the data of the view without borders, or the plate model on screen.
  const [credit, setCredit] = useState<MapCredit>(BORDERS_CREDIT);
  const onCredit = useCallback((next: MapCredit) => setCredit((now) => (sameCredit(now, next) ? now : next)), []);
  const [projection, setProjection] = useProjection();
  // The layers the reader has on (#62), kept in the hash as `l`. A turned-off reference is neither
  // credited nor named in the legend, since it does not show.
  const [layers, toggleLayer] = useLayers();
  // The layers as the map last drew them (#62 review L1): with the requested ones, the credit covers every
  // frame that draws the reference (`referenceCredited`).
  const [drawn, setDrawn] = useState<Layers>(layers);
  // Events off (#62): the #59 load notice, the handle mark and Retry say and do nothing about them.
  useEffect(() => {
    setEventsShown(layers.events);
    setListsShown(layers.events);
  }, [layers.events]);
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
  const panelId = useId();
  // The phone's search field, open over the top bar (#155, D8): the rest of the bar is inert meanwhile.
  const [searchExpanded, setSearchExpanded] = useState(false);
  // The top bar's bottom edge, which wraps to a second row on a narrow phone: the border notice sits below it (#183).
  const topbar = useHeightVar<HTMLElement>('--topbar-h', 'bottom');
  /**
   * A search result was picked (#155, `search/pick.ts`): set the date and the window the plan asks for,
   * then select the item as a panel row does, with the reveal moving the map to its point (zoom kept). A
   * polity goes to the polity store as a link that the map reveals at the row it selects.
   */
  const onSearchPick = (record: SearchRecord) => {
    const plan = pickPlan(record, time.view);
    if (!plan) return;
    if (plan.t !== null) time.setT(plan.t);
    if (plan.span !== null) time.setSpan(plan.span);
    if (plan.select.kind === 'polity') {
      // Cleared first, so a pick of the polity already selected is looked up again: the map then reveals
      // the row it selects at its label point and focuses the name (D5, D9), as for any other pick.
      item.replace();
      polity.replace();
      polity.link({ e: plan.select.e, agg: false, reveal: plan.reveal ? { x: plan.reveal } : {} });
      return;
    }
    if (plan.reveal) revealAt(plan.reveal, plan.select.id);
    item.link(plan.select.id, 'panel');
  };

  // Before 3400 BCE the panel tells what Earth was like then, not the lists (#272).
  const deep = isDeepTime(time.view.t);

  return (
    <PolityContext value={polity}>
      <ItemContext value={item}>
        <BordersContext value={layers.borders}>
        <div className={expanded ? 'app panel-open panel-expanded' : panelOpen ? 'app panel-open' : 'app'}>
          <main className="map" aria-label={t('map.label')} data-testid="map-area">
            <MapArea view={time.view} projection={projection} onProjection={setProjection} reference={layers.reference && reference.legend} onReference={setReference} onCredit={onCredit} onSources={() => setCreditsOpen(true)} layers={layers} onDrawn={setDrawn} flow={flow?.id ?? null} onFlow={pickFlow} onFlows={setActiveFlows} road={road?.id ?? null} onRoad={pickRoad} onRoads={onRoads} compare={compare} playing={playing} fossils={credit.kind === 'paleo' && credit.fossils} />
          </main>
          <MapAttribution reference={referenceCredited(layers, drawn, reference.shown) && !rendererHides(rendererAt(time.view.t)).includes('reference')} credit={credit} roads={layers.roads && roadsDrawn && rendererAt(time.view.t) === 'political'} onOpen={() => setCreditsOpen(true)} />

          <header ref={topbar} className={searchExpanded ? 'topbar search-expanded' : 'topbar'}>
            <div className="wordmark" inert={searchExpanded}>
              <h1>{t('app.name')}</h1>
              <p>{t('app.tagline')}</p>
            </div>
            <SearchBox onPick={onSearchPick} onDate={time.setT} expanded={searchExpanded} onExpanded={setSearchExpanded} />
            <div className="topbar-rest" inert={searchExpanded}>
              <LanguageSwitch />
              <JourneyMenu />
              <button type="button" className="topbar-button guide-open" aria-haspopup="dialog" data-testid="guide-open" onClick={openGuide}>
                {t('guide.open')}
              </button>
              <button type="button" className="topbar-button" aria-haspopup="dialog" data-testid="credits-open" onClick={() => setCreditsOpen(true)}>
                {t('credits.open')}
              </button>
              <LayersMenu layers={layers} onToggle={toggleLayer} onGuide={openGuide} />
            </div>
            {/* The hint goes when it is used or dismissed; focus moves to the guide's own button first, so it is never lost. */}
            {guideHint && (
              <GuideHint
                onOpen={() => {
                  focusGuideEntry();
                  openGuide();
                }}
                onDismiss={() => {
                  focusGuideEntry();
                  endHint();
                }}
              />
            )}
          </header>

          <aside
            ref={polity.panel}
            id={panelId}
            className={expanded ? 'panel open expanded' : panelOpen ? 'panel open' : 'panel'}
            aria-label={t('panel.handle')}
            data-testid="panel"
            onKeyDownCapture={(e) => {
              // Escape first narrows the expanded panel and goes no further, so it does not clear the selection as well. A
              // lightbox's Escape belongs to its dialog.
              if (e.key !== 'Escape' || !expanded || (e.target instanceof Element && e.target.closest('dialog'))) return;
              e.stopPropagation();
              dispatchPanel({ type: 'escape' });
            }}
          >
            <div className="panel-head">
              <button
                type="button"
                className="panel-handle"
                aria-expanded={panelOpen}
                aria-controls={bodyId}
                data-testid="panel-toggle"
                onClick={() => dispatchPanel({ type: 'toggle' })}
              >
                <span>
                  {t('panel.handle')}
                  <LoadMark />
                </span>
                <HandleArea eventsOn={layers.events} deep={deep} />
              </button>
              {expandAllowed && (
                <button
                  type="button"
                  className="panel-expand"
                  aria-label={expanded ? t('panel.collapseName') : t('panel.expandName')}
                  aria-controls={panelId}
                  data-testid="panel-expand"
                  onClick={() => dispatchPanel({ type: 'expand' })}
                >
                  <span className="panel-expand-text">{expanded ? t('panel.collapse') : t('panel.expand')}</span>
                </button>
              )}
            </div>
            <SelectionAnnouncer />
            <LoadAnnouncer />
            <div className="panel-body" id={bodyId}>
              {/* The selection first, then "How people dressed", then "Here and meanwhile" (owner's request). In the
                  expanded desktop panel the two parts are columns, each with its own scroll, and the "Meanwhile" header
                  below is the right one's first row (styles.css). */}
              <div className="panel-main">
                {flow && <FlowPanel flow={flow} onClear={() => setFlow(null)} />}
                {road && <RoadPanel road={road} onClear={() => setRoad(null)} />}
                <EventSlot year={Math.floor(time.view.t)} />
                <PolityDetails />
                {/* "How people dressed" (#280): a lazy chunk, loaded when the panel is open and the map has a region. Not in deep time. */}
                {!deep && <DressSlot open={panelOpen} year={Math.floor(time.view.t)} />}
              </div>
              <div className="panel-context" data-testid="panel-context">
                {/* "Meanwhile" leads, then the region bands, then "Here" (owner's request), then the voyages and roads in view. */}
                {deep ? <DeepTime t={time.view.t} span={time.view.span} life={layers.life} onFossils={() => toggleLayer('life', true)} /> : <><MeanwhileSection eventsOn={layers.events} />{layers.events && <Bands t={time.view.t} span={time.view.span} open={panelOpen} />}<HereSection eventsOn={layers.events} /></>}
                {layers.flows && activeFlows.length > 0 && <FlowList flows={activeFlows} t={time.view.t} span={time.view.span} selected={flow?.id ?? null} onPick={pickFlow} />}
                {layers.roads && activeRoads.length > 0 && <RoadList roads={activeRoads} selected={road?.id ?? null} onPick={pickRoad} />}
              </div>
            </div>
            {/* Outside the scroller, so it never covers a row or a focused control (2.4.11). */}
            {!deep && layers.events && <MeanwhileJump t={time.view.t} span={time.view.span} />}
          </aside>

          <section className="timeline" aria-label={t('timeline.label')} data-testid="timeline-area">
            <Timeline {...time} onPlaying={setPlaying} />
          </section>

          <JourneySlot link={journeyLink} time={time} onLeave={closeJourney} onAnnounce={setStepSay} />

          <ViewAnnouncer view={{ t: time.view.t, span: time.view.span, projection }} playing={playing} step={stepSay} />

          {creditsOpen && <Credits onClose={() => setCreditsOpen(false)} />}
          {guideOpen && <GuideHost onClose={() => setGuideOpen(false)} />}
        </div>
        </BordersContext>
      </ItemContext>
    </PolityContext>
  );
}

/** The guide's button in the top bar, or on a phone, where that button is hidden, the layers button that holds its entry. */
function focusGuideEntry(): void {
  const button = document.querySelector<HTMLElement>('[data-testid="guide-open"]');
  (button?.offsetParent ? button : document.querySelector<HTMLElement>('[data-testid="layers-open"]'))?.focus();
}

/** Whether the panel can widen now (`EXPAND_QUERY`); false where there is no `matchMedia`. */
function expandable(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(EXPAND_QUERY).matches;
}

function subscribeExpandable(notify: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => {};
  const list = window.matchMedia(EXPAND_QUERY);
  list.addEventListener('change', notify);
  return () => list.removeEventListener('change', notify);
}
