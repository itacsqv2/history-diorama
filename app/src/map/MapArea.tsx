import { Component, useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { loadSources } from '../credits/entries';
import { creditOf } from '../credits/mapCredit';
import { useI18n } from '../i18n/I18n';
import type { Compare } from '../state/compare';
import type { Layers } from '../state/layers';
import type { Projection } from '../state/view';
import type { TimeView } from '../timeline/url';
import type { CosmosViewProps } from '../cosmos/CosmosView';
import type { MapPanesProps } from './MapPanes';
import type { Flow } from './flows';
import type { FlowPick } from './useFlows';
import type { PaneOutput } from './panes';
import type { RoadPick } from './useRoads';
import { FOSSIL_CLASSES, FOSSIL_FILL_OPACITY, fossilClassLabels } from './fossilClasses';
import { legendFor, rendererAt, rendererHides, type RendererId } from './renderers';

/** The cosmological view is its own lazy chunk too: it loads only when the date falls before 4.54 Ga (#198). */
const importCosmosView = () => import('../cosmos/CosmosView');

/** MapLibre and the map code are one lazy chunk, outside the initial JS (design 3.9). */
const importMapPanes = () => import('./MapPanes');

/** True when the browser can create a WebGL2 context, which MapLibre 6 requires (design 3.1). */
export function hasWebGL2(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return gl !== null;
  } catch {
    return false;
  }
}

type Load<P> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; View: ComponentType<P> };

/** What Retry does after the chunk failed this many times: import again once, then reload the page. */
export function afterChunkFailure(failures: number): 'notice' | 'reload' {
  return failures >= 2 ? 'reload' : 'notice';
}

/**
 * Imports a lazy chunk (the map's, or the cosmological view's) when `wanted`; `retry` imports it again after a failure. If that second import
 * also fails, the page reloads: some browsers cache a failed module import, so only a reload refetches.
 */
