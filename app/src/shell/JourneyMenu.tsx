import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { hashWith } from '../state/hash';
import { encodeJourney } from '../state/journeyKey';

/** The list is its own chunk (#271, design 3.9): the top bar holds the button and the disclosure only. */
const JourneyList = lazy(() => import('../journey/JourneyList'));

/**
 * The journeys menu in the top bar (#271, design 3): a button that shows or hides the list of guided journeys, like the layers
 * menu. It is a disclosure, not a modal: focus stays on the button when it opens and Tab goes on into the list. Escape closes it
 * and returns focus to the button when focus was in it; a click or tap outside closes it. Choosing a journey sets `j` in the hash,
 * as a pasted link would, and the shell opens the path at its first step.
 */
export function JourneyMenu() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  // The list is mounted on the first opening and kept, so a second opening does not read the index again.
  const [mounted, setMounted] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const active = document.activeElement;
      const inside = root.current?.contains(active) ?? false;
      // Escape on the map clears its selection (`selection.ts`): the menu closes only for its own Escape.
      if (!inside && active !== document.body && active !== null) return;
      setOpen(false);
      if (inside) button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (id: string) => {
    setOpen(false);
    window.location.hash = hashWith(window.location.hash, encodeJourney({ id, n: 1 }));
  };

  return (
    <div ref={root} className="layers journeys">
      <button
        ref={button}
        type="button"
        className="topbar-button"
        aria-expanded={open}
        aria-controls={listId}
        data-testid="journeys-open"
        onClick={() => {
          setMounted(true);
          setOpen((o) => !o);
        }}
      >
        {/* A winding path with two stops. On phones the icon stands alone and the text stays the button's name. */}
        <svg className="layers-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
          <path d="M4 16c0-5 12-3 12-8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="4" cy="16" r="2" fill="currentColor" />
          <circle cx="16" cy="6" r="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
        <span className="layers-text">{t('journeys.open')}</span>
      </button>
      <div id={listId} className="layers-menu journeys-menu" hidden={!open} role="group" aria-label={t('journeys.label')} data-testid="journeys-menu">
        {mounted && (
          <Suspense fallback={<p className="journeys-note">{t('journeys.loading')}</p>}>
            <JourneyList onPick={pick} />
          </Suspense>
        )}
      </div>
    </div>
  );
}
