/**
 * The search box's keyboard model (#155): the APG combobox with list autocomplete and automatic selection.
 * Focus stays in the field; the active option is named by `aria-activedescendant`. Pure, so Vitest checks
 * every key.
 *
 * - Down and Up move the active option and wrap. Down on a closed popup with text opens it; Alt+Down
 *   opens it without moving.
 * - Enter picks the active option; with none it does nothing.
 * - Escape closes the popup and keeps the text; then clears the text; then, on the phone, collapses the
 *   field and gives focus back to the Search button.
 * - Tab closes the popup without picking.
 */

export interface PopupState {
  open: boolean;
  /** The active option, or -1. */
  active: number;
  /** How many options the popup lists. */
  count: number;
  /** True when the field holds text. */
  text: boolean;
  /** True when the phone's field is expanded over the top bar. */
  expanded: boolean;
}

export interface KeyEffect {
  /** The key is handled: the browser's default is prevented. */
  handled: boolean;
  open?: boolean;
  active?: number;
  /** The option to pick. */
  pick?: number;
  clear?: boolean;
  collapse?: boolean;
}

export function onSearchKey(s: PopupState, key: string, alt = false): KeyEffect {
  switch (key) {
    case 'ArrowDown':
      if (!s.open) return s.text ? { handled: true, open: true, active: s.count > 0 ? Math.max(s.active, 0) : -1 } : { handled: false };
      if (alt || s.count === 0) return { handled: true };
      return { handled: true, active: (s.active + 1) % s.count };
    case 'ArrowUp':
      if (!s.open || s.count === 0) return { handled: s.open };
      return { handled: true, active: s.active <= 0 ? s.count - 1 : s.active - 1 };
    case 'Enter':
      if (s.open && s.active >= 0 && s.active < s.count) return { handled: true, pick: s.active };
      return { handled: false };
    case 'Escape':
      if (s.open) return { handled: true, open: false };
      if (s.text) return { handled: true, clear: true };
      if (s.expanded) return { handled: true, collapse: true };
      return { handled: false };
    case 'Tab':
      return s.open ? { handled: false, open: false } : { handled: false };
    default:
      return { handled: false };
  }
}
