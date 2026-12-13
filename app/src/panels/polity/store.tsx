import { createContext, use, useCallback, useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from 'react';
import type { Lang } from '@diorama/time';
import { useI18n } from '../../i18n/I18n';
import { nameIn } from './format';

/**
 * The selected polity (issue #13, design 2 "Selecting", 3.6 "Selection").
 *
 * The map (`app/src/map/selection.ts`) writes the selection; the panel (`PolityPanel.tsx`) reads it.
 * The shell holds the state, so the panel and the map, which loads in its own chunk, share it.
 * A selection is an entity plus whether it is an aggregate row: the outline and the panel follow
 * that pair to the shape valid at the date the map draws. A link's `sel` (#15, `state/view.ts`) starts
 * as `pending`, until the map finds the polity in its data and selects it, or drops it with a note.
 */

/** A polity's names as the data carries them: Cliopatria's `n` (English) and Wikidata's Italian `n_it`. */
export interface PolityName {
  n: string;
  nIt?: string;
}

/** One geometry row, from the tile feature the map drew (design 3.6, "Era archives"). */
export interface PolityDetail {
  /** The `geo:` key of the source row. */
  id: string;
  /** The entity, `wd:Q…` or the source's own key. */
  e: string;
  agg: boolean;
  name: PolityName;
  /** The source row's validity in astronomical years, both ends inclusive. */
  years: { start: number; last: number };
  status: string;
  /** Dataset key and version, as the tile carries them (`ds`, `v`). */
  ds: string;
  v: string;
}

export interface Selected {
  e: string;
  agg: boolean;
  /** The row shown now. */
  rowId: string;
  name: PolityName;
  /** Null while the row's tile is not loaded (it is off screen). */
  detail: PolityDetail | null;
}

export type Announcement =
  | { kind: 'selected'; name: PolityName }
  /** The selection followed the date to a row whose name, in the reader's language, differs. */
  | { kind: 'renamed'; name: PolityName }
  | { kind: 'cleared' }
  | { kind: 'gone'; name: PolityName; year: number }
  /** A link selected entity `e`, which the map cannot find at the date: the selection was dropped. */
  | { kind: 'unresolved'; e: string };

/** A selection from a link that the map has not looked up yet. */
export interface PendingSelection {
  e: string;
  agg: boolean;
  /**
   * Set when a search result picked the polity (#155, D5): the map reveals the row it selects, at its
   * label point (else at `x`), and focuses the name. A link from the URL has none: its camera wins.
   */
  reveal?: { x?: readonly [number, number] };
}

/**
 * A related list to open again when Back returns to the polity (#58 PR 3, Q7): the list, and the row
 * whose event or place was opened from it, to focus once it shows. The row is null when the date has
 * left the polity's saved row: the map then moves the selection to another row, whose list may not hold
 * it, so focus stays on the polity's name.
 */
export interface Reopen {
  list: 'events' | 'places';
  row: string | null;
}

export interface PolityState {
  selected: Selected | null;
  /** Set when the date left the selected polity's years and the selection was cleared. */
  gone: { name: PolityName; year: number } | null;
  /** Set while a link's selection waits for the map. */
  pending: PendingSelection | null;
  /** The entity of a link's selection the map could not find, shown in place of the detail. */
  unresolved: string | null;
  /** What the live region says. A new object each time, so the same words are announced again. */
  announce: Announcement | null;
  /** Increases when a keyboard selection asks the panel to take focus. */
  focusRequest: number;
  /** Set when Back selected this polity again: the related list to open and the row to focus (#58). */
  reopen: Reopen | null;
}

export type Via = 'pointer' | 'keyboard';

type Action =
  | { type: 'select'; selected: Selected; via: Via; reopen?: Reopen }
  /** `lang` is the reader's language: only a change of the name shown in it is announced. */
  | { type: 'update'; selected: Selected; lang: Lang }
  | { type: 'clear' }
  /** An event or place took the selection's place (#57): clear it without announcing "cleared". */
  | { type: 'replace' }
  | { type: 'gone'; year: number }
  | { type: 'drop'; gone: { name: PolityName; year: number } | null }
  | { type: 'link'; pending: PendingSelection }
  /** The related lists opened the list Back named: a later mount of them opens nothing again (#58 PR 3). */
  | { type: 'reopened' };

export const EMPTY: PolityState = { selected: null, gone: null, pending: null, unresolved: null, announce: null, focusRequest: 0, reopen: null };

export function reduce(state: PolityState, action: Action): PolityState {
  switch (action.type) {
    case 'select':
      return {
        selected: action.selected,
        gone: null,
        pending: null,
        unresolved: null,
        announce: { kind: 'selected', name: action.selected.name },
        focusRequest: action.via === 'keyboard' ? state.focusRequest + 1 : state.focusRequest,
        reopen: action.reopen ?? null,
      };
    case 'update': {
      const s = state.selected;
      // Only the selection the map resolved: a later one replaced it otherwise.
      if (!s || s.e !== action.selected.e || s.agg !== action.selected.agg) return state;
      const n = action.selected.name;
      const now = nameIn(n, action.lang);
      const was = nameIn(s.name, action.lang);
      // The text, or its EN marker, changed for this reader.
      const renamed = now.text !== was.text || now.fallback !== was.fallback;
      return { ...state, selected: action.selected, announce: renamed ? { kind: 'renamed', name: n } : state.announce };
    }
    case 'clear':
      if (!state.selected && !state.gone && !state.pending && !state.unresolved) return state;
      return { ...state, selected: null, gone: null, pending: null, unresolved: null, announce: state.selected ? { kind: 'cleared' } : state.announce, reopen: null };
    case 'replace':
      if (!state.selected && !state.gone && !state.pending && !state.unresolved) return state;
      return { ...state, selected: null, gone: null, pending: null, unresolved: null, reopen: null };
    case 'gone': {
      const s = state.selected;
      if (!s) return state;
      return { ...state, selected: null, gone: { name: s.name, year: action.year }, announce: { kind: 'gone', name: s.name, year: action.year } };
    }
    case 'link': {
      // A link pasted into the open page: its selection replaces the current one once the map finds it.
      const { pending } = action;
      const s = state.selected;
      if (s && s.e === pending.e && s.agg === pending.agg) return state;
      const p = state.pending;
      // The same polity is already pending: a search pick's reveal joins it, so the map still reveals it.
      if (p && p.e === pending.e && p.agg === pending.agg) return pending.reveal && !p.reveal ? { ...state, pending: { ...p, reveal: pending.reveal } } : state;
      return { ...state, selected: null, gone: null, unresolved: null, pending };
    }
    case 'reopened':
      return state.reopen === null ? state : { ...state, reopen: null };
    case 'drop': {
      const p = state.pending;
      if (!p) return state;
      const { gone } = action;
      if (gone) return { ...state, pending: null, gone, announce: { kind: 'gone', ...gone } };
      return { ...state, pending: null, unresolved: p.e, announce: { kind: 'unresolved', e: p.e } };
    }
  }
}

export interface PolityStore {
  state: PolityState;
  /** `reopen`, from Back (#58), opens that related list again and focuses its row once it shows. */
  select(selected: Selected, via: Via, reopen?: Reopen): void;
  update(selected: Selected): void;
  clear(): void;
  /** An event or place is selected instead (#57): clear quietly, since that selection is announced. */
  replace(): void;
  /** The selected polity has no row at `year`: clear it and say so. */
  gone(year: number): void;
  /**
   * The map could not select the link's polity: say it has no shape in `gone.year`, or, when null,
   * that the entity is not in the data.
   */
  drop(gone: { name: PolityName; year: number } | null): void;
  /** A hand-edited or pasted hash names a polity: look it up as a link's selection. */
  link(pending: PendingSelection): void;
  /** The related lists used `reopen` (#58 PR 3): clear it, so a remount does not open the list again. */
  reopened(): void;
  /** Focuses the map canvas; the map sets it once it exists. */
  focusMap: RefObject<(() => void) | null>;
  /** The panel, a bottom sheet on phones; the shell sets it. The map keeps a selection clear of it. */
  panel: RefObject<HTMLElement | null>;
}

export const PolityContext = createContext<PolityStore | null>(null);

export function usePolityStore(): PolityStore {
  const store = use(PolityContext);
  if (!store) throw new Error('usePolityStore needs a PolityContext');
  return store;
}

/**
 * The store the shell provides. `onSelect` runs on every selection, and when a link's selection is
 * dropped, so the panel opens. `pending` is the link's selection, if any.
 */
export function usePolityState(onSelect: () => void, pending: PendingSelection | null = null): PolityStore {
  const [state, dispatch] = useReducer(reduce, pending, (p) => ({ ...EMPTY, pending: p }));
  const focusMap = useRef<(() => void) | null>(null);
  const panel = useRef<HTMLElement | null>(null);
  const opened = useRef(onSelect);
  const { lang } = useI18n();
  const langNow = useRef(lang);
  useLayoutEffect(() => {
    opened.current = onSelect;
    langNow.current = lang;
  });
  const select = useCallback((selected: Selected, via: Via, reopen?: Reopen) => {
    dispatch({ type: 'select', selected, via, reopen });
    opened.current();
  }, []);
  const update = useCallback((selected: Selected) => dispatch({ type: 'update', selected, lang: langNow.current }), []);
  const clear = useCallback(() => dispatch({ type: 'clear' }), []);
  const replace = useCallback(() => dispatch({ type: 'replace' }), []);
  const gone = useCallback((year: number) => dispatch({ type: 'gone', year }), []);
  const drop = useCallback((g: { name: PolityName; year: number } | null) => {
    dispatch({ type: 'drop', gone: g });
    opened.current();
  }, []);
  const link = useCallback((pending: PendingSelection) => dispatch({ type: 'link', pending }), []);
  const reopened = useCallback(() => dispatch({ type: 'reopened' }), []);
  return useMemo(() => ({ state, select, update, clear, replace, gone, drop, link, reopened, focusMap, panel }), [state, select, update, clear, replace, gone, drop, link, reopened]);
}