function useChunk<P>(importer: () => Promise<{ default: ComponentType<P> }>, wanted: boolean): [Load<P>, () => void] {
  const [load, setLoad] = useState<Load<P>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    importer().then(
      (m) => live && setLoad({ status: 'ready', View: m.default }),
      (error: unknown) => {
        console.error('DIORAMA: a code chunk could not load', error);
        if (!live) return;
        failures.current += 1;
        if (afterChunkFailure(failures.current) === 'reload') window.location.reload();
        else setLoad({ status: 'error' });
      },
    );
    return () => {
      live = false;
    };
  }, [importer, wanted, attempt]);
  const retry = useCallback(() => {
    setLoad({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);
  return [load, retry];
}

/**
 * Turns an error thrown while rendering the map into the error notice: MapLibre's constructor throwing
 * (for example when no WebGL context can be created), or `MapView` reporting a lost WebGL context.
 * MapLibre's own `error` events (failed tiles) do not reach it; #12 handles those. The right map of compare mode has one of
 * its own (`ComparePane`).
 */
export class MapBoundary extends Component<{ fallback: ReactNode; children: ReactNode; onFail?: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error('DIORAMA: the map stopped', error);
    this.props.onFail?.();
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Where a map will be: the whole area until its code has loaded, or the right half until its map may start (#158). */
export function MapLoading() {
  const { t } = useI18n();
  return (
    <p className="map-loading" role="status" data-testid="map-loading">
      {t('map.loading')}
    </p>
  );
}

/** `text` replaces the usual message where Retry is not offered: the second map failed again (#158). */
export function MapError({ text, onRetry }: { text?: string; onRetry?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="map-notice" role="alert" data-testid="map-error">
      <p>{text ?? t('map.loadError')}</p>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          {t('map.retry')}
        </button>
      )}
    </div>
  );
}

/** Phones start with the legend closed, so it covers no labels until the reader opens it. */
export const LEGEND_OPEN_QUERY = '(min-width: 761px)';

/**
 * The legend names only what the map can draw: with borders off (#62) the stipple and the aggregate
 * outline are gone, and with nothing left to name the legend is hidden, keeping its open state.
 * `foundations` and `trade`: the loaded flows file holds a foundation, or a Dutch East India flow; an older data version has voyages only.
 */
export function Legend({ borders, reference, renderer, fossils, flows, foundations, trade, roads }: { borders: boolean; reference: boolean; renderer: RendererId; fossils: boolean; flows: boolean; foundations: boolean; trade: boolean; roads: boolean }) {
  const { t, lang } = useI18n();
  const names = legendFor(renderer, fossils);
  const unrecorded = borders && names.unrecorded;
  const aggregate = borders && names.aggregate;
  // The paleogeography renderer hides the modern reference, so the legend does not name it either.
  reference &&= !rendererHides(renderer).includes('reference');
  // Daughter houses start in 1118 and voyages in 1399: only the political view can have one on screen.
  flows &&= renderer === 'political';
  // The Roman roads are of 300 BCE to 300 CE, and the political view covers them too.
  roads &&= renderer === 'political';
  const [open] = useState(() => window.matchMedia(LEGEND_OPEN_QUERY).matches);
  return (
    <details className="map-legend" open={open} hidden={!unrecorded && !aggregate && !reference && !names.fossils && !flows && !roads} data-testid="map-legend">
      <summary data-testid="map-legend-toggle">{t('legend.label')}</summary>
      <div role="group" aria-label={t('legend.label')}>
        {unrecorded && (
          <p>
            <span className="legend-swatch legend-stipple" aria-hidden="true" />
            {t('legend.unrecorded')}
          </p>
        )}
        {aggregate && (
          <p>
            <span className="legend-swatch legend-agg" aria-hidden="true" />
            {t('legend.aggregate')}
          </p>
        )}
        {names.fossils && (
          <div className="legend-fossils" data-testid="legend-fossils">
            <p>{t('legend.life')}</p>
            {fossilClassLabels(lang, t).map((label, i) => (
              <p key={FOSSIL_CLASSES[i]!.min} data-testid="legend-fossil-class">
                <span className="legend-swatch" style={{ backgroundColor: FOSSIL_CLASSES[i]!.color, opacity: FOSSIL_FILL_OPACITY }} aria-hidden="true" />
                {label}
              </p>
            ))}
          </div>
        )}
        {flows && (
          <p data-testid="legend-flows">
            <span className="legend-swatch legend-flows" aria-hidden="true" />
            {t('legend.flows')}
          </p>
        )}
        {flows && foundations && (
          <p data-testid="legend-foundations">
            <span className="legend-swatch legend-foundations" aria-hidden="true" />
            {t('legend.foundations')}
          </p>
        )}
        {flows && trade && (
          <p data-testid="legend-trade">
            <span className="legend-swatch legend-trade" aria-hidden="true" />
            {t('legend.trade')}
          </p>
        )}
        {roads && (
          <p data-testid="legend-roads">
            <span className="legend-swatch legend-roads" aria-hidden="true" />
            {t('legend.roads')}
          </p>
        )}
        {reference && (
          <p data-testid="legend-reference">
            <span className="legend-swatch legend-reference" aria-hidden="true" />
            {t('legend.reference')}
          </p>
        )}
      </div>
    </details>
  );
}

/** Without WebGL2 there is no map: say why, and name the datasets the map would draw (design 2). */
function NoWebGL() {
  const { t } = useI18n();
  const [titles, setTitles] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    loadSources().then(
      (records) => live && setTitles(records.map((r) => r.title)),
      () => live && setTitles([]),
    );
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="map-notice map-nowebgl" data-testid="map-nowebgl">
      <h2>{t('map.noWebgl.title')}</h2>
      <p>{t('map.noWebgl.body')}</p>
      {titles !== null && titles.length > 0 && (
        <>
          <p>{t('map.noWebgl.datasets')}</p>
          <ul data-testid="map-nowebgl-datasets">
            {titles.map((title) => (
              <li key={title}>{title}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * Where focus goes when the date crosses 4.54 Ga (#198). The map and its controls are removed on the way in and the scene on
 * the way back, and a removed focused element leaves focus on the page body. When that happens, focus moves to the
 * scene's heading, or to the map. Focus that stayed elsewhere (the timeline, the search box) is left alone.
 */
function useFocusAcrossBoundary(cosmos: boolean): void {
  const previous = useRef(cosmos);
  useEffect(() => {
    if (previous.current === cosmos) return;
    previous.current = cosmos;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    let frames = 0;
    let id = 0;
    const tick = () => {
      const target = document.querySelector<HTMLElement>(cosmos ? '[data-testid="cosmos-date"]' : '[data-testid="map-canvas"] canvas');
      if (target) target.focus();
      else if (++frames < 180) id = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(id);
  }, [cosmos]);
}

/**
 * The map area's content: the lazy map, its legend, and the states around it. The app never blanks:
 * while the chunk loads the basemap colour shows, a failed load shows a notice with Retry, and a
 * browser without WebGL2 gets a static page.
 */
export function MapArea({ view, projection, onProjection, reference, onReference, onCredit, onSources, layers, onDrawn, flow, onFlow, onFlows, road, onRoad, onRoads, compare, playing, fossils = false }: {
  view: TimeView;
  projection: Projection;
  onProjection(p: Projection): void;
  /** Whether the legend names the modern reference (#61): its archive exists and the zoom is at least 10. */
  reference: boolean;
  /** Opens the credits dialog, from the cosmological view's "Sources" button (#198). */
  onSources(): void;
  /** The layers the reader has on (#62). */
  layers: Layers;
  /** The id of the selected voyage (#270), and the click that selects one. */
  flow: string | null;
  onFlow: FlowPick;
  /** The id of the selected Roman road (#270 PR 3), and the click that selects one. */
  road: string | null;
  onRoad: RoadPick;
  /** Whether two maps are open (#158). */
  compare: Compare;
  /** Whether Play runs. */
  playing: boolean;
  /** Whether fossil cells are on screen (#203): the legend names their classes only then. */
  fossils?: boolean;
} & PaneOutput) {
  const { lang } = useI18n();
  const [webgl] = useState(hasWebGL2);
  const [load, retry] = useChunk<MapPanesProps>(importMapPanes, webgl);
  const [boundaryKey, setBoundaryKey] = useState(0);
  const [stopped, setStopped] = useState(false);
  const [foundations, setFoundations] = useState(false);
  const [trade, setTrade] = useState(false);
  const tellFlows = useCallback((flows: Flow[], hasFoundations: boolean, hasTrade: boolean) => {
    setFoundations(hasFoundations);
    setTrade(hasTrade);
    onFlows(flows, hasFoundations, hasTrade);
  }, [onFlows]);
  const retryAll = useCallback(() => {
    setBoundaryKey((k) => k + 1);
    setStopped(false);
    retry();
  }, [retry]);
  // The event panel's related events need the map's engine worker (#57). When the map cannot start,
  // their lookups fail at once instead of waiting. Imported lazily, so the initial JS does not grow.
  const down = !webgl || load.status === 'error' || stopped;
  useEffect(() => {
    void import('../data/lookup').then((m) => m.mapUnavailable(down));
  }, [down]);

  // The map view reports its own credit; without it the cosmological view names no map data.
  const cosmos = rendererAt(view.t) === 'cosmos';
  useEffect(() => {
    if (cosmos) onCredit(creditOf('cosmos', null));
  }, [cosmos, onCredit]);
  const [cosmosLoad, cosmosRetry] = useChunk<CosmosViewProps>(importCosmosView, cosmos);
  const [cosmosKey, setCosmosKey] = useState(0);
  const retryCosmos = useCallback(() => {
    setCosmosKey((k) => k + 1);
    cosmosRetry();
  }, [cosmosRetry]);
  useFocusAcrossBoundary(cosmos);
  // Before 4.54 Ga there is no map, so no map canvas exists (AC-13): the cosmological view replaces the map view,
  // which unmounts and removes its canvas. The scene needs no WebGL. The map chunk keeps loading, so the way back is quick.
  if (cosmos) {
    return (
      <div className="cosmos-shell" data-testid="cosmos-shell">
        {cosmosLoad.status === 'error' && <MapError onRetry={retryCosmos} />}
        {cosmosLoad.status === 'ready' && (
          <MapBoundary key={cosmosKey} fallback={<MapError onRetry={retryCosmos} />}>
            <cosmosLoad.View t={view.t} span={view.span} onSources={onSources} />
          </MapBoundary>
        )}
      </div>
    );
  }
  if (!webgl) return <NoWebGL />;
  return (
    <>
      {load.status === 'loading' && (
        <MapLoading />
      )}
      {load.status === 'error' && <MapError onRetry={retryAll} />}
      {load.status === 'ready' && (
        <MapBoundary key={boundaryKey} fallback={<MapError onRetry={retryAll} />} onFail={() => setStopped(true)}>
          <load.View view={view} lang={lang} compare={compare} playing={playing} projection={projection} onProjection={onProjection} onReference={onReference} onCredit={onCredit} layers={layers} onDrawn={onDrawn} flow={flow} onFlow={onFlow} onFlows={tellFlows} road={road} onRoad={onRoad} onRoads={onRoads} />
        </MapBoundary>
      )}
      <Legend borders={layers.borders} reference={reference} renderer={rendererAt(view.t)} fossils={fossils} flows={layers.flows} foundations={foundations} trade={trade} roads={layers.roads} />
    </>
  );
}
