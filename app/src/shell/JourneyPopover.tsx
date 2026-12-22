import { lazy, useEffect, type RefObject } from 'react';
import { hashWith } from '../state/hash';
import { encodeJourney } from '../state/journeyKey';

const JourneyList = lazy(() => import('../journey/JourneyList'));

/**
 * What the journeys menu shows once opened (#271): the list, plus the rules of a disclosure. It is not a modal: focus stays on
 * the button when it opens and Tab goes on into the list. Escape closes it and returns focus to the button when focus was in it;
 * a click or tap outside closes it. Choosing a journey sets `j` in the hash, as a pasted link would.
 */
export default function JourneyPopover({ open, root, button, onClose }: { open: boolean; root: RefObject<HTMLElement | null>; button: RefObject<HTMLElement | null>; onClose(): void }) {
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

  return (
    <JourneyList
      onPick={(id) => {
        onClose();
        window.location.hash = hashWith(window.location.hash, encodeJourney({ id, n: 1 }));
      }}
    />
  );
}
