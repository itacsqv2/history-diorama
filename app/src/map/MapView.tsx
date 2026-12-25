import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { creditOf } from '../credits/mapCredit';
import { reportDeepFossils } from '../data/deepTime';
import { useI18n } from '../i18n/I18n';
import { LazyChunk } from '../life/LazyChunk';
import { Notice } from '../shell/Notice';
import type { Lang } from '../state/lang';
import type { Layers } from '../state/layers';
import { useCameraUrl } from '../state/useView';
import { mapFromHash, type Camera, type Projection } from '../state/view';
import { rightStart, useCompareCamera } from './compareCamera';
import type { PaneEngine, PaneInput, PaneRole } from './panes';
import { EVENT_LAYERS, useCentreRegion, useEvents, type EventMap } from './events';
import { borderNotice } from './failures';
import { MapControls, type CompareToggle } from './MapControls';
import { usePlaces, type PlaceMap } from './places';
import { useReference } from './reference';
import { startsWithPreview, useFirstMapDone, useFullBasemap } from './basemap';
import { openArchive, projectionType, useCanvasTitle, useMapInstance } from './useMapInstance';
import { rendererAt, rendererHides } from './renderers';
import { classOf, FOSSIL_CLASSES } from './fossilClasses';
import { usePaleo } from './usePaleo';
import type { Flow } from './flows';
import { useFlows, type FlowPick } from './useFlows';
import { useRoads, type RoadPick } from './useRoads';
import { useModernLand } from './modernLand';
import { deepLines, fossilLines, fossilNotice, paleoLines, paleoNotice, STAGE_TOKEN, type FossilLine } from './paleoText';
import { usePolities } from './usePolities';
import { useLayerVisibility } from './visibility';
import { useItemRing, usePolitySelection } from './selection';

/** The notice for a first-appearance file that failed to load (#247): a lazy chunk that starts the file's load. */
const loadLifeNotice = () => import('../life/LifeNotice').then((m) => ({ default: m.LifeNotice }));
const loadLifePoints = () => import('../life/LifePoints');

/** A fossil line with the stage's name in its own language span: the names are English in every language. */
function FossilSentence({ line, className }: { line: FossilLine; className?: string }) {
  const [before, after] = line.text.split(STAGE_TOKEN);
  if (line.stage === null || after === undefined) return <p className={className} data-testid="paleo-note-fossil">{line.text}</p>;
  return (
    <p className={className} data-testid="paleo-note-fossil">
      {before}
      <span lang="en">{line.stage}</span>
      {after}
    </p>
  );
}

/**
 * The card of the paleogeography view. Only the slice text and the fossil text (#203) are a live region: the date line changes on every step.
 * The fossil lines change only with the stage or the slice.
 * On a phone (CSS, max-width 760 px) a collapsible card shows its first line, the slice and model, and a button expands
 * the rest (#232). The other lines stay in the live region and in the page, clipped rather than removed, so a screen
 * reader hears them either way. The deep-time card (#233) is short and stays open.
 */
function PaleoNote({
  lines,
  fossils = [],
  sliceKey = null,
  more = '',
  less = '',
  testId = 'paleo-note',
}: {
  lines: { live: string[]; date: string | null };
  /** The fossil lines (#203), in the live region after the slice lines. */
  fossils?: FossilLine[];
  /** Set for a collapsible card: the card is open for this slice only. */
  sliceKey?: string | null;
  more?: string;
  less?: string;
  testId?: string;
}) {
  // A new slice closes the card, so a scrub on a phone never leaves the map covered. Focus stays where it is.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const collapsible = sliceKey !== null;
  // Only a collapsible card opens. `null === null` would mark the plain deep-time note open, and on a phone the open class hides the credit line.
  const open = collapsible && openFor === sliceKey;
  const id = useId();
  const more_ = collapsible ? 'paleo-more' : undefined;
  return (
    <div className={`data-notice era-note${collapsible ? ' paleo-note' : ''}${open ? ' paleo-note-open' : ''}`} data-testid={testId}>
      <div id={`${id}-live`} role="status" aria-live="polite" data-testid={`${testId}-live`}>
        {lines.live.map((line, i) => (
          <p key={line} className={i > 0 ? more_ : undefined}>
            {line}
          </p>
        ))}
        {fossils.map((line) => (
          <FossilSentence key={line.text} line={line} className={more_} />
        ))}
      </div>
      {lines.date && (
        <p id={`${id}-date`} className={more_} data-testid={`${testId}-date`}>
          {lines.date}
        </p>
      )}
      {collapsible && (
        <button
          type="button"
          className="paleo-toggle"
          aria-expanded={open}
          aria-controls={lines.date ? `${id}-live ${id}-date` : `${id}-live`}
          data-testid={`${testId}-toggle`}
          onClick={() => setOpenFor(open ? null : sliceKey)}
        >
          {open ? less : more}
        </button>
      )}
    </div>
  );
}

