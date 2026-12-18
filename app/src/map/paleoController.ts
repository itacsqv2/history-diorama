import { loadPaleoIndex, SliceSwap, wantedSlices, wantedSlicesKey, type PaleoIndex, type PaleoLoad, type Slice, type SliceMap } from './paleo';
import type { Throttled } from './timing';

/** The modern land and water layers the paleogeography renderer hides: today's geography is not the reconstruction's. */
export const MODERN_LAND_LAYERS = ['land-edge', 'lakes', 'rivers'] as const;

export interface PaleoSnapshot {
  /** The slice on screen, or null. */
  shown: Slice | null;
  load: PaleoLoad;
  /** The loaded index, for the models' names. */
  index: PaleoIndex | null;
  /** True while the index failed to load and has not loaded since. */
  indexFailed: boolean;
}

export const EMPTY_SNAPSHOT: PaleoSnapshot = { shown: null, load: { kind: 'ok' }, index: null, indexFailed: false };

/** The part of MapLibre's `Map` the controller uses, on top of the slice swap's. */
export interface PaleoMap extends SliceMap {
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
}

export interface PaleoDeps {
  origin: string;
  loadIndex?: () => Promise<PaleoIndex>;
  /** The throttle that applies the wanted slices at most once per interval; the last date always applies. */
  schedule: (apply: () => void) => Throttled<void>;
  onChange: (snapshot: PaleoSnapshot) => void;
}

/**
 * Everything the paleogeography renderer does on one map, without React (#201): the lazy index, the slice swap, and
 * the hidden modern land. `usePaleo` forwards the renderer choice and the date to it, in layout effects, and shows
 * its snapshot. It is separate so that the failure and switch paths run in unit tests without a DOM.
 */
export class PaleoController {
  private active = false;
  private t = Number.NaN;
  private index: PaleoIndex | null = null;
  private indexFailed = false;
  private loading = false;
  private shown: Slice | null = null;
  private swapLoad: PaleoLoad = { kind: 'ok' };
  private swap: SliceSwap | null = null;
  private throttled: Throttled<void> | null = null;
  private pushedKey = '';
  private readonly map: PaleoMap;
  private readonly deps: PaleoDeps;

  constructor(map: PaleoMap, deps: PaleoDeps) {
    this.map = map;
    this.deps = deps;
  }

  /** The renderer registry picked (or left) the paleogeography renderer. */
  setActive(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    if (active) {
      this.hideLand(true);
      const swap = new SliceSwap(this.map, this.deps.origin, {
        onShown: (s) => {
          this.shown = s;
          this.emit();
        },
        onLoad: (l) => {
          this.swapLoad = l;
          this.emit();
        },
      });
      this.swap = swap;
      this.throttled = this.deps.schedule(() => swap.apply(this.wanted()));
      this.pushedKey = '';
      this.loadIndex();
      this.push();
    } else {
      this.throttled?.cancel();
      this.throttled = null;
      this.swap?.dispose();
      this.swap = null;
      this.hideLand(false);
      this.shown = null;
      this.swapLoad = { kind: 'ok' };
      this.emit();
    }
  }

  setDate(t: number): void {
    this.t = t;
    this.push();
  }

  /** Retry: the index again after a failure, else the failed slice. */
  retry(): void {
    if (this.indexFailed) {
      this.indexFailed = false;
      this.emit();
      this.loadIndex();
    } else this.swap?.retry();
  }

  dispose(): void {
    this.setActive(false);
  }

  snapshot(): PaleoSnapshot {
    return { shown: this.shown, load: this.indexFailed ? { kind: 'none' } : this.swapLoad, index: this.index, indexFailed: this.indexFailed };
  }

  private wanted() {
    return this.index ? wantedSlices(this.index, this.t) : { target: null, prefetch: [] };
  }

  /** Asks the throttle to apply, when what the map must hold changed. */
  private push(): void {
    if (!this.throttled) return;
    const key = wantedSlicesKey(this.wanted());
    if (key === this.pushedKey) return;
    this.pushedKey = key;
    this.throttled.push();
  }

  private loadIndex(): void {
    if (!this.active || this.index || this.loading) return;
    this.loading = true;
    (this.deps.loadIndex ?? loadPaleoIndex)().then(
      (index) => {
        this.loading = false;
        this.index = index;
        this.indexFailed = false;
        this.emit();
        this.push();
      },
      (error: unknown) => {
        this.loading = false;
        console.error('DIORAMA: the paleogeography index could not load; no reconstruction is drawn.', error);
        this.indexFailed = true;
        this.emit();
      },
    );
  }

  private hideLand(hidden: boolean): void {
    for (const id of MODERN_LAND_LAYERS) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, 'visibility', hidden ? 'none' : 'visible');
  }

  private emit(): void {
    this.deps.onChange(this.snapshot());
  }
}
