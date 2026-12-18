import { FOSSIL_OLDEST_MA, FossilSwap, loadFossils, neighbourSets, pickFossils, type FossilDoc, type FossilMap, type FossilPick, type FossilSet, type FossilStage } from './fossils';
import { ageMaAt, sliceAt, type PaleoIndex, type Slice } from './paleo';

/** What the card and the credit need to know about the fossil layer. */
export interface FossilSnapshot {
  /** `failed`: the file could not load. `idle`: the layer is not drawing (off, or the renderer is not paleogeography). */
  status: 'idle' | 'loading' | 'ready' | 'failed';
  /** The set on screen, or null. */
  drawn: { stage: FossilStage; set: FossilSet } | null;
  /** Why nothing is drawn while the layer is ready: no stage holds the date, or the stage has no set on this slice. */
  gap: 'before' | 'empty' | null;
  /** The stage of the gap `empty`, or null when the file has no stage for the date. */
  gapStage: FossilStage | null;
}

export const IDLE_FOSSILS: FossilSnapshot = { status: 'idle', drawn: null, gap: null, gapStage: null };

export interface FossilDeps {
  load?: () => Promise<FossilDoc>;
  onChange: (snapshot: FossilSnapshot) => void;
}

/**
 * The fossil layer on one map, without React (#203). It runs while the paleogeography renderer is on and the reader
 * turned the layer on (`setActive`). The file is requested once, and only when a date inside the stage table is shown;
 * a reader who never turns the layer on, or looks at 1500, never pays for it. The set drawn is the one of the stage
 * holding the date on the slice on screen, and it swaps in the same turn as the slice (`setShown`, called by the slice
 * swap's own `onShown`).
 */
export class FossilController {
  private active = false;
  private t = Number.NaN;
  private index: PaleoIndex | null = null;
  private shown: Slice | null = null;
  private doc: FossilDoc | null = null;
  private loading = false;
  private failed = false;
  private swap: FossilSwap | null = null;
  private readonly known = new Map<string, { stage: FossilStage; set: FossilSet }>();
  private last = '';
  private readonly map: FossilMap;
  private readonly deps: FossilDeps;

  constructor(map: FossilMap, deps: FossilDeps) {
    this.map = map;
    this.deps = deps;
  }

  setActive(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    if (active) this.swap = new FossilSwap(this.map, () => this.emit());
    else {
      this.swap?.dispose();
      this.swap = null;
    }
    this.update();
  }

  setDate(t: number): void {
    this.t = t;
    this.update();
  }

  /** The paleogeography index, once loaded. */
  setIndex(index: PaleoIndex | null): void {
    this.index = index;
    this.update();
  }

  /** The slice on screen changed. Called inside the slice swap's own turn, so the fossils change with the land. */
  setShown(slice: Slice | null): void {
    this.shown = slice;
    this.update();
  }

  retry(): void {
    if (!this.failed) return;
    this.failed = false;
    this.update();
  }

  dispose(): void {
    this.setActive(false);
  }

  snapshot(): FossilSnapshot {
    if (!this.active) return IDLE_FOSSILS;
    const key = this.swap?.shownKey() ?? null;
    const drawn = key ? (this.known.get(key) ?? null) : null;
    if (this.failed) return { status: 'failed', drawn: null, gap: null, gapStage: null };
    const pick = this.pick();
    if (!drawn && pick?.kind === 'before') return { status: 'ready', drawn: null, gap: 'before', gapStage: null };
    if (!this.doc) return { status: 'loading', drawn: null, gap: null, gapStage: null };
    if (!drawn && pick?.kind === 'empty') return { status: 'ready', drawn: null, gap: 'empty', gapStage: pick.stage };
    return { status: 'ready', drawn, gap: null, gapStage: null };
  }

  /** What the date asks for on the slice on screen. A date older than the stage table needs no file to say so. */
  private pick(): FossilPick | null {
    if (ageMaAt(this.t) > FOSSIL_OLDEST_MA) return { kind: 'before' };
    if (!this.doc || !this.shown) return null;
    return pickFossils(this.doc, this.t, this.shown);
  }

  private update(): void {
    if (!this.active) {
      this.emit();
      return;
    }
    if (!this.doc && !this.loading && !this.failed && ageMaAt(this.t) <= FOSSIL_OLDEST_MA) this.load();
    const doc = this.doc;
    if (doc && this.swap) {
      const want = this.shown ? this.pick() : null;
      const wantSet = want?.kind === 'set' ? { key: want.key, set: want.set } : null;
      if (want?.kind === 'set') this.known.set(want.key, { stage: want.stage, set: want.set });
      const target = this.index ? sliceAt(this.index, this.t) : null;
      const ahead = target ? pickFossils(doc, this.t, target) : null;
      const nextSets = ahead?.kind === 'set' ? [{ key: ahead.key, set: ahead.set }] : [];
      if (ahead?.kind === 'set') this.known.set(ahead.key, { stage: ahead.stage, set: ahead.set });
      // The stages beside this one on the slice on screen load ahead too: a step over a stage boundary finds its set loaded.
      if (this.shown) for (const n of neighbourSets(doc, this.t, this.shown)) {
        nextSets.push({ key: n.key, set: n.set });
        this.known.set(n.key, { stage: n.stage, set: n.set });
      }
      this.swap.apply(wantSet, nextSets, doc.cellSize);
    }
    this.emit();
  }

  private load(): void {
    this.loading = true;
    (this.deps.load ?? loadFossils)().then(
      (doc) => {
        this.loading = false;
        this.doc = doc;
        this.update();
      },
      (error: unknown) => {
        this.loading = false;
        console.error('DIORAMA: the fossil occurrences could not load; the layer draws nothing.', error);
        this.failed = true;
        this.emit();
      },
    );
  }

  private emit(): void {
    const snapshot = this.snapshot();
    const key = JSON.stringify([snapshot.status, snapshot.drawn?.stage.id, snapshot.drawn?.set.ageMa, snapshot.gap, snapshot.gapStage?.id]);
    if (key === this.last) return;
    this.last = key;
    this.deps.onChange(snapshot);
  }
}