/** What both maps of compare mode show alike (#158): everything but the camera. */
export interface MapContent {
  lang: Lang;
  projection: Projection;
  /** The layers the reader has on (#62). */
  layers: Layers;
  /** The id of the selected voyage (#270), or null. */
  flow: string | null;
  /** A click on a voyage line chose this flow, or Escape on the map cleared it. */
  onFlow: FlowPick;
  /** The voyages active at the date, for the list that makes them reachable without a mouse (#270). */
  onFlows(flows: Flow[]): void;
  /** The id of the selected Roman road (#270 PR 3), and the click on a road line that selects one. */
  road: string | null;
  onRoad: RoadPick;
}

export interface MapViewProps extends MapContent {
  /** The date the map draws (astronomical decimal year). */
  t: number;
  /** The timeline window in years. */
  span: number;
  /** The map's accessible name in the active language. */
  title: string;
  role: PaneRole;
  /** The reader pressed or focused this map. */
  onActive(): void;
  /** Where the map reports what the page's credit line, legend and lists must say. */
  reports: PaneInput;
  /** The left map's engine and region grid, once its map has loaded. */
  engine: PaneEngine | null;
  /** The left map hands its engine over, or takes it back (null). */
  onEngine?(engine: PaneEngine | null): void;
  /** The right map's camera while compare mode is open (`state/compare.ts`). */
  camera: RefObject<Camera | null>;
  /** The left map carries the map controls. */
  controls?: { onProjection(p: Projection): void; compare: CompareToggle | null };
  /** Told once the first map is done, when what must not count as critical data may load (#240). */
  onFirstMapDone?(): void;
  /** Given this map once it has loaded. */
  onLoaded?(map: MapLibreMap): void;
}

/**
 * One MapLibre map, in the map chunk (design 3.9, "Initial JS"). `MapPanes` mounts one, or two in compare mode (#158). Each map feature
 * is one hook on the loaded map. `usePolities` draws the polities and crosses era boundaries (#11,
 * `crossing.ts`) and reports borders that failed to load, which the notice tells the reader about with
 * Retry (#12, `failures.ts`); `usePolitySelection` selects a polity and outlines it (#13, `selection.ts`).
 * `useCameraUrl` keeps the centre and zoom in the URL (#15); the map opens on the link's view.
 * `useEvents` starts the event engine worker once the map has loaded and draws its markers (#56, `events.ts`);
 * a click, a tap or Enter on a marker opens its event, and `useItemRing` rings it (#57, `items.ts`).
 * `usePlaces` draws the place squares from zoom 11, filtered by date, under the event dots (#58, `places.ts`).
 * `useReference` draws today's streets for the Milan area from zoom 10, under the borders, and reports when
 * it shows, so the attribution credits OpenStreetMap only then (#61, `reference.ts`).
 * `useFlows` draws the voyages of `flows/flows.json` active at the date while the layer is on, and a click on a line selects the
 * flow (#270, `flows.ts`).
 * `useRoads` does the same for the Roman roads of `roads/roads.json`, under the voyages (#270 PR 3, `roads.ts`).
 * `useLayerVisibility` hides the layers the reader turned off, and `useEvents` stops querying while events
 * are off (#62, `visibility.ts`).
 *
 * `role` says which map this is (`panes.ts`). What the page needs once, the left map does: the engine worker, `c` and `z`,
 * the map controls, the notes about the date, and the numbers and test handles the page reads. A failure notice is each
 * map's own.
 */
