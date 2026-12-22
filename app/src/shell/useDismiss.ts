import { useEffect, type RefObject } from 'react';

/**
 * The rules of a disclosure menu in the top bar: it is not a modal, so focus stays on the button when it opens and Tab goes on
 * into the list. Escape closes it and returns focus to the button when focus was in it; a click or tap outside closes it. It
 * lives in the shell, not in the lazy list, so both work while the list is loading or has failed to load.
 */
export function useDismiss(open: boolean, root: RefObject<HTMLElement | null>, button: RefObject<HTMLElement | null>, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const active = document.activeElement;
      const inside = root.current?.contains(active) ?? false;
      // Escape on the map clears its selection (`selection.ts`): the menu closes only for its own Escape.
      if (!inside && active !== document.body && active !== null) return;
      onClose();
      if (inside) button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, root, button, onClose]);
}
