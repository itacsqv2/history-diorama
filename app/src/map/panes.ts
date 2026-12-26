import { useEffect, useRef, useState, type RefObject } from 'react';
import type { RegionLookup } from '@diorama/schema';
import type { MapCredit } from '../credits/mapCredit';
import type { EngineClient } from '../data/client';
import type { Pane } from '../data/protocol';
import { sameLayers, type Layers } from '../state/layers';
import type { TimeView } from '../timeline/url';
import { EVENT_SOURCE } from './events';
import { FLOW_END_SOURCE, FLOW_SOURCE, type Flow } from './flows';
import { FIRST_POINTS_SOURCE } from './fossils';
import { PLACE_SOURCE } from './places';
import type { ReferenceView } from './reference';
import { rendererAt } from './renderers';
import { ROAD_SOURCE, type Road } from './roads';

/**
 * What the two maps of compare mode share (#158, design 3.8). Pane `a` is the left map and the only one outside compare
 * mode; pane `b` is the right one. Some work belongs to the page and not to a map, so exactly one of the two does it:
 * - the lead, always pane `a`, owns the engine worker, the date the selection follows, a link's selection and the
 *   numbers the panel shows of the data at the date;
 * - the active map, the one the reader last used, takes the panel's "go there" requests and feeds the lists.
 */
export interface PaneRole {
  readonly pane: Pane;
  readonly lead: boolean;
  /** The reader last used this map. Always true for the only map. */
  readonly active: boolean;
  /** Two maps are open. */
  readonly split: boolean;
  /** The number of the latest selection request of the page, so an older answer is dropped whichever map asked for it. */
  readonly seq: RefObject<number>;
}

/** The left map's engine, for the right one: one worker and one chunk cache serve both (design 3.7). */
export interface PaneEngine {
  readonly client: EngineClient;
  /** The macro-region grid (#148), null until it has loaded. */
  readonly grid: RegionLookup | null;
}

/** What the maps report to the page. */
export interface PaneOutput {
  onReference(view: ReferenceView): void;
  onCredit(credit: MapCredit): void;
  onDrawn(layers: Layers): void;
  /** The voyages and foundations active at the date, for the keyboard list (#270), and whether a file holds a foundation and a Dutch East India flow, for the legend. */
  onFlows(flows: Flow[], foundations: boolean, trade: boolean): void;
  /** The roads in view for the keyboard list, and whether either map draws one, which the credit line needs. */
  onRoads(roads: Road[], drawn: boolean): void;
}

/** One map's reports. The functions keep their identity for the life of the map. */
export interface PaneInput {
  onReference(view: ReferenceView): void;
  onCredit(credit: MapCredit): void;
  onDrawn(layers: Layers): void;
  /** `flows` is null while this map has no flows file. */
  onFlows(flows: Flow[] | null, foundations: boolean, trade: boolean): void;
  /** Whether this map clears a selected flow that the date has left behind: the left one, or the right one while only it has the file. */
  clearsFlow(): boolean;
  onRoads(roads: Road[]): void;
}

interface Reported {
  reference?: ReferenceView;
  credit?: MapCredit;
  drawn?: Layers;
  flows?: { active: Flow[] | null; foundations: boolean; trade: boolean };
  roads?: Road[];
}

/**
 * Merges what the maps report, so the page credits everything on screen: a source that only one map draws is credited,
 * and a credit leaves only when both maps have drawn a frame without it. With one map every report passes straight through.
 */
export class PaneReports {
  private out: PaneOutput;
  readonly a: PaneInput = this.input('a');
  readonly b: PaneInput = this.input('b');
  private readonly of: Record<Pane, Reported> = { a: {}, b: {} };
  private active: Pane = 'a';
  private split = false;

  constructor(out: PaneOutput) {
    this.out = out;
  }

  /** Where the merged reports go from now on. */
  to(out: PaneOutput): void {
    this.out = out;
  }

  /** Two maps are open or not, and which one the reader last used. Closing the right map drops its reports. */
  focus(active: Pane, split: boolean): void {
    if (active === this.active && split === this.split) return;
    const closed = this.split && !split;
    this.active = active;
    this.split = split;
    if (closed) {
      const { reference, credit, flows } = this.of.b;
      this.of.b = {};
      if (reference) this.reference();
      if (credit) this.credit();
      if (flows) this.flows();
      // Also when the right map never drew: the left one's report may be waiting for it.
      this.drawn();
    }
    if (this.of.a.roads || this.of.b.roads) this.roads();
  }