export function MapView({ t, span, lang, title, role, onActive, reports, engine, onEngine, camera, controls, onFirstMapDone, onLoaded, projection, layers, flow, onFlow, onFlows, road, onRoad }: MapViewProps) {
  const { lead, active, split } = role;
  const { onReference, onCredit, onDrawn, onRoads } = reports;
  const container = useRef<HTMLDivElement>(null);
  const [initial] = useState(() => (lead ? { ...mapFromHash(window.location.hash), projection } : rightStart(camera.current, window.location.hash, projection)));
  const map = useMapInstance(container, title, initial, lead ? '__map' : '__mapB');
  useCanvasTitle(map, title);
  useCameraUrl(lead ? map : null);
  useCompareCamera(lead ? null : map, camera, active);
  useEffect(() => {
    if (map) onLoaded?.(map);
  }, [map, onLoaded]);
  useEffect(() => {
    const type = projectionType(projection);
    if (map && map.getProjection()?.type !== type) map.setProjection({ type });
  }, [map, projection]);
  // The selection's outline, applied again in the swap's own turn (#65): see `usePolitySelection`.
  const afterSwapRef = useRef<(() => void) | null>(null);
  // The era registry picks the renderer (renderers.ts). The cosmological renderer has no map, so
  // `MapArea` never mounts this view for it (#198).
  const renderer = rendererAt(t);
  const borders = usePolities(map, t, span, lang, afterSwapRef, lead);
  // The first map is done: the full basemap and the neighbour event chunks may load (design 3.9, #240).
  const firstMapDone = useFirstMapDone(map, borders.settled);
  useFullBasemap(map, startsWithPreview(initial.zoom), firstMapDone);
  useEffect(() => {
    if (firstMapDone) onFirstMapDone?.();
  }, [firstMapDone, onFirstMapDone]);
  usePolitySelection(map, t, borders.target, borders.rowFields, role, afterSwapRef);
  useEvents(map as EventMap | null, t, span, lang, layers.events, layers.verified, firstMapDone, lead ? null : engine, onEngine);
  useCentreRegion(map as EventMap | null, engine?.grid ?? null, active);
  usePlaces(map as PlaceMap | null, t, lang, EVENT_LAYERS.halo, lead);
  useItemRing(map);
  useReference(map, lang, openArchive, onReference, lead);
  // A renderer can hide layers the reader left on: deep time has no borders, place squares or modern reference.
  const hidden = rendererHides(renderer);
  const shown = useMemo(() => hidden.reduce((l, id) => ({ ...l, [id]: false }), layers), [layers, hidden]);
  useLayerVisibility(map, shown, onDrawn, lead);
  const paleo = usePaleo(map, t, renderer === 'paleogeography', shown.life);
  useModernLand(map, renderer);
  const flows = useFlows(map, t, span, shown.flows, flow, onFlow, role, onFlows);
  const roads = useRoads(map, t, span, shown.roads, road, onRoad, role, onRoads);
  const shownModel = renderer === 'paleogeography' && paleo.shown && paleo.index ? (paleo.index.models.get(paleo.shown.model)?.name ?? null) : null;
  // The Paleobiology Database is credited only while its cells are on screen (#203).
  const [pointsDrawn, setPointsDrawn] = useState(0);
  const fossilsDrawn = shownModel !== null && (paleo.fossils.drawn !== null || pointsDrawn > 0);
  useEffect(() => {
    onCredit(creditOf(renderer, shownModel, fossilsDrawn));
  }, [onCredit, renderer, shownModel, fossilsDrawn]);
  const tr = useI18n().t;
  // The panel shows the numbers of the stage the map draws (#272), and nothing while no fossil cells are drawn.
  const drawn = paleo.fossils.drawn;
  useEffect(() => {
    if (!lead) return;
    if (renderer !== 'paleogeography' || !drawn) {
      reportDeepFossils(null);
      return;
    }
    const classes = FOSSIL_CLASSES.map(() => 0);
    for (const [, , n] of drawn.set.cells) classes[classOf(n)]!++;
    reportDeepFossils({ stage: { name: drawn.stage.name, bAge: drawn.stage.bAge, tAge: drawn.stage.tAge }, occurrences: drawn.set.occurrences, cells: drawn.set.cells.length, classes });
  }, [lead, renderer, drawn]);
  useEffect(() => (lead ? () => reportDeepFossils(null) : undefined), [lead]);
  // The border notice and its hatch row speak of borders on screen: none while they are hidden (#62 review L3).
  const notice = shown.borders ? borderNotice(borders.load, t, lang, tr) : null;
  const focusMap = useCallback(() => map?.getCanvas().focus(), [map]);

  return (
    <>
      <div
        ref={container}
        className="map-canvas"
        data-testid={lead ? 'map-canvas' : 'map-canvas-b'}
        data-renderer={renderer}
        data-active={split && active ? '' : undefined}
        onPointerDownCapture={onActive}
        onFocusCapture={onActive}
      />
      {controls && <MapControls projection={projection} onProjection={controls.onProjection} compare={controls.compare} />}
      {lead && renderer === 'prehistory' && (
        <div className="data-notice era-note" role="status" data-testid="era-note">
          <p>{tr('map.prehistory.note')}</p>
        </div>
      )}
      {lead && renderer === 'schematic' && <PaleoNote testId="deep-note" lines={deepLines(t, span, lang, tr)} />}
      {lead && renderer === 'paleogeography' && paleo.shown && paleo.index && (
        <PaleoNote sliceKey={`${paleo.shown.model}@${paleo.shown.ageMa}`} lines={paleoLines(paleo.shown, paleo.index, t, span, lang, tr)} fossils={[...fossilLines(paleo.fossils, lang, tr), ...(pointsDrawn > 0 ? [{ text: tr('map.life.points', { n: pointsDrawn }), stage: null }] : [])]} more={tr('map.paleo.more')} less={tr('map.paleo.less')} />
      )}
      <Notice
        text={paleoNotice(paleo.load, t, span, lang, tr)}
        retryLabel={tr('map.retry')}
        onRetry={paleo.retry}
        focusAfter={focusMap}
        testId="paleo-notice"
      />
      {lead && renderer === 'paleogeography' && <LazyChunk load={loadLifeNotice} props={{ focusAfter: focusMap }} fallback={() => null} />}
      {map && renderer === 'paleogeography' && shown.life && paleo.shown && (
        <LazyChunk
          load={loadLifePoints}
          props={{ map, t, sliceAgeMa: paleo.shown.ageMa, lead, onDrawn: setPointsDrawn }}
          fallback={(retry) => <Notice text={tr('map.life.points.failed')} retryLabel={tr('map.retry')} onRetry={retry} focusAfter={focusMap} testId="life-points-notice" />}
        />
      )}
      <Notice
        text={fossilNotice(paleo.fossils, tr)}
        retryLabel={tr('map.retry')}
        onRetry={paleo.retryFossils}
        focusAfter={focusMap}
        testId="fossil-notice"
      />
      <Notice text={flows.snapshot.status === 'failed' ? tr('map.flows.failed') : null} retryLabel={tr('map.retry')} onRetry={flows.retry} focusAfter={focusMap} testId="flow-notice" />
      <Notice text={roads.snapshot.status === 'failed' ? tr('map.roads.failed') : null} retryLabel={tr('map.retry')} onRetry={roads.retry} focusAfter={focusMap} testId="road-notice" />
      <Notice
        text={notice?.text ?? null}
        hatchLabel={notice?.hatched ? tr('map.partial.hatch') : undefined}
        retryLabel={tr('map.retry')}
        onRetry={borders.retry}
        focusAfter={focusMap}
        testId="border-notice"
      />
    </>
  );
}
