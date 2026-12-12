import { createContext, use, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { DetailShard } from '@diorama/schema';
import type { Restored } from '../../data/restore';
import type { LangMap } from '../SourceText';
import type { Reopen, Selected } from '../polity/store';

/**
 * The selected event or place (#57, design 2 "Selecting", 3.8). The shell holds it next to the polity
 * store; only one of the two has a selection at a time. A selection is a record ID. It loads its own
 * detail shard, so a link opens it at any date with no event chunk loaded. While the shard loads the
 * ID is `pending`; a failed load keeps it in `failed` for Retry; an ID not in the data ends in
 * `unresolved`, shown as a note.
 *
 * The loader and the redirect rule live in `data/restore.ts`, loaded with `import()` on the first
 * selection (`createItemRunner`), so `@diorama/schema` stays out of the initial JS (design 3.9).
 */

/** How a selection was made. A keyboard or panel selection moves focus to the title (#78). */
export type ItemVia = 'link' | 'pointer' | 'keyboard' | 'panel';

export interface ItemSelected {
  id: string;
  kind: 'event' | 'place';
  detail: DetailShard;
}

export type ItemAnnouncement =
  | { kind: 'selected'; title: LangMap | null }
  | { kind: 'cleared' }
  | { kind: 'unresolved'; id: string };

/**
 * Where Back returns (#58, Q7), one level only and never in the URL: the place whose history row opened
 * the event, with that row's event ID; or the polity whose related list opened the event or place
 * (PR 3), with the row as it was selected, the list and the row's ID.
 */
export type BackTo = { place: string; row: string } | { polity: Selected; list: Reopen['list']; row: string };

/**
 * The places whose squares share the clicked point, by ID, and the position of the one picked (#123).
 * The map reads it from the squares drawn at click time.
 */
export interface PlaceStack {
  ids: readonly string[];
  index: number;
  /**
   * Each place's interval `[f, t)` as its square has it, missing bounds open, in the order of `ids`. With
   * it the panel drops the places the date then hides (`shownStack`); without it every place counts.
   */
  spans?: readonly (readonly [number, number])[];
}

/**
 * The stack as the map draws it in `year` (#123): only the places whose interval holds `year`, as
 * `placeFilter` draws them. Null when the selected place is hidden or fewer than 2 are left, so the panel
 * shows no count line and "Next place here" never opens a place the map does not draw. With no year yet
 * or no spans, the stack as it is.
 */
export function shownStack(stack: PlaceStack | null, year: number | null): PlaceStack | null {
  if (!stack) return null;
  const { ids, index, spans } = stack;
  if (year === null || !spans) return ids.length > 1 ? stack : null;
  const keep = ids.map((_, i) => i).filter((i) => spans[i] !== undefined && spans[i][0] <= year && spans[i][1] > year);
  const at = keep.indexOf(index);
  if (at < 0 || keep.length < 2) return null;
  if (keep.length === ids.length) return stack;
  return { ids: keep.map((i) => ids[i]), index: at, spans: keep.map((i) => spans[i]) };
}

/** What a load carries besides its ID (#58): the Back it gives the event, or the history row to focus. */
export interface LoadExtra {
  /** Set when a place's history row opens an event: the event view then offers Back. */
  back?: BackTo;
  /** Set when Back opens the place again: that history row takes focus, not the title. */
  focusRow?: string;
  /** Set when the map picks a place that shares its point (#123): the panel offers the next one. */
  stack?: PlaceStack;
  /** Set by "Next place here": that button takes focus in the next place, not the title (#123). */
  focusStack?: boolean;
}

/**
 * A load: the ID, how it was selected, and `redirect`, true when it came from a link's `sel`. Only such a load
 * follows the redirect map (#69): an ID from a click, a key or a panel button comes from the current
 * data, so it is never a merged ID. The flag stays through a failure, so Retry still follows the map,
 * and so do `back` and `focusRow`.
 */
export interface ItemLoad extends LoadExtra {
  id: string;
  via: ItemVia;
  redirect: boolean;
}

export interface ItemState {
  selected: ItemSelected | null;
  /** The ID whose detail is loading. */
  pending: ItemLoad | null;
  /** The ID whose detail failed to load; Retry loads it again. */
  failed: ItemLoad | null;
  /** A link's ID that is not in the data, shown in place of the detail. */
  unresolved: string | null;
  /** What the live region says. A new object each time, so the same words are announced again. */
  announce: ItemAnnouncement | null;
  /** Increases when a selection asks the panel to take focus. */
  focusRequest: number;
  /** Where the selected event's Back returns (#58), or null. */
  back: BackTo | null;
  /**
   * The history row of the selected place that Back returns to (#58): on `focusRequest` the title takes
   * focus at once, and the place view moves it to this row once the history shows it.
   */
  focusRow: string | null;
  /** The places at the selected place's point, when the map picked it from a stack of 2 or more (#123). */
  stack: PlaceStack | null;
  /** On `focusRequest`, "Next place here" takes focus instead of the title (#123). */
  focusStack: boolean;
  /** The year the map draws the places in (`placeYear`), or null before the map reports it (#123). */
  year: number | null;
}

export type ItemAction =
  | ({ type: 'request'; id: string; via: ItemVia; redirect: boolean } & LoadExtra)
  /** `requested` is the ID the link named; `selected.id` is where the redirect map led. */
  | { type: 'loaded'; requested: string; selected: ItemSelected }
  | { type: 'failed'; id: string }
  | { type: 'unknown'; id: string }
  | { type: 'clear' }
  /** A polity took the selection's place: clear without announcing "cleared". */
  | { type: 'replace' }
  /** The reader picked the selected item again while another loaded: keep it, drop the load. */
  | { type: 'keep'; via: ItemVia; stack?: PlaceStack }
  /** The map draws the places in another year: the panel's stack follows it (#123). */
  | { type: 'year'; year: number };

export const EMPTY_ITEM: ItemState = { selected: null, pending: null, failed: null, unresolved: null, announce: null, focusRequest: 0, back: null, focusRow: null, stack: null, focusStack: false, year: null };

/** The load of a request, with only the extras it carries. */
function loadOf(a: { id: string; via: ItemVia; redirect: boolean } & LoadExtra): ItemLoad {
  const load: ItemLoad = { id: a.id, via: a.via, redirect: a.redirect };
  if (a.back) load.back = a.back;
  if (a.focusRow !== undefined) load.focusRow = a.focusRow;
  if (a.stack && a.stack.ids.length > 1) load.stack = a.stack;
  if (a.focusStack) load.focusStack = true;
  return load;
}

/** The title of an event, or the names of a place, as the detail carries them. */
export function itemLabel(detail: DetailShard): LangMap | null {
  if (detail.kind === 'event') return detail.record.title;
  if (detail.kind === 'place' || detail.kind === 'entity' || detail.kind === 'person') return detail.record.names ?? null;
  return null;
}

const isEmpty = (s: ItemState) => !s.selected && !s.pending && !s.failed && s.unresolved === null;

export function reduceItem(state: ItemState, action: ItemAction): ItemState {
  switch (action.type) {
    case 'request':
      return { ...state, pending: loadOf(action), failed: null, unresolved: null };
    case 'loaded': {
      // Only the answer for the ID being loaded: a later selection replaced it otherwise.
      const p = state.pending;
      if (!p || p.id !== action.requested) return state;
      const focus = p.via === 'keyboard' || p.via === 'panel';
      return {
        selected: action.selected,
        pending: null,
        failed: null,
        unresolved: null,
        announce: { kind: 'selected', title: itemLabel(action.selected.detail) },
        focusRequest: focus ? state.focusRequest + 1 : state.focusRequest,
        back: p.back ?? null,
        focusRow: p.focusRow ?? null,
        stack: p.stack ?? null,
        focusStack: focus && !!p.focusStack && !!p.stack,
        year: state.year,
      };
    }
    case 'failed': {
      const p = state.pending;
      if (!p || p.id !== action.id) return state;
      return { ...state, selected: null, pending: null, failed: p, back: null, focusRow: null, stack: null, focusStack: false };
    }
    case 'unknown': {
      const p = state.pending;
      if (!p || p.id !== action.id) return state;
      return { ...state, selected: null, pending: null, unresolved: p.id, announce: { kind: 'unresolved', id: p.id }, back: null, focusRow: null, stack: null, focusStack: false };
    }
    case 'clear':
      if (isEmpty(state)) return state;
      return { ...state, selected: null, pending: null, failed: null, unresolved: null, announce: state.selected ? { kind: 'cleared' } : state.announce, back: null, focusRow: null, stack: null, focusStack: false };
    case 'replace':
      if (isEmpty(state)) return state;
      return { ...state, selected: null, pending: null, failed: null, unresolved: null, back: null, focusRow: null, stack: null, focusStack: false };
    case 'year':
      return state.year === action.year ? state : { ...state, year: action.year };
    case 'keep': {
      if (!state.selected || !state.pending) return state;
      const focus = action.via === 'keyboard' || action.via === 'panel';
      // The kept item is picked afresh: its focus goes to the title, never to a row Back named (#58).
      // Picked from a shared point, it takes that stack; picked another way, it keeps its own (#123).
      const stack = action.stack ? (action.stack.ids.length > 1 ? action.stack : null) : state.stack;
      return { ...state, pending: null, focusRequest: focus ? state.focusRequest + 1 : state.focusRequest, focusRow: null, stack, focusStack: false };
    }
  }
}

/**
 * What `link(id)` does in `state`: nothing when `id` is already loading, or selected with nothing else
 * loading; `keep` when `id` is selected while another item loads (the load is dropped, so it cannot land
 * over the reader's choice); otherwise `run`, which loads `id`.
 */
export function linkPlan(state: ItemState, id: string): 'none' | 'keep' | 'run' {
  if (state.pending?.id === id) return 'none';
  if (state.selected?.id === id) return state.pending ? 'keep' : 'none';
  return 'run';
}

/**
 * `link(id)` on a runner: loads `id`, or keeps the selected item and drops the load in flight (`keep`
 * cancels the runner, so no late answer, an entity hand-over included, lands over it). Returns the plan.
 */
export function applyLink(runner: ItemRunner, dispatch: (action: ItemAction) => void, state: ItemState, id: string, via: ItemVia, extra: LoadExtra = {}): 'none' | 'keep' | 'run' {
  const plan = linkPlan(state, id);
  if (plan === 'run') runner.run(id, via, false, via === 'link', extra);
  else if (plan === 'keep') {
    runner.cancel();
    dispatch(extra.stack ? { type: 'keep', via, stack: extra.stack } : { type: 'keep', via });
  }
  return plan;
}

export interface ItemStore {
  state: ItemState;
  /**
   * Selects the event or place `id`: loads its detail, then shows it. `extra.back` gives the event a Back;
   * Back links the place with `extra.focusRow`, the row that opened the event (#58).
   */
  link(id: string, via: ItemVia, extra?: LoadExtra): void;
  /** The timeline date now, as a decimal year: a place's history loads the chunks nearest it first (#58). */
  date(): number;
  /** Loads the failed ID again, past the HTTP cache. */
  retry(): void;
  clear(): void;
  /** A polity is selected instead: clear quietly. */
  replace(): void;
  /** The map draws the places in `year` now (#123). */
  atYear(year: number): void;
}

export const ItemContext = createContext<ItemStore | null>(null);

export function useItemStore(): ItemStore {
  const store = use(ItemContext);
  if (!store) throw new Error('useItemStore needs an ItemContext');
  return store;
}

export interface ItemCallbacks {
  /** Runs when a selection, a failure or an unknown-ID note has something to show: the panel opens. */
  onSelect: () => void;
  /** The ID is a polity entity (Q2): the shell hands it to the polity store as a link. */
  onEntity: (id: string) => void;
  /** A new event or place is requested: the shell clears the polity in the same batch. */
  onRequest: () => void;
  /** The timeline date now. */
  date?: () => number;
}

/** What `restoreItem` in `data/restore.ts` answers, kept here as a type so the store does not import it. */
type Restore = (id: string, options: { reload?: boolean; redirect?: boolean }) => Promise<Restored>;

const restoreLazily: Restore = (id, options) => import('../../data/restore').then((m) => m.restoreItem(id, options));

export interface ItemRunner {
  /**
   * Requests `id` and dispatches its answer, unless a later `run` or `cancel` came first. `redirect`
   * (by default, a link's load) follows the redirect map. `extra` rides on the load (#58).
   */
  run(id: string, via: ItemVia, reload: boolean, redirect?: boolean, extra?: LoadExtra): void;
  /** Drops the answer of the load on its way: a clear or a replace. */
  cancel(): void;
}

/**
 * The loads behind the store, apart from React so a test can drive them. A sequence number drops the
 * answer of a load that a newer request, a clear or a replace has overtaken.
 */
export function createItemRunner(dispatch: (action: ItemAction) => void, callbacks: () => ItemCallbacks, restore: Restore = restoreLazily): ItemRunner {
  let seq = 0;
  return {
    run(id, via, reload, redirect = via === 'link', extra = {}) {
      const n = ++seq;
      dispatch({ type: 'request', id, via, redirect, ...extra });
      callbacks().onRequest();
      restore(id, { reload, redirect }).then(
        (found) => {
          if (n !== seq) return;
          const { onSelect, onEntity } = callbacks();
          if (found.kind === 'entity') {
            dispatch({ type: 'replace' });
            onEntity(found.id);
            return;
          }
          if (found.kind === 'unknown') dispatch({ type: 'unknown', id });
          // The hash then holds the resolved ID: the store keeps the requested one only while it loads.
          else dispatch({ type: 'loaded', requested: id, selected: { id: found.id, kind: found.kind, detail: found.detail } });
          onSelect();
        },
        (error: unknown) => {
          if (n !== seq) return;
          console.error(`DIORAMA: the details of ${id} could not be loaded`, error);
          dispatch({ type: 'failed', id });
          callbacks().onSelect();
        },
      );
    },
    cancel() {
      seq++;
    },
  };
}

/**
 * Retry on a failed load: a panel selection, so its result takes focus (#78), past the HTTP cache, and
 * through the redirect map when the failed load came from a link (#69).
 */
export function retryFailed(runner: ItemRunner, state: ItemState): void {
  const f = state.failed;
  if (f) runner.run(f.id, 'panel', true, f.redirect, { back: f.back, focusRow: f.focusRow, stack: f.stack });
}


/**
 * The store the shell provides. `initial` is a link's `sel=<id>`, loaded once on mount.
 */
export function useItemState(callbacks: ItemCallbacks, initial: string | null = null): ItemStore {
  const [state, dispatch] = useReducer(reduceItem, initial, (id) => (id === null ? EMPTY_ITEM : { ...EMPTY_ITEM, pending: { id, via: 'link' as const, redirect: true } }));
  const latest = useRef({ state, callbacks });
  useLayoutEffect(() => {
    latest.current = { state, callbacks };
  });
  const runnerRef = useRef<ItemRunner | null>(null);
  // Made on first use, in an effect or a handler, never during render.
  const runner = useCallback((): ItemRunner => (runnerRef.current ??= createItemRunner(dispatch, () => latest.current.callbacks)), []);

  // A link is read once, on load; hand edits come through `link`.
  const [linked] = useState(initial);
  useEffect(() => {
    if (linked !== null) runner().run(linked, 'link', false);
  }, [linked, runner]);

  const link = useCallback(
    (id: string, via: ItemVia, extra?: LoadExtra) => void applyLink(runner(), dispatch, latest.current.state, id, via, extra),
    [runner],
  );
  const date = useCallback(() => latest.current.callbacks.date?.() ?? Number.NaN, []);
  // Retry is a panel button: its result takes focus, so focus never drops to the page when the button goes (#78).
  const retry = useCallback(() => retryFailed(runner(), latest.current.state), [runner]);
  const clear = useCallback(() => {
    runner().cancel();
    dispatch({ type: 'clear' });
  }, [runner]);
  const replace = useCallback(() => {
    runner().cancel();
    dispatch({ type: 'replace' });
  }, [runner]);
  const atYear = useCallback((year: number) => dispatch({ type: 'year', year }), []);
  return useMemo(() => ({ state, link, retry, clear, replace, date, atYear }), [state, link, retry, clear, replace, date, atYear]);
}