  private input(pane: Pane): PaneInput {
    return {
      onReference: (view) => {
        this.of[pane].reference = view;
        this.reference();
      },
      onCredit: (credit) => {
        this.of[pane].credit = credit;
        this.credit();
      },
      onDrawn: (layers) => {
        this.of[pane].drawn = layers;
        this.drawn();
      },
      onFlows: (active, foundations, trade) => {
        this.of[pane].flows = { active, foundations, trade };
        this.flows();
      },
      clearsFlow: () => pane === 'a' || !this.of.a.flows?.active,
      onRoads: (roads) => {
        this.of[pane].roads = roads;
        this.roads();
      },
    };
  }

  private reference(): void {
    const { a, b } = this.of;
    this.out.onReference({ shown: !!a.reference?.shown || !!b.reference?.shown, legend: !!a.reference?.legend || !!b.reference?.legend });
  }

  private credit(): void {
    const a = this.of.a.credit;
    const b = this.of.b.credit;
    if (!a) return;
    // Both maps draw the same date, so only the fossil cells, which load per map, can differ.
    this.out.onCredit(a.kind === 'paleo' && b?.kind === 'paleo' && b.fossils && !a.fossils ? { ...a, fossils: true } : a);
  }

  private drawn(): void {
    const a = this.of.a.drawn;
    const b = this.of.b.drawn;
    if (a && (!this.split || (b && sameLayers(a, b)))) this.out.onDrawn(a);
  }

  private flows(): void {
    const { a, b } = this.of;
    // The list is of the page's date, so it is the left map's: the right one can lag (`RightDate`), and lists only while the left has no file.
    this.out.onFlows(a.flows?.active ?? b.flows?.active ?? [], !!a.flows?.foundations || !!b.flows?.foundations, !!a.flows?.trade || !!b.flows?.trade);
  }

  private roads(): void {
    const { a, b } = this.of;
    this.out.onRoads(this.of[this.active].roads ?? [], !!a.roads?.length || !!b.roads?.length);
  }
}

/**
 * How long after the left map has loaded the right one starts anyway. The first-map signal needs an idle left map
 * (`watchFirstMap`), and one with a stalled file, such as a border archive, never gets there.
 */
export const RIGHT_START_MS = 10_000;

/** Whether the right map may start: the first map is done, or the left one has been loaded for `RIGHT_START_MS`. */
export function useRightStart(firstMapDone: boolean, loaded: boolean): boolean {
  const [waited, setWaited] = useState(false);
  useEffect(() => startAnyway(firstMapDone, loaded, () => setWaited(true)), [firstMapDone, loaded]);
  return firstMapDone || waited;
}

/** Calls `start` after `RIGHT_START_MS` when the left map has loaded and the first map is not done. The function it returns cancels the wait. */
export function startAnyway(firstMapDone: boolean, loaded: boolean, start: () => void): (() => void) | undefined {
  if (firstMapDone || !loaded) return undefined;
  const id = setTimeout(start, RIGHT_START_MS);
  return () => clearTimeout(id);
}

/** What `stillDrawing` reads of a map. */
export interface DrawingMap {
  getLayersOrder(): string[];
  getLayer(id: string): { source?: string } | undefined;
  isSourceLoaded(id: string): boolean;
}

/**
 * The sources that follow the date under a fixed ID. The archives and slices (borders, polity names, paleogeography, fossils)
 * carry their date in the ID instead, after an `@`.
 */
const DATED_SOURCES: readonly string[] = [EVENT_SOURCE, PLACE_SOURCE, ROAD_SOURCE, FLOW_SOURCE, FLOW_END_SOURCE, FIRST_POINTS_SOURCE];
const followsDate = (source: string) => source.includes('@') || DATED_SOURCES.includes(source);

/**
 * Whether `map` is still drawing the last date it was given. It asks for what the date changes and nothing else: the tick of a
 * voyage is new data at every step, so with one on screen the map as a whole is loaded only between two steps.
 */
