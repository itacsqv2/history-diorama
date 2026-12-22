/**
 * The context panel's UI state: open or collapsed to its handle, and expanded or at its default width.
 *
 * Expanded is an overlay the owner asked for: the panel widens over the map, which keeps the size it has beside the
 * default panel. It is a UI state only, never in the URL hash. Closing the panel resets it, so the panel always opens
 * at its default width; a new selection while it is expanded keeps it expanded.
 */
export interface PanelState {
  open: boolean;
  expanded: boolean;
}

export type PanelAction =
  /** The handle: opens a collapsed panel, collapses an open one. */
  | { type: 'toggle' }
  /** A selection or a journey sets the panel open or collapsed; the expansion stays while it stays open. */
  | { type: 'open'; open: boolean }
  /** The expand button: widens an open panel, or narrows an expanded one. */
  | { type: 'expand' }
  /** Escape in the panel: narrows an expanded panel and does nothing else (`escapeCollapses`). */
  | { type: 'escape' };

/**
 * Where the panel can widen: a phone, whose sheet rises to the top bar, or a desktop at least 1200 px wide. The expanded
 * panel is `min(1000px, 66vw)` wide and 16 px from the right edge. Below 1515 px (where 66vw reaches 1000 px) its left edge
 * is at 0.34 W − 16 for a window W px wide; from 1515 px it is at W − 1016, so the room only grows.
 * - The journey card ends 336 px from the left, so the overlay clears it from W = 1083 px; at 1200 px the overlay starts
 *   392 px from the left, 56 px clear of it.
 * - The map controls stay at the bottom left of the overlay, and the attribution line (with Credits) and the legend wrap
 *   before them (styles.css `--controls-room`): 0.34 W − 226 px, 182 px at 1200 px, enough for the Credits button.
 * Below 1200 px the expand button is not shown.
 */
export const EXPAND_QUERY = '(max-width: 760px), (min-width: 1200px)';

export const PANEL_CLOSED: PanelState = { open: false, expanded: false };

export function panelReducer(state: PanelState, action: PanelAction): PanelState {
  switch (action.type) {
    case 'toggle':
      return state.open ? PANEL_CLOSED : { open: true, expanded: false };
    case 'open':
      if (action.open) return state.open ? state : { open: true, expanded: false };
      return state.open || state.expanded ? PANEL_CLOSED : state;
    case 'expand':
      return state.open ? { open: true, expanded: !state.expanded } : state;
    case 'escape':
      return escapeCollapses(state) ? { open: true, expanded: false } : state;
  }
}

/** True when Escape in the panel only narrows it: then the key goes no further, so it does not clear the selection too. */
export function escapeCollapses(state: PanelState): boolean {
  return state.open && state.expanded;
}
