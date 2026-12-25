import { useEffect, useState, type RefObject } from 'react';
import type { RegionLookup } from '@diorama/schema';
import type { MapCredit } from '../credits/mapCredit';
import type { EngineClient } from '../data/client';
import type { Pane } from '../data/protocol';
import { sameLayers, type Layers } from '../state/layers';
import type { TimeView } from '../timeline/url';
import type { ReferenceView } from './reference';
import { rendererAt } from './renderers';
import type { Road } from './roads';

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
  /** The roads in view for the keyboard list, and whether either map draws one, which the credit line needs. */
  onRoads(roads: Road[], drawn: boolean): void;
}

/** One map's reports. The functions keep their identity for the life of the map. */
export interface PaneInput {
  onReference(view: ReferenceView): void;
  onCredit(credit: MapCredit): void;
  onDrawn(layers: Layers): void;
  onRoads(roads: Road[]): void;
}

interface Reported {
  reference?: ReferenceView;
  credit?: MapCredit;
  drawn?: Layers;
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
      const { reference, credit } = this.of.b;
      this.of.b = {};
      if (reference) this.reference();
      if (credit) this.credit();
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

  private roads(): void {
    const { a, b } = this.of;
    this.out.onRoads(this.of[this.active].roads ?? [], !!a.roads?.length || !!b.roads?.length);
  }
}

/** How long the date must be still before the right map follows it (owner decision on #158). */
export const STILL_MS = 150;

/** The right map follows at once when the date enters another renderer: the notes, the legend and the credit line are the page's. */
export function followsAtOnce(shown: TimeView, now: TimeView): boolean {
  return rendererAt(shown.t) !== rendererAt(now.t);
}

/**
 * The date and window the right map draws: the page's once they have been still for `STILL_MS`. A scrub or Play then
 * costs one map per step, not two, and the right map catches up when the date rests.
 */
export function useStillView(now: TimeView): TimeView {
  const [shown, setShown] = useState(now);
  const moved = shown.t !== now.t || shown.span !== now.span;
  if (moved && followsAtOnce(shown, now)) setShown(now);
  useEffect(() => {
    if (!moved) return;
    const id = window.setTimeout(() => setShown(now), STILL_MS);
    return () => window.clearTimeout(id);
  }, [moved, now]);
  return shown;
}