export function stillDrawing(map: DrawingMap): boolean {
  const sources = new Set(map.getLayersOrder().map((id) => map.getLayer(id)?.source));
  return [...sources].some((s) => s !== undefined && followsDate(s) && !map.isSourceLoaded(s));
}

/** How long the date must be still before the right map follows a scrub by hand (owner decision on #158). */
export const STILL_MS = 150;
/** While Play runs the date is never still: the right map follows at most once per this interval. */
export const PLAY_FOLLOW_MS = 1000;
/** Turns of Play skipped in a row before the right map follows anyway: a source that never loads must not hold it for the whole run. */
export const MAX_SKIPPED_TURNS = 3;

/** The right map follows at once when the date enters another renderer: the notes, the legend and the credit line are the page's. */
export function followsAtOnce(shown: TimeView, now: TimeView): boolean {
  return rendererAt(shown.t) !== rendererAt(now.t);
}

const sameView = (a: TimeView, b: TimeView) => a.t === b.t && a.span === b.span;

/**
 * When the right map takes the page's date, so a moving date does not cost two maps per step (#158):
 * - by hand, once the date has been still for `STILL_MS`;
 * - while Play runs, once per `PLAY_FOLLOW_MS` with the date of that moment. A turn that finds the map still drawing is
 *   skipped, never queued, but no more than `MAX_SKIPPED_TURNS` in a row;
 * - when Play stops, at once, so both maps rest on the same date;
 * - into another renderer, at once (`followsAtOnce`).
 */
export class RightDate {
  private shown: TimeView;
  private latest: TimeView;
  private playing = false;
  private still: ReturnType<typeof setTimeout> | null = null;
  private turns: ReturnType<typeof setInterval> | null = null;
  private readonly apply: (view: TimeView) => void;
  private readonly busy: () => boolean;

  /** `apply` draws a date on the right map; `busy` says whether it is still drawing the last one. */
  constructor(shown: TimeView, apply: (view: TimeView) => void, busy: () => boolean) {
    this.shown = shown;
    this.latest = shown;
    this.apply = apply;
    this.busy = busy;
  }

  /** The page's date and window, and whether Play runs. */
  update(now: TimeView, playing: boolean): void {
    const stopped = this.playing && !playing;
    const started = !this.playing && playing;
    const moved = !sameView(now, this.latest);
    this.latest = now;
    this.playing = playing;
    if (stopped || followsAtOnce(this.shown, now)) {
      this.dispose();
      this.show(now);
      // The next turn is a whole interval away.
      if (playing) this.startTurns();
    } else if (started) {
      this.dispose();
      this.startTurns();
    } else if (!playing && moved) {
      this.dispose();
      if (!sameView(now, this.shown)) this.still = setTimeout(() => this.show(this.latest), STILL_MS);
    }
  }

  /** Stops the timers. A later `update` starts them again. */
  dispose(): void {
    if (this.still !== null) clearTimeout(this.still);
    if (this.turns !== null) clearInterval(this.turns);
    this.still = null;
    this.turns = null;
  }

  private startTurns(): void {
    let skipped = 0;
    this.turns = setInterval(() => {
      if (skipped < MAX_SKIPPED_TURNS && this.busy()) {
        skipped++;
        return;
      }
      skipped = 0;
      this.show(this.latest);
    }, PLAY_FOLLOW_MS);
  }

  private show(view: TimeView): void {
    if (sameView(view, this.shown)) return;
    this.shown = view;
    this.apply(view);
  }
}

/** The date and window the right map draws (`RightDate`). `busy` must keep its identity. */
export function useRightDate(now: TimeView, playing: boolean, busy: () => boolean): TimeView {
  const [shown, setShown] = useState(now);
  // In this render, so no frame has the page's notes of one renderer over the right map of another.
  if (followsAtOnce(shown, now)) setShown(now);
  const date = useRef<RightDate | null>(null);
  const first = useRef(now);
  useEffect(() => {
    const d = new RightDate(first.current, setShown, busy);
    date.current = d;
    return () => {
      d.dispose();
      date.current = null;
    };
  }, [busy]);
  useEffect(() => {
    date.current?.update(now, playing);
  }, [now, playing]);
  return shown;
}
